import type React from 'react';
import { useTranslation } from 'react-i18next';

import { AlertTriangleIcon } from '../common/Icons';
import { useUnreadCount } from '../../hooks/useNotifications';

import styles from './NotificationBadge.module.css';

export const NotificationBadge: React.FC = () => {
  const { t } = useTranslation('common');
  const { data, isLoading, error } = useUnreadCount();

  const count = data?.count ?? 0;
  const displayCount = count > 99 ? '99+' : count.toString();

  if (error) {
    return (
      <div
        className={styles['notification-badge-error']}
        title={t('notifications.connectionError')}
      >
        <AlertTriangleIcon size={12} />
      </div>
    );
  }

  if (isLoading || count === 0) {
    return null;
  }

  return <span className={styles['badge-count']}>{displayCount}</span>;
};
