import { Inject, Injectable, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { NotificationsService } from './notifications.service';

const CHECK_INTERVAL_MS = 60 * 1000;

@Injectable()
export class NotificationSchedulerService implements OnModuleInit, OnModuleDestroy {
  private timer: ReturnType<typeof setInterval> | null = null;
  private running = false;

  constructor(@Inject(NotificationsService) private readonly notifications: NotificationsService) {}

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
    if (this.running) return { notified: 0 };
    this.running = true;
    try {
      const notified = await this.notifications.sweepDeadlines();
      return { notified };
    } catch (error) {
      console.warn('[notifications] deadline sweep failed', error);
      return { notified: 0 };
    } finally {
      this.running = false;
    }
  }
}
