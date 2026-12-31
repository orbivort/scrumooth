import React from 'react';
import { vi, describe, it, expect, beforeEach, beforeAll } from 'vitest';
import { Route, Routes } from 'react-router';
import { QueryClient } from '@tanstack/react-query';
import { render } from '@testing-library/react';

import { screen, fireEvent, waitFor, initTestI18n, AllProviders, i18nT } from '../../test-utils';
import { SprintStatus, IncrementStatus } from '../../types';
import * as apiServiceModule from '../../services';
import * as teamStoreModule from '../../store';
import * as useMutationErrorHandlerModule from '../../hooks/useMutationErrorHandler';

import { SprintReview } from './SprintReview';

// Initialize i18n before all tests
beforeAll(async () => {
  await initTestI18n();
});

// Mock useMutationErrorHandler to avoid store dependencies
vi.spyOn(useMutationErrorHandlerModule, 'useMutationErrorHandler').mockReturnValue({
  handleMutationError: vi.fn((_error, _context) => 'An error occurred'),
  createMutationConfig: vi.fn(() => ({
    onError: vi.fn(),
    onSuccess: vi.fn(),
  })),
});

const createTestQueryClient = () =>
  new QueryClient({
    defaultOptions: {
      queries: { retry: false, gcTime: 0, staleTime: 0 },
      mutations: { retry: false },
    },
  });

const mockTeam = {
  id: 'team-1',
  name: 'Test Team',
  description: 'Test',
  createdBy: 'user-1',
  createdAt: '2026-01-01T00:00:00Z',
  updatedAt: '2026-01-01T00:00:00Z',
  members: [
    {
      userId: 'user-1',
      teamId: 'team-1',
      role: 'owner',
      joinedAt: '2026-01-01T00:00:00Z',
      user: {
        id: 'user-1',
        email: 'john@example.com',
        firstName: 'John',
        lastName: 'Doe',
        createdAt: '2026-01-01T00:00:00Z',
        updatedAt: '2026-01-01T00:00:00Z',
      },
    },
  ],
};

const mockSprint = {
  id: 'sprint-1',
  teamId: 'team-1',
  name: 'Sprint 1',
  startDate: '2026-01-01T00:00:00Z',
  endDate: '2026-01-14T23:59:59Z',
  status: SprintStatus.COMPLETED,
  sprintGoal: 'Implement user authentication',
  createdAt: '2026-01-01T00:00:00Z',
  updatedAt: '2026-01-01T00:00:00Z',
};

const mockReview = {
  id: 'review-1',
  sprintId: 'sprint-1',
  teamId: 'team-1',
  incrementId: 'inc-1',
  reviewDate: '2026-01-14T00:00:00Z',
  attendees: [],
  feedback: [],
  backlogAdjustments: [],
  status: 'completed',
  summary: 'Review summary',
  createdAt: '2026-01-14T00:00:00Z',
  updatedAt: '2026-01-14T00:00:00Z',
};

const mockIncrement = {
  id: 'inc-1',
  sprintId: 'sprint-1',
  teamId: 'team-1',
  status: IncrementStatus.DELIVERED,
  description: 'Increment description',
  createdAt: '2026-01-14T00:00:00Z',
};

function renderComponent(sprintId = 'sprint-1') {
  const queryClient = createTestQueryClient();

  vi.spyOn(teamStoreModule, 'useTeamStore').mockReturnValue({
    currentTeam: mockTeam,
    setCurrentTeam: vi.fn(),
    loadTeam: vi.fn(),
  } as any);

  return render(
    <AllProviders queryClient={queryClient} initialRoute={`/sprint-review/${sprintId}`}>
      <Routes>
        <Route path="/sprint-review/:sprintId" element={<SprintReview />} />
      </Routes>
    </AllProviders>,
  );
}

function setupBasicMocks() {
  vi.spyOn(apiServiceModule.apiService, 'getSprint').mockResolvedValue({
    success: true,
    data: mockSprint,
  });

  vi.spyOn(apiServiceModule.apiService, 'getSprintReviews').mockResolvedValue({
    success: true,
    data: [mockReview],
  });

  vi.spyOn(apiServiceModule.apiService, 'getIncrements').mockResolvedValue({
    success: true,
    data: [mockIncrement],
  });

  vi.spyOn(apiServiceModule.apiService, 'getSprintBacklogPBIs').mockResolvedValue({
    success: true,
    data: [],
  });
}

