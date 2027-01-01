import { AppError } from '../../utils/errors.js';
import { t as requestT } from '../../i18n/requestT.js';

export type SsoErrorCode =
  | 'SSO_PROVIDER_UNKNOWN'
  | 'SSO_STATE_MISSING'
  | 'SSO_STATE_INVALID'
  | 'SSO_STATE_EXPIRED'
  | 'SSO_IDP_ERROR'
  | 'SSO_EXCHANGE_FAILED'
  | 'SSO_TOKEN_INVALID'
  | 'SSO_MISSING_EMAIL'
  | 'SSO_EMAIL_UNVERIFIED'
  | 'SSO_DOMAIN_NOT_ALLOWED'
  | 'SSO_ACCOUNT_CONFLICT'
  | 'SSO_ACCOUNT_NOT_PROVISIONED'
  | 'SSO_PROVISIONING_FAILED'
  | 'SSO_IDP_UNAVAILABLE'
  | 'SSO_LOGOUT_TOKEN_INVALID'
  | 'SSO_PASSWORD_NOT_SET';

const MESSAGE_KEYS: Record<SsoErrorCode, string> = {
  SSO_PROVIDER_UNKNOWN: 'providerUnknown',
  SSO_STATE_MISSING: 'stateMissing',
  SSO_STATE_INVALID: 'stateInvalid',
  SSO_STATE_EXPIRED: 'stateExpired',
  SSO_IDP_ERROR: 'idpError',
  SSO_EXCHANGE_FAILED: 'exchangeFailed',
  SSO_TOKEN_INVALID: 'tokenInvalid',
  SSO_MISSING_EMAIL: 'missingEmail',
  SSO_EMAIL_UNVERIFIED: 'emailUnverified',
  SSO_DOMAIN_NOT_ALLOWED: 'domainNotAllowed',
  SSO_ACCOUNT_CONFLICT: 'accountConflict',
  SSO_ACCOUNT_NOT_PROVISIONED: 'accountNotProvisioned',
  SSO_PROVISIONING_FAILED: 'provisioningFailed',
  SSO_IDP_UNAVAILABLE: 'idpUnavailable',
  SSO_LOGOUT_TOKEN_INVALID: 'logoutTokenInvalid',
  SSO_PASSWORD_NOT_SET: 'passwordNotSet',
};

export class SsoError extends AppError {
  constructor(code: SsoErrorCode, statusCode: number) {
    super(requestT(`errors:sso.${MESSAGE_KEYS[code]}`), statusCode, code);
  }
}

export const createSsoError = (code: SsoErrorCode, statusCode: number): SsoError =>
  new SsoError(code, statusCode);
