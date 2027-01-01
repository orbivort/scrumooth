import { describe, it, expect, vi, beforeEach, beforeAll } from 'vitest';
import userEvent from '@testing-library/user-event';
import { useLocation } from 'react-router';

import {
  screen,
  renderWithProviders,
  initTestI18n,
  waitFor,
  fireEvent,
  act,
  createMockUser,
} from '@/test-utils';

import { LoginPage } from './LoginPage';

vi.mock('./LoginPage.module.css', () => ({
  default: new Proxy({}, { get: (_target, prop) => prop }),
}));

const { handleErrorMock } = vi.hoisted(() => ({
  handleErrorMock: vi.fn((_error: unknown, fallback?: string) => fallback ?? 'error'),
}));

vi.mock('./components/PersonaQuickSignIn', async () => {
  const { createElement } = await import('react');

  type StubProps = {
    onSignIn: (
      card: {
        key: string;
        teamId: string;
        email: string;
        firstName: string;
        lastName: string;
        role: 'PRODUCT_OWNER';
        teamName: string;
      },
      password: string,
    ) => void;
    pendingKey: string | null;
    disabled?: boolean;
  };

  return {
    PersonaQuickSignIn: ({ onSignIn, pendingKey, disabled }: StubProps) =>
      createElement(
        'button',
        {
          type: 'button',
          'data-testid': 'persona-card',
          'data-pending': pendingKey ?? '',
          'data-disabled': disabled ? 'true' : 'false',
          onClick: () =>
            onSignIn(
              {
                key: 'persona-1',
                teamId: 'team-1',
                email: 'po@example.test',
                firstName: 'Pat',
                lastName: 'Owner',
                role: 'PRODUCT_OWNER',
                teamName: 'Alpha',
              },
              'demo-password',
            ),
        },
        'Sign in as persona',
      ),
  };
});

