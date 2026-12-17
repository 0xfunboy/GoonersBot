import { describe, expect, it, vi } from 'vitest';
import type { EmailConfig } from '../src/config/index.js';
import type { EmailDirection, EmailMessageDoc } from '../src/domain/entities.js';
import {
  BUILTIN_CAPABILITY_IDS,
  CORTEX_CAPABILITY_IDS,
} from '../src/companion/capabilities/catalog.js';
import { AgentRuntime, type AgentRuntimeInput } from '../src/services/agentRuntime.js';
import {
  EmailService,
  type EmailStore,
  type ImapClientLike,
  type SmtpTransportLike,
} from '../src/services/email.js';
import type { EmailMessageRecord } from '../src/storage/repositories/emails.js';

function emailConfig(overrides: Partial<EmailConfig> = {}): EmailConfig {
  return {
    enabled: true,
    canReceive: true,
    canSend: true,
    address: 'gooneuro@example.test',
    displayName: 'Gooneuro',
    imap: {
      host: 'imap.example.test',
      port: 993,
      secure: true,
      user: 'gooneuro@example.test',
      pass: 'imap-secret',
    },
    smtp: {
      host: 'smtp.example.test',
      port: 465,
      secure: true,
      user: 'gooneuro@example.test',
      pass: 'smtp-secret',
    },
    pollIntervalSeconds: 120,
    auditHandle: '@owner',
    auditChatId: 999000111,
    ...overrides,
  };
}

class MemoryEmailStore implements EmailStore {
  readonly rows: EmailMessageRecord[] = [];
  private seq = 1;

  async recordIfNew(
    doc: Omit<EmailMessageDoc, 'createdAt'>,
  ): Promise<{ inserted: boolean; record: EmailMessageRecord | null }> {
    const existing = this.rows.find(
      (r) => r.direction === doc.direction && r.messageId === doc.messageId,
    );
    if (existing) return { inserted: false, record: existing };
    const record: EmailMessageRecord = {
      ...doc,
      _id: String(this.seq++).padStart(24, '0'),
      createdAt: new Date(),
    };
    this.rows.push(record);
    return { inserted: true, record };
  }

  async markAuditNotified(direction: EmailDirection, messageId: string): Promise<void> {
    const hit = this.rows.find((r) => r.direction === direction && r.messageId === messageId);
    if (hit) hit.auditNotifiedAt = new Date();
  }

  async listRecent(limit = 10, direction?: EmailDirection): Promise<EmailMessageRecord[]> {
    return this.rows
      .filter((r) => !direction || r.direction === direction)
      .sort((a, b) => b.receivedAt.getTime() - a.receivedAt.getTime())
      .slice(0, limit);
  }

  async search(query: string, limit = 10): Promise<EmailMessageRecord[]> {
    const q = query.toLowerCase();
    return this.rows
      .filter(
        (r) =>
          r.subject.toLowerCase().includes(q) ||
          r.from.toLowerCase().includes(q) ||
          r.textBody.toLowerCase().includes(q),
      )
      .slice(0, limit);
  }

  async getById(idOrMessageId: string): Promise<EmailMessageRecord | null> {
    return this.rows.find((r) => r._id === idOrMessageId || r.messageId === idOrMessageId) ?? null;
  }

  async maxImapUid(): Promise<number | null> {
    const uids = this.rows
      .filter((r) => r.direction === 'inbound' && typeof r.imapUid === 'number')
      .map((r) => r.imapUid as number);
    return uids.length ? Math.max(...uids) : null;
  }

  async listPendingAudit(limit = 20): Promise<EmailMessageRecord[]> {
    return this.rows.filter((r) => !r.auditNotifiedAt).slice(0, limit);
  }
}

