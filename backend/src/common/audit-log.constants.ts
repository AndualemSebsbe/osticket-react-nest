export const TICKET_DELETION_LOGGER = 'audit.ticket.delete';
export const TASK_DELETION_LOGGER = 'audit.task.delete';
export const ADMIN_ACTION_LOGGER = 'audit.admin.action';

export const IMMUTABLE_SYSTEM_LOG_LOGGERS = [TICKET_DELETION_LOGGER, TASK_DELETION_LOGGER];

export function isImmutableSystemLog(logger?: string | null): boolean {
  return IMMUTABLE_SYSTEM_LOG_LOGGERS.includes(String(logger || ''));
}
