import type { ApiScope } from './constants.js';

export interface IntegrationPrincipal {
  credentialId: string;
  teamId: string;
  name: string;
  keyId: string;
  scopes: ApiScope[];
}

export type IntegrationRequestContext = {
  principal?: IntegrationPrincipal;
  rawBody?: string;
};
