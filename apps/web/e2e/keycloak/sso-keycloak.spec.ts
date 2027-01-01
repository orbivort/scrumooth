import { test, expect, type Page } from '@playwright/test';

import { readKeycloakE2EState, type KeycloakE2EState } from './state';

const state: KeycloakE2EState = readKeycloakE2EState();
const ALICE = 'alice@example.com';
const CAROL = 'carol@example.org';
const UNVERIFIED = 'unverified@example.com';
const DOMAIN_ERROR = 'Your email domain is not allowed to sign in.';
const UNVERIFIED_ERROR = 'Your single sign-on email address is not verified.';

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function keycloakAuthorizePattern(): RegExp {
  return new RegExp(
    `^${escapeRegExp(state.keycloakUrl)}/realms/${escapeRegExp(state.realm)}/protocol/openid-connect/auth`,
  );
}

function keycloakLogoutPattern(): RegExp {
  return new RegExp(
    `^${escapeRegExp(state.keycloakUrl)}/realms/${escapeRegExp(state.realm)}/protocol/openid-connect/logout`,
  );
}

function keycloakRealmPattern(): RegExp {
  return new RegExp(`^${escapeRegExp(state.keycloakUrl)}/realms/${escapeRegExp(state.realm)}/`);
}

async function dismissCookieBanner(page: Page): Promise<void> {
  try {
    const accept = page.getByRole('button', { name: /accept all/i }).first();
    await accept.waitFor({ state: 'visible', timeout: 1_500 });
    await accept.click();
  } catch {
    // The banner is optional and may already be dismissed.
  }
}

async function gotoLogin(page: Page): Promise<void> {
  await page.goto(`${state.webUrl}/login`, { waitUntil: 'domcontentloaded' });
  await dismissCookieBanner(page);
}

async function startSsoFromLogin(page: Page): Promise<void> {
  const ssoButton = page.locator(`[data-testid="sso-login-${state.providerId}"]`);
  await expect(ssoButton).toBeVisible();
  await ssoButton.click();
  await expect(page).toHaveURL(keycloakAuthorizePattern());
}

async function submitKeycloakLogin(
  page: Page,
  email: string,
  password: string = state.userPassword,
): Promise<void> {
  await expect(page.locator('#username')).toBeVisible();
  await page.locator('#username').fill(email);
  await page.locator('#password').fill(password);
  await page.locator('#kc-login').click();
}

async function signInThroughKeycloak(page: Page, email: string): Promise<void> {
  await gotoLogin(page);
  await startSsoFromLogin(page);
  await submitKeycloakLogin(page, email);
}

async function getSessionStatus(page: Page): Promise<number> {
  const response = await page.request.get(`${state.webUrl}/api/v1/auth/me`);
  return response.status();
}

test.describe('SSO login through a real Keycloak realm', () => {
  test('shows the configured SSO provider next to the local login form', async ({ page }) => {
    await gotoLogin(page);

    const ssoButton = page.locator(`[data-testid="sso-login-${state.providerId}"]`);
    await expect(ssoButton).toBeVisible();
    await expect(ssoButton).toHaveAttribute('href', `/api/v1/auth/sso/${state.providerId}/start`);
    await expect(ssoButton).toContainText(state.providerDisplayName);

    await expect(page.locator('#email')).toBeVisible();
    await expect(page.locator('#password')).toBeVisible();
  });

  test('signs a user in through Keycloak and keeps the session across reloads', async ({
    page,
  }) => {
    await signInThroughKeycloak(page, ALICE);

    // The callback redirects to /dashboard; a user without teams lands on /team.
    await expect(page).toHaveURL(new RegExp(`^${escapeRegExp(state.webUrl)}/team(?:[/?#]|$)`));
    const userName = page.locator('[class*="user-menu-name"]').first();
    await expect(userName).toContainText('Ada Lovelace');

    await page.reload({ waitUntil: 'domcontentloaded' });
    await expect(page).toHaveURL(new RegExp(`^${escapeRegExp(state.webUrl)}/team(?:[/?#]|$)`));
    await expect(userName).toContainText('Ada Lovelace');

    const meResponse = await page.request.get(`${state.webUrl}/api/v1/auth/me`);
    expect(meResponse.status()).toBe(200);
    const me = (await meResponse.json()) as {
      success: boolean;
      data: { email: string; hasPassword: boolean; authMethods: string[] };
    };
    expect(me.success).toBe(true);
    expect(me.data.email).toBe(ALICE);
    expect(me.data.hasPassword).toBe(false);
    expect(me.data.authMethods).toContain('SSO');

    const cookies = await page.context().cookies(state.webUrl);
    expect(cookies.some((cookie) => cookie.name === 'sso_state')).toBe(false);
  });

  test('shows a localized error and strips the code when the email domain is rejected', async ({
    page,
  }) => {
    await signInThroughKeycloak(page, CAROL);

    await expect(page.getByText(DOMAIN_ERROR)).toBeVisible();
    await expect(page).not.toHaveURL(/sso_error=/);
    expect(new URL(page.url()).pathname).toBe('/login');
    expect(new URL(page.url()).search).toBe('');
    expect(await getSessionStatus(page)).toBe(401);
  });

  test('shows a localized error when the IdP email is not verified', async ({ page }) => {
    await signInThroughKeycloak(page, UNVERIFIED);

    await expect(page.getByText(UNVERIFIED_ERROR)).toBeVisible();
    await expect(page).not.toHaveURL(/sso_error=/);
    expect(new URL(page.url()).pathname).toBe('/login');
    expect(await getSessionStatus(page)).toBe(401);
  });

  test('keeps the visitor at Keycloak when the password is wrong', async ({ page }) => {
    await gotoLogin(page);
    await startSsoFromLogin(page);
    await submitKeycloakLogin(page, ALICE, 'not-the-password');

    await expect(page.getByText(/invalid username or password/i)).toBeVisible();
    // Keycloak re-renders its login form at /login-actions/authenticate, still on the IdP origin.
    await expect(page).toHaveURL(keycloakRealmPattern());
    await expect(page).not.toHaveURL(new RegExp(`^${escapeRegExp(state.webUrl)}/`));
    expect(await getSessionStatus(page)).toBe(401);
  });

  test('logs out through Keycloak and ends both the local and IdP sessions', async ({ page }) => {
    await signInThroughKeycloak(page, ALICE);
    await expect(page).toHaveURL(new RegExp(`^${escapeRegExp(state.webUrl)}/team(?:[/?#]|$)`));

    await page.locator('[class*="user-menu-button"]').first().click();
    await page.locator('[data-testid="logout-button"]').click();

    await expect(page).toHaveURL(keycloakLogoutPattern());
    const confirmButton = page
      .locator(
        'form[action*="logout-confirm"] button[type="submit"], form[action*="logout-confirm"] input[type="submit"], form[action*="logout-confirm"] button, #kc-logout',
      )
      .first();
    await expect(confirmButton).toBeVisible();
    await confirmButton.click();

    await expect(page).toHaveURL(`${state.webUrl}/login`);
    expect(await getSessionStatus(page)).toBe(401);

    // The IdP session is gone too: restarting SSO shows the Keycloak login form.
    await startSsoFromLogin(page);
    await expect(page.locator('#username')).toBeVisible();
  });
});