vi.mock('@/services', () => ({
  apiService: {
    getAuthProviders: vi.fn(),
    getRegistrationPolicy: vi.fn(),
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
  useApiError: () => ({ handleError: handleErrorMock }),
}));

vi.mock('@/utils/logger', () => ({
  logger: {
    warn: vi.fn(),
    debug: vi.fn(),
    error: vi.fn(),
    info: vi.fn(),
  },
  setStoreProvider: vi.fn(),
}));

vi.mock('@/i18n/useI18nStore', () => ({
  syncLocaleFromUser: vi.fn(),
  useI18nStore: { getState: () => ({ locale: 'en' }) },
}));

import { apiService } from '@/services';
import { useAuthStore, useSessionStore, useTeamStore } from '@/store';
import { logger } from '@/utils/logger';
import { syncLocaleFromUser } from '@/i18n/useI18nStore';

const LocationDisplay = () => {
  const location = useLocation();
  return <div data-testid="location">{location.pathname}</div>;
};

const renderPage = (initialRoute = '/login') =>
  renderWithProviders(
    <>
      <LoginPage />
      <LocationDisplay />
    </>,
    { initialRoute },
  );

const sessionInfo = {
  expiresAt: '2027-01-01T12:00:00.000Z',
  idleTimeoutMs: 1_800_000,
  absoluteTimeoutMs: 28_800_000,
  warningThresholdMs: 300_000,
};

const authResponse = (userOverrides: Record<string, unknown> = {}) => ({
  success: true,
  data: {
    user: { ...createMockUser(userOverrides), ...userOverrides },
    sessionInfo,
  },
});

const makeMocks = () => ({
  auth: { setUser: vi.fn(), isAuthenticated: false },
  session: { initializeSession: vi.fn() },
  team: {
    setCurrentTeam: vi.fn(),
    setUserRoleInCurrentTeam: vi.fn(),
    setUserTeamsWithRoles: vi.fn(),
  },
});

let mocks: ReturnType<typeof makeMocks>;

const deferred = <T,>() => {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((res) => {
    resolve = res;
  });
  return { promise, resolve };
};

const fillLogin = async (
  user: ReturnType<typeof userEvent.setup>,
  email = 'user@example.com',
  password = 'Secret123!',
) => {
  await user.type(screen.getByLabelText(/^Email/), email);
  await user.type(screen.getByLabelText(/^Password/), password);
  await user.click(screen.getByRole('button', { name: 'Sign In' }));
};

const openRegisterMode = async (user: ReturnType<typeof userEvent.setup>) => {
  await user.click(screen.getByTestId('mode-toggle'));
  expect(await screen.findByText('Create Your Account')).toBeInTheDocument();
};

const fillRegistration = async (
  user: ReturnType<typeof userEvent.setup>,
  {
    firstName = 'Jane',
    lastName = 'Doe',
    email = 'new@example.com',
    password = 'StrongPass123!',
  } = {},
) => {
  await user.type(screen.getByLabelText(/^First Name/), firstName);
  await user.type(screen.getByLabelText(/^Last Name/), lastName);
  await user.type(screen.getByLabelText(/^Email/), email);
  await user.type(screen.getByLabelText(/^Password/), password);
  await user.click(screen.getByRole('checkbox'));
};

describe('LoginPage', () => {
  beforeAll(async () => {
    await initTestI18n();
  });

  beforeEach(() => {
    vi.resetAllMocks();
    window.history.replaceState({}, '', '/login');

    handleErrorMock.mockImplementation((_error: unknown, fallback?: string) => fallback ?? 'error');

    mocks = makeMocks();
    vi.mocked(useAuthStore).mockReturnValue(mocks.auth as never);
    vi.mocked(useSessionStore).mockReturnValue(mocks.session as never);
    vi.mocked(useTeamStore).mockReturnValue(mocks.team as never);

    vi.mocked(apiService.getAuthProviders).mockResolvedValue({
      success: true,
      data: { providers: [] },
    } as never);
    vi.mocked(apiService.getRegistrationPolicy).mockResolvedValue({
      success: true,
      data: { restricted: false, allowedDomains: [] },
    } as never);
    vi.mocked(apiService.login).mockResolvedValue({
      success: false,
      error: { code: 'INVALID_CREDENTIALS', message: 'Invalid email or password' },
    } as never);
    vi.mocked(apiService.register).mockResolvedValue({
      success: false,
      error: { code: 'REGISTRATION_FAILED', message: 'Registration failed' },
    } as never);
    vi.mocked(apiService.getMyTeams).mockResolvedValue({
      success: true,
      data: [],
    } as never);
    vi.mocked(apiService.selectTeam).mockResolvedValue({ success: true } as never);
  });

  describe('authentication redirect', () => {
    it('redirects an already authenticated visitor on /login to the dashboard', async () => {
      mocks.auth.isAuthenticated = true;
      renderPage('/login');

      await waitFor(() => {
        expect(screen.getByTestId('location')).toHaveTextContent('/dashboard');
      });
    });

    it('redirects an already authenticated visitor on /register to the dashboard', async () => {
      mocks.auth.isAuthenticated = true;
      window.history.replaceState({}, '', '/register');
      renderPage('/register');

      await waitFor(() => {
        expect(screen.getByTestId('location')).toHaveTextContent('/dashboard');
      });
    });

    it('does not redirect an authenticated visitor on another route', async () => {
      mocks.auth.isAuthenticated = true;
      window.history.replaceState({}, '', '/somewhere');
      renderPage('/somewhere');

      await waitFor(() => {
        expect(apiService.getAuthProviders).toHaveBeenCalled();
      });
      expect(screen.getByTestId('location')).toHaveTextContent('/somewhere');
    });
  });

  describe('SSO', () => {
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
      } as never);

      renderPage();

      const link = await screen.findByTestId('sso-login-keycloak');
      expect(link).toHaveAttribute('href', '/api/v1/auth/sso/keycloak/start');
      expect(link).toHaveTextContent('Continue with Keycloak');
    });

    it('does not render an SSO section when no providers are configured', async () => {
      renderPage();

      await waitFor(() => {
        expect(apiService.getAuthProviders).toHaveBeenCalled();
      });
      expect(screen.queryByTestId(/^sso-login-/)).not.toBeInTheDocument();
    });

    it('does not render providers when the providers response is unsuccessful', async () => {
      vi.mocked(apiService.getAuthProviders).mockResolvedValue({
        success: false,
      } as never);

      renderPage();

      await waitFor(() => {
        expect(apiService.getAuthProviders).toHaveBeenCalled();
      });
      expect(screen.queryByTestId(/^sso-login-/)).not.toBeInTheDocument();
    });

    it('logs a warning when provider discovery fails', async () => {
      vi.mocked(apiService.getAuthProviders).mockRejectedValue(new Error('offline'));

      renderPage();

      await waitFor(() => {
        expect(logger.warn).toHaveBeenCalledWith('Failed to fetch auth providers', undefined, {
          error: expect.any(Error),
        });
      });
      expect(screen.queryByTestId(/^sso-login-/)).not.toBeInTheDocument();
    });

    it('shows a localized error from a failed SSO callback and strips the query parameter', async () => {
      window.history.replaceState({}, '', '/login?sso_error=SSO_STATE_INVALID');

      renderPage();

      expect(
        await screen.findByText('Your sign-in session is invalid. Please try again.'),
      ).toBeInTheDocument();
      expect(window.location.search).toBe('');
    });

    it('falls back to a generic message for an unknown SSO error code', async () => {
      window.history.replaceState({}, '', '/login?sso_error=SSO_NEW_CODE');

      renderPage();

      expect(
        await screen.findByText('Single sign-on could not be completed. Please try again.'),
      ).toBeInTheDocument();
      expect(window.location.search).toBe('');
    });

    it('preserves unrelated query parameters and the hash when cleaning an SSO error', async () => {
      window.history.replaceState(
        {},
        '',
        '/login?sso_error=SSO_STATE_EXPIRED&next=dashboard#section',
      );

      renderPage();

      expect(
        await screen.findByText('Your sign-in session has expired. Please try again.'),
      ).toBeInTheDocument();
      expect(window.location.search).toBe('?next=dashboard');
      expect(window.location.hash).toBe('#section');
    });
  });

  describe('sign in', () => {
    it('signs in and selects the first team before navigating to the dashboard', async () => {
      const user = createMockUser({ id: 'user-1', email: 'user@example.com' });
      const teams = [
        { id: 'team-1', name: 'Alpha', userRole: 'PRODUCT_OWNER' },
        { id: 'team-2', name: 'Beta', userRole: 'DEVELOPERS' },
      ];
      vi.mocked(apiService.login).mockResolvedValue(authResponse(user) as never);
      vi.mocked(apiService.getMyTeams).mockResolvedValue({
        success: true,
        data: teams,
      } as never);

      renderPage();
      const userEventInstance = userEvent.setup();
      await fillLogin(userEventInstance);

      await waitFor(() => {
        expect(screen.getByTestId('location')).toHaveTextContent('/dashboard');
      });

      expect(apiService.login).toHaveBeenCalledWith({
        email: 'user@example.com',
        password: 'Secret123!',
      });
      expect(mocks.auth.setUser).toHaveBeenCalledWith(user);
      expect(syncLocaleFromUser).not.toHaveBeenCalled();
      expect(mocks.session.initializeSession).toHaveBeenCalledWith({
        expiresAt: new Date(sessionInfo.expiresAt),
        idleTimeoutMs: sessionInfo.idleTimeoutMs,
        absoluteTimeoutMs: sessionInfo.absoluteTimeoutMs,
        warningThresholdMs: sessionInfo.warningThresholdMs,
      });
      expect(mocks.team.setUserTeamsWithRoles).toHaveBeenCalledWith(teams);
      expect(mocks.team.setCurrentTeam).toHaveBeenCalledWith({
        id: 'team-1',
        name: 'Alpha',
      });
      expect(mocks.team.setUserRoleInCurrentTeam).toHaveBeenCalledWith('PRODUCT_OWNER');
    });

    it('syncs the user locale and navigates to team setup when there are no teams', async () => {
      const response = authResponse({ locale: 'de' });
      vi.mocked(apiService.login).mockResolvedValue(response as never);

      renderPage();
      await fillLogin(userEvent.setup());

      await waitFor(() => {
        expect(screen.getByTestId('location')).toHaveTextContent('/team');
      });

      expect(syncLocaleFromUser).toHaveBeenCalledWith('de');
      expect(mocks.team.setCurrentTeam).not.toHaveBeenCalled();
    });

    it('still navigates to the dashboard when the first team has no id', async () => {
      vi.mocked(apiService.login).mockResolvedValue(authResponse() as never);
      vi.mocked(apiService.getMyTeams).mockResolvedValue({
        success: true,
        data: [{ name: 'Anonymous', userRole: 'DEVELOPERS' }],
      } as never);

      renderPage();
      await fillLogin(userEvent.setup());

      await waitFor(() => {
        expect(screen.getByTestId('location')).toHaveTextContent('/dashboard');
      });
      expect(mocks.team.setCurrentTeam).not.toHaveBeenCalled();
      expect(mocks.team.setUserRoleInCurrentTeam).not.toHaveBeenCalled();
    });

    it('logs a warning and navigates to team setup when loading teams fails', async () => {
      vi.mocked(apiService.login).mockResolvedValue(authResponse() as never);
      vi.mocked(apiService.getMyTeams).mockRejectedValue(new Error('teams offline'));

      renderPage();
      await fillLogin(userEvent.setup());

      await waitFor(() => {
        expect(screen.getByTestId('location')).toHaveTextContent('/team');
      });
      expect(logger.warn).toHaveBeenCalledWith('Failed to fetch teams', undefined, {
        error: expect.any(Error),
      });
    });

    it('shows an inline error and stays on the page when sign-in is rejected', async () => {
      vi.mocked(apiService.login).mockResolvedValue({
        success: false,
        error: { code: 'INVALID_CREDENTIALS', message: 'Invalid email or password' },
      } as never);

      renderPage();
      await fillLogin(userEvent.setup());

      expect(
        await screen.findByText(
          'Invalid email or password. Please check your credentials and try again.',
        ),
      ).toBeInTheDocument();
      expect(mocks.auth.setUser).not.toHaveBeenCalled();
      expect(screen.getByTestId('location')).toHaveTextContent('/login');
      expect(screen.getByRole('button', { name: 'Sign In' })).toBeEnabled();
    });

    it('shows the default login failure message when the response has no error or data', async () => {
      vi.mocked(apiService.login).mockResolvedValue({ success: true } as never);

      renderPage();
      await fillLogin(userEvent.setup());

      expect(
        await screen.findByText('Login failed. Please check your credentials.'),
      ).toBeInTheDocument();
    });

    it('shows the signing-in state while the login request is pending', async () => {
      const pending = deferred<unknown>();
      vi.mocked(apiService.login).mockReturnValue(pending.promise as never);

      renderPage();
      const user = userEvent.setup();
      await user.type(screen.getByLabelText(/^Email/), 'user@example.com');
      await user.type(screen.getByLabelText(/^Password/), 'Secret123!');
      await user.click(screen.getByRole('button', { name: 'Sign In' }));

      const submit = screen.getByRole('button', { name: /Signing in/ });
      expect(submit).toBeDisabled();
      expect(screen.getByTestId('persona-card')).toHaveAttribute('data-disabled', 'true');

      await act(async () => {
        pending.resolve({
          success: false,
          error: { code: 'INVALID_CREDENTIALS', message: 'Invalid email or password' },
        });
      });

      await waitFor(() => {
        expect(screen.getByRole('button', { name: 'Sign In' })).toBeEnabled();
      });
      expect(screen.getByTestId('persona-card')).toHaveAttribute('data-disabled', 'false');
    });

    it('displays validation details from a rejected login', async () => {
      vi.mocked(apiService.login).mockRejectedValue({
        response: {
          status: 400,
          data: {
            error: {
              message: 'Validation failed',
              details: [{ field: 'email', message: 'Invalid email' }],
            },
          },
        },
      });

      renderPage();
      await fillLogin(userEvent.setup());

      expect(await screen.findByText('Email: Invalid email')).toBeInTheDocument();
    });

    it('uses the Error message from a rejected login when no API response exists', async () => {
      vi.mocked(apiService.login).mockRejectedValue(new Error('Network connection refused'));

      renderPage();
      await fillLogin(userEvent.setup());

      expect(
        await screen.findByText(
          'Network connection issue. Please check your internet connection and try again.',
        ),
      ).toBeInTheDocument();
    });

    it('falls back to handleError when a rejected login carries no message', async () => {
      const rejection = {};
      vi.mocked(apiService.login).mockRejectedValue(rejection);

      renderPage();
      await fillLogin(userEvent.setup());

      expect(await screen.findByText('Login failed')).toBeInTheDocument();
      expect(handleErrorMock).toHaveBeenCalledWith(rejection, 'Login failed');
    });

    it('toggles password visibility', async () => {
      renderPage();
      const user = userEvent.setup();
      const password = screen.getByLabelText(/^Password/);

      expect(password).toHaveAttribute('type', 'password');
      await user.click(screen.getByRole('button', { name: 'Show password' }));
      expect(password).toHaveAttribute('type', 'text');
      await user.click(screen.getByRole('button', { name: 'Hide password' }));
      expect(password).toHaveAttribute('type', 'password');
    });

    it('dismisses an error message', async () => {
      renderPage();
      const user = userEvent.setup();
      await fillLogin(user);

      const message = await screen.findByText(
        'Invalid email or password. Please check your credentials and try again.',
      );
      await user.click(screen.getByRole('button', { name: 'Dismiss error message' }));
      expect(message).not.toBeInTheDocument();
    });
  });

  describe('registration', () => {
    it('switches between sign-in and registration modes', async () => {
      renderPage();
      const user = userEvent.setup();

      expect(screen.getByText('Welcome Back')).toBeInTheDocument();
      expect(screen.queryByLabelText(/^First Name/)).not.toBeInTheDocument();

      await openRegisterMode(user);

      expect(screen.getByLabelText(/^First Name/)).toBeInTheDocument();
      expect(screen.getByLabelText(/^Last Name/)).toBeInTheDocument();
      expect(screen.getByRole('checkbox')).toBeInTheDocument();
      expect(screen.queryByText('Forgot Password?')).not.toBeInTheDocument();
      expect(screen.queryByTestId('persona-card')).not.toBeInTheDocument();

      await user.click(screen.getByTestId('mode-toggle'));

      expect(screen.getByText('Welcome Back')).toBeInTheDocument();
      expect(screen.queryByLabelText(/^First Name/)).not.toBeInTheDocument();
    });

    it('shows password strength feedback as the password changes', async () => {
      renderPage();
      const user = userEvent.setup();
      await openRegisterMode(user);
      const password = screen.getByLabelText(/^Password/);

      fireEvent.change(password, { target: { value: 'a' } });
      expect(await screen.findByText('Weak')).toBeInTheDocument();

      fireEvent.change(password, { target: { value: 'abcdefg1' } });
      expect(await screen.findByText('Fair')).toBeInTheDocument();

      fireEvent.change(password, { target: { value: 'Abcdefg1' } });
      expect(await screen.findByText('Good')).toBeInTheDocument();

      fireEvent.change(password, { target: { value: 'Abcdefghij1!' } });
      expect(await screen.findByText('Strong')).toBeInTheDocument();
    });

    it('registers a new user and navigates to team setup', async () => {
      const registration = deferred<unknown>();
      vi.mocked(apiService.register).mockReturnValue(registration.promise as never);

      renderPage();
      const user = userEvent.setup();
      await openRegisterMode(user);
      await fillRegistration(user);

      const submit = screen.getByRole('button', { name: 'Create Account' });
      expect(submit).toBeEnabled();
      await user.click(submit);

      expect(screen.getByRole('button', { name: /Creating account/ })).toBeDisabled();

      await act(async () => {
        registration.resolve(authResponse());
      });

      await waitFor(() => {
        expect(screen.getByTestId('location')).toHaveTextContent('/team');
      });

      expect(apiService.register).toHaveBeenCalledWith({
        email: 'new@example.com',
        password: 'StrongPass123!',
        firstName: 'Jane',
        lastName: 'Doe',
        termsAccepted: true,
        locale: 'en',
      });
      expect(mocks.auth.setUser).toHaveBeenCalled();
      expect(mocks.session.initializeSession).toHaveBeenCalled();
      expect(mocks.team.setCurrentTeam).toHaveBeenCalledWith(null);
    });

    it('disables registration submit until the terms checkbox is checked', async () => {
      renderPage();
      const user = userEvent.setup();
      await openRegisterMode(user);

      expect(screen.getByRole('button', { name: 'Create Account' })).toBeDisabled();
      await user.click(screen.getByRole('checkbox'));
      expect(screen.getByRole('button', { name: 'Create Account' })).toBeEnabled();
    });

    it('shows the domain restriction hint and maps a domain rejection to an email field error', async () => {
      vi.mocked(apiService.getRegistrationPolicy).mockResolvedValue({
        success: true,
        data: { restricted: true, allowedDomains: ['acme.test', 'corp.test'] },
      } as never);
      vi.mocked(apiService.register).mockResolvedValue({
        success: false,
        error: {
          code: 'EMAIL_DOMAIN_NOT_ALLOWED',
          message: 'Registration is restricted to allowed email domains',
        },
      } as never);

      renderPage();
      const user = userEvent.setup();
      await openRegisterMode(user);

      expect(
        await screen.findByText('Registration is limited to email address (acme.test, corp.test).'),
      ).toBeInTheDocument();
      const emailInput = screen.getByLabelText(/^Email/);
      expect(emailInput).toHaveAttribute('aria-describedby', 'email-field-hint');

      await fillRegistration(user);
      await user.click(screen.getByRole('button', { name: 'Create Account' }));

      const fieldError = await screen.findByText(
        'Please use an email ending in acme.test, corp.test.',
      );
      expect(fieldError).toHaveAttribute('role', 'alert');
      expect(emailInput).toHaveAttribute('aria-invalid', 'true');
      expect(emailInput).toHaveAttribute('aria-describedby', 'email-field-error');
      expect(
        screen.queryByText('Registration is limited to email address (acme.test, corp.test).'),
      ).not.toBeInTheDocument();

      fireEvent.change(emailInput, { target: { value: 'new@acme.test' } });

      await waitFor(() => {
        expect(
          screen.queryByText('Please use an email ending in acme.test, corp.test.'),
        ).not.toBeInTheDocument();
      });
      expect(emailInput).not.toHaveAttribute('aria-invalid');
      expect(emailInput).toHaveAttribute('aria-describedby', 'email-field-hint');
    });

    it('shows a friendly message when registration rejects for another reason', async () => {
      vi.mocked(apiService.register).mockResolvedValue({
        success: false,
        error: { code: 'CONFLICT', message: 'Email already registered' },
      } as never);

      renderPage();
      const user = userEvent.setup();
      await openRegisterMode(user);
      await fillRegistration(user);
      await user.click(screen.getByRole('button', { name: 'Create Account' }));

      expect(
        await screen.findByText(
          'This email address is already registered. Please use a different email or sign in if you already have an account.',
        ),
      ).toBeInTheDocument();
    });

    it('shows the default registration failure when a successful response lacks data', async () => {
      vi.mocked(apiService.register).mockResolvedValue({ success: true } as never);

      renderPage();
      const user = userEvent.setup();
      await openRegisterMode(user);
      await fillRegistration(user);
      await user.click(screen.getByRole('button', { name: 'Create Account' }));

      expect(await screen.findByText('Registration failed. Please try again.')).toBeInTheDocument();
    });

    it('maps a domain rejection thrown by the API to an email field error', async () => {
      vi.mocked(apiService.getRegistrationPolicy).mockResolvedValue({
        success: true,
        data: { restricted: true, allowedDomains: ['acme.test'] },
      } as never);
      vi.mocked(apiService.register).mockRejectedValue({
        response: {
          status: 400,
          data: {
            error: {
              code: 'EMAIL_DOMAIN_NOT_ALLOWED',
              message: 'Registration is restricted to allowed email domains',
            },
          },
        },
      });

      renderPage();
      const user = userEvent.setup();
      await openRegisterMode(user);
      await screen.findByText('Registration is limited to email address (acme.test).');
      await fillRegistration(user);
      await user.click(screen.getByRole('button', { name: 'Create Account' }));

      expect(
        await screen.findByText('Please use an email ending in acme.test.'),
      ).toBeInTheDocument();
    });

    it('maps a rejected registration with a backend message to a friendly message', async () => {
      vi.mocked(apiService.register).mockRejectedValue({
        response: {
          status: 400,
          data: {
            error: {
              code: 'VALIDATION_ERROR',
              message: 'Email already exists',
            },
          },
        },
      });

      renderPage();
      const user = userEvent.setup();
      await openRegisterMode(user);
      await fillRegistration(user);
      await user.click(screen.getByRole('button', { name: 'Create Account' }));

      expect(
        await screen.findByText(
          'This email address is already registered. Please use a different email or sign in if you already have an account.',
        ),
      ).toBeInTheDocument();
    });

    it('displays validation details from a rejected registration', async () => {
      vi.mocked(apiService.register).mockRejectedValue({
        response: {
          status: 400,
          data: {
            error: {
              details: [{ field: 'password', message: 'Too short' }],
            },
          },
        },
      });

      renderPage();
      const user = userEvent.setup();
      await openRegisterMode(user);
      await fillRegistration(user);
      await user.click(screen.getByRole('button', { name: 'Create Account' }));

      expect(await screen.findByText('Password: Too short')).toBeInTheDocument();
    });

    it('uses the Error message from a rejected registration', async () => {
      vi.mocked(apiService.register).mockRejectedValue(new Error('Server error 500'));

      renderPage();
      const user = userEvent.setup();
      await openRegisterMode(user);
      await fillRegistration(user);
      await user.click(screen.getByRole('button', { name: 'Create Account' }));

      expect(
        await screen.findByText('Server error occurred. Please try again later.'),
      ).toBeInTheDocument();
    });

    it('falls back to handleError when a rejected registration carries no message', async () => {
      const rejection = {};
      vi.mocked(apiService.register).mockRejectedValue(rejection);

      renderPage();
      const user = userEvent.setup();
      await openRegisterMode(user);
      await fillRegistration(user);
      await user.click(screen.getByRole('button', { name: 'Create Account' }));

      expect(await screen.findByText('Registration failed')).toBeInTheDocument();
      expect(handleErrorMock).toHaveBeenCalledWith(rejection, 'Registration failed');
    });

    it('logs a warning when the registration policy cannot be loaded', async () => {
      vi.mocked(apiService.getRegistrationPolicy).mockRejectedValue(new Error('offline'));

      renderPage();
      await openRegisterMode(userEvent.setup());

      await waitFor(() => {
        expect(logger.warn).toHaveBeenCalledWith('Failed to fetch registration policy', undefined, {
          error: expect.any(Error),
        });
      });
    });
  });

  describe('demo personas', () => {
    it('signs in as a persona, selects its team, and navigates to the dashboard', async () => {
      const login = deferred<unknown>();
      const teams = [{ id: 'team-1', name: 'Alpha', userRole: 'PRODUCT_OWNER' }];
      vi.mocked(apiService.login).mockReturnValue(login.promise as never);
      vi.mocked(apiService.getMyTeams).mockResolvedValue({
        success: true,
        data: teams,
      } as never);

      renderPage();
      const user = userEvent.setup();
      await user.click(screen.getByTestId('persona-card'));

      expect(screen.getByTestId('persona-card')).toHaveAttribute('data-pending', 'persona-1');

      await act(async () => {
        login.resolve(authResponse());
      });

      await waitFor(() => {
        expect(screen.getByTestId('location')).toHaveTextContent('/dashboard');
      });

      expect(apiService.login).toHaveBeenCalledWith({
        email: 'po@example.test',
        password: 'demo-password',
      });
      expect(apiService.selectTeam).toHaveBeenCalledWith('team-1');
      expect(mocks.auth.setUser).toHaveBeenCalled();
      expect(mocks.team.setUserTeamsWithRoles).toHaveBeenCalledWith(teams);
      expect(mocks.team.setCurrentTeam).toHaveBeenCalledWith({
        id: 'team-1',
        name: 'Alpha',
      });
      expect(mocks.team.setUserRoleInCurrentTeam).toHaveBeenCalledWith('PRODUCT_OWNER');
      expect(screen.getByTestId('persona-card')).toHaveAttribute('data-pending', '');
    });

    it('shows an error when persona sign-in is rejected', async () => {
      vi.mocked(apiService.login).mockResolvedValue({
        success: false,
        error: { code: 'INVALID_CREDENTIALS', message: 'Invalid credentials' },
      } as never);

      renderPage();
      const user = userEvent.setup();
      await user.click(screen.getByTestId('persona-card'));

      expect(
        await screen.findByText(
          'Invalid email or password. Please check your credentials and try again.',
        ),
      ).toBeInTheDocument();
      expect(apiService.selectTeam).not.toHaveBeenCalled();
      expect(screen.getByTestId('persona-card')).toHaveAttribute('data-pending', '');
    });

    it('falls back to handleError when persona sign-in throws', async () => {
      const error = new Error('Network failure');
      vi.mocked(apiService.login).mockRejectedValue(error);

      renderPage();
      const user = userEvent.setup();
      await user.click(screen.getByTestId('persona-card'));

      expect(await screen.findByText('Login failed')).toBeInTheDocument();
      expect(handleErrorMock).toHaveBeenCalledWith(error, 'Login failed');
      expect(apiService.selectTeam).not.toHaveBeenCalled();
      expect(screen.getByTestId('persona-card')).toHaveAttribute('data-pending', '');
    });
  });
});
