# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.0.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [4.0.0] - 2027-01-02

### Breaking Changes

- **Repository layout and package names changed**: the backend now lives in `apps/api`
  (`@scrumooth/api`, previously `packages/backend` / `@scrumooth/backend`) and the frontend in
  `apps/web` (`@scrumooth/web`, previously `packages/frontend` / `@scrumooth/frontend`). Shared code
  remains in `packages/shared`, joined by a new `packages/config-typescript` preset package.
  - Root scripts renamed to match: `dev:backend`/`dev:frontend` → `dev:api`/`dev:web`,
    `dev:watch:backend`/`dev:watch:frontend` → `dev:watch:api`/`dev:watch:web`, and
    `test:e2e:backend`/`test:e2e:frontend` → `test:e2e:api`/`test:e2e:web`
  - Environment files moved to `apps/api/.env*` and `apps/web/.env*`; the root `.env` (from the new
    `.env.example`) only supplies Compose interpolation values (`DB_USER`, `DB_PASSWORD`, `DB_NAME`,
    `DB_PORT`, `DOMAIN`)
- **Node.js 24.24.0 required**: the minimum runtime rises from 24.19.0 to `>=24.24.0 <25` across the
  workspace packages, Docker images, and CI; TypeScript sources now use explicit `.js` import
  extensions under ESM
- **Production Compose requires explicit database credentials**: `docker-compose.yml` no longer
  falls back to hardcoded PostgreSQL credentials; `DB_USER`, `DB_PASSWORD`, and `DB_NAME` must be
  set in the root `.env` (Compose fails fast when missing). `DOMAIN` now defaults to
  `http://localhost` instead of `app.local`, and the backend `NODE_ENV` is forced to `production`
- **Published frontend image base path**: the release workflow now builds the frontend image with
  `VITE_BASE_PATH=/` (root) instead of `/scrumooth/`; nginx is rendered from that value and
  redirects `/` to the configured base path when a sub-path is used

### Added

- **Optional Single Sign-On (OIDC)**: disabled-by-default OpenID Connect Authorization Code login
  with PKCE (`S256`). The API acts as a confidential backend-for-frontend client: it exchanges
  authorization codes server-side, validates ID tokens, and issues the same Scrumooth cookies as
  local login so IdP tokens never reach the browser. Includes provider discovery and a
  "Continue with {provider}" login button, JIT account provisioning or verified-email account
  linking (with optional local-password and local-session revocation on link), passwordless-account
  guards, RP-initiated logout, back-channel logout with refresh-time session revocation, and
  optional IdP-group to team-role mapping behind `SSO_TEAM_ROLE_MAPPING_ENABLED`. New SSO error
  codes are localized in all five locales and documented alongside a Keycloak setup guide
  (`docs/deployment/KEYCLOAK_SSO.md`)
- **Auth API additions for SSO**: `GET /auth/providers` exposes the configured provider when SSO is
  enabled, `GET /auth/me` now includes `hasPassword` and `authMethods`, active sessions include
  `authMethod`, and SSO logouts return a `redirectUrl` for the IdP end-session endpoint. Local
  password login, registration, and existing sessions remain unchanged; passwordless SSO accounts
  receive localized `SSO_PASSWORD_NOT_SET` errors and enumeration-safe password-reset responses
- **Optional n8n Integration API (`/api/v1/integration`)**: disabled by default
  (`INTEGRATION_API_ENABLED=false`), this team-scoped, credential-authenticated API lets operators
  connect n8n and other automation without sharing human logins or database access. Includes 16
  fine-grained scopes with Product Owner (`backlog:priority:write`) and Developer
  (`backlog:sizing:write`, `sprint_backlog:write`, `tasks:write`) scope classes mutually exclusive,
  cursor-paginated reads for backlog items, sprints, sprint plans, tasks, impediments, increments,
  goals, outcomes, team members, and reports, and writes for backlog items, sprints, sprint plans,
  tasks, and impediments. All writes require `Idempotency-Key` and `If-Match` ETag checks and run
  through shared Scrum domain commands and gates, so sprint lifecycle transitions, DoR/DoD, goal
  changes, Increment verification/delivery, and deletions stay inside Scrumooth. An operator CLI
  (`pnpm --filter @scrumooth/api integration:cli`, or `node dist/cli/integration.js` in production)
  manages credentials, webhook subscriptions, and delivery inspection/replay. Five importable n8n
  reference workflows plus a polling fallback are provided in
  `docs/integration/n8n-workflows/`, alongside `docs/deployment/N8N_INTEGRATION.md`,
  `docs/api/integration.md`, and `docs/architecture/integration.md`
- **Signed webhooks and transactional event outbox**: domain writes append outbox events for 30
  event types across backlog items, sprints, tasks, impediments, increments, goals, and outcomes,
  including human-triggered writes. Operator-created subscriptions deliver HMAC-SHA256-signed
  notifications (`X-Scrumooth-Signature`) with timestamp validation, dual signatures during secret
  rotation, retries with backoff, dead-lettering, and CLI replay. Events contain identifiers,
  versions, actor type, and `changedFields` only — no descriptions, SM notes, vote identities,
  emails, or secrets — so consumers fetch current resource details
- **Image vulnerability gate in releases**: the release workflow scans the built backend, frontend,
  and backup images with Trivy before pushing. A CRITICAL finding blocks publication, HIGH findings
  are reported as warnings with a table in the workflow summary, and scan reports are uploaded as
  artifacts. `SECURITY.md` documents the image pinning and re-scan policy
- **Local HTTP deployments in production mode**: set `ALLOW_LOCALHOST_ORIGINS=true` to permit
  `localhost`/`127.0.0.1` entries in `CORS_ORIGIN` when `NODE_ENV=production` (for example Compose
  with `DOMAIN=http://localhost`). Without it the previous startup error remains, and config
  validation reports a warning instead of an error when enabled
- **Automatic test database provisioning**: integration, E2E, and coverage runs now set
  `TEST_DB_AUTO_PROVISION=true`, which ensures the test database exists and is reachable (reusing
  an existing server or starting a dedicated `postgres:18-alpine` container) before Vitest runs
- **Dockerized development workflow**: copy `.env.example` to `.env` plus the two app-owned env
  examples and run `docker compose -f docker-compose.dev.yml up` to start PostgreSQL, the API (with
  Prisma migrations on startup), and the Vite dev server together; or start only `postgres` and run
  the backend/frontend on the host

### Changed

- **Build and test tooling modernized**: Vite and Vitest configs resolve the app directory and only
  `VITE_*` variables, validate `VITE_DEV_PORT` and normalize `VITE_BASE_PATH`, and bind the dev
  server to `127.0.0.1` by default (`VITE_DEV_HOST=0.0.0.0` in the dev container). The frontend
  bundle declares vendor chunks through Rolldown `codeSplitting.groups`, and API/web test scripts
  rely on Vitest's `NODE_ENV=test` configuration instead of `cross-env`
- **Formatter and linter configs simplified**: Prettier now keeps only `singleQuote`,
  `trailingComma: "all"`, and `printWidth: 100`; ESLint uses flat `defineConfig` with refreshed
  import/unicorn rules; `.prettierignore` and `.editorconfig` updated to match
- **Docker images and entrypoints updated**: backend and frontend Dockerfiles updated for the new
  app paths with pinned `node:24.24.0-trixie-slim` bases, nginx 1.31 with a templated base path and
  security headers, and a revised `Caddyfile` (single `DOMAIN` site, `Permissions-Policy`, CSP, and
  a Caddy healthcheck that probes through the proxy). The PostgreSQL 18 volume now mounts
  `/var/lib/postgresql`, and `scripts/deployment/deploy.sh` passes `.env.production` via
  `--env-file` to every Compose command
- **Dependency updates**: `i18next-cli` 1.100.1, `globals` 17.15.1, `rimraf` 6.1.7, `stylelint`
  18.3.0, `typescript-eslint` 8.79.0, `eslint-plugin-import-x` 4.20.5, plus refreshed third-party
  notices; the unused `@types/node-cron` dependency was removed
- **CI change detection and test env simplified**: path filters now track `apps/api`, `apps/web`,
  `packages/config-typescript`, and Docker/deployment files; backend CI jobs set `NODE_ENV: test` at
  the job level, and test scripts no longer wrap each run in `cross-env`
- **SSO client dependencies**: added `jose` for JWT/JWK validation and `undici` for the hardened
  OIDC HTTP client; environment examples document every `SSO_*` variable with safe placeholders
  and no real secrets
- **Resource versioning and integration attribution**: PBIs, Sprints, Tasks, and Impediments now
  carry database-maintained versions incremented on every update (including human UI and background
  writes), and Sprint Backlog item/task changes bump the owning Sprint's version, so integration
  ETags detect concurrent human edits. Impediments created by automation are attributed to the
  integration credential and display its name in the Impediments panel. New `INTEGRATION_*` settings
  are documented in `apps/api/.env.example`; migration
  `20270101000100_add_n8n_integration` adds the integration tables and version triggers
- **Refreshed user interface styling**: a visual polish pass across the app — layout shell and
  sidebar, Dashboard, Sprint board and backlog, Daily Scrum, Impediments, Increment, Product
  Goals, Reports, Retrospective, and Settings pages. Impediments dialogs now render through the
  document body, so their backdrop correctly covers and blocks the sticky topbar like every other
  modal
- **Browser tab title**: the tab now reads "Scrumooth — The Scrum Guide, enforced." instead of a
  version-suffixed title
- **Toolchain dependency bumps**: pnpm 11.21.0 → 11.29.2 (CI, Dockerfiles, docs), nginx 1.30 →
  1.31 mainline in frontend images, and `eslint-config-prettier` 10.2.0 → 10.3.0

### Removed

- **Git hooks and commit tooling**: Husky hooks, `commitlint`, and `lint-staged` were removed from
  the repository and root dependencies; Conventional Commits remain the documented convention and
  are still parsed for release notes
- **Package-manager guard script**: `scripts/utility/check-package-manager.js` and its `pre*` hook
  invocations were removed; pnpm is still enforced by the `preinstall` `only-allow pnpm` check
- **Import-extension helper script**: `scripts/utility/add-import-extensions.js` removed now that
  explicit `.js` import extensions are the convention

### Fixed

- **Lazy workflow initialization**: workflow state and transition lookups now forward the
  authenticated user id, so a default workflow that has not been seeded yet can be created and
  attributed to the requesting user instead of failing with a missing user id
- **Frontend null handling**: the sprint board task edit form now normalizes a missing `pbiId` to
  an empty string, the sprint goal modal handles an unset initial goal, and team member cards no
  longer render `undefined` when a first or last name is missing

### Security

- **SSO flow and endpoint hardening**: single-use login state is encrypted with AES-256-GCM
  (AAD-bound to the state hash and provider), compared in constant time against a browser-bound
  `__Host-sso_state` cookie in secure deployments, and consumed atomically to prevent replay.
  Redirect targets are strictly validated to prevent open redirects, and SSO configuration fails
  fast in production with a weak client secret, insecure HTTP, or unrestricted account linking
  without verified email. The OIDC client enforces HTTPS/same-origin endpoints, blocks private,
  link-local, and metadata IPs unless explicitly allowed, pins DNS-resolved addresses, disables
  redirects, caps response sizes, and never disables TLS verification. Back-channel logout has an
  exact-path CSRF exemption, a 64 KB body/16 KB token cap before global parsers, dedicated rate
  limits, and structured logging that redacts `code`, `state`, `logout_token`, `id_token`, `nonce`,
  `stateHash`, `sso_state`, and `client_secret`; raw IdP errors and tokens are never logged
- **Integration API and webhook boundary hardening**: `/api/v1/integration` is an isolated pipeline
  mounted before cookie, CSRF, and human parsers with its own 1 MB strict JSON body limit, dedicated
  read/write rate limits, rejection of requests carrying cookies or human JWTs, and a terminal `404`
  when disabled. Bearer tokens are printed once, stored as strong hashes, expire and can be rotated
  or revoked, and disable automatically with their team; operator actions are audit-logged. Webhook
  delivery requires an exact HTTPS host allowlist, validates every resolved IP against private,
  link-local, transition, and metadata ranges, pins the validated address, disables redirects, and
  encrypts signing secrets with AES-256-GCM. Subscriptions require a 32-byte encryption key and a
  non-empty host allowlist before they can be activated
