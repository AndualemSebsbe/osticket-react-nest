import { PrismaClient } from '@prisma/client';
import { randomBytes, scryptSync } from 'node:crypto';

const prisma = new PrismaClient();
const BASE = 'http://localhost:8787/api/v1';

type ApiResult = { status: number; data: any; token?: string; setCookie?: string | null };

async function rawRequest(
  method: string,
  path: string,
  opts: { token?: string; body?: any } = {},
): Promise<ApiResult> {
  const headers: Record<string, string> = { Accept: 'application/json' };
  if (opts.token) headers.Cookie = `OSTSESSID=${opts.token}`;
  let body: string | undefined;
  if (opts.body !== undefined) {
    headers['Content-Type'] = 'application/json';
    body = JSON.stringify(opts.body);
  }
  const res = await fetch(BASE + path, { method, headers, body });
  const setCookie = res.headers.get('set-cookie');
  let data: any = null;
  const text = await res.text();
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = text;
  }
  const match = setCookie?.match(/OSTSESSID=([^;]+)/);
  return { status: res.status, data, token: match?.[1], setCookie };
}

function assert(condition: unknown, message: string, detail?: unknown): asserts condition {
  if (!condition) {
    throw new Error(`${message}${detail !== undefined ? ` :: ${JSON.stringify(detail, (_k, v) => (typeof v === 'bigint' ? v.toString() : v))}` : ''}`);
  }
}

function encodePassword(password: string) {
  const salt = randomBytes(16);
  return 'scrypt$' + salt.toString('base64url') + '$' + scryptSync(password, salt, 64).toString('base64url');
}

