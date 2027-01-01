import { describe, it, expect, vi, beforeEach, afterEach, beforeAll } from 'vitest';

import { screen, renderWithProviders, initTestI18n, waitFor } from '@/test-utils';

import { LoginPage } from './LoginPage';

vi.mock('./LoginPage.module.css', () => ({
  default: new Proxy({}, { get: (_target, prop) => prop }),
}));

vi.mock('@/services', () => ({
  apiService: {
    getAuthProviders: vi.fn(),
    getRegistrationPolicy: vi.fn().mockResolvedValue({
      success: true,
      data: { restricted: false, allowedDomains: [] },
    }),
    login: vi.fn(),
    register: vi.fn(),
    getMyTeams: vi.fn(),
    selectTeam: vi.fn(),
  },
}));

vi.mock('@/store', () => ({
  useAuthStore: vi.fn(),
  useSessionStore: vi.fn(),
  useTeamStore: vi.fn(),
}));

vi.mock('@/hooks', () => ({
  useApiError: () => ({ handleError: (_error: unknown, fallback: string) => fallback }),
}));

import { apiService } from '@/services';
import { useAuthStore, useSessionStore, useTeamStore } from '@/store';

describe('LoginPage SSO', () => {
  beforeAll(async () => {
    await initTestI18n();
  });

  beforeEach(() => {
    vi.clearAllMocks();
    window.history.replaceState({}, '', '/login');

    vi.mocked(useAuthStore).mockReturnValue({
      setUser: vi.fn(),
      isAuthenticated: false,
    } as never);
    vi.mocked(useSessionStore).mockReturnValue({
      initializeSession: vi.fn(),
    } as never);
    vi.mocked(useTeamStore).mockReturnValue({
      setCurrentTeam: vi.fn(),
      setUserRoleInCurrentTeam: vi.fn(),
      setUserTeamsWithRoles: vi.fn(),
    } as never);
    vi.mocked(apiService.getAuthProviders).mockResolvedValue({
      success: true,
      data: { providers: [] },
    });
  });

  afterEach(() => {
    vi.clearAllMocks();
  });

  it('renders a login link for each configured SSO provider', async () => {
    vi.mocked(apiService.getAuthProviders).mockResolvedValue({
      success: true,
      data: {
        providers: [
          {
            id: 'keycloak',
            displayName: 'Keycloak',
            loginUrl: '/api/v1/auth/sso/keycloak/start',
          },
        ],
      },
    });

    renderWithProviders(<LoginPage />);

    const link = await screen.findByTestId('sso-login-keycloak');
    expect(link).toHaveAttribute('href', '/api/v1/auth/sso/keycloak/start');
    expect(link).toHaveTextContent('Continue with Keycloak');
  });

  it('does not render an SSO section when no providers are configured', async () => {
    renderWithProviders(<LoginPage />);

    await waitFor(() => {
      expect(apiService.getAuthProviders).toHaveBeenCalled();
    });
    expect(screen.queryByTestId(/^sso-login-/)).not.toBeInTheDocument();
  });

  it('shows a localized error from a failed SSO callback and strips the query parameter', async () => {
    window.history.replaceState({}, '', '/login?sso_error=SSO_STATE_INVALID');

    renderWithProviders(<LoginPage />);

    expect(
      await screen.findByText('Your sign-in session is invalid. Please try again.'),
    ).toBeInTheDocument();
    expect(window.location.search).toBe('');
  });
});
