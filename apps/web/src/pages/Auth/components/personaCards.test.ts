import { describe, it, expect, vi, beforeEach } from 'vitest';

import { API_BASE_URL } from '@/config/api.config';

import {
  cardFullName,
  cardInitials,
  fetchPersonaCatalogue,
  groupCardsByTeam,
  type PersonaCard,
} from './personaCards';

const makeCard = (overrides: Partial<PersonaCard> = {}): PersonaCard => ({
  key: 'card-1',
  teamId: 'team-1',
  email: 'person@example.test',
  firstName: 'Mira',
  lastName: 'Quoril',
  role: 'PRODUCT_OWNER',
  teamName: 'Team Alpha',
  ...overrides,
});

describe('personaCards', () => {
  let fetchMock: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
  });

  describe('fetchPersonaCatalogue', () => {
    it('fetches and returns the catalogue with credentials', async () => {
      const catalogue = { password: 'demo-password', cards: [makeCard()] };
      fetchMock.mockResolvedValue({
        ok: true,
        status: 200,
        json: async () => ({ success: true, data: catalogue }),
      } as never);

      const result = await fetchPersonaCatalogue();

      const expectedUrl = new URL(`${API_BASE_URL}/auth/demo-personas`, location.origin).href;
      expect(fetchMock).toHaveBeenCalledWith(expectedUrl, { credentials: 'include' });
      expect(result).toEqual(catalogue);
    });

    it('throws when the endpoint responds with a non-OK status', async () => {
      fetchMock.mockResolvedValue({
        ok: false,
        status: 404,
        json: async () => ({ success: false }),
      } as never);

      await expect(fetchPersonaCatalogue()).rejects.toThrow('unavailable (404)');
    });

    it('throws when the payload is not successful', async () => {
      fetchMock.mockResolvedValue({
        ok: true,
        status: 200,
        json: async () => ({ success: false }),
      } as never);

      await expect(fetchPersonaCatalogue()).rejects.toThrow(
        'The demo persona catalogue is unavailable',
      );
    });

    it('throws when the payload omits data', async () => {
      fetchMock.mockResolvedValue({
        ok: true,
        status: 200,
        json: async () => ({ success: true }),
      } as never);

      await expect(fetchPersonaCatalogue()).rejects.toThrow(
        'The demo persona catalogue is unavailable',
      );
    });
  });

  describe('cardFullName', () => {
    it('joins first and last name', () => {
      expect(cardFullName(makeCard())).toBe('Mira Quoril');
    });
  });

  describe('cardInitials', () => {
    it('returns uppercased initials', () => {
      expect(cardInitials(makeCard())).toBe('MQ');
    });
  });

  describe('groupCardsByTeam', () => {
    it('groups cards by team preserving first-seen order', () => {
      const cards = [
        makeCard({ key: 'a', teamId: 'team-1', teamName: 'Alpha' }),
        makeCard({ key: 'b', teamId: 'team-2', teamName: 'Beta' }),
        makeCard({ key: 'c', teamId: 'team-1', teamName: 'Alpha' }),
      ];

      const groups = groupCardsByTeam(cards);

      expect(groups).toHaveLength(2);
      expect(groups[0]?.teamId).toBe('team-1');
      expect(groups[0]?.cards.map((card) => card.key)).toEqual(['a', 'c']);
      expect(groups[1]?.teamId).toBe('team-2');
      expect(groups[1]?.cards.map((card) => card.key)).toEqual(['b']);
    });

    it('returns an empty list for no cards', () => {
      expect(groupCardsByTeam([])).toEqual([]);
    });
  });
});
