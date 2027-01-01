// Browser-like HTTP agent for the real Keycloak integration suite: a small cookie
// jar, manual redirect handling (so every hop can be asserted), and a driver for
// Keycloak's login form.

const DEFAULT_TIMEOUT_MS = 10_000;

export interface ParsedSetCookie {
  name: string;
  value: string;
  path: string;
  httpOnly: boolean;
  secure: boolean;
  sameSite: string | null;
  maxAge: number | null;
  expires: Date | null;
  raw: string;
}

export function parseSetCookieHeaders(headers: Headers): ParsedSetCookie[] {
  const withGetSetCookie = headers as Headers & { getSetCookie?: () => string[] };
  const rawList = withGetSetCookie.getSetCookie
    ? withGetSetCookie.getSetCookie()
    : headers.get('set-cookie')
      ? [headers.get('set-cookie') as string]
      : [];
  return rawList.map(parseSetCookieHeader);
}

export function parseSetCookieHeader(raw: string): ParsedSetCookie {
  const parts = raw.split(';').map((part) => part.trim());
  const pair = parts[0] ?? '';
  const eq = pair.indexOf('=');
  const name = eq === -1 ? pair : pair.slice(0, eq);
  const value = eq === -1 ? '' : pair.slice(eq + 1);

  const cookie: ParsedSetCookie = {
    name,
    value,
    path: '/',
    httpOnly: false,
    secure: false,
    sameSite: null,
    maxAge: null,
    expires: null,
    raw,
  };

  for (const attribute of parts.slice(1)) {
    const attrEq = attribute.indexOf('=');
    const key = (attrEq === -1 ? attribute : attribute.slice(0, attrEq)).toLowerCase();
    const attrValue = attrEq === -1 ? '' : attribute.slice(attrEq + 1);
    if (key === 'path') cookie.path = attrValue || '/';
    else if (key === 'httponly') cookie.httpOnly = true;
    else if (key === 'secure') cookie.secure = true;
    else if (key === 'samesite') cookie.sameSite = attrValue;
    else if (key === 'max-age') {
      const parsed = Number.parseInt(attrValue, 10);
      cookie.maxAge = Number.isFinite(parsed) ? parsed : null;
    } else if (key === 'expires') {
      const parsed = new Date(attrValue);
      cookie.expires = Number.isNaN(parsed.getTime()) ? null : parsed;
    }
  }

  return cookie;
}

function pathMatches(cookiePath: string, requestPath: string): boolean {
  if (cookiePath === '/' || cookiePath === '') return true;
  if (requestPath === cookiePath) return true;
  const prefix = cookiePath.endsWith('/') ? cookiePath : `${cookiePath}/`;
  return requestPath.startsWith(prefix);
}

interface StoredCookie {
  name: string;
  value: string;
  path: string;
}

/**
 * Cookie jar scoped by hostname, matching browser semantics (ports are ignored and
 * cookie `Secure` is not enforced because the suite runs on loopback HTTP).
 */
export class CookieJar {
  private cookies: StoredCookie[] = [];

  storeFromHeaders(headers: Headers): ParsedSetCookie[] {
    const parsed = parseSetCookieHeaders(headers);
    const now = Date.now();
    for (const cookie of parsed) {
      const expired =
        (cookie.maxAge !== null && cookie.maxAge <= 0) ||
        (cookie.expires !== null && cookie.expires.getTime() <= now);
      const index = this.cookies.findIndex(
        (stored) => stored.name === cookie.name && stored.path === cookie.path,
      );
      if (expired) {
        if (index !== -1) this.cookies.splice(index, 1);
        continue;
      }
      if (index !== -1) {
        this.cookies[index] = { name: cookie.name, value: cookie.value, path: cookie.path };
      } else {
        this.cookies.push({ name: cookie.name, value: cookie.value, path: cookie.path });
      }
    }
    return parsed;
  }

  headerFor(url: string): string {
    const requestPath = new URL(url).pathname;
    return this.cookies
      .filter((cookie) => pathMatches(cookie.path, requestPath))
      .map((cookie) => `${cookie.name}=${cookie.value}`)
      .join('; ');
  }

  get(name: string): string | undefined {
    return this.cookies.find((cookie) => cookie.name === name)?.value;
  }

