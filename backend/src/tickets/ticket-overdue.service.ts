import { Inject, Injectable, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { NotificationsService } from '../notifications/notifications.service';
import { SlaScheduleService } from './sla-schedule.service';

const CHECK_INTERVAL_MS = 60 * 1000;

/**
 * osTicket marks a ticket overdue when it is still open after its due date.
 * The due date is the agent's explicit due date when present, otherwise the
 * SLA deadline stored in est_duedate.
 */
@Injectable()
export class TicketOverdueService implements OnModuleInit, OnModuleDestroy {
  private timer: ReturnType<typeof setInterval> | null = null;
  private running = false;

  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(NotificationsService) private readonly notifications: NotificationsService,
    @Inject(SlaScheduleService) private readonly slaSchedule: SlaScheduleService,
  ) {}

  onModuleInit() {
    void this.run();
    this.timer = setInterval(() => void this.run(), CHECK_INTERVAL_MS);
    this.timer.unref?.();
  }

  onModuleDestroy() {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  async run() {
    if (this.running) return { updated: 0 };
    this.running = true;
    try {
      const statuses = await this.prisma.ticketStatus.findMany({ select: { id: true, state: true, name: true } });
      const openStatusIds = statuses
        .filter((status) => String(status.state || status.name || '').toLowerCase() !== 'closed')
        .map((status) => status.id);
      if (!openStatusIds.length) return { updated: 0 };

      const now = new Date();
      const rows = await this.prisma.ticket.findMany({
        where: {
          status_id: { in: openStatusIds },
          isoverdue: 0,
          OR: [{ duedate: { not: null } }, { est_duedate: { not: null } }, { sla_id: { gt: 0 } }],
        },
        orderBy: { ticket_id: 'asc' },
        take: 250,
      });

      let updated = 0;
      for (const row of rows) {
        const calculatedEstDue = Number(row.sla_id) > 0
          ? await this.slaSchedule.estimateDueDate({
              slaId: row.sla_id,
              start: row.sla_start ?? row.created,
              departmentId: row.dept_id,
            })
          : null;
        const estDueChanged = calculatedEstDue
          && (!row.est_duedate || row.est_duedate.getTime() !== calculatedEstDue.getTime());
        const estDue = calculatedEstDue || row.est_duedate;
        const due = row.duedate && estDue
          ? (row.duedate.getTime() > estDue.getTime() ? row.duedate : estDue)
          : (row.duedate || estDue);
        if (!due || due.getTime() > now.getTime()) {
          if (estDueChanged) {
            await this.prisma.ticket.update({
              where: { ticket_id: row.ticket_id },
              data: { est_duedate: calculatedEstDue, updated: now },
            });
          }
          continue;
        }
        await this.prisma.ticket.update({
          where: { ticket_id: row.ticket_id },
          data: {
            isoverdue: 1,
            overdue_at: row.overdue_at ?? now,
            ...(estDueChanged ? { est_duedate: calculatedEstDue } : {}),
            updated: now,
          },
        });
        await this.logOverdueEvent(row.ticket_id, now);
        await this.notifications.notifyTicketOverdue(row.ticket_id, due);
        updated += 1;
      }
      return { updated };
    } finally {
      this.running = false;
    }
  }

  private async logOverdueEvent(ticketId: bigint, timestamp: Date) {
    try {
      const thread = await this.prisma.thread.findUnique({
        where: { object_id_object_type: { object_id: ticketId, object_type: 'T' } },
      });
      if (!thread) return;
      await this.prisma.threadEvent.create({
        data: {
          thread_id: thread.id,
          thread_type: 'T',
          event_id: 8n,
          username: 'SYSTEM',
          timestamp,
        },
      });
    } catch {
      // An overdue marker is still useful even if the timeline cannot be written.
    }
  }
}
