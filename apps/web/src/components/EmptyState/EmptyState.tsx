/**
 * EmptyState Component
 *
 * A reusable empty state component for displaying various empty state scenarios
 * including: No Team Selected, No Active Goal, No Active Sprint, and custom states.
 *
 * @example
 * // Predefined type usage
 * <EmptyState type="no-active-sprint" />
 *
 * @example
 * // Custom empty state
 * <EmptyState
 *   icon={<CustomIcon />}
 *   title="Custom Title"
 *   description="Custom description text"
 *   action={{ label: "Take Action", onClick: handleAction }}
 * />
 */

import type React from 'react';
import { memo } from 'react';
import { useNavigate } from 'react-router';
import { useTranslation } from 'react-i18next';
import type { TFunction } from 'i18next';

import type { EmptyStateProps, EmptyStateType } from './types';
import {
  UsersIcon,
  GoalIcon,
  SprintIcon,
  InboxIcon,
  ErrorIcon,
  SearchIcon,
  ClipboardListIcon,
  ArrowRightIcon,
} from './icons';
import styles from './EmptyState.module.css';

/**
 * Helper function to get default configurations for empty state types with translations
 */
const getDefaultConfigs = (
  t: TFunction,
): Record<
  EmptyStateType,
  {
    icon: React.ReactNode;
    title: string;
    description: string;
    action?: {
      label: string;
      path: string;
      variant: 'primary' | 'secondary';
    };
  }
> => ({
  'no-team': {
    icon: <UsersIcon size={64} />,
    title: t('emptyState.noTeam.title'),
    description: t('emptyState.noTeam.description'),
  },
  'no-active-goal': {
    icon: <GoalIcon size={64} />,
    title: t('emptyState.noActiveGoal.title'),
    description: t('emptyState.noActiveGoal.description'),
    action: {
      label: t('emptyState.noActiveGoal.action'),
      path: '/product-goals',
      variant: 'primary',
    },
  },
  'no-active-sprint': {
    icon: <SprintIcon size={64} />,
    title: t('emptyState.noActiveSprint.title'),
    description: t('emptyState.noActiveSprint.description'),
    action: {
      label: t('emptyState.noActiveSprint.action'),
      path: '/sprint-planning',
      variant: 'primary',
    },
  },
  'no-completed-sprint': {
    icon: <ClipboardListIcon size={64} />,
    title: t('emptyState.noCompletedSprint.title'),
    description: t('emptyState.noCompletedSprint.description'),
  },
  'no-data': {
    icon: <InboxIcon size={64} />,
    title: t('emptyState.noData.title'),
    description: t('emptyState.noData.description'),
  },
  error: {
    icon: <ErrorIcon size={64} />,
    title: t('emptyState.error.title'),
    description: t('emptyState.error.description'),
  },
  custom: {
    icon: <SearchIcon size={64} />,
    title: '',
    description: '',
  },
});

/**
 * EmptyState Component
 *
 * Displays an empty state with icon, title, description, and optional action button.
 * Supports predefined types for common scenarios or fully custom content.
 */
export const EmptyState = memo<EmptyStateProps>(
  ({
    type = 'custom',
    icon,
    title,
    description,
    action,
    variant = 'default',
    role = 'status',
    'aria-live': ariaLive = 'polite',
    className = '',
    'data-testid': dataTestId = 'empty-state',
  }) => {
    const navigate = useNavigate();
    const { t } = useTranslation('common');
    const config = getDefaultConfigs(t)[type];

    // Determine final values (custom props override defaults)
    const finalIcon = icon ?? config.icon;
    const finalTitle = title ?? config.title;
    const finalDescription = description ?? config.description;

    // Handle action - use custom action or default from config
    const finalAction =
      action ??
      (config.action
        ? {
            label: config.action.label,
            variant: config.action.variant,
            onClick: () => {
              const actionPath = config.action?.path ?? '';
              void navigate(actionPath);
            },
          }
        : undefined);

    // Build CSS class names
    const containerClasses = [styles['empty-state-container'], styles[variant], className]
      .filter(Boolean)
      .join(' ');

    return (
      <div className={containerClasses} role={role} aria-live={ariaLive} data-testid={dataTestId}>
        <div className={styles['empty-state-content']}>
          {finalIcon && (
            <span className={styles['empty-state-icon']} aria-hidden="true">
              {finalIcon}
            </span>
          )}

          {finalTitle && <h2 className={styles['empty-state-title']}>{finalTitle}</h2>}

          {finalDescription && (
            <p className={styles['empty-state-description']}>{finalDescription}</p>
          )}

          {finalAction && (
            <div className={styles['empty-state-actions']}>
              <button
                className={`${styles['empty-state-button']} ${styles[`button-${finalAction.variant}`]}`}
                onClick={finalAction.onClick}
                type="button"
              >
                <ArrowRightIcon size={16} className={styles['button-icon']} />
                {finalAction.label}
              </button>
            </div>
          )}
        </div>
      </div>
    );
  },
);

EmptyState.displayName = 'EmptyState';

/**
 * Convenience exports for common empty state types
 */
export const NoTeamSelected: React.FC<Omit<EmptyStateProps, 'type'>> = (props) => (
  <EmptyState type="no-team" {...props} />
);

export const NoActiveGoal: React.FC<Omit<EmptyStateProps, 'type'>> = (props) => (
  <EmptyState type="no-active-goal" {...props} />
);

export const NoActiveSprint: React.FC<Omit<EmptyStateProps, 'type'>> = (props) => (
  <EmptyState type="no-active-sprint" {...props} />
);

export default EmptyState;
