export const TICKET_DELETION_LOGGER = 'audit.ticket.delete';

export const IMMUTABLE_SYSTEM_LOG_LOGGERS = [TICKET_DELETION_LOGGER];

export function isImmutableSystemLog(logger?: string | null): boolean {
  return IMMUTABLE_SYSTEM_LOG_LOGGERS.includes(String(logger || ''));
}