describe('EmailService', () => {
  it('polls IMAP inbox, deduplicates by messageId, skips seen UIDs and sends Telegram copy to @owner', async () => {
    const store = new MemoryEmailStore();
    const rawEmail = [
      'From: Alice <alice@example.org>',
      'To: gooneuro@example.test',
      'Subject: Verifica account',
      'Message-ID: <msg-1@example.org>',
      'Date: Thu, 17 Dec 2026 10:00:00 +0000',
      'Content-Type: text/plain; charset=utf-8',
      '',
      'Ciao Gooneuro, ecco i dettagli.',
    ].join('\r\n');

    const lockRelease = vi.fn();
    const fetchCalls: number[][] = [];
    const imapClient: ImapClientLike = {
      connect: vi.fn(async () => undefined),
      getMailboxLock: vi.fn(async () => ({ release: lockRelease })),
      search: vi.fn(async () => [101]),
      fetch: vi.fn((range) => {
        if (Array.isArray(range)) fetchCalls.push(range);
        return {
          async *[Symbol.asyncIterator]() {
            yield { uid: 101, source: Buffer.from(rawEmail) };
          },
        };
      }),
      logout: vi.fn(async () => undefined),
      close: vi.fn(),
    };

    const sendMessage = vi.fn(async () => ({}));
    const service = new EmailService(emailConfig(), store, undefined, {
      createImapClient: () => imapClient,
    });
    service.attachTelegramApi({ sendMessage: sendMessage as never });

    const first = await service.pollInbox();
    expect(first).toEqual({ fetched: 1, audited: 1 });
    expect(fetchCalls).toEqual([[101]]);
    expect(lockRelease).toHaveBeenCalledTimes(1);
    expect(sendMessage).toHaveBeenCalledTimes(1);
    expect(sendMessage).toHaveBeenCalledWith(
      999000111,
      expect.stringContaining('📥 EMAIL RICEVUTA (Gooneuro)'),
    );
    expect(sendMessage).toHaveBeenCalledWith(
      999000111,
      expect.stringContaining('alice@example.org'),
    );
    expect(store.rows[0]?.auditNotifiedAt).toBeInstanceOf(Date);

    // Second poll sees maxImapUid === 101 and skips fetching UID 101 again.
    const second = await service.pollInbox();
    expect(second).toEqual({ fetched: 0, audited: 0 });
    expect(fetchCalls).toHaveLength(1);
  });

  it('sends SMTP email, audits outbound copy to Telegram, and retries failed audit notifications', async () => {
    const store = new MemoryEmailStore();
    const sendMail = vi.fn(async () => ({ messageId: '<out-1@example.test>' }));
    const smtpTransport: SmtpTransportLike = { sendMail };

    const sendMessage = vi
      .fn()
      .mockRejectedValueOnce(new Error('temporary telegram outage'))
      .mockResolvedValue({ message_id: 42 });

    const service = new EmailService(emailConfig({ canReceive: false }), store, undefined, {
      smtpTransport,
    });
    service.attachTelegramApi({ sendMessage: sendMessage as never });

    const result = await service.sendEmail({
      to: 'bob@example.org',
      subject: 'Saluti da Gooneuro',
      text: 'Test invio email reale.',
    });

    expect(sendMail).toHaveBeenCalledWith(
      expect.objectContaining({
        from: '"Gooneuro" <gooneuro@example.test>',
        to: ['bob@example.org'],
        subject: 'Saluti da Gooneuro',
      }),
    );
    expect(result.audited).toBe(false);
    expect(store.rows[0]?.auditNotifiedAt).toBeNull();

    const retried = await service.flushPendingAudits();
    expect(retried).toBe(1);
    expect(store.rows[0]?.auditNotifiedAt).toBeInstanceOf(Date);
    expect(sendMessage).toHaveBeenLastCalledWith(
      999000111,
      expect.stringContaining('📤 EMAIL INVIATA (Gooneuro)'),
    );
  });

  it('registers email in capability catalog and enforces bot-admin gating for outbound email sends', async () => {
    expect(BUILTIN_CAPABILITY_IDS).toContain('email');
    expect(CORTEX_CAPABILITY_IDS).toContain('email');

    const store = new MemoryEmailStore();
    const sendMail = vi.fn(async () => ({ messageId: '<admin-1@example.test>' }));
    const sendMessage = vi.fn(async () => ({}));
    const emailService = new EmailService(emailConfig({ canReceive: false }), store, undefined, {
      smtpTransport: { sendMail },
    });
    emailService.attachTelegramApi({ sendMessage: sendMessage as never });

    const runtime = new AgentRuntime({
      config: {
        env: { REPETITION_SIMILARITY_THRESHOLD: 0.78 },
        linkMedia: { enabled: false },
        music: { timeoutMs: 30_000 },
        voice: { tts: { timeoutMs: 30_000 } },
      } as never,
      llm: { capabilities: { chat: true } } as never,
      media: { canGenerateImage: false } as never,
      music: { enabled: false } as never,
      video: { enabled: false } as never,
      tts: { enabled: false } as never,
      grounding: { enabled: false, pageAuditEnabled: false } as never,
      knowledge: { enabled: false } as never,
      imageFinder: {} as never,
      imagePrompts: {} as never,
      videoPrompts: {} as never,
      quota: {} as never,
      capabilities: { enabled: false } as never,
      anime: { enabled: false } as never,
      animeArchive: { enabled: false } as never,
      email: emailService,
    });

    const baseInput = {
      request: 'manda una email',
      language: 'italian',
      person: { telegramId: 123, userHandle: '@regular' },
      context: {
        chatId: -100,
        isGroup: true,
        isGroupAdmin: false,
        isBotMentioned: true,
        isReplyToBot: false,
      },
      recentMessages: [],
      allowCapabilityInstall: false,
    } satisfies AgentRuntimeInput;

    const defs = (
      runtime as unknown as { definitions(i: AgentRuntimeInput): Array<{ name: string }> }
    ).definitions(baseInput);
    expect(defs.map((d) => d.name)).toContain('email');

    const regNonAdmin = (
      runtime as unknown as {
        registry(
          i: AgentRuntimeInput,
        ): Record<
          string,
          (ctx: {
            action: { args: Record<string, unknown>; query?: string };
          }) => Promise<{ verified?: boolean; summary: string }>
        >;
      }
    ).registry(baseInput);

    const denied = await regNonAdmin.email!({
      action: {
        args: { intent: 'send', to: 'bob@example.org', subject: 'Hi', body: 'Test' },
      },
    });
    expect(denied.verified).toBe(false);
    expect(sendMail).not.toHaveBeenCalled();

    const regAdmin = (
      runtime as unknown as {
        registry(
          i: AgentRuntimeInput,
        ): Record<
          string,
          (ctx: {
            action: { args: Record<string, unknown>; query?: string };
          }) => Promise<{ verified?: boolean; summary: string }>
        >;
      }
    ).registry({ ...baseInput, allowCapabilityInstall: true });

    const allowed = await regAdmin.email!({
      action: {
        args: { intent: 'send', to: 'bob@example.org', subject: 'Hi', body: 'Test admin' },
      },
    });
    expect(allowed.verified).not.toBe(false);
    expect(sendMail).toHaveBeenCalledTimes(1);
    expect(sendMessage).toHaveBeenCalledWith(999000111, expect.stringContaining('Test admin'));
  });
});
