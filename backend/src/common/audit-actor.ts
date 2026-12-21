export type AuditActor = {
  id: string;
  email: string;
  name: string;
  role: string;
  ip: string;
  userAgent?: string;
};

export const AUDIT_ACTOR_KEY = '__auditActor';