async function main() {
  const results: Record<string, any> = {};

  const initial = {
    syslogIds: (await prisma.syslog.findMany({ select: { log_id: true } })).map((row) => row.log_id),
    sessionIds: (await prisma.session.findMany({ select: { session_id: true } })).map((row) => row.session_id),
    notificationIds: (await prisma.notification.findMany({ select: { id: true } })).map((row) => row.id),
    staffIds: (await prisma.staff.findMany({ select: { staff_id: true } })).map((row) => row.staff_id),
    ticketIds: (await prisma.ticket.findMany({ select: { ticket_id: true } })).map((row) => row.ticket_id),
  };

  let adminToken = '';
  let clientToken = '';
  let tempStaffId: number | null = null;
  let tempTicketId: bigint | null = null;
  let tempTicketNumber = '';
  let tempAuditLogId: bigint | null = null;

  try {
    // 1. Admin login and notification listing
    const adminLogin = await rawRequest('POST', '/staff/login', {
      body: { email: 'admin@gmail.com', password: '12345678@A' },
    });
    assert(adminLogin.status === 200 && adminLogin.token, 'Admin login failed', adminLogin);
    adminToken = adminLogin.token!;
    results.adminLogin = { status: adminLogin.status, user: adminLogin.data?.user };

    const adminAuth = await rawRequest('GET', '/admin/logs/authorization', { token: adminToken });
    assert(adminAuth.status === 200 && adminAuth.data?.authorized === true && adminAuth.data?.canView === true, 'Admin authorization check failed', adminAuth);
    results.adminAuthorization = adminAuth.data;

    const adminNotes = await rawRequest('GET', '/notifications', { token: adminToken });
    assert(adminNotes.status === 200, 'Admin notification list failed', adminNotes);
    const allTicketsAfter = new Set((await prisma.ticket.findMany({ select: { ticket_id: true } })).map((row) => row.ticket_id.toString()));
    const adminNoteItems: any[] = adminNotes.data?.notifications || [];
    assert(
      adminNoteItems.every((item) => {
        const m = String(item.link || '').match(/\/scp\/tickets\/([^/?#]+)/);
        return !m || allTicketsAfter.has(decodeURIComponent(m[1]));
      }),
      'Admin notifications still contain a missing-ticket link',
      adminNoteItems,
    );
    const pendingNotifications = await prisma.notification.findMany({
      orderBy: { id: 'asc' },
      select: { id: true, recipient_type: true, recipient_id: true, ticket_id: true, ticket_number: true, type: true, title: true },
    });
    results.afterAdminNotificationList = {
      adminReturned: adminNoteItems.map((n) => ({ id: n.id, title: n.title, link: n.link, ticketNumber: n.ticketNumber })),
      remainingCount: pendingNotifications.length,
      remaining: pendingNotifications,
    };
    assert(pendingNotifications.length === 8, 'Expected global stale-notification cleanup to leave 8 valid notifications', pendingNotifications);
    assert(
      pendingNotifications.every((n) => n.ticket_id === null || n.ticket_id === 17n),
      'Unexpected stale notifications remain after cleanup',
      pendingNotifications,
    );

    // 2. Client login and notification list
    const clientLogin = await rawRequest('POST', '/users/login', {
      body: { email: 'chalageta21@gmail.com', password: '12345678@A' },
    });
    assert(clientLogin.status === 200 && clientLogin.token, 'Client login failed', clientLogin);
    clientToken = clientLogin.token!;
    const clientNotes = await rawRequest('GET', '/notifications', { token: clientToken });
    assert(clientNotes.status === 200, 'Client notification list failed', clientNotes);
    assert((clientNotes.data?.notifications || []).length === 0, 'Client still sees stale notifications', clientNotes.data);
    results.clientNotifications = clientNotes.data;

    // 3. Create a temporary ticket as the client (notifications should be generated)
    tempTicketNumber = '';
    const createRes = await rawRequest('POST', '/tickets', {
      token: clientToken,
      body: {
        subject: 'TEMP verification ticket - safe to delete',
        message: 'Temporary verification record for notification cleanup and immutable audit logging. Safe to delete.',
      },
    });
    assert(createRes.status === 201 && createRes.data?.ticket?.number, 'Temporary ticket creation failed', createRes);
    tempTicketNumber = String(createRes.data.ticket.number);
    const tempTicketRow = await prisma.ticket.findUnique({ where: { number: tempTicketNumber } });
    assert(tempTicketRow, 'Temporary ticket row not found in database', tempTicketNumber);
    tempTicketId = tempTicketRow!.ticket_id;
    const tempNotifications = await prisma.notification.findMany({
      where: { OR: [{ ticket_id: tempTicketId }, { ticket_number: tempTicketNumber }] },
      select: { id: true, recipient_type: true, recipient_id: true, title: true },
    });
    assert(tempNotifications.length > 0, 'Temporary ticket did not generate any notifications', tempTicketNumber);
    results.tempTicketCreated = { id: String(tempTicketId), number: tempTicketNumber, notificationCount: tempNotifications.length };

    // 4. Delete the temporary ticket as admin
    const deleteRes = await rawRequest('DELETE', `/tickets/${encodeURIComponent(tempTicketNumber)}`, { token: adminToken });
    assert(deleteRes.status === 200 && deleteRes.data?.deleted === true, 'Temporary ticket deletion failed', deleteRes);
    const ticketGone = await prisma.ticket.findUnique({ where: { number: tempTicketNumber } });
    assert(!ticketGone, 'Temporary ticket still exists after delete', tempTicketNumber);
    const leftoverNotifications = await prisma.notification.findMany({
      where: { OR: [{ ticket_id: tempTicketId }, { ticket_number: tempTicketNumber }] },
      select: { id: true, recipient_type: true, recipient_id: true, title: true, link: true },
    });
    assert(leftoverNotifications.length === 0, 'Notifications for deleted ticket remain in database', leftoverNotifications);
    results.tempTicketDelete = { deleteResponse: deleteRes.data, leftoverNotifications };

    const adminNotesAfterDelete = await rawRequest('GET', '/notifications', { token: adminToken });
    assert(adminNotesAfterDelete.status === 200, 'Admin notifications after delete failed', adminNotesAfterDelete);
    const staleLinks = (adminNotesAfterDelete.data?.notifications || []).filter((item: any) => String(item.link || '').includes(tempTicketNumber) || String(item.title || '').includes(tempTicketNumber));
    assert(staleLinks.length === 0, 'Deleted ticket notification still returned by API', staleLinks);
    const clientNotesAfterDelete = await rawRequest('GET', '/notifications', { token: clientToken });
    assert(clientNotesAfterDelete.status === 200, 'Client notifications after delete failed', clientNotesAfterDelete);
    const clientStale = (clientNotesAfterDelete.data?.notifications || []).filter((item: any) => String(item.title || '').includes(tempTicketNumber) || String(item.link || '').includes(tempTicketNumber));
    assert(clientStale.length === 0, 'Deleted ticket notification still returned to client', clientStale);
    results.afterDeleteNotifications = {
      adminUnread: adminNotesAfterDelete.data?.unreadCount,
      adminCount: (adminNotesAfterDelete.data?.notifications || []).length,
      clientUnread: clientNotesAfterDelete.data?.unreadCount,
      clientCount: (clientNotesAfterDelete.data?.notifications || []).length,
    };

    // 5. Immutable audit log was recorded with actor details
    const auditRows = await prisma.syslog.findMany({
      where: { logger: 'audit.ticket.delete' },
      orderBy: { log_id: 'desc' },
      take: 5,
    });
    const tempAudit = auditRows.find((row) => row.title.includes(tempTicketNumber) || row.log.includes(tempTicketNumber));
    assert(tempAudit, 'Immutable ticket deletion audit log was not created', auditRows);
    tempAuditLogId = tempAudit!.log_id;
    assert(tempAudit!.log.includes('admin@gmail.com') && tempAudit!.log.includes('Staff ID: 2') && tempAudit!.log.includes('Helpdesk Administrator'), 'Audit log missing deleter details', tempAudit!.log);
    results.auditLog = {
      id: String(tempAudit!.log_id),
      type: String(tempAudit!.log_type),
      logger: tempAudit!.logger,
      title: tempAudit!.title,
      ip: tempAudit!.ip_address,
      log: tempAudit!.log,
    };

    const logsList = await rawRequest('GET', '/admin/logs?limit=200&sort=date&order=desc', { token: adminToken });
    assert(logsList.status === 200, 'Admin logs list failed', logsList);
    const listedAudit = (logsList.data?.logs || []).find((log: any) => log.id === String(tempAuditLogId));
    assert(listedAudit && listedAudit.immutable === true, 'Immutable audit entry not returned with immutable flag', listedAudit);
    const logsGet = await rawRequest('GET', `/admin/logs/${String(tempAuditLogId)}`, { token: adminToken });
    assert(logsGet.status === 200 && logsGet.data?.immutable === true, 'Single immutable audit log fetch failed', logsGet);
    results.immutableLogView = { listed: { id: listedAudit.id, immutable: listedAudit.immutable, logger: listedAudit.logger, title: listedAudit.title }, single: { id: logsGet.data.id, immutable: logsGet.data.immutable } };

    // 6. Deletion protections (single delete, mass delete)
    const deleteImmutable = await rawRequest('DELETE', `/admin/logs/${String(tempAuditLogId)}`, { token: adminToken });
    assert(deleteImmutable.status === 403, 'Immutable audit log single delete was not refused', deleteImmutable);
    assert(String(deleteImmutable.data?.message || '').toLowerCase().includes('immutable'), 'Unexpected single-delete refusal message', deleteImmutable.data);
    results.singleDeleteRefusal = { status: deleteImmutable.status, message: deleteImmutable.data?.message };

    const tempLog1 = await prisma.syslog.create({
      data: {
        log_type: 'DEBUG',
        title: 'TEMP verification log for delete protection',
        log: 'Temporary non-immutable log used to verify immutable mass-delete protection. Safe to delete.',
        logger: 'verify.temp',
        ip_address: '127.0.0.1',
        created: new Date(),
        updated: new Date(),
      },
    });
    const massMixed = await rawRequest('POST', '/admin/logs/mass-delete', {
      token: adminToken,
      body: { ids: [String(tempAuditLogId), String(tempLog1.log_id)] },
    });
    assert(massMixed.status === 403, 'Mixed mass-delete including immutable log was not refused', massMixed);
    const auditStillThere = await prisma.syslog.findUnique({ where: { log_id: tempAuditLogId } });
    const tempLog1StillThere = await prisma.syslog.findUnique({ where: { log_id: tempLog1.log_id } });
    assert(auditStillThere && tempLog1StillThere, 'Mass-delete refusal should not delete any log entries', { auditStillThere, tempLog1StillThere });
    results.mixedMassDeleteRefusal = { status: massMixed.status, message: massMixed.data?.message, auditStillExists: Boolean(auditStillThere), otherLogStillExists: Boolean(tempLog1StillThere) };

    const massOnlyImmutable = await rawRequest('POST', '/admin/logs/mass-delete', {
      token: adminToken,
      body: { ids: [String(tempAuditLogId)] },
    });
    assert(massOnlyImmutable.status === 403, 'Mass-delete of immutable log alone was not refused', massOnlyImmutable);
    results.immutableMassDeleteRefusal = { status: massOnlyImmutable.status, message: massOnlyImmutable.data?.message };

    // Normal deletion still works for non-immutable temporary log
    const deleteTemp1 = await rawRequest('DELETE', `/admin/logs/${String(tempLog1.log_id)}`, { token: adminToken });
    assert(deleteTemp1.status === 200 && deleteTemp1.data?.success === true, 'Normal single log deletion failed', deleteTemp1);
    const massTemp2 = await prisma.syslog.create({
      data: {
        log_type: 'DEBUG',
        title: 'TEMP verification log for mass delete success',
        log: 'Temporary non-immutable log used to verify normal mass delete. Safe to delete.',
        logger: 'verify.temp',
        ip_address: '127.0.0.1',
        created: new Date(),
        updated: new Date(),
      },
    });
    const massOk = await rawRequest('POST', '/admin/logs/mass-delete', {
      token: adminToken,
      body: { ids: [String(massTemp2.log_id)] },
    });
    assert(massOk.status === 201 && massOk.data?.deleted === 1, 'Normal mass delete failed', massOk);
    results.normalDeletePaths = { single: deleteTemp1.data, mass: massOk.data };

    // 7. Purge endpoints exclude immutable audit row even when it is old enough to purge
    const oldDate = new Date('2020-01-15T00:00:00.000Z');
    await prisma.syslog.update({ where: { log_id: tempAuditLogId }, data: { created: oldDate, updated: oldDate } });
    const oldNormal1 = await prisma.syslog.create({
      data: {
        log_type: 'DEBUG',
        title: 'TEMP verification old log for system logs purge',
        log: 'Temporary old non-immutable log. Safe to purge.',
        logger: 'verify.temp.old1',
        ip_address: '127.0.0.1',
        created: oldDate,
        updated: oldDate,
      },
    });
    const purge1 = await rawRequest('POST', '/admin/logs/purge', { token: adminToken });
    assert(purge1.status === 201, 'System logs purge endpoint failed', purge1);
    assert((await prisma.syslog.findUnique({ where: { log_id: oldNormal1.log_id } })) === null, 'Old non-immutable log was not purged by /admin/logs/purge', purge1.data);
    assert(await prisma.syslog.findUnique({ where: { log_id: tempAuditLogId } }), 'Immutable audit log was deleted by /admin/logs/purge', purge1.data);

    const oldNormal2 = await prisma.syslog.create({
      data: {
        log_type: 'DEBUG',
        title: 'TEMP verification old log for system settings purge',
        log: 'Temporary old non-immutable log. Safe to purge.',
        logger: 'verify.temp.old2',
        ip_address: '127.0.0.1',
        created: oldDate,
        updated: oldDate,
      },
    });
    const purge2 = await rawRequest('POST', '/admin/system-settings/purge-logs', { token: adminToken });
    assert(purge2.status === 201, 'System settings purge logs endpoint failed', purge2);
    assert((await prisma.syslog.findUnique({ where: { log_id: oldNormal2.log_id } })) === null, 'Old non-immutable log was not purged by /admin/system-settings/purge-logs', purge2.data);
    assert(await prisma.syslog.findUnique({ where: { log_id: tempAuditLogId } }), 'Immutable audit log was deleted by /admin/system-settings/purge-logs', purge2.data);
    results.purgeExclusion = { logsPurge: purge1.data, settingsPurge: purge2.data, immutableStillExists: true };

    // 8. Non-admin agent cannot access system logs, but authorization probe reports no access
    const suffix = String(Date.now()).slice(-8);
    const tempStaff = await prisma.staff.create({
      data: {
        username: `tmp${suffix}`,
        email: `temp-agent-${suffix}@example.com`,
        firstname: 'Temp',
        lastname: 'Agent',
        passwd: encodePassword('VerifyPass123!'),
        isadmin: 0,
        isactive: 1,
        dept_id: 0,
        role_id: 0,
        backend: 'react',
      },
    });
    tempStaffId = tempStaff.staff_id;
    const agentLogin = await rawRequest('POST', '/staff/login', {
      body: { email: tempStaff.email, password: 'VerifyPass123!' },
    });
    assert(agentLogin.status === 200 && agentLogin.token && agentLogin.data?.user?.role === 'agent', 'Temporary agent login failed', agentLogin);
    const agentToken = agentLogin.token!;
    const agentProbe = await rawRequest('GET', '/admin/logs/authorization', { token: agentToken });
    assert(agentProbe.status === 200 && agentProbe.data?.authorized === false && agentProbe.data?.canView === false, 'Agent authorization probe should deny access', agentProbe);
    const agentList = await rawRequest('GET', '/admin/logs', { token: agentToken });
    assert([401, 403].includes(agentList.status), 'Agent was able to list system logs', agentList);
    const agentGet = await rawRequest('GET', `/admin/logs/${String(tempAuditLogId)}`, { token: agentToken });
    assert([401, 403].includes(agentGet.status), 'Agent was able to read immutable audit log', agentGet);
    const agentDelete = await rawRequest('DELETE', `/admin/logs/${String(tempAuditLogId)}`, { token: agentToken });
    assert([401, 403].includes(agentDelete.status), 'Agent was able to call log delete endpoint', agentDelete);
    results.agentAccess = {
      probe: { status: agentProbe.status, authorized: agentProbe.data?.authorized, canView: agentProbe.data?.canView, reason: agentProbe.data?.reason },
      listStatus: agentList.status,
      getStatus: agentGet.status,
      deleteStatus: agentDelete.status,
    };

    results.initialNotificationCount = initial.notificationIds.length;
    results.initialSyslogCount = initial.syslogIds.length;
    results.finalNotificationCountBeforeCleanup = await prisma.notification.count();
    results.finalSyslogCountBeforeCleanup = await prisma.syslog.count();
    console.log('VERIFICATION_OK');
    console.log(JSON.stringify(results, (_k, v) => (typeof v === 'bigint' ? v.toString() : v), 2));
  } finally {
    // Cleanup any temporary verification records only; preserve real DB rows.
    try {
      if (tempTicketNumber && adminToken) {
        const stillThere = await prisma.ticket.findUnique({ where: { number: tempTicketNumber } });
        if (stillThere) await rawRequest('DELETE', `/tickets/${encodeURIComponent(tempTicketNumber)}`, { token: adminToken });
      }
      if (tempTicketId !== null || tempTicketNumber) {
        await prisma.notification.deleteMany({
          where: {
            OR: [
              ...(tempTicketId !== null ? [{ ticket_id: tempTicketId }] : []),
              ...(tempTicketNumber ? [{ ticket_number: tempTicketNumber }] : []),
            ],
          },
        });
      }
      if (tempStaffId !== null) {
        await prisma.staffDeptAccess.deleteMany({ where: { staff_id: tempStaffId } });
        await prisma.staff.deleteMany({ where: { staff_id: tempStaffId } });
      }
      const newSyslogs = (await prisma.syslog.findMany({ select: { log_id: true } }))
        .map((row) => row.log_id)
        .filter((id) => !initial.syslogIds.some((initialId) => initialId === id));
      if (newSyslogs.length) await prisma.syslog.deleteMany({ where: { log_id: { in: newSyslogs } } });
      const newSessions = (await prisma.session.findMany({ select: { session_id: true } }))
        .map((row) => row.session_id)
        .filter((id) => !initial.sessionIds.includes(id));
      if (newSessions.length) await prisma.session.deleteMany({ where: { session_id: { in: newSessions } } });
      console.log('CLEANUP_DONE');
    } catch (cleanupError) {
      console.error('CLEANUP_FAILED', cleanupError);
      process.exitCode = 1;
    } finally {
      await prisma.$disconnect();
    }
  }
}

main().catch((error) => {
  console.error('VERIFICATION_FAILED');
  console.error(error);
  process.exitCode = 1;
});
