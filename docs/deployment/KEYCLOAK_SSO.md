# Keycloak SSO Setup Guide

Configure Scrumooth to authenticate users through Keycloak (or any compliant OpenID Connect provider) using the Authorization Code flow with PKCE. Scrumooth acts as a confidential backend client: the browser never receives IdP tokens, and Scrumooth still issues its own HTTP-only session cookies.

SSO is **disabled by default**. Local email/password login remains available after enabling SSO, which provides a break-glass path for administrators.

## Prerequisites

- Scrumooth reachable at a stable HTTPS origin (for example `https://scrumooth.example.com`).
- Keycloak 24+ realm (for example `scrumooth`) reachable over HTTPS from the Scrumooth API container.
- A confidential client in Keycloak with a client secret of at least 32 characters.
- Network time synchronization (NTP) between Keycloak and Scrumooth hosts.
- For an internal Keycloak with a private CA: mount the CA certificate into the API container and set `NODE_EXTRA_CA_CERTS=/path/to/ca.pem`. Never disable TLS verification.

## 1. Configure Scrumooth

Set the following in `apps/api/.env.production` (or your secret/environment mechanism). Replace example values; do not commit secrets.

```dotenv
APP_PUBLIC_URL=https://scrumooth.example.com
APP_BASE_PATH=/

SSO_ENABLED=true
SSO_PROVIDER_ID=keycloak
SSO_DISPLAY_NAME=Company SSO
SSO_ISSUER_URL=https://keycloak.example.com/realms/scrumooth
SSO_CLIENT_ID=scrumooth
SSO_CLIENT_SECRET=<generate-and-store-securely>
SSO_REDIRECT_URI=https://scrumooth.example.com/api/v1/auth/sso/keycloak/callback

# Optional hardening / tuning
# SSO_SCOPES=openid,profile,email
# SSO_REQUIRE_VERIFIED_EMAIL=true
# SSO_LINK_EXISTING_ACCOUNTS=true
# SSO_DISABLE_LOCAL_PASSWORD_ON_LINK=false
# SSO_STATE_KEY=<optional 64-hex-char AES key>
# SSO_RP_INITIATED_LOGOUT=true
# SSO_BACKCHANNEL_LOGOUT_ENABLED=true
```

Notes:

- `SSO_REDIRECT_URI` must match the Keycloak client's Valid Redirect URI exactly and share the `APP_PUBLIC_URL` origin. It does not include `APP_BASE_PATH`.
- The API validates configuration at startup and fails fast on missing/weak values. It never echoes secret values in error messages.
- For a development-only HTTP setup, set `SSO_ALLOW_INSECURE_HTTP=true` (hard-rejected in production).
- For an internal Keycloak resolving to private/loopback addresses, set `SSO_ALLOW_PRIVATE_NETWORK=true`. Link-local and cloud metadata ranges remain blocked.
- `SSO_DISABLE_LOCAL_PASSWORD_ON_LINK=true` clears a linked user's local password and revokes existing local sessions at link time. Keep this `false` only if you explicitly accept the risk of a former employee retaining local password access after IdP deprovisioning.

## 2. Create the Keycloak Client

In the target realm, create a client (for example `scrumooth`):

1. **Client authentication:** On (confidential).
2. **Standard flow:** Enabled. **Direct access grants**, **Implicit flow**, and **Service accounts** disabled.
3. **Valid redirect URIs:** exact `SSO_REDIRECT_URI`, e.g. `https://scrumooth.example.com/api/v1/auth/sso/keycloak/callback`.
4. **Valid post logout redirect URIs:** `APP_PUBLIC_URL` + `APP_BASE_PATH` + `login`, e.g. `https://scrumooth.example.com/login` (or `https://scrumooth.example.com/scrumooth/login` when deployed under a base path).
5. **Web origins:** the SPA origin if your setup requires it; the browser does not call the token endpoint.
6. **Advanced → Proof Key for Code Exchange Code Challenge Method:** `S256` (force).
7. **Token endpoint auth method:** `client_secret_basic` (preferred) or `client_secret_post`.
8. **Client scopes / mappers:** include `profile` and `email`. Ensure `email_verified` is present and true for linked users (enable "Email verified" on users or require the Verify Email action). If using optional team role mapping, add a Group Membership mapper emitting a `groups` claim (or configure `SSO_GROUPS_CLAIM` to match your mapper).
9. **Back-channel logout:** set the Backchannel logout URL to `https://scrumooth.example.com/api/v1/auth/sso/keycloak/backchannel-logout`. Ensure `sid` is included in ID tokens (Keycloak includes it for browser sessions by default).

Copy the client secret from the Credentials tab into `SSO_CLIENT_SECRET`.

## 3. Optional Team Role Mapping