  set(name: string, value: string, cookiePath = '/'): void {
    const index = this.cookies.findIndex(
      (cookie) => cookie.name === name && cookie.path === cookiePath,
    );
    if (index !== -1) {
      this.cookies[index] = { name, value, path: cookiePath };
    } else {
      this.cookies.push({ name, value, path: cookiePath });
    }
  }

  delete(name: string): void {
    this.cookies = this.cookies.filter((cookie) => cookie.name !== name);
  }

  entries(): Array<{ name: string; value: string; path: string }> {
    return this.cookies.map((cookie) => ({ ...cookie }));
  }
}

export interface AgentRequestInit {
  method?: string;
  headers?: Record<string, string>;
  body?: string | URLSearchParams;
  timeoutMs?: number;
}

export interface AgentResponse {
  status: number;
  headers: Headers;
  body: string;
  url: string;
  setCookies: ParsedSetCookie[];
}

export class BrowserAgent {
  readonly jar = new CookieJar();

  async request(url: string, init: AgentRequestInit = {}): Promise<AgentResponse> {
    const headers = new Headers(init.headers ?? {});
    const cookieHeader = this.jar.headerFor(url);
    if (cookieHeader) {
      headers.set('cookie', cookieHeader);
    }

    const response = await fetch(url, {
      method: init.method ?? 'GET',
      headers,
      body: init.body,
      redirect: 'manual',
      signal: AbortSignal.timeout(init.timeoutMs ?? DEFAULT_TIMEOUT_MS),
    });

    const setCookies = this.jar.storeFromHeaders(response.headers);
    const body = await response.text();
    return { status: response.status, headers: response.headers, body, url, setCookies };
  }

  async postForm(
    url: string,
    fields: Record<string, string>,
    headers: Record<string, string> = {},
  ): Promise<AgentResponse> {
    return this.request(url, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded', ...headers },
      body: new URLSearchParams(fields).toString(),
    });
  }
}

export function jsonOf<T>(response: AgentResponse): T {
  return JSON.parse(response.body) as T;
}

export function locationOf(response: AgentResponse): string | null {
  return response.headers.get('location');
}

export function findSetCookie(
  setCookies: ParsedSetCookie[],
  name: string,
): ParsedSetCookie | undefined {
  return setCookies.find((cookie) => cookie.name === name);
}

