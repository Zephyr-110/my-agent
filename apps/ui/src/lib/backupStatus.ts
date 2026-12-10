import type { BackupStatusDto } from '@my-agent/shared';

export interface BackupStatusBadgeMeta {
  text: string;
  toneClass: string;
  dotClass?: string;
  isAlert: boolean;
}

export function describeBackupStatus(backupStatus: BackupStatusDto | null): BackupStatusBadgeMeta {
  if (!backupStatus) {
    return {
      text: '正在获取状态…',
      toneClass: 'bg-[var(--neutral-bg)] text-[var(--neutral-text)]',
      isAlert: false,
    };
  }
  if (backupStatus.last_status === 'failed') {
    return {
      text: `失败告警（连续 ${backupStatus.consecutive_failures} 次）`,
      toneClass: 'bg-[var(--danger-soft)] text-[var(--danger)]',
      isAlert: true,
    };
  }
  if (backupStatus.last_status === 'ok') {
    if (backupStatus.stale_alert) {
      return {
        text: '超过 36 小时未备份',
        toneClass: 'bg-[var(--warning-soft)] text-[var(--warning)]',
        isAlert: true,
      };
    }
    return {
      text: '备份正常',
      toneClass: 'bg-[var(--neutral-bg)] text-[var(--text-secondary)]',
      dotClass: 'bg-[var(--success)]',
      isAlert: false,
    };
  }
  return {
    text: '尚未执行备份',
    toneClass: 'bg-[var(--warning-soft)] text-[var(--warning)]',
    isAlert: false,
  };
}