Team role mapping is disabled by default. To map IdP groups to Scrumooth team roles:

```dotenv
SSO_TEAM_ROLE_MAPPING_ENABLED=true
SSO_GROUPS_CLAIM=groups
SSO_TEAM_ROLE_MAPPING=[{"groupId":"scrum-team-a","teamId":"<team-uuid>","role":"DEVELOPERS"}]
```

Referenced teams must exist at startup when enabled; invalid JSON or unknown roles fail configuration validation.

## 4. Verify the Integration

1. Restart the API and check startup logs for configuration errors.
2. `curl https://scrumooth.example.com/api/v1/auth/providers` returns the configured provider.
3. Open the login page and confirm the SSO button appears; clicking it redirects to Keycloak with PKCE parameters.
4. Complete login as an IdP user. You should return to the SPA signed in, with no IdP tokens visible in browser storage or URLs.
5. Confirm `/api/v1/auth/me` returns `hasPassword` and `authMethods` appropriate for the account.
6. Sign out and confirm the browser is redirected to the Keycloak end-session endpoint and returns to the login page.
7. In Keycloak, end the user's session (or use the admin console) and confirm back-channel logout revokes the Scrumooth refresh session.

## 5. Operational Guidance

- **Break-glass access:** keep at least one local administrator account with a password so you can manage the deployment if the IdP is unavailable or misconfigured.
- **Logout scope:** `POST /api/v1/auth/logout` performs RP-initiated logout when `SSO_RP_INITIATED_LOGOUT=true`. `POST /api/v1/auth/logout-all` revokes local sessions but does not end the Keycloak session.
- **Access token residual window:** back-channel logout blocks refresh immediately, but already-issued access tokens remain valid until their short TTL (`JWT_EXPIRES_IN`). Lower it if you need stricter revocation latency.
- **Deprovisioning:** back-channel logout revokes active SSO sessions. A linked local password can survive IdP deprovisioning unless `SSO_DISABLE_LOCAL_PASSWORD_ON_LINK=true` was set at link time or the account was provisioned passwordless. There is no SCIM integration in v1.
- **Secret rotation:** rotate the Keycloak client secret and update `SSO_CLIENT_SECRET`, then restart the API. Rotating `SSO_STATE_KEY` invalidates in-flight login states.
- **Clock skew:** keep hosts NTP-synchronized; adjust `SSO_CLOCK_SKEW_SECONDS` (0–300) only if needed.
- **Monitoring and alerting:** alert on spikes in `sso.login.failure`, `sso.backchannel.rejected`, and `SSO_IDP_UNAVAILABLE` log events, dimensioned by provider and error code without PII. These can indicate token-forgery attempts, misconfiguration, or an IdP outage.
- **Multiple providers:** v1 supports one provider per deployment (`SSO_PROVIDER_ID`). Multi-provider support is a future extension.

## 6. Troubleshooting

| Symptom / error code                                            | Likely cause                                                                                                                                                                    |
| --------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `SSO_IDP_UNAVAILABLE`                                           | API cannot reach discovery/JWKS/token endpoints, TLS trust failure, private-network IP blocked, or discovery metadata invalid (issuer mismatch, missing `code`/`S256` support). |
| `SSO_STATE_INVALID` / `SSO_STATE_MISSING` / `SSO_STATE_EXPIRED` | State cookie missing or blocked, login took longer than `SSO_STATE_TTL_SECONDS`, state already consumed, or proxy stripped cookies.                                             |
| `SSO_TOKEN_INVALID`                                             | Wrong issuer/audience/client, clock skew, nonce mismatch, token signed with an unapproved algorithm/key, or JWKS not refreshed.                                                 |
| `SSO_EMAIL_UNVERIFIED`                                          | Keycloak user's email is not marked verified.                                                                                                                                   |
| `SSO_DOMAIN_NOT_ALLOWED`                                        | Email domain not in `SSO_ALLOWED_EMAIL_DOMAINS` / registration allowlist.                                                                                                       |
| `SSO_ACCOUNT_CONFLICT`                                          | Existing local account matches email but linking is disabled or email is not verified.                                                                                          |
| `SSO_ACCOUNT_NOT_PROVISIONED`                                   | Unknown identity and `SSO_AUTO_PROVISION=false`.                                                                                                                                |
| `SSO_LOGOUT_TOKEN_INVALID`                                      | Back-channel token has wrong `typ`, missing event, contains `nonce`, stale `iat`, invalid signature, or `sid`/`sub` does not match the stored session/identity.                 |
| `SSO_PASSWORD_NOT_SET`                                          | SSO-only account attempted a local password change.                                                                                                                             |

Check API logs for `sso.login.failure` and `sso.backchannel.rejected` events; tokens, codes, and secrets are redacted from logs.