export function hasLoginForm(html: string): boolean {
  return /id=["']kc-form-login["']/.test(html);
}

export function extractLoginError(html: string): string {
  const patterns = [
    /id=["']input-error["'][^>]*>([\s\S]*?)<\/(?:span|div)>/i,
    /class=["'][^"']*kc-feedback-text[^"']*["'][^>]*>([\s\S]*?)<\/(?:span|div)>/i,
    /class=["'][^"']*pf-m-danger[^"']*["'][^>]*>([\s\S]*?)<\/(?:span|div)>/i,
  ];
  for (const pattern of patterns) {
    const match = html.match(pattern);
    if (match?.[1]) {
      const text = decodeHtmlEntities(match[1])
        .replace(/<[^>]*>/g, ' ')
        .replace(/\s+/g, ' ')
        .trim();
      if (text.length > 0) return text.slice(0, 200);
    }
  }
  return 'Keycloak rejected the login attempt';
}

export function decodeHtmlEntities(value: string): string {
  return value
    .replaceAll('&amp;', '&')
    .replaceAll('&lt;', '<')
    .replaceAll('&gt;', '>')
    .replaceAll('&quot;', '"')
    .replaceAll('&#x27;', "'")
    .replaceAll('&#39;', "'")
    .replaceAll('&nbsp;', ' ');
}

function parseLoginForm(
  html: string,
  authorizeUrl: string,
): { action: string; fields: Record<string, string> } {
  const formTag = [...html.matchAll(/<form\b[^>]*>/gi)]
    .map((match) => match[0])
    .find((tag) => /\bid=["']kc-form-login["']/i.test(tag));
  if (!formTag) {
    throw new Error('Keycloak login form (#kc-form-login) not found in authorization response');
  }

  const actionMatch = formTag.match(/\baction=["']([^"']+)["']/i);
  if (!actionMatch?.[1]) {
    throw new Error('Keycloak login form is missing the action attribute');
  }
  const action = decodeHtmlEntities(actionMatch[1]);

  const expectedOrigin = new URL(authorizeUrl).origin;
  let actionUrl: URL;
  try {
    actionUrl = new URL(action, authorizeUrl);
  } catch {
    throw new Error('Keycloak login form action is not a valid URL');
  }
  if (actionUrl.origin !== expectedOrigin) {
    throw new Error(`Keycloak login form action origin mismatch: ${actionUrl.origin}`);
  }

  const formStart = html.indexOf(formTag);
  const formEnd = html.indexOf('</form>', formStart);
  const formHtml = formEnd === -1 ? html.slice(formStart) : html.slice(formStart, formEnd);
  const fields: Record<string, string> = {};
  for (const input of formHtml.matchAll(/<input\b[^>]*>/gi)) {
    const tag = input[0];
    const fieldName = tag.match(/\bname=["']([^"']+)["']/i)?.[1];
    if (!fieldName) continue;
    const valueMatch = tag.match(/\bvalue=["']([^"']*)["']/i);
    fields[decodeHtmlEntities(fieldName)] = valueMatch?.[1]
      ? decodeHtmlEntities(valueMatch[1])
      : '';
  }

  return { action: actionUrl.toString(), fields };
}

export type KeycloakLoginResult =
  | { kind: 'code'; callbackUrl: string; code: string; state: string; iss: string | null }
  | { kind: 'login-error'; message: string }
  | { kind: 'idp-error'; error: string; description: string | null }
  | { kind: 'unexpected'; status: number; message: string };

export async function loginAtKeycloak(
  agent: BrowserAgent,
  options: { authorizeUrl: string | URL; username: string; password: string },
): Promise<KeycloakLoginResult> {
  const authorizeUrl = options.authorizeUrl.toString();
  const formResponse = await agent.request(authorizeUrl);
  if (formResponse.status !== 200) {
    return {
      kind: 'unexpected',
      status: formResponse.status,
      message: `Expected Keycloak login form (HTTP 200), got HTTP ${formResponse.status}`,
    };
  }
  if (!hasLoginForm(formResponse.body)) {
    return {
      kind: 'unexpected',
      status: formResponse.status,
      message: 'Keycloak authorization response did not contain the expected login form',
    };
  }

  const { action, fields } = parseLoginForm(formResponse.body, authorizeUrl);
  const body: Record<string, string> = {
    ...fields,
    username: options.username,
    password: options.password,
  };
  const loginResponse = await agent.postForm(action, body);

  if (loginResponse.status === 302 || loginResponse.status === 303) {
    const location = locationOf(loginResponse);
    if (!location) {
      return {
        kind: 'unexpected',
        status: loginResponse.status,
        message: 'Keycloak login redirect had no Location header',
      };
    }
    let redirectUrl: URL;
    try {
      redirectUrl = new URL(location, action);
    } catch {
      return {
        kind: 'unexpected',
        status: loginResponse.status,
        message: 'Keycloak login redirect Location was not a valid URL',
      };
    }
    const error = redirectUrl.searchParams.get('error');
    if (error) {
      return {
        kind: 'idp-error',
        error,
        description: redirectUrl.searchParams.get('error_description'),
      };
    }
    const code = redirectUrl.searchParams.get('code');
    const state = redirectUrl.searchParams.get('state');
    if (code && state) {
      return {
        kind: 'code',
        callbackUrl: redirectUrl.toString(),
        code,
        state,
        iss: redirectUrl.searchParams.get('iss'),
      };
    }
    return {
      kind: 'unexpected',
      status: loginResponse.status,
      message: `Keycloak login redirect did not include code/state: ${redirectUrl.pathname}`,
    };
  }

  if (loginResponse.status === 200 && hasLoginForm(loginResponse.body)) {
    return { kind: 'login-error', message: extractLoginError(loginResponse.body) };
  }

  return {
    kind: 'unexpected',
    status: loginResponse.status,
    message: `Unexpected Keycloak login response (HTTP ${loginResponse.status})`,
  };
}

export interface StartedSsoLogin {
  response: AgentResponse;
  authorizeUrl: URL;
  state: string;
  nonce: string;
  codeChallenge: string;
  codeChallengeMethod: string | null;
  stateCookieName: string;
  stateCookieValue: string;
}

export async function startSsoLogin(
  agent: BrowserAgent,
  apiBaseUrl: string,
  redirect?: string,
): Promise<StartedSsoLogin> {
  const url = new URL(`${apiBaseUrl}/api/v1/auth/sso/keycloak/start`);
  if (redirect !== undefined) {
    url.searchParams.set('redirect', redirect);
  }
  const response = await agent.request(url.toString());
  if (response.status !== 302) {
    throw new Error(
      `SSO start expected HTTP 302, got HTTP ${response.status}: ${response.body.slice(0, 200)}`,
    );
  }
  const location = locationOf(response);
  if (!location) {
    throw new Error('SSO start redirect had no Location header');
  }
  const authorizeUrl = new URL(location);
  const stateCookie = response.setCookies.find(
    (cookie) => cookie.name === 'sso_state' || cookie.name === '__Host-sso_state',
  );

  return {
    response,
    authorizeUrl,
    state: authorizeUrl.searchParams.get('state') ?? '',
    nonce: authorizeUrl.searchParams.get('nonce') ?? '',
    codeChallenge: authorizeUrl.searchParams.get('code_challenge') ?? '',
    codeChallengeMethod: authorizeUrl.searchParams.get('code_challenge_method'),
    stateCookieName: stateCookie?.name ?? '',
    stateCookieValue: stateCookie?.value ?? '',
  };
}

export interface CsrfToken {
  token: string;
  cookieName: string;
  cookieValue: string;
}

export interface KeycloakLogoutResult {
  status: number;
  location: string | null;
  confirmationRequired: boolean;
}

/**
 * Follows Keycloak's RP-initiated logout URL the way a browser does. Keycloak 26
 * renders a logout confirmation page when no id_token_hint is supplied, so this
 * helper posts the confirmation form to complete the logout.
 */
export async function logoutAtKeycloak(
  agent: BrowserAgent,
  endSessionUrl: string,
): Promise<KeycloakLogoutResult> {
  const first = await agent.request(endSessionUrl);
  if (first.status === 302 || first.status === 303) {
    return { status: first.status, location: locationOf(first), confirmationRequired: false };
  }
  if (first.status !== 200) {
    throw new Error(`Keycloak end-session endpoint returned unexpected HTTP ${first.status}`);
  }

  const formTag = [...first.body.matchAll(/<form\b[^>]*>/gi)]
    .map((match) => match[0])
    .find((tag) => /action=["'][^"']*logout-confirm/i.test(tag));
  if (!formTag) {
    throw new Error('Keycloak logout response was neither a redirect nor a confirmation form');
  }
  const actionMatch = formTag.match(/action=["']([^"']+)["']/i);
  if (!actionMatch?.[1]) {
    throw new Error('Keycloak logout confirmation form has no action');
  }
  const actionUrl = new URL(decodeHtmlEntities(actionMatch[1]), endSessionUrl);
  if (actionUrl.origin !== new URL(endSessionUrl).origin) {
    throw new Error(`Keycloak logout form action origin mismatch: ${actionUrl.origin}`);
  }

  const formStart = first.body.indexOf(formTag);
  const formEnd = first.body.indexOf('</form>', formStart);
  const formHtml =
    formEnd === -1 ? first.body.slice(formStart) : first.body.slice(formStart, formEnd);
  const fields: Record<string, string> = {};
  for (const input of formHtml.matchAll(/<input\b[^>]*>/gi)) {
    const tag = input[0];
    const fieldName = tag.match(/\bname=["']([^"']+)["']/i)?.[1];
    if (!fieldName) continue;
    const valueMatch = tag.match(/\bvalue=["']([^"']*)["']/i);
    fields[decodeHtmlEntities(fieldName)] = valueMatch?.[1]
      ? decodeHtmlEntities(valueMatch[1])
      : '';
  }

  const confirmation = await agent.postForm(actionUrl.toString(), fields);
  return {
    status: confirmation.status,
    location: locationOf(confirmation),
    confirmationRequired: true,
  };
}

export async function fetchCsrf(agent: BrowserAgent, apiBaseUrl: string): Promise<CsrfToken> {
  const response = await agent.request(`${apiBaseUrl}/api/v1/auth/csrf-token`);
  if (response.status !== 200) {
    throw new Error(`CSRF token request failed with HTTP ${response.status}`);
  }
  const payload = jsonOf<{ data?: { token?: string } }>(response);
  const token = payload.data?.token ?? '';
  const cookie = findSetCookie(response.setCookies, 'csrfToken');
  if (!token || !cookie) {
    throw new Error('CSRF token endpoint did not return a token and cookie');
  }
  return { token, cookieName: cookie.name, cookieValue: cookie.value };
}
