import { Injectable } from '@nestjs/common';
import { PrismaClient } from '@prisma/client';
import { randomBytes, scryptSync } from 'node:crypto';

function isPrismaUniqueConstraintError(error: unknown): error is { code: string } {
  return typeof error === 'object' && error !== null && 'code' in error && (error as { code?: unknown }).code === 'P2002';
}

function databaseUrl() {
  const value = process.env.DATABASE_URL;
  if (!value) throw new Error('DATABASE_URL is required. Configure PostgreSQL before starting the API.');
  const url = new URL(value);
  url.searchParams.set('schema', 'osticket');
  return url.toString();
}

@Injectable()
export class PrismaService extends PrismaClient {
  constructor() {
    super({ datasources: { db: { url: databaseUrl() } } });
  }

  async onModuleInit() {
    await this.$connect();
    const email = (process.env.BOOTSTRAP_ADMIN_EMAIL || '').trim().toLowerCase();
    const password = process.env.BOOTSTRAP_ADMIN_PASSWORD || '';
    if (!email || !password) return;

    const existing = await this.staff.findFirst({ where: { email: { equals: email, mode: 'insensitive' } } });
    if (existing) return;

    const salt = randomBytes(16);
    const encoded = 'scrypt$' + salt.toString('base64url') + '$' + scryptSync(password, salt, 64).toString('base64url');
    const name = process.env.BOOTSTRAP_ADMIN_NAME || 'Administrator';
    const [firstname, ...lastname] = name.split(' ');
    try {
      await this.staff.create({
        data: {
        username: email.slice(0, 32),
        email,
        firstname,
        lastname: lastname.join(' '),
        passwd: encoded,
        backend: 'local',
        issuperadmin: 1,
        isactive: 1,
        extra: JSON.stringify({ authVersion: 0 }),
        created: new Date(),
        updated: new Date(),
        },
      });
      console.log('Created initial super administrator account for ' + email);
    } catch (error) {
      // Another API instance may have created the bootstrap account after the
      // lookup above. Treat that race as success so startup remains available.
      if (isPrismaUniqueConstraintError(error)) {
        const account = await this.staff.findFirst({
          where: { email: { equals: email, mode: 'insensitive' } },
          select: { staff_id: true },
        });
        if (account) return;
        console.warn('Bootstrap administrator was not created because a unique staff key already exists. API startup will continue.');
        return;
      }
      throw error;
    }
  }

  async onModuleDestroy() {
    await this.$disconnect();
  }
}
