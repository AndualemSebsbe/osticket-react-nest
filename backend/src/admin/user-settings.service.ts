import { BadRequestException, Inject, Injectable } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { ApiSecurityService } from '../common/api-security.service';

const CORE = 'core';
const USER_KEYS = [
  'client_name_format',
  'client_avatar',
  'clients_only',
  'client_registration',
  'client_passwd_policy',
  'client_max_logins',
  'client_login_timeout',
  'client_session_timeout',
  'allow_auth_tokens',
  'client_verify_email',
] as const;

type UserConfigKey = (typeof USER_KEYS)[number];

const NAME_FORMATS = [
  { value: 'original', label: 'Original (As Entered)' },
  { value: 'last', label: 'Last, First' },
  { value: 'lastfirst', label: 'LastFirst' },
  { value: 'legal', label: 'First M. Last' },
  { value: 'full', label: 'First Middle Last' },
  { value: 'short', label: 'First Last' },
  { value: 'shortformal', label: 'F. Last' },
  { value: 'shortfirst', label: 'First L.' },
  { value: 'first', label: 'First' },
];

const AVATAR_SOURCES = [
  { value: 'none', label: 'Nothing', group: '' },
  { value: 'initials', label: 'Initials', group: '' },
  { value: 'gravatar.mm', label: 'Gravatar / Mystery Man', group: 'Gravatar' },
  { value: 'gravatar.identicon', label: 'Gravatar / Identicon', group: 'Gravatar' },
  { value: 'gravatar.monsterid', label: 'Gravatar / MonsterID', group: 'Gravatar' },
  { value: 'gravatar.wavatar', label: 'Gravatar / Wavatar', group: 'Gravatar' },
  { value: 'gravatar.retro', label: 'Gravatar / Retro', group: 'Gravatar' },
];

const REGISTRATION_METHODS = [
  { value: 'disabled', label: 'Disabled — All users are guests' },
  { value: 'public', label: 'Public — Anyone can register' },
  { value: 'closed', label: 'Private — Only agents can register users' },
] as const;

const PASSWORD_POLICIES = [
  { value: '', label: '— All Active Policies —' },
  { value: 'basic', label: 'Basic (minimum 8 characters)' },
  { value: 'strong', label: 'Strong (mixed case, numbers & symbols)' },
];

const USER_TEMPLATE_DEFS = [
  {
    type: 'access-link',
    title: 'Guest Ticket Access',
    defaultName: 'Ticket Access Link',
    defaultNotes: 'Template for the ticket access link sent to clients in guest-only systems when a ticket number and email address are provided.',
  },
  {
    type: 'banner-client',
    title: 'Sign-In Page',
    defaultName: 'Sign in to %{company.name}',
    defaultNotes: 'The banner and message displayed to users on the client portal sign-in page.',
  },
  {
    type: 'pwreset-client',
    title: 'Password Reset Email',
    defaultName: 'Reset your password',
    defaultNotes: 'Template sent to clients when they use the "Forgot My Password" feature on the sign-in page.',
  },
  {
    type: 'registration-confirm',
    title: 'Please Confirm Email Address Page',
    defaultName: 'Account confirmation required',
    defaultNotes: 'The page presented to a user right after they register for a new account, asking them to verify their email address.',
  },
  {
    type: 'registration-client',
    title: 'Account Confirmation Email',
    defaultName: 'Welcome to the Support Center',
    defaultNotes: 'The email sent to clients with an activation link when an account is created for them or registered through the portal.',
  },
  {
    type: 'registration-thanks',
    title: 'Account Confirmed Page',
    defaultName: 'Account confirmed!',
    defaultNotes: 'The landing page shown to the user after they successfully confirm their account email address.',
  },
] as const;

type UserTemplateType = (typeof USER_TEMPLATE_DEFS)[number]['type'];

function boolValue(value: unknown, fallback = false) {
  if (value === null || value === undefined || value === '') return fallback;
  const normalized = String(value).trim().toLowerCase();
  return ['1', 'on', 'true', 'yes', 'enabled'].includes(normalized);
}

function intValue(value: unknown, fallback: number) {
  const parsed = Number(value);
  return Number.isInteger(parsed) ? parsed : fallback;
}