- **Container, proxy, and health check hardening**: Caddy serves a local `/healthz` liveness
  endpoint answered directly by the proxy, so backend restarts no longer flap the proxy's health
  status. The production CSP drops `unsafe-eval` and the obsolete `X-XSS-Protection` header is
  removed. The frontend health check probes the real application base path baked into the image
  instead of `/` (which only verified the redirect on sub-path deployments). The API gets a
  `stop_grace_period` (35s) matching its 30s shutdown window, the backup service ships as a
  pre-built, read-only image with no runtime package installs, and Compose splits the flat
  network into `frontend-net` and `db-net` so PostgreSQL is reachable only by the backend and
  backup containers. The backend image pins its re-installed runtime dependencies to the exact
  versions resolved in `pnpm-lock.yaml`, keeping the production tree reproducible

## [3.1.7] - 2026-12-31

### Security

- Remediate the remaining dependency advisories, so `pnpm audit` reports no known vulnerabilities
  (7 findings: 1 high, 5 moderate, 1 low):
  - `js-yaml` 4.3.2 → 4.3.3 — **transitive development dependency**, pulled by `cosmiconfig`
    through `stylelint` and `@commitlint/cli`. Fixes **high** severity uncontrolled resource
    consumption ([GHSA-2xrw-5p2q-h55j](https://github.com/advisories/GHSA-2xrw-5p2q-h55j)); the
    `js-yaml` override in `pnpm-workspace.yaml` was raised to `^4.3.3`. Used only by lint and commit
    tooling, absent from the backend runtime tree and the shipped frontend bundle
  - `glob` 14.0.9 → 15.0.20 — **transitive development dependency**, pulled by `rimraf` and
    `i18next-cli`. Both consumers already declare the 15.x range, so the `glob` override was raised
    from `^14.0.8` to `^15.0.14` (the previous override was pinning it below the patched release).
    Fixes **moderate** severity `includeChildMatches: false` ignore-pattern leak
    ([GHSA-ph72-6qx5-m2gq](https://github.com/advisories/GHSA-ph72-6qx5-m2gq)) and **low** severity
    `childrenIgnored()` bypass for literal path prefixes
    ([GHSA-w4g8-mp59-hhc3](https://github.com/advisories/GHSA-w4g8-mp59-hhc3)). `rimraf` and
    `i18next-cli` were smoke-tested against 15.0.20
  - `minimatch` 11.0.13 / 11.0.20 → 11.0.31 and `@isaacs/nonrecursive-glob-match` 1.1.0 / 1.1.9 →
    1.1.14 — **transitive development dependencies**, pulled by `eslint` (`@eslint/config-array`),
    `eslint-plugin-import-x`, `typescript-eslint`, and `glob`. The scoped `minimatch@^11.0.0`
    override in `pnpm-workspace.yaml` was raised from `^11.0.11` to `^11.0.25`. Fixes **moderate**
    severity superlinear compile-time CPU DoS in `mergeRows`
    ([GHSA-p9q2-3w37-w9wr](https://github.com/advisories/GHSA-p9q2-3w37-w9wr)), DFA cache eviction
    bypass memory retention ([GHSA-69rp-mmxg-f33g](https://github.com/advisories/GHSA-69rp-mmxg-f33g)),
    and cache-weight bypass of the `optimizationLevel: 2` expansion limit
    ([GHSA-x3pc-7mcg-p4r2](https://github.com/advisories/GHSA-x3pc-7mcg-p4r2)). The `minimatch@3.1.5`
    copy pinned by `eslint-plugin-react` and `multimatch` is unchanged and remains covered by the
    existing documented `ignoreGhsas` entry

## [3.1.6] - 2026-12-23

### Security

- Remediate all eleven dependency advisories reported by `pnpm audit` (4 high, 7 moderate), so
  the audit reports no known vulnerabilities:
  - `mysql2` 3.24.6 → 3.27.0 — **transitive tooling dependency**, pulled by `prisma` (which pins
    3.24.4) through the existing `mysql2` override in `pnpm-workspace.yaml`. Fixes **high** severity
    SQL injection under the server's `NO_BACKSLASH_ESCAPES` SQL mode
    ([GHSA-f763-mv98-7rv9](https://github.com/advisories/GHSA-f763-mv98-7rv9)); 3.24.7 stable was
    never published, so 3.25.0 is the first patched release. The package is an unused optional
    dependency of Prisma — the project uses PostgreSQL — and is absent from the backend runtime tree
  - `parse5` 8.0.1 → 8.1.1 — **transitive development dependency**, pulled by `jsdom` (Vitest) and
    `eslint-plugin-unicorn`. Fixes **high** severity denial of service through incorrect low-surrogate
    pairing ([GHSA-wp8c-jm64-5g84](https://github.com/advisories/GHSA-wp8c-jm64-5g84)); used only by
    test and lint tooling, absent from the shipped runtime
  - `semver` 7.8.5 / 7.8.2 → 7.8.6 — **transitive dependency**, pulled by `jsonwebtoken` (backend
    runtime) and `eslint-plugin-unicorn` (dev tooling). Fixes **moderate** severity ReDoS in range
    parsing ([GHSA-rfgr-cjwv-66j6](https://github.com/advisories/GHSA-rfgr-cjwv-66j6)); lifted via a
    scoped `semver@^7.0.0` override
  - `semver` 6.3.1 → 6.3.2 — **transitive development dependency**, pulled by `eslint-plugin-react`.
    Fixes the same **moderate** ReDoS advisory on the 6.x line
    ([GHSA-rfgr-cjwv-66j6](https://github.com/advisories/GHSA-rfgr-cjwv-66j6)); lifted via a scoped
    `semver@^6.0.0` override so the 6.x and 7.x consumers keep their major versions
  - `domutils` 4.0.2 → 4.1.2 — **transitive production dependency**, pulled by `htmlparser2` through
    `sanitize-html` and `@types/sanitize-html` (backend runtime). Fixes **high** severity excessive
    CPU use in `removeSubsets()` on deeply nested or wide documents
    ([GHSA-42h4-gpjh-8xhf](https://github.com/advisories/GHSA-42h4-gpjh-8xhf)) and in `getFeed()`
    when nested feed items multiply media objects
    ([GHSA-67qx-9g9r-35qr](https://github.com/advisories/GHSA-67qx-9g9r-35qr)), plus **moderate**
    severity quadratic-time `find()`/`findAll()`
    ([GHSA-qx47-vpjg-465w](https://github.com/advisories/GHSA-qx47-vpjg-465w)), call stack overflow
    during text extraction ([GHSA-f3vc-4w2g-4762](https://github.com/advisories/GHSA-f3vc-4w2g-4762)),
    call stack overflow in `findOne()`/`existsOne()`/`getElementById()`
    ([GHSA-5pwf-qwq7-cwxj](https://github.com/advisories/GHSA-5pwf-qwq7-cwxj)), and quadratic-time
    node position comparison ([GHSA-pvqx-4ghw-x6gp](https://github.com/advisories/GHSA-pvqx-4ghw-x6gp));
    applied via a new `domutils` override in `pnpm-workspace.yaml` (4.0.3 was never published, so
    4.1.0 is the first patched release)
  - `postcss-selector-parser` 7.1.6 → 7.2.1 — **transitive development dependency**, pulled by
    `stylelint` and its `@csstools/*` helpers through the existing `postcss-selector-parser` override
    in `pnpm-workspace.yaml`. Fixes **moderate** severity quadratic complexity in selector parsing
    allowing CPU exhaustion ([GHSA-67xj-gfww-g738](https://github.com/advisories/GHSA-67xj-gfww-g738));
    used only by lint tooling, absent from the backend runtime tree and the shipped frontend bundle

## [3.1.5] - 2026-12-10

### Security

- Remediate the remaining dependency advisories in the tooling tree, so `pnpm audit` reports no
  known vulnerabilities (9 findings: 1 critical, 3 high, 4 moderate, 1 low):
  - `cross-spawn` 7.0.6 → 7.1.2 — **transitive development dependency**, pulled by `cross-env`,
    `dotenv-cli`, `eslint`, and `foreground-child` (through `@prisma/dev`). The consumers pin the
    7.0.x line, so the fix is applied through the `cross-spawn` override in `pnpm-workspace.yaml`.
    Fixes **critical** severity command injection on Windows when spawning batch files
    ([GHSA-ghv9-86vm-4v8m](https://github.com/advisories/GHSA-ghv9-86vm-4v8m)), plus two **high**
    severity Windows issues: argument injection via backslashes before a double quote
    ([GHSA-m6qr-m48x-3xhh](https://github.com/advisories/GHSA-m6qr-m48x-3xhh)) and command injection
    when the command is not a plain program name or path
    ([GHSA-w3gc-668g-rf8f](https://github.com/advisories/GHSA-w3gc-668g-rf8f)). The package is
    absent from the backend runtime tree and the shipped frontend bundle; it only spawns
    repository-defined tooling from lint, test, and i18n scripts
  - `glob` 14.0.4 → 14.0.8 — **transitive development dependency**, pulled by `rimraf` and
    `i18next-cli`. Fixes **moderate** severity issues where `ignore` patterns lack the
    `braceExpandMax` limit applied to `pattern`
    ([GHSA-qxr8-q827-836c](https://github.com/advisories/GHSA-qxr8-q827-836c)) and an absolute
    `ignore` pattern is silently bypassed when the `root`/`cwd` path contains braces
    ([GHSA-c6wh-w8c3-cv3g](https://github.com/advisories/GHSA-c6wh-w8c3-cv3g)). `pnpm clean`
    (rimraf glob mode) and `pnpm i18n:check` were re-run against 14.0.8 to confirm both consumers
    still work
  - `minimatch` 11.0.5 / 11.0.9 → 11.0.11 — **transitive development dependency**, pulled by
    `eslint` (`@eslint/config-array`), `eslint-plugin-import-x`, `typescript-eslint`, and `glob`.
    The new scoped `minimatch@^11.0.0` override lifts only the 11.x copies, because the 3.x/10.x
    copies are pinned by consumers using APIs removed upstream and remain covered by the documented
    `GHSA-g3hv-75wg-m249` suppression. Fixes **high** severity quadratic compile time for long
    wildcard patterns, a regression in the 11.0.0 `mergeRows` rewrite
    ([GHSA-cf2h-pxjq-68xw](https://github.com/advisories/GHSA-cf2h-pxjq-68xw)), plus **moderate**
    severity `escape()` output matching more or fewer paths than the literal input
    ([GHSA-c859-jr93-m5j4](https://github.com/advisories/GHSA-c859-jr93-m5j4)) and the global
    pattern cache retaining large expansions until memory is exhausted
    ([GHSA-hqmv-qgp3-jx75](https://github.com/advisories/GHSA-hqmv-qgp3-jx75)), and a **low**
    severity proto key bypassing cache-key weighting
    ([GHSA-3924-r96c-gp9w](https://github.com/advisories/GHSA-3924-r96c-gp9w))

## [3.1.4] - 2026-11-24

### Security

- `effect` 3.20.0 → 3.22.5 — **transitive tooling dependency**, pulled by `@prisma/config` through the
  Prisma CLI (`generate`, `migrate`, `studio`). Fixes a **high** severity denial of service in the
  regular expression compiled for `Schema.TemplateLiteral` patterns, where a catastrophic-backtracking
  pattern stalls the process ([GHSA-7589-6fvf-x4pw](https://github.com/advisories/GHSA-7589-6fvf-x4pw)).

## [3.1.3] - 2026-11-03

### Security

- Remediate dependency vulnerabilities across the runtime and tooling trees
  (36 findings: 10 high, 20 moderate, 6 low → 35 resolved, 1 suppressed with a documented rationale
  so `pnpm audit` reports it as ignored instead of blocking the `security-audit` CI job):
  - `follow-redirects` 1.16.0 → 1.16.2 — **transitive production dependency**, pulled by `axios`
    (the frontend HTTP client). Fixes three **high** severity issues: cross-origin credential
    headers are not stripped when the request carries array-form headers
    ([GHSA-q3jh-wrc6-jgq8](https://github.com/advisories/GHSA-q3jh-wrc6-jgq8)), a `sensitiveHeaders`
    entry treated as a regular expression can be widened so credential headers leak to another
    origin ([GHSA-8r9p-f939-6h3c](https://github.com/advisories/GHSA-8r9p-f939-6h3c)), and
    `sensitiveHeaders` arrays created in another realm are discarded, letting custom credentials
    follow redirects ([GHSA-mrwp-f3q8-3g9p](https://github.com/advisories/GHSA-mrwp-f3q8-3g9p))
  - `body-parser` 2.3.0 → 2.4.0 — **transitive production dependency**, pulled by `express` and
    `express-rate-limit`. Express pins the vulnerable minor, so the fix is applied through the
    existing `body-parser` override in `pnpm-workspace.yaml`. Fixes a **high** severity denial of
    service via trailing bytes after a compressed request body
    ([GHSA-27r3-jxmh-p828](https://github.com/advisories/GHSA-27r3-jxmh-p828))
  - `qs` 6.16.0 → 6.17.1 — **transitive production dependency**, pulled by `express` and
    `body-parser`. Fixes a **moderate** severity denial of service where `qs.stringify()` with
    `arrayFormat: 'comma'` throws an uncaught `TypeError` on an array element whose own `toString`
    is not callable ([GHSA-6pq8-jhm2-2vcw](https://github.com/advisories/GHSA-6pq8-jhm2-2vcw))
  - `ip-address` 10.7.3 → 10.7.5 — **transitive production dependency**, pulled by
    `express-rate-limit`. Fixes **moderate** severity quadratic-time zone-identifier matching in
    `Address6`, where a single long string stalls the process
    ([GHSA-rxp7-6hxx-x8q5](https://github.com/advisories/GHSA-rxp7-6hxx-x8q5))
  - `undici` 7.30.0 → 7.30.1 — **transitive development dependency**, pulled by `jsdom` through the
    Vitest toolchain. Fixes four **high** severity issues: denial of service via an unhandled error
    on excessive `content-encoding` values
    ([GHSA-xjj6-f33q-929c](https://github.com/advisories/GHSA-xjj6-f33q-929c)), cache poisoning and
    cross-user disclosure through cross-origin redirects
    ([GHSA-4w7w-5xrc-9h26](https://github.com/advisories/GHSA-4w7w-5xrc-9h26)), TLS certificate
    validation bypass via `tls` options dropped in `Agent`
    ([GHSA-2m5v-pch6-74hx](https://github.com/advisories/GHSA-2m5v-pch6-74hx)), and denial of service
    via TLS 1.2 certificate-changing renegotiation
    ([GHSA-qrxm-fqhp-jwvm](https://github.com/advisories/GHSA-qrxm-fqhp-jwvm)); plus four
    **moderate** issues: unbounded memory in the `EventSource` parser
    ([GHSA-4qv8-2p9j-2685](https://github.com/advisories/GHSA-4qv8-2p9j-2685)), Subresource Integrity
    bypass via non-lowercase algorithm tokens
    ([GHSA-f72v-6w45-q472](https://github.com/advisories/GHSA-f72v-6w45-q472)), unbounded automatic
    PONG buffering in the WebSocket client
    ([GHSA-9fm3-97px-rjf6](https://github.com/advisories/GHSA-9fm3-97px-rjf6)), and an unhandled
    exception in the decompress interceptor
    ([GHSA-55wc-3pg8-jfw6](https://github.com/advisories/GHSA-55wc-3pg8-jfw6))
  - `fast-uri` 3.1.8 → 3.1.9 — **transitive tooling dependency**, pulled by `ajv` (through
    `commitlint` and `stylelint`). Fixes two **moderate** issues, URI scheme spoofing via
    percent-encoded scheme decoding
    ([GHSA-w74x-v6f9-j3xg](https://github.com/advisories/GHSA-w74x-v6f9-j3xg)) and host confusion via
    unchecked WHATWG host canonicalization
    ([GHSA-wjr9-j795-jxcr](https://github.com/advisories/GHSA-wjr9-j795-jxcr)), plus two **low**
    issues, improper path equivalence in relative reference normalization
    ([GHSA-xhq7-xmqj-769h](https://github.com/advisories/GHSA-xhq7-xmqj-769h)) and scheme injection
    via an unescaped first-segment colon in suffix references
    ([GHSA-333x-w4r6-6crp](https://github.com/advisories/GHSA-333x-w4r6-6crp))
  - `glob` 11.1.0 → 14.0.3 — **transitive development dependency**, pulled by `rimraf` and
    `i18next-cli`. Fixes **moderate** severity AbortSignal cancellation bypass that allows
    filesystem traversal to continue after a timeout
    ([GHSA-3g3m-2fjr-6pw4](https://github.com/advisories/GHSA-3g3m-2fjr-6pw4)). The override moves
    from 11.x to 14.x because no fixed release exists on the 11.x/13.x lines; `pnpm clean`,
    `pnpm build`, and `i18n:extract:ast` were re-run against 14.x to confirm both consumers still work
  - `vite` 8.3.2 → 8.3.5 — **direct development dependency** of the frontend, also resolved as the
    Vitest peer. Fixes a **high** severity `launch-editor` `fs.existsSync()` check that can be
    bypassed on Windows ([GHSA-587h-7wmj-h5pm](https://github.com/advisories/GHSA-587h-7wmj-h5pm));
    two **moderate** `launch-editor` issues, missing `%` escaping in `escapeCmdArgs()`
    ([GHSA-698v-4r3x-3vcv](https://github.com/advisories/GHSA-698v-4r3x-3vcv)) and editor CLI flag
    misinterpretation allowing arbitrary command execution
    ([GHSA-r825-w8mm-5pxw](https://github.com/advisories/GHSA-r825-w8mm-5pxw)); two **moderate**
    `server.fs` issues, files outside `server.fs.allow` being served when project paths match system
    paths ([GHSA-rq7h-c2jc-7f22](https://github.com/advisories/GHSA-rq7h-c2jc-7f22)) and the first four
    bytes of files outside `server.fs` being exposed through `?vite-wasm-instance`
    ([GHSA-vfpm-58rq-9qcg](https://github.com/advisories/GHSA-vfpm-58rq-9qcg)); and a **low** severity
    cross-origin script execution through Vite custom middleware
    ([GHSA-9jrq-w75r-8gcw](https://github.com/advisories/GHSA-9jrq-w75r-8gcw))
  - `vitest` 4.1.11 → 4.1.12 — **development dependency** of every workspace package. The catalog
    bump moves `vitest`, `@vitest/coverage-v8`, and `@vitest/ui` together. Fixes **moderate**
    severity code injection via unauthenticated manual mock registration
    ([GHSA-qxg6-89mg-rqv8](https://github.com/advisories/GHSA-qxg6-89mg-rqv8)) and a Windows backslash
    traversal that bypasses the `@vitest/mocker` redirect allowlist
    ([GHSA-xp26-3454-mjgp](https://github.com/advisories/GHSA-xp26-3454-mjgp))
  - `zod` 4.6.5 → 4.6.7 — **direct production dependency** of the backend. Fixes **high** severity
    memory exhaustion while validating oversized constrained collections
    ([GHSA-mrhx-c7xc-m3w5](https://github.com/advisories/GHSA-mrhx-c7xc-m3w5)). A `zod` override
    (`^4.6.6`) also covers the stale 4.4.3 copy that `eslint-plugin-react-hooks` pulls in through
    `zod-validation-error`, so the tooling tree cannot reach the same code path
  - `sanitize-html` 2.18.0 → 2.18.1 — **direct production dependency** of the backend. Fixes
    **moderate** severity unbounded recursion when re-sanitizing the fallback of a discarded
    `iframe`, where `nestingLimit` is not enforced
    ([GHSA-c9rx-x947-fp3h](https://github.com/advisories/GHSA-c9rx-x947-fp3h)). 2.18.1 also replaces
    its `deepmerge` dependency with `launder`, which clears the **low** severity `deepmerge`
    prototype-poisoning finding ([GHSA-gcqx-w48m-w2h4](https://github.com/advisories/GHSA-gcqx-w48m-w2h4))
    without needing an override
  - `nodemailer` 10.0.14 → 10.3.1 — **direct production dependency** of the backend. Fixes three
    **moderate** severity `addressparser` issues where a malformed recipient header is split early
    and the remaining text is delivered as an extra recipient: a nested comment ending early
    ([GHSA-8c8m-p3m8-cjg8](https://github.com/advisories/GHSA-8c8m-p3m8-cjg8)), a `;` inside a quoted
    string or comment ending an address group early
    ([GHSA-m943-m63m-w62w](https://github.com/advisories/GHSA-m943-m63m-w62w)), and a `>` inside a
    quoted local part ending an angle-addr early
    ([GHSA-85x2-q946-cp5h](https://github.com/advisories/GHSA-85x2-q946-cp5h))
  - `i18next-http-backend` 4.0.2 → 4.0.9 — **direct production dependency** of the frontend. Fixes
    two **low** severity issues: query-parameter injection through `&` and `=` in `lng` when
    `loadPath` places `{{lng}}` in the query string
    ([GHSA-3cmx-xjww-583x](https://github.com/advisories/GHSA-3cmx-xjww-583x)), and a namespace value
    starting with `/` forming a protocol-relative URL
    ([GHSA-9jhj-wvmw-cfx5](https://github.com/advisories/GHSA-9jhj-wvmw-cfx5))
- Suppress the remaining `minimatch` globparts-amplification denial of service in the audit
  configuration (`auditConfig.ignoreGhsas` in `pnpm-workspace.yaml`), so the `security-audit` CI job
  reports it as ignored instead of blocking on an item that cannot be remediated here
  ([GHSA-g3hv-75wg-m249](https://github.com/advisories/GHSA-g3hv-75wg-m249), **moderate**, CWE-407).
  The copies under `glob` 14.x are already on 11.0.4; the instances that stay behind are pinned by
  consumers using APIs removed upstream — `eslint-plugin-import-x` imports
  `makeRe` (removed in v11) and `multimatch@5`, pulled by `stylelint-no-unsupported-browser-features`
  → `doiuse`, calls `minimatch.match` (removed in v10). Forcing the override makes `pnpm lint` and
  `pnpm lint:css` fail at module load, and no fixed release exists on the 3.x/10.x lines. Both paths
  only compile repository-declared glob patterns against repository file paths, are unreachable from
  a request or any user-supplied value, and are absent from the backend runtime tree and the
  frontend bundle. Re-check once `eslint-plugin-import-x` and `doiuse` (or `multimatch` ≥ 6) ship
  against `minimatch` 11

## [3.1.2] - 2026-10-08

### Security

- Remediate dependency vulnerabilities across the runtime and tooling trees
  (19 findings: 2 critical, 9 high, 7 moderate, 1 low → 18 resolved, 1 suppressed with a documented
  rationale so `pnpm audit` exits cleanly):
  - `proxy-addr` 2.0.7 → 2.0.8 — **transitive production dependency**, pulled by `express` and
    `express-rate-limit`. Express pins `~2.0.7`, so the fix is applied through a `proxy-addr`
    override in `pnpm-workspace.yaml`. Fixes IP spoofing via an IPv4-mapped IPv6 trust subnet
    ([GHSA-jqcg-44mw-7w3h](https://github.com/advisories/GHSA-jqcg-44mw-7w3h))
  - `shell-quote` 1.10.0 → 1.12.0 — **transitive development dependency**, pulled by
    `concurrently`. The existing `shell-quote` override is raised to `^1.12.0`. Fixes command
    injection in `quote()` via a line terminator in a token after a `{ comment }` token
    ([GHSA-pqg4-j6r4-53mv](https://github.com/advisories/GHSA-pqg4-j6r4-53mv))
  - `axios` 1.19.0 → 1.20.0 — **direct production dependency** of the frontend. Fixes seven
    **high** severity issues: ReDoS in the `fromDataURI` `data:` URL parser that freezes the Node
    event loop ([GHSA-c29m-xwm3-cm6r](https://github.com/advisories/GHSA-c29m-xwm3-cm6r)),
    quadratic-time ReDoS in host normalization reachable through an untrusted redirect `Location`
    ([GHSA-mghh-pgcx-3jjj](https://github.com/advisories/GHSA-mghh-pgcx-3jjj)), a
    prototype-pollution gadget in the `toFormData` options
    ([GHSA-x97p-jq2g-jp4f](https://github.com/advisories/GHSA-x97p-jq2g-jp4f)) and in the Node HTTP
    adapter through an inherited `createConnection` that allows request socket hijack
    ([GHSA-m8m8-qj5v-23w3](https://github.com/advisories/GHSA-m8m8-qj5v-23w3)), an HTTP/2 adapter
    that bypasses the configured DNS lookup and proxy controls
    ([GHSA-3pq3-5fj3-cg6v](https://github.com/advisories/GHSA-3pq3-5fj3-cg6v)), a denial of service
    from an unhandled `error` event during HTTP/2 session initialization
    ([GHSA-542g-h47m-68v8](https://github.com/advisories/GHSA-542g-h47m-68v8)), and a fetch adapter
    that does not enforce `maxRedirects: 0`, allowing redirect-based SSRF
    ([GHSA-r4gj-5m52-g5wh](https://github.com/advisories/GHSA-r4gj-5m52-g5wh)); plus five
    **moderate** severity issues: prototype-pollution gadgets in the fetch adapter
    ([GHSA-vh66-26gq-q6x8](https://github.com/advisories/GHSA-vh66-26gq-q6x8)) and in the default
    instance, where an inherited `Object.prototype.method` overrides the HTTP method
    ([GHSA-9fr6-4gfg-395g](https://github.com/advisories/GHSA-9fr6-4gfg-395g)), header injection
    through inherited `headers` after a minimal interceptor
    ([GHSA-j8rh-479h-cp32](https://github.com/advisories/GHSA-j8rh-479h-cp32)) and through an
    inherited `FormData.getHeaders`
    ([GHSA-4hqw-qxg8-jxx2](https://github.com/advisories/GHSA-4hqw-qxg8-jxx2)), and a proxy-exclusion
    bypass where CIDR-form `NO_PROXY` entries are ignored
    ([GHSA-44g4-m2mj-wpvx](https://github.com/advisories/GHSA-44g4-m2mj-wpvx))
  - `source-map-js` 1.2.1 → 1.2.2 — **transitive build and test dependency**, pulled by `postcss`,
    `css-tree` (through `stylelint` and `jsdom`), and `vite`. Applied through a `source-map-js`
    override. Fixes an event-loop denial of service through indexed source-map section offsets
    ([GHSA-68fv-2mgg-jv7q](https://github.com/advisories/GHSA-68fv-2mgg-jv7q))
  - `postcss-selector-parser` 7.1.5 → 7.1.6 — **transitive development dependency**, pulled by
    `stylelint`. Applied through a `postcss-selector-parser` override. Fixes CPU exhaustion through
    quadratic complexity in flat selector parsing
    ([GHSA-rj75-hqrm-r3gf](https://github.com/advisories/GHSA-rj75-hqrm-r3gf))
  - `fast-uri` 3.1.7 → 3.1.8 — **transitive tooling dependency**, pulled by `ajv` (through
    `commitlint`, `stylelint`, and Prisma's local dev server). The existing `fast-uri` override is
    raised to `^3.1.8`. Fixes inconsistent host case normalization via percent-encoded octets
    ([GHSA-hrr3-gc8f-f4qj](https://github.com/advisories/GHSA-hrr3-gc8f-f4qj))
  - `i18next-http-backend` 3.0.6 → 4.0.2 — **direct production dependency** of the frontend. Fixes
    incomplete URL validation that permits SSRF
    ([GHSA-xvq9-wjp8-hwqf](https://github.com/advisories/GHSA-xvq9-wjp8-hwqf)). This is a **major**
    upgrade: v4 drops the bundled `cross-fetch` dependency and now requires a host-provided `fetch`
    (native in every supported browser and in Node ≥ 18 — Scrumooth requires Node ^24.19.0), and
    raises the package's minimum Node version to 18. The documented entry points and the default
    export are unchanged, and the `loadPath` template used here (`/locales/{{lng}}/{{ns}}.json`)
    carries a leading path segment, so it was never in the shape the advisory affects
- Suppress the remaining `braces` stack-exhaustion denial of service in the audit configuration, so
  the `security-audit` CI job reports it as ignored instead of blocking on an item that cannot be
  remediated here
  ([GHSA-vfj7-8cjw-p6xm](https://github.com/advisories/GHSA-vfj7-8cjw-p6xm) /
  [CVE-2026-93687](https://nvd.nist.gov/vuln/detail/CVE-2026-93687), **high**, CVSS 7.5, CWE-674).
  The finding is listed under `auditConfig.ignoreGhsas` in `pnpm-workspace.yaml` next to the reason
  it is not actionable, the compensating control, and the condition that makes it removable, so the
  decision stays in the open rather than being dropped. `braces` is reached only through the
  linting toolchain (`stylelint` → `micromatch` → `fast-glob` / `globby`), which compiles
  repository-declared glob patterns and never untrusted input, and it is absent from the backend
  runtime tree and from the shipped frontend bundle, so the recursion cannot be driven by a request
  or a user-supplied value. Upgrading cannot clear it: `3.0.3` is the newest published release, so
  an `overrides` entry has no fixed version to point at. Re-check the suppression once a fixed
  release lands ([micromatch/braces#70](https://github.com/micromatch/braces/issues/70))

## [3.1.1] - 2026-09-30

### Fixed

- Frontend unit tests no longer fail on `calc()` styles: `jsdom` 29.1.1 → 30.1.1 — **transitive
  development dependency** of the Vitest toolchain. jsdom 29.1.1 regressed its CSSOM serialization
  of math functions, returning CSS token internals instead of the value, so `calc(100% - 20px)`
  read back as `calc(percentage-token,100%,5,8,[object Object])` from both `style.width` and
  `getComputedStyle()`. That broke `SkeletonText`'s "handles lastLineWidth with calc()" case and
  the `Frontend Tests` CI job. jsdom 30.1.1 serializes the value unchanged (`29.0.x` and `29.1.0`
  are unaffected)

### Security

- Remediate **high**-, **moderate**-, and **low**-severity dependency vulnerabilities
  (14 findings: 2 high, 9 moderate, 3 low):
  - `nodemailer` 9.1.1 → 10.0.12 — **direct production dependency**. Fixes a process-global DNS
    cache that reused the TLS `servername` across transports, allowing cross-tenant SMTP credential
    disclosure
    ([GHSA-6vj9-mwq6-2f5v](https://github.com/advisories/GHSA-6vj9-mwq6-2f5v)), and a stack
    exhaustion denial of service via nested structured recipient arrays that bypass the parser
    depth limit ([GHSA-8vvx-rff5-p5rq](https://github.com/advisories/GHSA-8vvx-rff5-p5rq)).
    `nodemailer` 10 ships first-party type declarations, so `@types/nodemailer` is dropped and
    `SMTPProvider` imports `Transporter`, `SendMailOptions`, `SMTPTransportOptions`, and
    `SMTPSentMessageInfo` from the package instead of the DefinitelyTyped namespace
  - `ip-address` 10.5.0 → 10.7.2 — **transitive production dependency**, pulled by
    `express-rate-limit`. Fixes `Address6.isLinkLocal()` recognizing `fe80::/64` instead of
    `fe80::/10`
    ([GHSA-rpw4-54j3-4h4q](https://github.com/advisories/GHSA-rpw4-54j3-4h4q)) and no classifier
    recognizing the NAT64 local-use range `64:ff9b:1::/48`
    ([GHSA-2vr4-cq9g-pvrc](https://github.com/advisories/GHSA-2vr4-cq9g-pvrc)); both allow SSRF and
    trust-boundary bypass
  - `undici` 7.29.0 → 7.30.0 — **transitive development dependency**, pulled by `jsdom` through the
    Vitest toolchain. Fixes ten issues: **high** severity denial of service via unrequested WebSocket
    subprotocol ([GHSA-rfgv-xxqx-mfg5](https://github.com/advisories/GHSA-rfgv-xxqx-mfg5)) and TLS
    certificate validation bypass via dropped connect options in `BalancedPool`
    ([GHSA-w293-vg96-wgc3](https://github.com/advisories/GHSA-w293-vg96-wgc3)); **moderate** severity
    denial of service via an unhandled error in WebSocket `permessage-deflate` decompression
    ([GHSA-3wwx-pv8p-q78v](https://github.com/advisories/GHSA-3wwx-pv8p-q78v)), via an orphaned
    `RetryHandler` response body
    ([GHSA-pmjh-fq2x-6v4x](https://github.com/advisories/GHSA-pmjh-fq2x-6v4x)), via unbounded
    decompression of compressed responses
    ([GHSA-3xpg-4rpp-hhhm](https://github.com/advisories/GHSA-3xpg-4rpp-hhhm)), and via an unclean
    `WebSocketStream` close
    ([GHSA-rx4f-c7p8-82vq](https://github.com/advisories/GHSA-rx4f-c7p8-82vq)), plus cross-user
    cookie disclosure via `Set-Cookie` caching in shared caches
    ([GHSA-2jfj-6hjv-fm6j](https://github.com/advisories/GHSA-2jfj-6hjv-fm6j)); and **low** severity
    downstream response splitting via the retry interceptor
    ([GHSA-r53p-7pc4-xj5r](https://github.com/advisories/GHSA-r53p-7pc4-xj5r)), response truncation
    via oversized chunked responses in the dump interceptor
    ([GHSA-2gqq-gqf2-x968](https://github.com/advisories/GHSA-2gqq-gqf2-x968)), and caching and
    replay of unsafe HTTP method responses
    ([GHSA-8436-99hf-9mmv](https://github.com/advisories/GHSA-8436-99hf-9mmv))

## [3.1.0] - 2026-09-29

### Breaking Changes

- **Gate refusals are now machine-readable**: whenever Scrumooth refuses an action because it
  would violate the Scrum Guide, the response carries a stable `GATE_*` code in `error.code`
  (68 codes, canonical list in `docs/api/README.md`). Integrators that branched on HTTP status
  codes or message text must switch to the gate codes.
- **Team groups own a shared Definition of Done**: teams collaborating on one product can adopt a
  single group-owned Definition of Done. While a team belongs to a group it can no longer edit its
  own Definition of Done (`GATE_DOD_GROUP_GOVERNED`), and `definition_of_done."teamId"` is no
  longer mandatory now that a Definition of Done may instead belong to a group.

### Added

#### Scrum Guide Gate Contract

- **Stable gate codes**: add 68 `GATE_*` codes backed by a single shared registry
  (`@scrumooth/shared`), each mapped to an HTTP status (400/403/409) and a localized
  rule/Guide-clause/recovery message, so the backend throw sites and the frontend refusal
  presentation cannot drift
- **Server-enforced gates across the lifecycle**: Sprint container rules (duration, overlap,
  contiguity, goal lock, PO-only cancellation), Sprint close (`SPRINT_EVENTS_MISSING`,
  `IMPEDIMENTS_UNRESOLVED`), Definition of Done/Ready, Product Goal, role and team-size rules,
  Increment integrity, Review/Retrospective ordering, and the new facilitation, team-group and
  health-check families
- **Gate taxonomy**: every gate now declares which class of rule it enforces — a 2020 Scrum Guide
  rule, a complementary practice (the Definition of Ready), or a process-integrity boundary — in an
  exhaustive `GATE_ORIGINS` map, so a new gate cannot be added unclassified and the README's three
  enforcement tables are counted rather than asserted
- **Gate catalogue guard**: `pnpm run gates:verify`, run in CI, checks that every gate code is
  classified, published in the gate rejections reference with the status the contract declares, and
  counted identically in the README, and that the rule-level README names no individual code

#### Product Goal

- **Single active Product Goal**: a team can pursue only one Product Goal at a time
  (`GATE_PRODUCT_GOAL_ALREADY_ACTIVE`), authored exclusively by the Product Owner
- **Product Goal required to start work**: a Sprint cannot start and a new Product Backlog item
  cannot be added without an active Product Goal
  (`GATE_PRODUCT_GOAL_REQUIRED`, `GATE_PRODUCT_GOAL_REQUIRED_FOR_BACKLOG`)
- **Evidence to complete a Product Goal**: completing a Product Goal requires recorded evidence of
  progress (`GATE_PRODUCT_GOAL_EVIDENCE_REQUIRED`)

#### Product Backlog

- **Product Backlog ordering**: add a dense `rank` to Product Backlog items and a reorder endpoint,
  making the backlog a genuinely ordered list with MoSCoW rendered on top; ordering remains the
  Product Owner's accountability (`GATE_PRODUCT_OWNER_ONLY_BACKLOG_ORDER`)

#### Sprint Planning & Sprint Backlog

- **Sprint Planning participation gate**: a Sprint cannot open unless planning participation is
  recorded and includes the Product Owner and at least one Developer
  (`GATE_PLANNING_PARTICIPATION_REQUIRED`)
- **Sprint capacity planning**: record team capacity during Sprint Planning; opening a Sprint that
  exceeds the recorded capacity (beyond the configured tolerance) is refused
  (`GATE_CAPACITY_EXCEEDED`)
- **Two-phase scope change**: a Sprint Backlog change declared as goal-endangering stays pending
  until the Product Owner acknowledges it (`GATE_SPRINT_SCOPE_CHANGE_NEEDS_PO`), with protection
  against duplicate pending changes

#### Definition of Done & Definition of Ready

- **Seeded definition defaults**: new teams are seeded with five Definition of Done and six
  Definition of Ready criteria, each carrying a stable `defaultKey` so built-in criteria can be
  translated and still be edited
- **Immutable version history**: every Definition of Done and Definition of Ready change appends a
  superseded version snapshot, giving teams an auditable commitment history
- **Retrospective DoD reflection**: the Retrospective records an explicit keep/change/retire
  reflection before Definition of Done changes can be applied
  (`GATE_RETROSPECTIVE_DOD_CHANGES_MISSING`)
- **Definition of Ready is enforced at the Sprint boundary**: a team with no active readiness
  agreement can no longer commit or open a Sprint (`GATE_DOR_REQUIRED`), and an item that has not
  been verified against the agreement cannot enter one
  (`GATE_PBI_NOT_READY`, `GATE_DOR_NOT_VERIFIED`). New teams are seeded with six default criteria,
  but an existing team whose items do not satisfy its own readiness bar will now be blocked.

#### Increment Integrity

- **Integration verification basis**: `integrationVerified` now records whether the Increment was
  exempt as the first Increment or verified against all prior Increments
- **Usability attestation**: an Increment cannot be verified or delivered without a written,
  attributed attestation that it is usable (`GATE_INCREMENT_USABILITY_ATTESTATION_REQUIRED`)
- **Delivery method required**: delivering an Increment records how value reached users
  (`GATE_INCREMENT_DELIVERY_METHOD_REQUIRED`), and delivered or archived Increments become
  terminal (`GATE_INCREMENT_LOCKED`)
- **Sprint completion snapshots**: sprint completion now records observed points with provenance
  (recorded / reconstructed / in progress / not available) so reports never render a missing
  observation as zero

#### Daily Scrum

- **Daily Scrum schedule**: record a team's standing Daily Scrum commitment (time, IANA timezone,
  place or URL, and ISO working days) plus dated non-working-day exceptions; the schedule informs
  cadence but deliberately does not gate
- **Cadence reporting**: a per-Sprint cadence payload reports expected versus missed Daily Scrums
  and "Sprint day X of Y" using the team's working-day calendar
- **Daily Scrum adaptation is mandatory**: a Daily Scrum record must declare at least one Sprint
  Backlog adjustment or explicitly acknowledge that none was needed
  (`GATE_DAILY_SCRUM_ADAPTATION_REQUIRED`). The previously optional adaptation outcome is now
  part of the event's contract.
- **Adaptation verification**: the system derives, from server-side snapshots, whether each
  declared adaptation was actually reflected in the Sprint Backlog (reflected / pending)

#### Sprint Review & Retrospective

- **Sprint Goal outcome is the team's verdict**: a Review of a Sprint with a Goal cannot be
  completed without the team recording achieved / partially achieved / not achieved; the outcome is
  never inferred from item completion
- **Event ordering and dates**: a Retrospective cannot complete before its Review
  (`GATE_SPRINT_RETROSPECTIVE_REQUIRES_REVIEW`), and neither event can complete before the Sprint's
  end date (`GATE_SPRINT_EVENT_BEFORE_END_DATE`)
- **Scrum Master notes revision history**: Sprint, Review and Retrospective SM notes keep a
  revision history, readable and writable only by the team's Scrum Master

#### Scrum Master Facilitation

- **Organizational barriers**: add a register of blockers the team cannot remove itself, with
  escalation from an impediment (one barrier per impediment), recorded stakeholder actions,
  Scrum-Master-only lifecycle, and mandatory written resolution
  (`GATE_ORGANIZATIONAL_BARRIER_*`)
- **Working agreements**: capture the team's own "how we work" agreements; retiring an agreement
  replaces deletion so the team's history stays visible
- **Coaching log**: add Scrum-Master-private coaching notes (self-management, cross-functionality,
  other); entries are recorded in the audit log by length only, never by body
- **Cross-functionality assessment**: record team-level skill coverage (none / partial / covered) as
  append-only snapshots, without any per-person skill inventory
- **Scrum Values health checks**: run health-check surveys, with results readable only by the owning
  team's Scrum Master (`GATE_HEALTH_CHECK_RESULTS_SM_OF_TEAM_ONLY`)

#### Team Groups

- **Team groups**: multiple Scrum Teams working on one product can form a group that owns a single
  shared Definition of Done; joining records the adopted DoD version, leaving copies the criteria
  back onto the team, and a non-empty group cannot be dissolved
  (`GATE_TEAM_GROUP_*`)

#### Reports

- **Redesigned team reports**: add read-only, team-scoped reporting endpoints for velocity, sprint
  history, team metrics and insights, each enforced by `GATE_REPORTS_TEAM_MEMBERS_ONLY`

#### Development & Demo

- **Mock Service Worker backend**: the frontend mock now runs at the HTTP boundary (real client,
  interceptors, CSRF and session refresh exercised), with one handler registry shared by
  development, Vitest and Playwright
- **Supported demo build**: add `--mode demo` with a committed `.env.demo` and one-click demo
  personas; this is the only supported backend-free build and is used by the GitHub Pages demo
- **Dev-only pseudo-locales**: add `pseudo` and `pseudo-rtl` locales for string-expansion and RTL
  testing; production locales remain en, de, es, fr and it

### Changed

- **Navigation redesigned around the Guide**: the sidebar is regrouped into `product` and
  `scrumEvents` sections and settings into `process` and `teamsAndGroups`, with labels that state
  their scope ("My Team" versus "Team")
- **Scrum Master dashboard relocated**: moved to the facilitation tab of the main Dashboard
  (`/dashboard?tab=facilitation`); the previous `/scrum-master-dashboard` URL redirects
- **Definition of Done and Definition of Ready consolidated**: both now live on the Team module's
  Definition tab; the previous `/settings/team-definitions` and `/settings/definition-of-done`
  routes redirect
- **Privacy & data relocated**: moved from Settings to `/privacy-data`; the previous
  `/settings/privacy-data` URL redirects
- **Mock mode is explicit opt-in**: mocks are enabled only when `VITE_USE_MOCK_API` is exactly
  `true`, replacing the previous fail-open check that enabled mocks for any value but `false`
- **Definition criteria survive renaming**: built-in Definition of Done/Ready criteria are matched
  by a stable key rather than by their English description, so renaming or translating a criterion
  no longer detaches it from its default
- **Team menu labels renamed** to distinguish the user's own team from team management and groups
- **Facilitation records and the data export**: barrier stakeholder actions, working agreements,
  coaching entries and cross-functionality assessments are documented as team facilitation records
  and are excluded from the GDPR personal-data export

### Deprecated

- **Legacy routes**: the former Scrum Master dashboard, organizational barriers, working agreements,
  DoD/DoR settings and privacy-data routes are retained only as redirects; use the new locations
  listed under **Changed**

### Removed

- **Legacy in-app mock API**: remove the service-layer mock implementation
  (`mockApi.ts`, `mockData.ts`, `mockDataUtils.ts`, `mockErrorSimulation.ts`,
  `mockResponseUtils.ts`, `mockSmDashboard.service.ts`) in favor of the Mock Service Worker
  handlers, removing the mock layer from production bundles

### Fixed

- **Mock data no longer leaks into production builds**: the mock layer and its service worker are
  stripped from builds that do not enable mocks, removing a verified 40 KB gzip leak from
  production output
- **Missing report observations are no longer reported as zero**: sprint completion snapshots carry
  provenance, so an unrecorded observation is distinguished from a genuine zero
- **Sprint Review and Retrospective empty states** now explain the gates that must be satisfied
  before the events can be completed

### Security

- **Production build guard**: a production `vite build` now fails if mocks are requested, so a build
  that serves fabricated data to real users cannot ship
- **Tighter team-scoped access**: Sprint, Sprint Review, Retrospective, Increment, Impediment,
  Report, facilitation and health-check endpoints now enforce team membership, and Scrum Master
  notes, the coaching log and health-check results are restricted to the owning team's Scrum Master
  (`GATE_*_TEAM_MEMBERS_ONLY`, `GATE_*_SM_ONLY`)

## [3.0.2] - 2026-09-13

### Security

- Remediate **high**- and **moderate**-severity dependency vulnerabilities
  (8 findings: 2 high, 6 moderate):
  - `nodemailer` 9.0.1 → 9.1.1 — **direct production dependency**. Fixes a quadratic (O(n²)) time
    complexity in `addressparser` that allows a remote denial of service via a crafted address list
    ([GHSA-2x7j-588g-ccc2](https://github.com/advisories/GHSA-2x7j-588g-ccc2)), a bypass of
    `disableFileAccess`/`disableUrlAccess` when `resolveContent()` is called on a `MailMessage` with
    the legacy signature ([GHSA-8m3c-c648-2xjj](https://github.com/advisories/GHSA-8m3c-c648-2xjj)),
    an IDN/Punycode domain allow-list bypass that delivers mail to an attacker-controlled domain
    ([GHSA-wmmp-3585-3rmp](https://github.com/advisories/GHSA-wmmp-3585-3rmp)), and a
    recipient-domain validation bypass via RFC 5322 comment mis-parsing
    ([GHSA-cc9r-2j5m-2m83](https://github.com/advisories/GHSA-cc9r-2j5m-2m83))
  - `js-yaml` 4.3.1 → 4.3.2 — fixes `maxTotalMergeKeys` not limiting CPU use for empty merge sources
    ([GHSA-2883-xcg3-v3hh](https://github.com/advisories/GHSA-2883-xcg3-v3hh)), on top of the
    previously pinned `!!omap` quadratic CPU consumption fix (GHSA-52cp-r559-cp3m). It is pulled by
    `cosmiconfig` through the commitlint and stylelint toolchains
  - `colord` 2.9.3 → 2.10.0 — fixes slow rejection of oversized malformed color strings
    ([GHSA-2wm5-q62r-hmrv](https://github.com/advisories/GHSA-2wm5-q62r-hmrv)). It is pulled by
    `stylelint`
  - `vitest` and `@vitest/mocker` 4.1.10 → 4.1.11 — fixes path traversal / arbitrary file read via
    the `@vitest/mocker` redirect mock
    ([GHSA-82fw-gwwq-j7x9](https://github.com/advisories/GHSA-82fw-gwwq-j7x9)). `@vitest/coverage-v8`
    and `@vitest/ui` are bumped alongside to keep the Vitest family aligned

## [3.0.1] - 2026-09-05

### Security

- Remediate **high**- and **moderate**-severity transitive dependency vulnerabilities:
  - `browserslist` → 4.28.8 — fixes unbounded memory growth (no cache eviction) from
    distinct query results leading to eventual OOM
    ([GHSA-c83g-rgw3-j3cx](https://github.com/advisories/GHSA-c83g-rgw3-j3cx)) and an
    uncaught crash / prototype write via untrusted `browserslist-stats.json` custom stats
    ([GHSA-73wf-gq98-2v4g](https://github.com/advisories/GHSA-73wf-gq98-2v4g)). It is pulled
    by `@babel/helper-compilation-targets`, `core-js-compat`, `doiuse`, and
    `stylelint-no-unsupported-browser-features`
  - `mysql2` 3.15.3 → 3.24.3 — fixes an auth-plugin downgrade to `mysql_clear_password`
    that leaks plaintext credentials
    ([GHSA-3f6p-5ww8-9rcr](https://github.com/advisories/GHSA-3f6p-5ww8-9rcr)) and an
    unbounded zlib-inflate decompression-bomb DoS in the compressed protocol handler
    ([GHSA-rgwj-5xj2-c3m3](https://github.com/advisories/GHSA-rgwj-5xj2-c3m3)). It is pulled
    by the Prisma CLI, which pins the vulnerable version exactly
  - `fast-uri` 3.1.5 → 3.1.7 — fixes SSRF / host confusion via malformed IPv6,
    percent-decoding, and IDN normalization
    ([GHSA-5jgf-p345-68v8](https://github.com/advisories/GHSA-5jgf-p345-68v8),
    [GHSA-f65p-4m7j-42xc](https://github.com/advisories/GHSA-f65p-4m7j-42xc),
    [GHSA-fph4-wmhf-6fwf](https://github.com/advisories/GHSA-fph4-wmhf-6fwf),
    [GHSA-jqff-g426-hqxp](https://github.com/advisories/GHSA-jqff-g426-hqxp)). It is pulled by
    `ajv` through the commitlint and stylelint toolchains
  - `qs` 6.15.3 → 6.16.0 — fixes an array-limit bypass via bracket-key comma parsing
    ([GHSA-x5fp-wj9c-mxmx](https://github.com/advisories/GHSA-x5fp-wj9c-mxmx)) and a DoS via
    an attacker-controlled `isBuffer`
    ([GHSA-4mjr-xmp4-gh2g](https://github.com/advisories/GHSA-4mjr-xmp4-gh2g)). It is pulled
    by Express, body-parser, and superagent

## [3.0.0] - 2026-08-25

### Breaking Changes

- **Daily Scrum redesigned to goal-focused inspection**: the Daily Scrum flow now revolves around the Sprint Goal. The legacy "daily update" model is removed, so clients must adopt the new Daily Scrum API and Sprint Backlog linkage model.
- **Sprint closure gates**: Sprint Review and Retrospective must be completed before a Sprint can be closed. Automation or clients that closed Sprints directly must update their flows to complete these events first.
- **`REVIEW` task state added**: the task workflow now includes a `REVIEW` state between the previous active states and `DONE`. Consumers of task states should account for the new transition.
- **Role `DEVELOPER` renamed to `DEVELOPERS`**: the role identifier has changed across API payloads, permissions and UI. Clients must use `DEVELOPERS` instead of `DEVELOPER`.
- **Data model**: consolidate and simplify the Prisma schema, merging initial migrations

### Added

#### Scrum Guide Compliance Enforcement

- **Maximum Scrum Team size**: enforce a maximum team size (default 10) in line with the Scrum Guide's recommended team size
- **Single Product Owner / Scrum Master**: enforce a single PO and a single SM per Scrum Team
- **Developers-only sizing**: enforce that only DEVELOPERS may assign story points to PBIs
- **Developers-only assignments**: enforce that tasks can only be assigned to DEVELOPERS, and only DEVELOPERS may be assigned as task assignees
- **Developers self-management**: enforce DEVELOPERS self-management protection for task handling
- **Task state transitions**: restrict task status changes to DEVELOPERS only
- **Sprint Goal & DoD verification**: enforce the Sprint Goal check and Definition of Done verification during sprint execution
- **Role permissions on active Sprint**: enforce role-based permissions for active Sprint operations
- **Sprint cancellation**: add a Sprint cancellation feature for Product Owner

#### Daily Scrum - Goal-Focused Inspection

- **Sprint Backlog linkage**: add adaptation linkage items to the Sprint Backlog within the Daily Scrum

#### Sprint Review & Retrospective Enhancements

- **Sprint Review enhancements**: improve Sprint Review features, including Active Sprints listing and mulitple Increments inclusion
- **Retrospective enhancements**: improve Retrospective features, including Active Sprints listing

#### Event Timeboxes

- **Event timeboxing**: add event timeboxes for Sprint Planning, Daily Scrum, Sprint Review and Retrospective, with timebox configuration and tracking

#### Sprint Planning & Execution

- **Save and resume Sprint Planning**: support saving and resuming an in-progress Sprint Planning session
- **Quick PBI marking**: add quick marking of PBIs as done directly on the Sprint Board, with the DoD Verification gate
- **Sprint Configuration**: simplify sprint generation feature

#### Dashboard & Reports

- **Dashboard and reports enhancement**: enhance dashboards and reports

#### Notification & i18n

- **i18n for notifications**: add the required i18n support to notifications

### Removed

- **Legacy Daily Scrum updates**: remove the legacy daily update funtionality
- **Bulk DoD checks**: remove bulk DoD checks from the Sprint completion flow

## [2.3.1] - 2026-08-18

### Security

- **deepmerge-ts**: fix high stack exhaustion (DoS) vulnerability - override to ^8.0.0
  - GHSA-ggr8-5vv4-36mx / CVE-2026-40345: unbounded recursion in `deepmerge()`/`deepmergeInto()` when merging recursive object graphs can crash the process with `RangeError: Maximum call stack size exceeded` (availability only; plain JSON is not affected)

## [2.3.0] - 2026-08-17

### Added

- **login**: add email domain restriction to account registration

### Security

- **node**: bump Node.js from `24.14.1` to `24.19.0`
- **pnpm**: bump pnpm from `11.5.0` to `11.21.0`
- **nginx**: bump the production nginx image from `1.27` to `1.30`
- **build**: refresh dev/transitive dependencies with the latest stable versions
- **docker**: pin the Node base image to Debian `trixie` (Debian 13)
- **docker**: enhance docker build

## [2.2.0] - 2026-08-13

### Added

#### Increment Integrity

- **Cross-Increment integration verification**: add integration test tracking and a verification gate to ensure each new Increment is additive and compatible with prior Increments, per the Scrum Guide's requirement that "all Increments work together"

#### Scrum Master Facilitation Dashboard

- **Scrum Master dashboard**: add a dedicated SM facilitation dashboard (role-gated to SCRUM_MASTER)
  - Event compliance tracking for the last 5 Sprints (completed/missed events, timebox adherence)
  - Impediment metrics: status distribution, average resolution time, and aging report
  - Team DoD compliance trend (compliance percentage per Sprint)
  - Sprint Goal achievement rate (achieved / partially / not achieved across completed Sprints)
  - Retrospective action item completion (total, completed, pending, overdue counts)
  - Scrum values health check aligned with the five Scrum Values
- **Scrum Master notes**: add SM Notes section on Sprint Review and Retrospective (visible to SCRUM_MASTER)

#### Sprint Review Product Goal Visibility

- **Product Goal visibility**: display the linked Product Goal prominently on the Sprint Review page
- **Product Goal progress snapshots**: add a Product Goal Snapshot model capturing success metric values, completed PBI count, completed story points, and stakeholder assessment summary at each Sprint Review

#### Scrum Values Integration

- **Scrum Values banner**: add a subtle, collapsible banner rotating through the five Scrum Values (Commitment, Focus, Openness, Respect, Courage) to Sprint Planning, Daily Scrum, Sprint Review and Retrospective
- **Scrum Values reflection**: add value-based reflection prompts section to the Sprint Retrospective (collapsible and opt-in)
- **Scrum values health check survey**: add Scrum values health check survey to Team

## [2.1.2] - 2026-08-11

### Security

- **js-yaml**: fix high quadratic CPU consumption vulnerability - override to ^4.3.1
  - CVE-2026-59870 / GHSA-5p4m-2wfm-xmqj: quadratic CPU consumption in `!!omap` resolution, not backported to the 4.x line patched by GHSA-52cp-r559-cp3m
- **nanoid**: fix high DoS vulnerability - override to ^3.3.17
  - GHSA-2v37-7h3g-55p8: custom generators can loop indefinitely when size is zero

## [2.1.1] - 2026-08-04

### Security

- **sanitize-html**: fix moderate URI scheme validation vulnerability - upgrade to 2.17.6
  - GHSA-vccv-cmxp-4j9h: incomplete URI scheme validation allows javascript: URIs through action, formaction, data, poster, and background attributes
- **ip-address**: fix 3 vulnerabilities (1 high, 2 moderate) - override to ^10.3.1
  - GHSA-mwp4-54f8-5fhr (high): leading-zero octets decoded as decimal instead of octal, allowing SSRF and trust-boundary bypass
  - GHSA-4xrf-jv44-h6hh (moderate): CIDR suffix suppresses special-use classification and can bypass SSRF and trust-boundary checks
  - GHSA-22jq-vg5j-6vgg (moderate): misclassification of IPv4-mapped/NAT64 IPv6 addresses can bypass SSRF and trust-boundary checks
- **undici**: fix 5 vulnerabilities (1 high, 4 moderate) - override to ^7.29.0
  - GHSA-4cwx-7wf7-3272 (high): cross-user information disclosure and parse-time crash via degenerate private cache directives
  - GHSA-8xcm-r25x-g524 (moderate): downstream response desynchronization via retry interceptor
  - GHSA-m8rv-5g2x-5cg5 (moderate): CRLF Injection via blob-like body 'type' property
  - GHSA-jr45-8vmc-qm54 (moderate): cross-user information disclosure via whitespace around equals in Cache-Control directives
  - GHSA-v3r7-h72x-cjcm (moderate): cookie attribute injection via unsanitized domain and unparsed setCookie fields
- **fast-uri**: fix high host confusion vulnerability - override to ^3.1.5
  - GHSA-7p8r-x3mc-p8w7: host confusion via backslash authority introducer
- **brace-expansion**: fix high DoS vulnerability - override to ^5.0.9
  - GHSA-rgw5-rvv9-x895: DoS via unbounded intermediate arrays, bypassing the CVE-2026-14257 mitigation
- **hono**: fix moderate ReDoS vulnerability - override to ^4.12.34
  - GHSA-8j4g-w8fx-2239: ReDoS in CORS middleware via Access-Control-Request-Headers

## [2.1.0] - 2026-07-30

### Added

- **i18n**: add i18n multi language support
- **i18n**: support English, Deutsch, Español, Français, Italiano

## [2.0.5] - 2026-07-29

### Security

- **react-router**: fix high CSRF bypass vulnerability - migrate from react-router-dom to react-router v8.3.0
  - GHSA-qwww-vcr4-c8h2: RSC Mode CSRF Bypass allows action execution before 400 response
- **postcss**: fix high path traversal vulnerability - override to ^8.5.18
  - GHSA-r28c-9q8g-f849: Path traversal in source map auto-loading (sourceMappingURL) leads to arbitrary .map file disclosure
- **valibot**: fix moderate record() issue vulnerability - override to ^1.4.2
  - GHSA-5qjj-4xww-7phc: record() issue paths can make flatten() throw for inherited Object property names

## [2.0.4] - 2026-07-24

### Security

- **axios**: fix 9 vulnerabilities (5 high, 4 moderate) - upgrade to 1.18.0
  - GHSA-gcfj-64vw-6mp9 (high): Axios Node HTTP adapter can use an inherited proxy after interceptor config cloning
  - GHSA-42h9-826w-cgv3 (high): Prototype pollution auth subfields can inject Basic auth
  - GHSA-pmv8-rq9r-6j72 (high): Prototype pollution gadgets can alter axios request construction
  - GHSA-jqh4-m9w3-8hp9 (high): Excessive recursion in formDataToJSON can cause denial of service
  - GHSA-mmx7-hfxf-jppx (high): Deep formToJSON Key Recursion Can Cause Denial of Service
  - GHSA-f4gw-2p7v-4548 (moderate): Fetch adapter ReadableStream uploads bypass maxBodyLength
  - GHSA-hcpx-6fm6-wx23 (moderate): Axios can be tricked into using prototype-polluted headers
  - GHSA-7q8q-rj6j-mhjq (moderate): Axios fetch adapter never calls request interceptor
  - GHSA-mwf2-3pr3-8698 (moderate): Axios may leak proxy credentials to a third-party site
- **react-router**: fix 3 vulnerabilities (1 high, 2 moderate) - upgrade to 7.18.0
  - GHSA-wrjc-x8rr-h8h6 (moderate): open redirect vulnerability in redirect handling
  - GHSA-h8fp-f39c-q6mh (moderate): XSS vulnerability in error boundaries
  - GHSA-337j-9hxr-rhxg (high): constructor injection vulnerability
- **brace-expansion**: fix high DoS vulnerability - override to 5.0.7
  - GHSA-3jxr-9vmj-r5cp: DoS via exponential-time expansion of consecutive non-expanding {} groups
- **js-yaml**: fix high CPU consumption vulnerability - override to 4.3.0
  - GHSA-52cp-r559-cp3m: YAML merge-key chains can force quadratic CPU consumption
- **shell-quote**: fix high DoS vulnerability - override to 1.8.5
  - GHSA-395f-4hp3-45gv: Quadratic-complexity Denial of Service in parse()
- **fast-uri**: fix 2 high host confusion vulnerabilities - override to 3.1.4
  - GHSA-v2hh-gcrm-f6hx: host confusion via literal backslash authority delimiter
  - GHSA-4c8g-83qw-93j6: host confusion via failed IDN canonicalization
- **hono**: fix 3 moderate vulnerabilities - override to 4.12.27
  - GHSA-xgm2-5f3f-mvvc: API Gateway header dropping via Host header manipulation
  - GHSA-hvrm-45r6-mjfj: JSX context isolation bypass
  - GHSA-w62v-xxxg-mg59: XSS vulnerability in cx() utility
- **@hono/node-server**: fix moderate path traversal vulnerability - override to 2.0.5
  - GHSA-frvp-7c67-39w9: path traversal in serve-static on Windows via encoded backslash
- **body-parser**: fix low DoS vulnerability - override to 2.3.0
  - GHSA-v422-hmwv-36x6: DoS when invalid limit value silently disables size enforcement

## [2.0.3] - 2026-06-19

### Security

- **nodemailer**: fix high vulnerability - arbitrary file read and SSRF via message-level raw option bypassing disableFileAccess/disableUrlAccess - GHSA-p6gq-j5cr-w38f (upgrade to 9.0.1)
- **undici**: fix high vulnerability - TLS certificate validation bypass via dropped requestTls in SOCKS5 ProxyAgent - CVE-2026-9697 / GHSA-vmh5-mc38-953g (override to 7.28.0)
- **hono**: fix high vulnerability - CORS middleware reflects any Origin with credentials when `origin` defaults to the wildcard - CVE-2026-54290 / GHSA-88fw-hqm2-52qc (override to 4.12.25)

- **undici**: fix moderate vulnerability - cross-user information disclosure via shared cache whitespace bypass - CVE-2026-9678 / GHSA-pr7r-676h-xcf6 (override to 7.28.0)
- **hono**: fix 4 moderate vulnerabilities in Prisma dev tools transitive dependency (override to 4.12.25)
  - CVE-2026-54286 / GHSA-wwfh-h76j-fc44 - path traversal in serve-static on Windows via encoded backslash
  - CVE-2026-54287 / GHSA-j6c9-x7qj-28xf - AWS Lambda adapter merges multiple Set-Cookie headers incorrectly
  - CVE-2026-54288 / GHSA-rv63-4mwf-qqc2 - Body Limit Middleware bypass on AWS Lambda
  - CVE-2026-54289 / GHSA-wgpf-jwqj-8h8p - Lambda@Edge adapter drops repeated request headers

## [2.0.2] - 2026-06-16

### Security

- **form-data**: fix CRLF injection vulnerability in form-data via unescaped multipart field names and filenames - CVE-2026-12143

## [2.0.1] - 2026-06-13

### Security

- **esbuild**: fix high RCE vulnerability via NPM_CONFIG_REGISTRY due to missing binary integrity verification in Deno module - GHSA-gv7w-rqvm-qjhr

## [2.0.0] - 2026-06-09

### Changed

- **BREAKING**: rename repository from scrsphere to scrumooth
  - change repository url from github.com/orbivort/scrsphere to github.com/orbivort/scrumooth
  - change package names from @scrsphere/_ to @scrumooth/_
  - change docker container names from scrsphere-_ to scrumooth-_
  - change database names from scrsphere to scrumooth
  - update all import statements from @scrsphere/shared to @scrumooth/shared
  - update all documentation files with new product name
  - update environment configuration templates
  - update docker compose configurations
  - update github actions workflows
  - update all scripts and utilities
  - update brand assets
- **pnpm**: upgrade to 11.5.0 and migrate configuration to pnpm-workspace.yaml
- **docker**: update development and production configurations
- **prisma**: remove old migrations and update initial migration
- **dependencies**: update various frontend and backend dependencies
- **dependencies**: remove unused dependencies

### Security

- **pnpm**: enable supply chain protection to prevent zero-day supply chain attacks
- **dependencies**: fix 2 high transitive vulnerabilities
  - CVE-2020-7788 (ini prototype pollution) - fixed by upgrading ini to 4.1.3
  - CVE-2025-64756 (glob command injection) - fixed by upgrading glob to 11.1.0

## [1.5.1] - 2026-06-05

### Security

- **react-router**: fix high DoS vulnerability - CVE-2026-42342
- **hono**: fix 4 moderate vulnerabilities - CVE-2026-47673, CVE-2026-47674, CVE-2026-47675, CVE-2026-47676

## [1.5.0] - 2026-05-29

### Added

- **frontend**: add base path support for flexible deployment configurations
- **frontend**: add GitHub Pages support for live demo deployment
- **docs**: add user guide and core feature documentation

### Changed

- **auth**: remove unused administrator role, streamline role-based access control

### Fixed

- **product backlog**: resolve React Query cache conflict between Sprint Planning and Product Backlog views

### Security

- **axios**: fix 4 vulnerabilities (2 high, 1 moderate, 1 low) - CVE-2026-44492, CVE-2026-44494, CVE-2026-44490, CVE-2026-44489

## [1.4.1] - 2026-05-23

### Security

- **qs**: fix moderate DoS vulnerability - CVE-2026-8723

## [1.4.0] - 2026-05-22

### Added

- **product backlog**: add configurable maximum backlog size control

### Changed

- **sprint configuration**: adjust sprint end date to previous Friday if it falls on a weekend

## [1.3.0] - 2026-05-15

### Added

- **sprint configuration**: add 1-week and 3-week sprint duration options

### Changed

- **frontend**: enhance mock data flow for running frontend without backend server

### Security

- **sanitize-html**: fix critical XSS vulnerability - CVE-2026-44990

## [1.2.0] - 2026-05-10

### Added

- **configuration**: add production environment templates
- **docs**: add comprehensive API and architecture documentation

### Changed

- **frontend**: improve end-to-end test reliability and mock state management

### Fixed

- **frontend**: resolve 3 CodeQL warnings for useless conditionals and unreachable code
- **frontend**: resolve 1232 ESLint warnings for type safety and code quality
- **backend**: resolve 351 ESLint warnings for type safety and code quality

## [1.1.0] - 2026-05-06

### Changed

- **auth**: improve rate limiting configuration for API abuse prevention
- **security**: add CSRF protection for all state-changing operations
- **logging**: fix log injection vulnerability in audit logs

### Security

- **api**: add rate limiting on all endpoints to prevent brute force attacks
- **csrf**: implement CSRF middleware for state-changing operations
- **logging**: resolve log injection vulnerability (CodeQL alert no. 5)

## [1.0.0] - 2026-05-04

### Added

#### Core Infrastructure

- **Monorepo Architecture**: Project structure with pnpm workspaces
  - Backend package with Express.js and TypeScript
  - Frontend package with React 19 and Vite
  - Shared package for common types and utilities
- **Backend Foundation**: Core backend infrastructure
  - Express.js server with TypeScript strict mode
  - Prisma ORM 7.x integration with PostgreSQL 18+
  - Database connection pooling and configuration
  - Middleware stack (CORS, Helmet, compression, rate limiting)
  - Request ID tracking with AsyncLocalStorage
  - Custom error handling with specialized error classes
  - Structured logging with Winston and log rotation
  - Service layer architecture pattern
- **Frontend Foundation**: Core frontend infrastructure
  - React 19 application with Vite build system
  - TypeScript strict mode configuration
  - React Router for client-side routing
  - TanStack Query (React Query) for server state management
  - Zustand for client state management
  - CSS modules with design tokens
  - Axios-based API client with interceptors
  - Error boundaries for graceful error handling
- **Development Tools**: Essential development tooling
  - ESLint configuration with TypeScript support
  - Prettier for code formatting
  - Stylelint for CSS linting
  - Git hooks with Husky and lint-staged
  - EditorConfig for consistent editor settings
  - TypeScript configurations for all packages
- **Docker Support**: Containerization for development and production
  - Multi-stage Dockerfiles for backend and frontend
  - Docker Compose configurations
  - Development and production container setups
- **CI/CD Pipeline**: Automated testing and deployment
  - GitHub Actions workflows for CI/CD
  - Automated testing on pull requests
  - Release automation workflow
  - Parallel test execution

#### Authentication and Authorization

- **Authentication System**: Complete authentication implementation
  - User registration with email validation
  - Login with secure JWT tokens
  - Password hashing with bcrypt (configurable work factors)
  - Refresh token mechanism with rotation
  - Secure HTTP-only cookie storage
  - Logout functionality with token revocation
  - Session management with activity tracking
- **Authorization**: Role-based access control (RBAC)
  - User roles: Product Owner, Scrum Master, Developer
  - Route protection middleware
  - Permission-based feature access
  - Role-based UI rendering
  - Team-specific permissions
- **Session Security**: Enhanced session management
  - Idle timeout (30 minutes configurable)
  - Absolute timeout (24 hours configurable)
  - Concurrent session management (max 5 sessions)
  - Session warning modal with timeout countdown
  - Session cleanup job for expired sessions
- **User Management**: Basic user features
  - User profile creation and editing
  - Avatar management with DiceBear integration
  - Email validation and verification
  - Password strength requirements
  - Password change functionality
  - Profile validation with detailed error messages

#### Team Management

- **Team Creation and Configuration**: Comprehensive team management
  - Team creation with name and description
  - Team settings and configuration
  - Team-specific workflows and processes
  - Team context management across application
- **Team Member Management**: Member administration
  - Team member role assignment (Product Owner, Scrum Master, Developer)
  - Team member invitations via email
  - Member removal with permission checks
  - Role updates and transfers
  - Team member listing and search
- **Team Navigation**: Enhanced team switching
  - Team switcher component in navigation
  - Team selection modal for multi-team users
  - Team context persistence across sessions
  - Quick team switching functionality

#### Product Management

- **Product Goals**: Strategic goal management
  - Product goal creation with title and description
  - Goal status tracking (New, Active, Completed, Abandoned)
  - Target date setting with calendar picker
  - Success metrics definition and tracking
  - Strategic alignment documentation
  - Goal progress visualization
  - Backlog item association with goals
  - Goal filtering and search
- **Product Backlog**: Comprehensive backlog management
  - Product backlog item (PBI) creation and management
  - MoSCoW prioritization (Must Have, Should Have, Could Have, Won't Have)
  - Business value assignment and tracking
  - Story point estimation with Fibonacci sequence
  - Acceptance criteria documentation with markdown support
  - Label management and filtering
  - Backlog item status tracking (New, Refined, Ready, In Progress, Done)
  - Product goal association
  - Backlog item ordering with drag-and-drop
  - Bulk editing capabilities
  - Advanced filtering and search
  - Backlog item templates
  - Import/export functionality

#### Sprint Management

- **Sprint Planning**: Complete sprint planning functionality
  - Sprint creation with configurable duration (2 or 4 weeks)
  - Sprint goal definition and tracking
  - Product backlog item selection for sprint
  - Story point capacity planning
  - Sprint backlog management
  - Sprint naming with auto-generation
  - Sprint date range selection
- **Sprint Configuration**: Automated sprint generation
  - Yearly sprint calendar generation
  - Configurable sprint start day (Monday default)
  - Sprint naming conventions (Sprint 1, Sprint 2, etc.)
  - Sprint template management
  - Sprint number auto-assignment
- **Sprint Board**: Interactive Kanban board
  - Drag-and-drop task management
  - Status columns (To Do, In Progress, Done)
  - Task filtering and search
  - Quick task creation and editing
  - Real-time board updates
  - Virtual scrolling for performance
  - Task assignment visualization
- **Sprint Execution**: Enhanced sprint execution features
  - Task management within sprint backlog items
  - Task assignment to team members
  - Task status tracking (To Do, In Progress, Done)
  - Estimated and remaining hours tracking
  - Sprint backlog change tracking with history
  - Sprint cancellation with reason documentation
  - Sprint completion workflow
- **Daily Scrum**: Daily standup tracking and management
  - Daily update submission (yesterday, today, impediments)
  - Update history viewing and editing
  - Impediment auto-creation from daily updates
  - Daily update reminders and notifications
  - Update analytics and trends
- **Impediment Tracking**: Comprehensive impediment management
  - Impediment creation with detailed description
  - Impediment assignment to team members
  - Status tracking (Open, In Progress, Resolved, Closed)
  - Resolution documentation
  - Sprint and team association
  - Impediment aging and reporting
  - Impediment metrics and trends

#### Sprint Reviews and Retrospectives

- **Sprint Reviews**: Complete sprint review functionality
  - Review meeting scheduling and management
  - Stakeholder feedback collection and categorization
  - Backlog adjustment tracking and implementation
  - Increment delivery documentation
  - Attendee management with roles
  - Review summary and notes
  - Action item tracking from feedback
- **Sprint Retrospectives**: Full retrospective support
  - Three-column retrospective format (Went Well, Didn't Go Well, Improvements)
  - Anonymous feedback option for team members
  - Dot voting system for prioritization
  - Action item tracking with due dates and owners
  - DoD evolution notes and improvements
  - Facilitator assignment and management
  - Retrospective status tracking (Draft, In Progress, Completed)
  - Retrospective history and trends
- **Increment Management**: Product increment tracking
  - Increment creation and management
  - PBI association with increments
  - Story point tracking and totals
  - Delivery method tracking (Sprint Review, Early Release)
  - Increment verification workflow
  - Increment status tracking (Draft, Verified, Delivered, Archived)
  - Increment history and documentation

#### Definition of Done/Ready

- **Definition of Done (DoD)**: Customizable completion checklists
  - Team-specific DoD definitions
  - Checklist item management with categories
  - Verification tracking per PBI
  - Category organization and ordering
  - Version history for DoD changes
  - DoD item activation/deactivation
- **Definition of Ready (DoR)**: Customizable readiness checklists
  - Team-specific DoR definitions
  - Checklist item management with categories
  - Verification tracking per PBI
  - Category organization and ordering
  - Version history for DoR changes
  - DoR item activation/deactivation

#### Workflow Engine

- **Workflow Management**: Customizable state transitions
  - Entity-specific workflows (Sprint, PBI, Task, Impediment)
  - State definition with display names and colors
  - Transition configuration between states
  - Role-based transition permissions
  - User-specific transition restrictions
  - Transition conditions and validation
  - Workflow activation and deactivation
- **Status Change History**: Complete audit trail
  - Status change tracking for all entities
  - Change reason documentation
  - Change notes and metadata
  - Historical status view
  - Status change analytics

#### Notifications and Communication

- **Notification System**: Real-time notifications
  - Team activity notifications
  - Task assignment notifications
  - Impediment assignment alerts
  - Daily update reminders
  - Team invitation notifications
  - Account management notifications
  - Notification badge with unread count
  - Notification panel with filtering
  - Mark as read/unread functionality
  - Notification polling (configurable interval)
  - Notification retention and cleanup
- **Direct Messaging**: Team communication
  - Direct messages between team members
  - Message history and threading
  - Message notifications

#### Reporting and Analytics

- **Reporting Dashboard**: Comprehensive metrics and visualizations
  - Sprint velocity charts with trends
  - Burndown and burnup charts
  - Team performance metrics
  - Product goal progress tracking
  - Sprint completion rate analytics
  - Impediment resolution metrics
  - Team capacity utilization
  - Story point distribution
- **Charts and Visualizations**: Interactive data presentation
  - Chart.js integration for visualizations
  - Responsive chart components
  - Export chart data functionality
  - Custom date range filtering
  - Team comparison views

#### Email Service

- **Email Infrastructure**: Production-ready email service
  - Provider abstraction layer (SMTP, SendGrid, SES, Test)
  - SMTP provider with connection pooling and authentication
  - Test provider for development and testing environments
  - Database logging for all email operations
  - Batch email sending capability
  - Health check endpoints for provider status
  - Input validation and error handling
  - Configurable default sender and reply-to addresses
- **Email Templates**: Professional email templates
  - Welcome email template with getting started guide
  - Password reset email template with secure links
  - Password change notification template
  - Template engine with HTML and text versions
  - Responsive email design with mobile support
  - Outlook and Microsoft Office compatibility
  - Brand-consistent styling and formatting
- **Email Types**: Support for multiple email types
  - Welcome emails for new user registration
  - Password reset and recovery emails
  - Password change notifications
  - Email verification messages
  - Team invitation emails
  - Account deletion notifications
  - General notification emails

#### Load Testing and Performance

- **K6 Load Testing Framework**: Comprehensive performance testing
  - Normal load testing scenario
  - Sprint planning peak load simulation
  - Stress breaking point testing
  - Workday endurance testing (8+ hours)
  - Multi-team concurrent usage scenarios
  - Daily scrum rush hour simulation
  - Authentication flood testing
  - Database stress testing
  - Memory leak detection scenarios
  - Sprint review peak load testing
  - Test data generation utilities
  - Results analysis and optimization tools
  - Comprehensive testing guide documentation
- **Performance Monitoring**: Real-time performance tracking
  - Event loop monitoring utility
  - Request latency tracking
  - Database query performance metrics
  - Memory usage monitoring
  - CPU utilization tracking

#### Monitoring and Observability

- **Monitoring Stack**: Production monitoring infrastructure
  - Prometheus metrics collection
  - Grafana visualization dashboards
  - Docker Compose monitoring setup
  - Pre-configured datasources
  - Custom dashboard templates
  - Metrics retention configuration
  - Alerting rule definitions
- **Application Metrics**: Comprehensive metrics collection
  - HTTP request metrics
  - Database connection pool metrics
  - Authentication success/failure rates
  - API endpoint response times
  - Error rate tracking
  - Session management metrics

#### Workflow Enhancements

- **Workflow Lock Service**: Cross-instance coordination
  - PostgreSQL advisory locks for workflow initialization
  - Race condition prevention across multiple instances
  - Session-level locks with automatic release
  - Timeout-based lock acquisition with retry logic
  - Lock key management for different entity types
  - Comprehensive logging for lock operations

#### Data Management and Privacy

- **Consent Management**: GDPR Article 7 compliance system
  - Consent recording and tracking
  - Consent history with full audit trail
  - Consent withdrawal functionality
  - Consent statistics and reporting
  - Cookie consent management
  - Privacy preference management
  - IP address and user agent tracking
  - Version-controlled consent records
- **Data Export**: Data export functionality
  - User data export in JSON and CSV formats
  - Complete audit trail export
  - Export request tracking
  - Secure download links
- **Account Deletion**: Secure account deletion with grace period
  - 14-day grace period with cancellation option
  - Team impact warnings and analysis
  - Force delete capability for team owners
  - Scheduled deletion job with automatic cleanup
  - Deletion confirmation with safety phrase
  - Deletion status tracking

#### Security Features

- **Authentication Security**: Production-grade authentication
  - Rate limiting on all API endpoints (configurable)
  - CSRF protection for state-changing operations
  - Input validation and sanitization on all inputs
  - SQL injection prevention with Prisma parameterized queries
  - XSS prevention with React's built-in escaping
  - Secure markdown rendering with sanitization
- **Session Security**: Enhanced session protection
  - Secure cookie configuration (HttpOnly, Secure, SameSite)
  - Session activity tracking
  - Concurrent session limits
  - Automatic session cleanup
- **Audit Logging**: Comprehensive action logging
  - User action tracking across all operations
  - Data modification history
  - Security event logging
  - Structured log format with rotation
  - Log retention policies (14 days default)
  - Audit log search and filtering
- **HTTP Security Headers**: Secure HTTP configuration
  - Content Security Policy (CSP) headers
  - HTTP Strict Transport Security (HSTS)
  - X-Frame-Options, X-Content-Type-Options
  - Referrer-Policy headers
  - Helmet middleware integration
- **Rate Limiting**: API abuse prevention
  - Configurable rate limits per endpoint
  - IP-based and user-based limiting
  - Graceful degradation with retry headers

#### Performance Optimizations

- **Database Performance**: Query optimization
  - Proper indexing on all frequently queried fields
  - Composite indexes for complex queries
  - Query optimization with Prisma select/include
  - Database connection pooling
  - Transaction support for data integrity
  - 50% improvement in query performance
- **Frontend Performance**: Bundle and rendering optimization
  - Code splitting by route
  - Tree shaking for unused code elimination
  - Lazy loading for routes and components
  - React.memo and useMemo for expensive renders
  - Virtual scrolling for large lists (TanStack Virtual)
  - 40% reduction in bundle size
- **Caching Strategy**: Efficient data caching
  - TanStack Query for server state caching
  - Configurable stale times and cache times
  - Query deduplication
  - Optimistic updates
  - Background refetching
- **Asset Optimization**: Resource loading optimization
  - Image lazy loading
  - Image compression
  - CSS optimization with design tokens
  - Efficient pagination for large datasets
  - Bundle analysis tools integration

#### Accessibility and UX

- **Accessibility Compliance**: WCAG 2.2 AA compliance
  - Keyboard navigation support
  - Screen reader compatibility
  - ARIA labels and roles
  - Focus management
  - Color contrast compliance
  - Accessible forms and validation
- **User Experience**: Enhanced UX features
  - Loading states with skeleton components
  - Error boundaries for graceful error handling
  - Toast notifications for user feedback
  - Confirmation dialogs for destructive actions
  - Unsaved changes warnings
  - Draft auto-save and restore
  - Help panels and tooltips
  - Responsive design for all screen sizes
  - Mobile-friendly interfaces

#### Documentation

- **API Documentation**: Complete API reference
  - REST API documentation
  - Request/response examples
  - Authentication guide
  - Error code reference
- **Architecture Documentation**: System design guides
  - Architecture overview
  - Database schema documentation
  - Component structure guide
  - State management patterns
- **User Documentation**: End-user guides
  - Getting started guide
  - Feature walkthroughs
  - Best practices
  - FAQ section
- **Developer Documentation**: Development guides
  - Development setup guide
  - Contributing guidelines
  - Code style guide
  - Testing guide
  - Deployment guide

### Security

- **Critical**: Implemented rate limiting on all API endpoints to prevent brute force attacks
- **Critical**: Added CSRF protection for all state-changing operations
- **Critical**: Implemented secure session management with idle and absolute timeouts
- **Critical**: Added comprehensive input validation and sanitization on all user inputs
- **Critical**: Implemented audit logging for all sensitive operations
- **Critical**: SQL injection prevention through Prisma parameterized queries
- **Critical**: XSS prevention with React's built-in escaping and markdown sanitization
- **High**: Enhanced password hashing with bcrypt and configurable work factors
- **High**: Implemented secure cookie configuration with HttpOnly, Secure, and SameSite flags
- **High**: Added Content Security Policy headers
- **High**: Implemented secure HTTP headers with Helmet middleware
- **High**: JWT token authentication with secure refresh mechanism
- **High**: Email service security with provider authentication and encryption
- **High**: Secure email template rendering with input sanitization
- **Medium**: Added request ID tracking for security audit trails
- **Medium**: Implemented secure data export with user consent tracking
- **Medium**: Added account deletion with grace period and team impact warnings
- **Medium**: Implemented CORS configuration with explicit origin whitelisting
- **Medium**: Email logging with comprehensive audit trail
- **Medium**: Workflow lock service for preventing race conditions

### Performance

- **Major**: Optimized database queries with proper indexing (50% improvement in query performance)
- **Major**: Implemented query result caching with TanStack Query
- **Major**: Optimized frontend bundle size with code splitting and tree shaking (40% reduction)
- **Major**: Implemented lazy loading for routes and components
- **Major**: Added database connection pooling with Prisma
- **Major**: Implemented virtual scrolling for large lists and boards
- **Major**: Comprehensive K6 load testing framework with 10+ test scenarios
- **Major**: Event loop monitoring for real-time performance tracking
- **Major**: Memory leak detection and prevention mechanisms
- **Medium**: Optimized image loading with lazy loading and compression
- **Medium**: Implemented efficient pagination for large datasets
- **Medium**: Optimized React rendering with React.memo and useMemo
- **Medium**: Added bundle analysis and optimization tools
- **Medium**: Prometheus and Grafana monitoring stack for production
- **Medium**: Real-time application metrics collection
- **Medium**: Database performance monitoring and optimization
- **Minor**: Optimized CSS with design tokens and CSS modules
- **Minor**: Reduced unnecessary API calls with proper caching strategies
- **Minor**: Implemented query deduplication and background refetching

---

## Support

For questions, issues, or security concerns:

- **Documentation**: [docs/](docs/)
- **Issues**: [GitHub Issues](https://github.com/orbivort/scrumooth/issues)
- **Security**: See [SECURITY.md](SECURITY.md) for security policy

---

**Copyright 2026 Orbivort**

Licensed under the Apache License, Version 2.0. See [LICENSE](LICENSE) for details.
