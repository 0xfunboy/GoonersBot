import { describe, expect, it, vi } from 'vitest';
import { mailCommand } from '../src/telegram/handlers/commands/mail.js';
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
import type { EmailDraft, EmailMessageRecord } from '../src/storage/repositories/emails.js';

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
    ownerTelegramId: 999000111,
    auditHandle: '@owner',
    auditChatId: 999000111,
    ...overrides,
  };
}

const owner = { telegramId: 999000111, userHandle: '@owner' };
const dm = {
  chatId: owner.telegramId,
  isGroup: false,
  isGroupAdmin: false,
  isBotMentioned: false,
  isReplyToBot: false,
};
class MemoryEmailStore implements EmailStore {
  drafts = new Map<string, EmailDraft>();
  readonly bindOwner = vi.fn();
  async saveDraft(draft: EmailDraft) {
    this.drafts.set(draft.token, draft);
  }
  async takeDraft(token: string, id: number, address: string, cancel: boolean) {
    const row = this.drafts.get(token);
    if (
      !row ||
      row.state !== 'draft' ||
      row.expiresAt <= new Date() ||
      row.ownerTelegramId !== id ||
      row.address !== address
    )
      return null;
    row.state = cancel ? 'cancelled' : 'unknown';
    return row;
  }
  async completeDraft(token: string) {
    this.drafts.get(token)!.state = 'sent';
  }
  private claimed = new Set<string>();
  async claimAudit(_direction: EmailDirection, messageId: string) {
    if (this.claimed.has(messageId)) return false;
    this.claimed.add(messageId);
    return true;
  }
  async releaseAudit(_direction: EmailDirection, messageId: string) {
    this.claimed.delete(messageId);
  }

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
      { protect_content: true, link_preview_options: { is_disabled: true } },
    );
    expect(sendMessage).toHaveBeenCalledWith(
      999000111,
      expect.stringContaining('alice@example.org'),
      { protect_content: true, link_preview_options: { is_disabled: true } },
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
      .mockRejectedValueOnce({ error_code: 429 })
      .mockResolvedValue({ message_id: 42 });

    const service = new EmailService(emailConfig({ canReceive: false }), store, undefined, {
      smtpTransport,
    });
    service.attachTelegramApi({ sendMessage: sendMessage as never });

    const draft = await service.prepareDraft(owner, dm, {
      to: 'bob@example.org',
      subject: 'Saluti da Gooneuro',
      text: 'Test invio email reale.',
    });

    expect(sendMail).not.toHaveBeenCalled();
    const result = await service.confirmDraft(owner, dm, draft.token);
    if (typeof result === 'string') throw new Error(result);
    expect(await service.confirmDraft(owner, dm, draft.token)).toBe('expired');
    expect(sendMail).toHaveBeenCalledTimes(1);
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
      { protect_content: true, link_preview_options: { is_disabled: true } },
    );
  });

  it('registers email in capability catalog and denies every mailbox action to group admins and untrusted plans', async () => {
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
    expect(defs.map((d) => d.name)).not.toContain('email');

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
    expect(allowed.verified).toBe(false);
    const read = vi.spyOn(store, 'getById');
    for (const intent of ['read', 'list', 'search']) {
      const result = await regAdmin.email!({ action: { args: { intent, id: 'private' } } });
      expect(result.verified).toBe(false);
    }
    expect(read).not.toHaveBeenCalled();
    expect(sendMail).not.toHaveBeenCalled();
    expect(sendMessage).not.toHaveBeenCalled();
  });

  it('renders a private literal draft and requires an explicit confirmation outside the agent', async () => {
    const store = new MemoryEmailStore();
    const sendMail = vi.fn(async () => ({ messageId: 'smtp' }));
    const email = new EmailService(emailConfig(), store, undefined, {
      smtpTransport: { sendMail },
    });
    email.attachTelegramApi({ sendMessage: vi.fn() });
    const call = (args: string[]) =>
      mailCommand.handle({
        person: owner,
        context: dm,
        services: { email },
        args,
        message: { messageText: '/posta ' + args.join(' ') },
      } as never);
    const draft = await call(['bozza', 'dev@example.org | Oggetto breve | prima\nseconda | fine']);
    expect(draft?.rawText).toContain('prima\nseconda | fine');
    const token = [...store.drafts.keys()][0]!;
    expect(draft?.rawText).toContain('/posta conferma ' + token);
    expect(sendMail).not.toHaveBeenCalled();
    await call(['conferma', token]);
    expect(sendMail).toHaveBeenCalledOnce();
    expect((await call(['elenco']))?.rawText).toContain('Oggetto breve');
  });

  it('blocks polling, reads and a pending send after revocation', async () => {
    const store = new MemoryEmailStore();
    let allowed = true;
    const createImapClient = vi.fn();
    const sendMail = vi.fn();
    const service = new EmailService(emailConfig(), store, undefined, {
      authorized: async () => allowed,
      createImapClient,
      smtpTransport: { sendMail },
    });
    service.attachTelegramApi({ sendMessage: vi.fn() });
    const draft = await service.prepareDraft(owner, dm, {
      to: 'dev@example.org',
      subject: 'Subject',
      text: 'Test',
    });
    allowed = false;
    await expect(service.pollInbox()).resolves.toEqual({ fetched: 0, audited: 0 });
    await expect(service.listRecent(owner, dm)).rejects.toThrow();
    await expect(service.confirmDraft(owner, dm, draft.token)).rejects.toThrow();
    expect(createImapClient).not.toHaveBeenCalled();
    expect(sendMail).not.toHaveBeenCalled();
  });

  it('keeps the send latch across a lost Mongo write, checks actor and supports revocation', async () => {
    const store = new MemoryEmailStore();
    const sendMail = vi.fn(async () => ({ messageId: 'smtp' }));
    const svc = new EmailService(emailConfig(), store, undefined, { smtpTransport: { sendMail } });
    svc.attachTelegramApi({ sendMessage: vi.fn() });
    const body = { to: 'bob@example.org', subject: 'subject', text: 'private' };
    const other = { ...owner, telegramId: 123 };
    await expect(svc.listRecent(other, { ...dm, chatId: 123 })).rejects.toThrow();
    await expect(svc.search(owner, { ...dm, isGroup: true }, 'x')).rejects.toThrow();
    const draft = await svc.prepareDraft(owner, dm, body);
    await expect(svc.confirmDraft(other, dm, draft.token)).rejects.toThrow();
    vi.spyOn(store, 'recordIfNew').mockRejectedValueOnce(new Error('DB write lost'));
    const outcomes = await Promise.all([
      svc.confirmDraft(owner, dm, draft.token),
      svc.confirmDraft(owner, dm, draft.token),
    ]);
    expect(outcomes.sort()).toEqual(['expired', 'unknown']);
    expect(sendMail).toHaveBeenCalledOnce();
    const cancelled = await svc.prepareDraft(owner, dm, body);
    expect(await svc.confirmDraft(owner, dm, cancelled.token, true)).toBe('cancelled');
    expect(await svc.confirmDraft(owner, dm, cancelled.token)).toBe('expired');
    const expired = await svc.prepareDraft(owner, dm, body);
    expired.expiresAt = new Date(0);
    expect(await svc.confirmDraft(owner, dm, expired.token)).toBe('expired');
    expect(sendMail).toHaveBeenCalledOnce();
  });
});