@Injectable()
export class UserSettingsService {
  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(ApiSecurityService) private readonly security: ApiSecurityService,
  ) {}

  private async legacySettings() {
    const row = await this.prisma.config
      .findUnique({
        where: { namespace_key: { namespace: 'react_app_state', key: 'settings' } },
      })
      .catch(() => null);
    if (!row) return {} as Record<string, any>;
    try {
      const parsed = JSON.parse(row.value || '{}');
      return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
    } catch {
      return {} as Record<string, any>;
    }
  }

  private async loadTemplates() {
    const types = USER_TEMPLATE_DEFS.map((d) => d.type);
    const rows = await this.prisma.content.findMany({
      where: { type: { in: [...types] } },
      orderBy: [{ isactive: 'desc' }, { updated: 'desc' }],
    });

    const byType = new Map<string, (typeof rows)[number]>();
    for (const row of rows) {
      if (!byType.has(row.type)) {
        byType.set(row.type, row);
      }
    }

    return USER_TEMPLATE_DEFS.map((def) => {
      const row = byType.get(def.type);
      const rawNotes = row?.notes?.trim() || def.defaultNotes;
      const summary = rawNotes.split('. ')[0] + (rawNotes.includes('. ') ? '.' : '');
      return {
        type: def.type,
        title: def.title,
        id: row ? String(row.id) : null,
        name: row?.name || def.defaultName,
        body: row?.body || '',
        notes: rawNotes,
        summary,
        isActive: row ? Boolean(row.isactive) : true,
        updated: row?.updated ? row.updated.toISOString() : null,
      };
    });
  }

  async getSettings() {
    const [configRows, legacy, templates] = await Promise.all([
      this.prisma.config.findMany({
        where: { namespace: CORE, key: { in: [...USER_KEYS] } },
      }),
      this.legacySettings(),
      this.loadTemplates(),
    ]);

    const config = new Map<string, string>(configRows.map((row) => [row.key, row.value]));

    const rawReg = String(config.get('client_registration') || legacy.registrationMode || 'public');
    const clientRegistration: 'disabled' | 'public' | 'closed' = ['disabled', 'public', 'closed'].includes(rawReg)
      ? (rawReg as 'disabled' | 'public' | 'closed')
      : 'public';

    const rawNameFormat = String(config.get('client_name_format') || 'original');
    const clientNameFormat = NAME_FORMATS.some((f) => f.value === rawNameFormat) ? rawNameFormat : 'original';

    const rawAvatar = String(config.get('client_avatar') || 'gravatar.mm');
    const clientAvatar = AVATAR_SOURCES.some((a) => a.value === rawAvatar) ? rawAvatar : 'gravatar.mm';

    const rawPolicy = String(config.get('client_passwd_policy') ?? '').trim();
    const clientPasswdPolicy = PASSWORD_POLICIES.some((p) => p.value === rawPolicy) ? rawPolicy : '';

    return {
      values: {
        clientNameFormat,
        clientAvatar,
        clientsOnly: boolValue(config.get('clients_only'), false),
        clientRegistration,
        clientPasswdPolicy,
        clientMaxLogins: Math.min(10, Math.max(1, intValue(config.get('client_max_logins'), 4))),
        clientLoginTimeout: Math.min(10, Math.max(1, intValue(config.get('client_login_timeout'), 2))),
        clientSessionTimeout: Math.max(0, intValue(config.get('client_session_timeout'), 30)),
        allowAuthTokens: boolValue(config.get('allow_auth_tokens'), true),
        clientVerifyEmail: boolValue(
          config.get('client_verify_email'),
          legacy.verifyEmail !== undefined ? Boolean(legacy.verifyEmail) : true,
        ),
      },
      options: {
        nameFormats: NAME_FORMATS,
        avatarSources: AVATAR_SOURCES,
        registrationMethods: REGISTRATION_METHODS,
        passwordPolicies: PASSWORD_POLICIES,
      },
      templates,
    };
  }

  async saveSettings(input: any) {
    if (!input || typeof input !== 'object') {
      throw new BadRequestException('Invalid user settings payload.');
    }

    const clientNameFormat = String(input.clientNameFormat || 'original').trim();
    if (!NAME_FORMATS.some((f) => f.value === clientNameFormat)) {
      throw new BadRequestException('Invalid name format selected.');
    }

    const clientAvatar = String(input.clientAvatar || 'gravatar.mm').trim();
    if (!AVATAR_SOURCES.some((a) => a.value === clientAvatar)) {
      throw new BadRequestException('Invalid avatar source selected.');
    }

    const clientRegistration = String(input.clientRegistration || 'public').trim();
    if (!['disabled', 'public', 'closed'].includes(clientRegistration)) {
      throw new BadRequestException('Invalid registration method selected.');
    }

    const clientPasswdPolicy = String(input.clientPasswdPolicy ?? '').trim();
    if (!PASSWORD_POLICIES.some((p) => p.value === clientPasswdPolicy)) {
      throw new BadRequestException('Invalid password policy selected.');
    }

    const clientMaxLogins = Number(input.clientMaxLogins);
    if (!Number.isInteger(clientMaxLogins) || clientMaxLogins < 1 || clientMaxLogins > 10) {
      throw new BadRequestException('User Excessive Logins must be between 1 and 10 failed attempts.');
    }

    const clientLoginTimeout = Number(input.clientLoginTimeout);
    if (!Number.isInteger(clientLoginTimeout) || clientLoginTimeout < 1 || clientLoginTimeout > 10) {
      throw new BadRequestException('Lockout duration must be between 1 and 10 minutes.');
    }

    const clientSessionTimeout = Number(input.clientSessionTimeout);
    if (!Number.isInteger(clientSessionTimeout) || clientSessionTimeout < 0 || clientSessionTimeout > 10080) {
      throw new BadRequestException('User Session Timeout must be a whole number of minutes (0 to 10080).');
    }

    const clientsOnly = Boolean(input.clientsOnly);
    const allowAuthTokens = Boolean(input.allowAuthTokens);
    const clientVerifyEmail = Boolean(input.clientVerifyEmail);

    const updates: Record<UserConfigKey, string> = {
      client_name_format: clientNameFormat,
      client_avatar: clientAvatar,
      clients_only: clientsOnly ? '1' : '0',
      client_registration: clientRegistration,
      client_passwd_policy: clientPasswdPolicy,
      client_max_logins: String(clientMaxLogins),
      client_login_timeout: String(clientLoginTimeout),
      client_session_timeout: String(clientSessionTimeout),
      allow_auth_tokens: allowAuthTokens ? '1' : '0',
      client_verify_email: clientVerifyEmail ? '1' : '0',
    };

    const now = new Date();
    const legacy = await this.legacySettings();
    const mergedLegacy = {
      ...legacy,
      registrationMode: clientRegistration,
      verifyEmail: clientVerifyEmail,
    };

    await this.prisma.$transaction([
      ...Object.entries(updates).map(([key, value]) =>
        this.prisma.config.upsert({
          where: { namespace_key: { namespace: CORE, key } },
          update: { value, updated: now },
          create: { namespace: CORE, key, value, updated: now },
        }),
      ),
      this.prisma.config.upsert({
        where: { namespace_key: { namespace: 'react_app_state', key: 'settings' } },
        update: { value: JSON.stringify(mergedLegacy), updated: now },
        create: { namespace: 'react_app_state', key: 'settings', value: JSON.stringify(mergedLegacy), updated: now },
      }),
    ]);

    this.security.invalidateConfigCache();
    await this.security.resyncClientSessionTimeouts(clientSessionTimeout);

    return this.getSettings();
  }

  async saveTemplate(type: string, input: any) {
    const def = USER_TEMPLATE_DEFS.find((d) => d.type === (type as UserTemplateType));
    if (!def) {
      throw new BadRequestException(`Unknown user template type "${type}".`);
    }
    if (!input || typeof input !== 'object') {
      throw new BadRequestException('Invalid template payload.');
    }

    const name = String(input.name ?? '').trim();
    if (!name) {
      throw new BadRequestException('Template name / subject is required.');
    }
    const body = String(input.body ?? '');
    const notes = String(input.notes ?? '').trim() || def.defaultNotes;
    const isactive = input.isActive === undefined ? 1 : input.isActive ? 1 : 0;
    const now = new Date();

    const existing = await this.prisma.content.findFirst({
      where: { type: def.type },
      orderBy: [{ isactive: 'desc' }, { updated: 'desc' }],
    });

    if (existing) {
      await this.prisma.content.update({
        where: { id: existing.id },
        data: { name, body, notes, isactive, updated: now },
      });
    } else {
      await this.prisma.content.create({
        data: {
          type: def.type,
          name,
          body,
          notes,
          isactive,
          created: now,
          updated: now,
        },
      });
    }

    return this.loadTemplates();
  }
}