describe('SprintReview Component', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    setupBasicMocks();
  });

  describe('Loading and Error States', () => {
    it('should render loading state initially', () => {
      vi.spyOn(apiServiceModule.apiService, 'getSprint').mockReturnValue(new Promise(() => {}));
      vi.spyOn(apiServiceModule.apiService, 'getSprintReviews').mockReturnValue(
        new Promise(() => {}),
      );

      renderComponent();

      expect(screen.getByText(/loading sprint review/i)).toBeInTheDocument();
    });

    it('should render error state when sprint reviews fetch fails', async () => {
      vi.spyOn(apiServiceModule.apiService, 'getSprintReviews').mockRejectedValue(
        new Error('Failed to fetch reviews'),
      );

      renderComponent();

      await waitFor(() => {
        expect(screen.getByText(/failed to load sprint review/i)).toBeInTheDocument();
      });
    });
  });

  describe('Page Header', () => {
    it('should render back button', async () => {
      renderComponent();

      await waitFor(() => {
        expect(screen.getByRole('button', { name: /back/i })).toBeInTheDocument();
      });
    });

    it('should render page title', async () => {
      renderComponent();

      await waitFor(() => {
        expect(screen.getByText('Sprint Review')).toBeInTheDocument();
      });
    });

    it('should display sprint name', async () => {
      renderComponent();

      await waitFor(() => {
        expect(screen.getByText('Sprint 1')).toBeInTheDocument();
      });
    });

    it('should display sprint date', async () => {
      renderComponent();

      await waitFor(() => {
        // Multiple elements contain "January" - use getAllByText
        const januaryElements = screen.getAllByText(/january/i);
        expect(januaryElements.length).toBeGreaterThan(0);
        const yearElements = screen.getAllByText(/2026/i);
        expect(yearElements.length).toBeGreaterThan(0);
      });
    });

    it('should render attendee count', async () => {
      renderComponent();

      await waitFor(() => {
        expect(screen.getByText(/0 attendees/i)).toBeInTheDocument();
      });
    });
  });

  describe('Section Tabs', () => {
    it('should render all section tabs', async () => {
      renderComponent();

      await waitFor(() => {
        expect(screen.getByText('Overview')).toBeInTheDocument();
        expect(screen.getByText('Increment')).toBeInTheDocument();
        expect(screen.getByText('Feedback')).toBeInTheDocument();
        expect(screen.getByText('Backlog Adjustments')).toBeInTheDocument();
      });
    });

    it('should have Overview tab active by default', async () => {
      renderComponent();

      await waitFor(() => {
        expect(screen.getByText('Overview')).toBeInTheDocument();
      });

      const overviewTab = screen.getByText('Overview').closest('button');
      expect(overviewTab?.className).toMatch(/active/);
    });

    it('should switch to Increment tab when clicked', async () => {
      renderComponent();

      await waitFor(() => {
        expect(screen.getByText('Overview')).toBeInTheDocument();
      });

      fireEvent.click(screen.getByText('Increment'));

      const incrementTab = screen.getByText('Increment').closest('button');
      expect(incrementTab?.className).toMatch(/active/);
    });

    it('should switch to Feedback tab when clicked', async () => {
      renderComponent();

      await waitFor(() => {
        expect(screen.getByText('Overview')).toBeInTheDocument();
      });

      fireEvent.click(screen.getByText('Feedback'));

      const feedbackTab = screen.getByText('Feedback').closest('button');
      expect(feedbackTab?.className).toMatch(/active/);
    });

    it('should switch to Backlog Adjustments tab when clicked', async () => {
      renderComponent();

      await waitFor(() => {
        expect(screen.getByText('Overview')).toBeInTheDocument();
      });

      fireEvent.click(screen.getByText('Backlog Adjustments'));

      const adjustmentsTab = screen.getByText('Backlog Adjustments').closest('button');
      expect(adjustmentsTab?.className).toMatch(/active/);
    });
  });

  describe('Overview Section', () => {
    it('should render sprint goal card', async () => {
      renderComponent();

      await waitFor(() => {
        expect(screen.getByText('Sprint Goal')).toBeInTheDocument();
      });

      expect(screen.getByText('Implement user authentication')).toBeInTheDocument();
    });

    it('should render sprint dates info', async () => {
      renderComponent();

      await waitFor(() => {
        // Check for date-related content (year and month) instead of exact date format
        // Multiple elements contain "January" - use getAllByText
        const januaryElements = screen.getAllByText(/january/i);
        expect(januaryElements.length).toBeGreaterThan(0);
        const yearElements = screen.getAllByText(/2026/i);
        expect(yearElements.length).toBeGreaterThan(0);
      });
    });
  });

  describe('Feedback Section', () => {
    it('should render feedback section with add button', async () => {
      renderComponent();

      await waitFor(() => {
        expect(screen.getByText('Overview')).toBeInTheDocument();
      });

      const feedbackTab = screen.getByText('Feedback').closest('button');
      if (feedbackTab) {
        fireEvent.click(feedbackTab);
      }

      await waitFor(() => {
        expect(screen.getByText('Add Feedback')).toBeInTheDocument();
      });
    });
  });

  describe('Backlog Adjustments Section', () => {
    it('should render adjustments section with add button', async () => {
      renderComponent();

      await waitFor(() => {
        expect(screen.getByText('Overview')).toBeInTheDocument();
      });

      const adjTab = screen.getByText('Backlog Adjustments').closest('button');
      if (adjTab) {
        fireEvent.click(adjTab);
      }

      await waitFor(() => {
        expect(screen.getByText('Add Adjustment')).toBeInTheDocument();
      });
    });
  });

  describe('Increment Section', () => {
    const mockPbiDone = {
      id: 'pbi-done',
      title: 'Done item',
      status: 'DONE',
      storyPoints: 3,
    };
    const mockPbiInProgress = {
      id: 'pbi-progress',
      title: 'In progress item',
      status: 'IN_PROGRESS',
      storyPoints: 5,
    };
    const mockPbiNew = {
      id: 'pbi-new',
      title: 'New item',
      status: 'NEW',
      storyPoints: 2,
    };

    function setupIncrementMocks() {
      vi.spyOn(apiServiceModule.apiService, 'getSprintBacklogPBIs').mockResolvedValue({
        success: true,
        data: [mockPbiDone, mockPbiInProgress, mockPbiNew] as any,
      });
      vi.spyOn(apiServiceModule.apiService, 'getIncrements').mockResolvedValue({
        success: true,
        data: [
          {
            ...mockIncrement,
            totalStoryPoints: 3,
            pbis: [mockPbiDone] as any,
          },
        ],
      });
    }

    async function openIncrementTab() {
      renderComponent();
      await waitFor(() => {
        expect(screen.getByText('Overview')).toBeInTheDocument();
      });
      const incrementTab = screen.getByText('Increment').closest('button');
      if (incrementTab) {
        fireEvent.click(incrementTab);
      }
      await waitFor(() => {
        expect(screen.getByText('Increment Presented')).toBeInTheDocument();
      });
    }

    it('should render completed items from the full sprint backlog', async () => {
      setupIncrementMocks();
      await openIncrementTab();

      expect(screen.getByText('Completed Items')).toBeInTheDocument();
      // "Done item" appears both in the increment's included PBIs and the full sprint list
      expect(screen.getAllByText('Done item').length).toBeGreaterThan(0);
      expect(screen.getAllByText(i18nT('common:status.done')).length).toBeGreaterThan(0);
    });

    it('should render not completed items with real statuses', async () => {
      setupIncrementMocks();
      await openIncrementTab();

      expect(screen.getByText('Not Completed Items')).toBeInTheDocument();
      expect(screen.getByText('In progress item')).toBeInTheDocument();
      expect(screen.getByText('New item')).toBeInTheDocument();
      expect(screen.getByText(i18nT('common:status.inProgress'))).toBeInTheDocument();
      expect(screen.getByText(i18nT('common:status.new'))).toBeInTheDocument();
    });

    it('should total story points reflect the presented increment', async () => {
      setupIncrementMocks();
      await openIncrementTab();

      // Stats reflect the active Increment's own totals (totalStoryPoints = 3)
      const totalLabel = screen.getByText(i18nT('sprint-review:increment.totalStoryPoints'));
      const statItem = totalLabel.closest('div');
      expect(statItem?.textContent).toContain('3');

      // Completed story points: the PBIs included in the increment (done item = 3)
      const completedLabel = screen.getByText(
        i18nT('sprint-review:increment.completedStoryPoints'),
      );
      const completedStat = completedLabel.closest('div');
      expect(completedStat?.textContent).toContain('3');
    });

    it('should render the PBIs included in the presented increment', async () => {
      setupIncrementMocks();
      await openIncrementTab();

      expect(screen.getByText(i18nT('sprint-review:increment.includedPbis'))).toBeInTheDocument();
      // The increment includes the Done item
      expect(screen.getAllByText('Done item').length).toBeGreaterThan(0);
    });

    it('should mark items included in an increment with a count badge', async () => {
      setupIncrementMocks();
      await openIncrementTab();

      // Done item is included in exactly one increment
      expect(
        screen.getByText(i18nT('sprint-review:increment.inIncrementCount', { count: 1 })),
      ).toBeInTheDocument();
    });

    it('should show an increment selector and switch between multiple increments', async () => {
      const mockPbiDone2 = {
        id: 'pbi-done-2',
        title: 'Done item 2',
        status: 'DONE',
        storyPoints: 2,
      };
      vi.spyOn(apiServiceModule.apiService, 'getSprintBacklogPBIs').mockResolvedValue({
        success: true,
        data: [mockPbiDone, mockPbiDone2, mockPbiInProgress, mockPbiNew] as any,
      });
      vi.spyOn(apiServiceModule.apiService, 'getIncrements').mockResolvedValue({
        success: true,
        data: [
          {
            ...mockIncrement,
            id: 'inc-1',
            totalStoryPoints: 3,
            pbis: [mockPbiDone] as any,
          },
          {
            ...mockIncrement,
            id: 'inc-2',
            totalStoryPoints: 2,
            pbis: [mockPbiDone2] as any,
          },
        ],
      });

      await openIncrementTab();

      // Selector with both increments is rendered
      expect(
        screen.getByText(i18nT('sprint-review:increment.incrementNumber', { number: 1 })),
      ).toBeInTheDocument();
      expect(
        screen.getByText(i18nT('sprint-review:increment.incrementNumber', { number: 2 })),
      ).toBeInTheDocument();

      // Switch to the second increment
      fireEvent.click(
        screen.getByText(i18nT('sprint-review:increment.incrementNumber', { number: 2 })),
      );
      // "Done item 2" appears both in the increment's included PBIs and the full sprint list
      expect(screen.getAllByText('Done item 2').length).toBeGreaterThan(0);

      // Both done items appear in the "All Items for the Sprint" completed list
      expect(screen.getByText(i18nT('sprint-review:increment.allSprintItems'))).toBeInTheDocument();
      expect(screen.getAllByText('Done item').length).toBeGreaterThan(0);
    });
  });

  describe('Status Badge Rendering', () => {
    it('should render status badge for active sprint', async () => {
      vi.spyOn(apiServiceModule.apiService, 'getSprint').mockResolvedValue({
        success: true,
        data: { ...mockSprint, status: SprintStatus.ACTIVE },
      });

      renderComponent();

      await waitFor(() => {
        expect(
          screen.getByText(i18nT('sprint-review:list.statusLabels.active')),
        ).toBeInTheDocument();
      });
    });

    it('should render status badge for completed sprint', async () => {
      renderComponent();

      await waitFor(() => {
        expect(
          screen.getByText(i18nT('sprint-review:list.statusLabels.completed')),
        ).toBeInTheDocument();
      });
    });

    it('should render status badge for planned sprint', async () => {
      vi.spyOn(apiServiceModule.apiService, 'getSprint').mockResolvedValue({
        success: true,
        data: { ...mockSprint, status: SprintStatus.PLANNED },
      });

      renderComponent();

      await waitFor(() => {
        expect(
          screen.getByText(i18nT('sprint-review:list.statusLabels.planned')),
        ).toBeInTheDocument();
      });
    });

    it('should render status badge for cancelled sprint', async () => {
      vi.spyOn(apiServiceModule.apiService, 'getSprint').mockResolvedValue({
        success: true,
        data: { ...mockSprint, status: SprintStatus.CANCELLED },
      });

      renderComponent();

      await waitFor(() => {
        expect(
          screen.getByText(i18nT('sprint-review:list.statusLabels.cancelled')),
        ).toBeInTheDocument();
      });
    });
  });

  describe('Review Actions', () => {
    it('should render complete sprint review button', async () => {
      renderComponent();

      await waitFor(() => {
        expect(screen.getByText(/Sprint Review/i)).toBeInTheDocument();
      });
    });

    it('should show completed state when review status is completed', async () => {
      renderComponent();

      await waitFor(() => {
        expect(screen.getByText(/Sprint Review Completed/i)).toBeInTheDocument();
      });
    });
  });

  describe('Data Loading States', () => {
    it('should show loading when sprint is loading', async () => {
      vi.spyOn(apiServiceModule.apiService, 'getSprint').mockReturnValue(new Promise(() => {}));
      vi.spyOn(apiServiceModule.apiService, 'getSprintReviews').mockReturnValue(
        new Promise(() => {}),
      );

      renderComponent();

      expect(screen.getByText(/loading sprint review/i)).toBeInTheDocument();
    });
  });

  describe('Error Handling', () => {
    it('should handle reviews fetch error gracefully', async () => {
      vi.spyOn(apiServiceModule.apiService, 'getSprintReviews').mockRejectedValue(
        new Error('Failed to fetch reviews'),
      );

      renderComponent();

      await waitFor(() => {
        expect(screen.getByText(/failed to load sprint review/i)).toBeInTheDocument();
      });
    });

    it('should handle increment fetch error gracefully', async () => {
      vi.spyOn(apiServiceModule.apiService, 'getIncrements').mockRejectedValue(
        new Error('Failed to fetch increments'),
      );

      renderComponent();

      await waitFor(() => {
        expect(screen.getByText('Sprint 1')).toBeInTheDocument();
      });
    });
  });
});
