import { describe, it, expect, vi, beforeEach, beforeAll } from 'vitest';
import userEvent from '@testing-library/user-event';

import { logger } from '@/utils/logger';
import { act, initTestI18n, renderWithProviders, screen, waitFor, within } from '@/test-utils';

import { PersonaQuickSignIn } from './PersonaQuickSignIn';
import type { PersonaCard, PersonaCatalogue } from './personaCards';

vi.mock('./PersonaQuickSignIn.module.css', () => ({
  default: {},
}));

vi.mock('@/utils/logger', () => ({
  logger: {
    warn: vi.fn(),
    error: vi.fn(),
    debug: vi.fn(),
    info: vi.fn(),
  },
  setStoreProvider: vi.fn(),
}));

const cards: PersonaCard[] = [
  {
    key: 'card-po',
    teamId: 'team-1',
    email: 'po@example.test',
    firstName: 'Mira',
    lastName: 'Quoril',
    role: 'PRODUCT_OWNER',
    teamName: 'Team Alpha',
  },
  {
    key: 'card-dev',
    teamId: 'team-1',
    email: 'dev@example.test',
    firstName: 'Ada',
    lastName: 'Lovelace',
    role: 'DEVELOPERS',
    teamName: 'Team Alpha',
  },
  {
    key: 'card-sm',
    teamId: 'team-2',
    email: 'sm@example.test',
    firstName: 'Sam',
    lastName: 'Master',
    role: 'SCRUM_MASTER',
    teamName: 'Team Beta',
  },
];

const catalogue: PersonaCatalogue = { password: 'demo-password', cards };

describe('PersonaQuickSignIn', () => {
  let fetchMock: ReturnType<typeof vi.fn>;

  beforeAll(async () => {
    await initTestI18n();
  });

  beforeEach(() => {
    fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
  });

  const respondWith = (payload: { success: boolean; data?: PersonaCatalogue }) => {
    fetchMock.mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => payload,
    } as never);
  };

  it('renders grouped cards and hands the chosen card to onSignIn', async () => {
    respondWith({ success: true, data: catalogue });
    const onSignIn = vi.fn();
    const user = userEvent.setup();

    renderWithProviders(<PersonaQuickSignIn onSignIn={onSignIn} pendingKey={null} />);

    expect(await screen.findByText('Explore as a demo persona')).toBeInTheDocument();
    expect(screen.getAllByText('Team Alpha').length).toBeGreaterThan(0);
    expect(screen.getAllByText('Team Beta').length).toBeGreaterThan(0);

    const poButton = screen.getByRole('button', {
      name: 'Sign in as Mira Quoril, Product Owner of Team Alpha',
    });
    expect(within(poButton).getByText('MQ')).toBeInTheDocument();
    expect(poButton).toHaveAttribute(
      'title',
      'Orders the Product Backlog and owns the value the team delivers.',
    );

    const smButton = screen.getByRole('button', {
      name: 'Sign in as Sam Master, Scrum Master of Team Beta',
    });
    expect(within(smButton).getByText('SM')).toBeInTheDocument();

    const devButton = screen.getByRole('button', {
      name: 'Sign in as Ada Lovelace, Developer of Team Alpha',
    });
    expect(within(devButton).getByText('AL')).toBeInTheDocument();

    await user.click(poButton);

    expect(onSignIn).toHaveBeenCalledWith(cards[0], 'demo-password');
  });

  it('shows a pending card and disables all cards while a sign-in is running', async () => {
    respondWith({ success: true, data: catalogue });
    const onSignIn = vi.fn();
    const user = userEvent.setup();

    renderWithProviders(<PersonaQuickSignIn onSignIn={onSignIn} pendingKey="card-po" />);

    const pendingButton = await screen.findByRole('button', {
      name: 'Sign in as Mira Quoril, Product Owner of Team Alpha',
    });
    expect(pendingButton).toHaveAttribute('aria-busy', 'true');
    expect(pendingButton).toBeDisabled();
    expect(within(pendingButton).queryByText('MQ')).not.toBeInTheDocument();

    const otherButton = screen.getByRole('button', {
      name: 'Sign in as Ada Lovelace, Developer of Team Alpha',
    });
    expect(otherButton).toBeDisabled();
    expect(otherButton).toHaveAttribute('aria-busy', 'false');

    await user.click(pendingButton);
    expect(onSignIn).not.toHaveBeenCalled();
  });

  it('disables cards when the disabled prop is set', async () => {
    respondWith({ success: true, data: catalogue });
    const onSignIn = vi.fn();

    renderWithProviders(<PersonaQuickSignIn onSignIn={onSignIn} pendingKey={null} disabled />);

    const button = await screen.findByRole('button', {
      name: 'Sign in as Mira Quoril, Product Owner of Team Alpha',
    });
    expect(button).toBeDisabled();
    expect(button).toHaveAttribute('aria-busy', 'false');
  });

  it('logs a warning and renders nothing when the catalogue cannot be fetched', async () => {
    fetchMock.mockRejectedValue(new Error('offline'));

    renderWithProviders(<PersonaQuickSignIn onSignIn={vi.fn()} pendingKey={null} />);

    await waitFor(() => {
      expect(logger.warn).toHaveBeenCalledWith(
        'The demo persona catalogue could not be loaded',
        undefined,
        { error: expect.any(Error) },
      );
    });
    expect(screen.queryByText('Explore as a demo persona')).not.toBeInTheDocument();
  });

  it('renders nothing when the catalogue has no cards', async () => {
    respondWith({ success: true, data: { password: 'demo-password', cards: [] } });

    const { container } = renderWithProviders(
      <PersonaQuickSignIn onSignIn={vi.fn()} pendingKey={null} />,
    );

    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalled();
    });
    await act(async () => {
      await Promise.resolve();
    });
    expect(container).toBeEmptyDOMElement();
    expect(screen.queryByText('Explore as a demo persona')).not.toBeInTheDocument();
  });

  it('ignores a late catalogue response after unmount', async () => {
    let resolveFetch!: (value: unknown) => void;
    fetchMock.mockReturnValue(
      new Promise((resolve) => {
        resolveFetch = resolve;
      }),
    );

    const { unmount } = renderWithProviders(
      <PersonaQuickSignIn onSignIn={vi.fn()} pendingKey={null} />,
    );
    unmount();

    await act(async () => {
      resolveFetch({
        ok: true,
        status: 200,
        json: async () => ({ success: true, data: catalogue }),
      });
      await Promise.resolve();
    });

    expect(screen.queryByText('Explore as a demo persona')).not.toBeInTheDocument();
  });
});
