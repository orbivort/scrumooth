// Shared paths and state shape for the Keycloak Playwright E2E stack.
// The stack runs in its own process (started by global-setup.ts) and hands its
// runtime URLs and generated test credential to the specs through a JSON file.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const WEB_DIR = path.resolve(HERE, '../..');

export const KEYCLOAK_E2E_TEMP_DIR = path.join(WEB_DIR, 'temp', 'keycloak-e2e');
export const KEYCLOAK_E2E_STATE_FILE = path.join(KEYCLOAK_E2E_TEMP_DIR, 'state.json');
export const KEYCLOAK_E2E_LOG_FILE = path.join(KEYCLOAK_E2E_TEMP_DIR, 'stack.log');

export interface KeycloakE2EState {
  ready: true;
  pid: number;
  webUrl: string;
  keycloakUrl: string;
  realm: string;
  providerId: string;
  providerDisplayName: string;
  userPassword: string;
}

export function readKeycloakE2EState(): KeycloakE2EState {
  const raw = fs.readFileSync(KEYCLOAK_E2E_STATE_FILE, 'utf8');
  const parsed = JSON.parse(raw) as Partial<KeycloakE2EState>;
  if (
    parsed.ready !== true ||
    typeof parsed.webUrl !== 'string' ||
    typeof parsed.keycloakUrl !== 'string' ||
    typeof parsed.realm !== 'string' ||
    typeof parsed.providerId !== 'string' ||
    typeof parsed.providerDisplayName !== 'string' ||
    typeof parsed.userPassword !== 'string'
  ) {
    throw new Error('Keycloak E2E state file is missing required fields');
  }
  return parsed as KeycloakE2EState;
}
