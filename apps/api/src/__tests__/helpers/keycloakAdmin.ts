// Minimal Keycloak Admin REST client used by the real OIDC integration suite.
// Credentials are provided at runtime; tokens and passwords are never logged.

export interface KeycloakAdminUser {
  id: string;
  username?: string;
  email?: string;
  firstName?: string;
  lastName?: string;
  emailVerified?: boolean;
  enabled?: boolean;
  requiredActions?: string[];
}

export interface KeycloakAdminClientRepresentation {
  id?: string;
  clientId?: string;
  redirectUris?: string[];
  attributes?: Record<string, string>;
  defaultClientScopes?: string[];
}

export interface KeycloakAdminClientOptions {
  baseUrl: string;
  realmName: string;
  adminUsername: string;
  adminPassword: string;
}

export class KeycloakAdminError extends Error {
  constructor(
    message: string,
    public readonly status: number,
  ) {
    super(message);
    this.name = 'KeycloakAdminError';
  }
}

export class KeycloakAdminClient {
  private token: string | null = null;
  private tokenExpiresAt = 0;

  constructor(private readonly options: KeycloakAdminClientOptions) {}

  get baseUrl(): string {
    return this.options.baseUrl;
  }

  get realmName(): string {
    return this.options.realmName;
  }

  private realmPath(pathSuffix: string): string {
    return `${this.options.baseUrl}/admin/realms/${encodeURIComponent(this.options.realmName)}${pathSuffix}`;
  }

  async getAccessToken(): Promise<string> {
    if (this.token && Date.now() < this.tokenExpiresAt - 30_000) {
      return this.token;
    }

    const body = new URLSearchParams({
      grant_type: 'password',
      client_id: 'admin-cli',
      username: this.options.adminUsername,
      password: this.options.adminPassword,
    });
    const response = await fetch(
      `${this.options.baseUrl}/realms/master/protocol/openid-connect/token`,
      {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body,
        signal: AbortSignal.timeout(10_000),
      },
    );
    if (response.status !== 200) {
      throw new KeycloakAdminError(
        `Failed to obtain Keycloak admin token (HTTP ${response.status})`,
        response.status,
      );
    }
    const payload = (await response.json()) as { access_token?: string; expires_in?: number };
    if (!payload.access_token) {
      throw new KeycloakAdminError('Keycloak admin token response did not include a token', 200);
    }
    this.token = payload.access_token;
    this.tokenExpiresAt = Date.now() + (payload.expires_in ?? 60) * 1000;
    return this.token;
  }

  private async request<T>(
    url: string,
    init: { method?: string; body?: unknown; expectedStatus?: number[] } = {},
  ): Promise<T | null> {
    const token = await this.getAccessToken();
    const headers: Record<string, string> = { authorization: `Bearer ${token}` };
    let body: string | undefined;
    if (init.body !== undefined) {
      headers['content-type'] = 'application/json';
      body = JSON.stringify(init.body);
    }

    const response = await fetch(url, {
      method: init.method ?? 'GET',
      headers,
      body,
      signal: AbortSignal.timeout(10_000),
    });

    const expected = init.expectedStatus ?? [200, 204];
    if (!expected.includes(response.status)) {
      throw new KeycloakAdminError(
        `Keycloak admin request failed (HTTP ${response.status}) for ${init.method ?? 'GET'} ${new URL(url).pathname}`,
        response.status,
      );
    }
    if (response.status === 204) {
      return null;
    }
    const text = await response.text();
    if (!text) {
      return null;
    }
    return JSON.parse(text) as T;
  }

  async findUserByUsername(username: string): Promise<KeycloakAdminUser | null> {
    const url = new URL(this.realmPath('/users'));
    url.searchParams.set('username', username);
    url.searchParams.set('exact', 'true');
    const users = await this.request<KeycloakAdminUser[]>(url.toString());
    return users && users.length > 0 ? (users[0] ?? null) : null;
  }

  async getUser(userId: string): Promise<KeycloakAdminUser> {
    const user = await this.request<KeycloakAdminUser>(this.realmPath(`/users/${userId}`));
    if (!user) {
      throw new KeycloakAdminError(`Keycloak user ${userId} not found`, 404);
    }
    return user;
  }

  async updateUser(
    userId: string,
    patch: Partial<Pick<KeycloakAdminUser, 'firstName' | 'lastName' | 'emailVerified' | 'enabled'>>,
  ): Promise<void> {
    await this.request<void>(this.realmPath(`/users/${userId}`), {
      method: 'PUT',
      body: patch,
      expectedStatus: [204],
    });
  }

  async logoutUserSessions(userId: string): Promise<void> {
    await this.request<void>(this.realmPath(`/users/${userId}/logout`), {
      method: 'POST',
      expectedStatus: [204],
    });
  }

  async getUserSessions(userId: string): Promise<Array<Record<string, unknown>>> {
    const sessions = await this.request<Array<Record<string, unknown>>>(
      this.realmPath(`/users/${userId}/sessions`),
    );
    return sessions ?? [];
  }

  async getClientByClientId(clientId: string): Promise<KeycloakAdminClientRepresentation | null> {
    const url = new URL(this.realmPath('/clients'));
    url.searchParams.set('clientId', clientId);
    const clients = await this.request<KeycloakAdminClientRepresentation[]>(url.toString());
    return clients && clients.length > 0 ? (clients[0] ?? null) : null;
  }

  async getClientDefaultScopeNames(clientUuid: string): Promise<string[]> {
    const scopes = await this.request<Array<{ name?: string }>>(
      this.realmPath(`/clients/${clientUuid}/default-client-scopes`),
    );
    return (scopes ?? []).map((scope) => scope.name ?? '').filter((name) => name.length > 0);
  }
}
