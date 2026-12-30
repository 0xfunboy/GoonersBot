import { randomUUID } from 'node:crypto';
import type { Api } from 'grammy';
import { ImapFlow } from 'imapflow';
import { simpleParser } from 'mailparser';
import nodemailer from 'nodemailer';
import type { EmailConfig } from '../config/index.js';
import type { EmailDirection, EmailMessageDoc } from '../domain/entities.js';
import type { ChatContext, Person } from '../domain/types.js';
import type { EmailDraft, EmailsRepo, EmailMessageRecord } from '../storage/repositories/emails.js';
import { childLogger } from '../utils/logger.js';

const log = childLogger('email');

const EMAIL_ADDRESS_RE = /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/;
const MAX_STORED_BODY_CHARS = 12_000;
const MAX_AUDIT_BODY_CHARS = 3_200;
const MAX_TELEGRAM_AUDIT_CHARS = 3_900;

export interface EmailStore extends Pick<
  EmailsRepo,
  'bindOwner' | 'saveDraft' | 'takeDraft' | 'completeDraft' | 'claimAudit' | 'releaseAudit'
> {
  recordIfNew(
    doc: Omit<EmailMessageDoc, 'createdAt'>,
  ): Promise<{ inserted: boolean; record: EmailMessageRecord | null }>;
  markAuditNotified(direction: EmailDirection, messageId: string): Promise<void>;
  listRecent(limit?: number, direction?: EmailDirection): Promise<EmailMessageRecord[]>;
  search(query: string, limit?: number): Promise<EmailMessageRecord[]>;
  getById(idOrMessageId: string): Promise<EmailMessageRecord | null>;
  maxImapUid(): Promise<number | null>;
  listPendingAudit(limit?: number): Promise<EmailMessageRecord[]>;
}

export interface ImapFetchedMessage {
  uid: number;
  source?: Buffer;
}

export interface ImapClientLike {
  connect(): Promise<void>;
  getMailboxLock(mailbox: string): Promise<{ release(): void }>;
  search(query: Record<string, unknown>, options?: { uid?: boolean }): Promise<number[] | false>;
  fetch(
    range: number[] | string,
    query: { uid?: boolean; source?: boolean },
    options?: { uid?: boolean },
  ): AsyncIterable<ImapFetchedMessage>;
  logout(): Promise<void>;
  close(): void;
}

export interface SmtpTransportLike {
  sendMail(mail: {
    messageId: string;
    from: string;
    to: string | string[];
    subject: string;
    text: string;
    inReplyTo?: string;
    replyTo?: string;
  }): Promise<{ messageId?: string }>;
}

export interface SendEmailInput {
  to: string | string[];
  subject: string;
  text: string;
  inReplyTo?: string | undefined;
  replyTo?: string | undefined;
}

export interface SendEmailResult {
  messageId: string;
  recordId?: string | undefined;
  sentTo: string[];
  audited: boolean;
}

function sanitizeHeaderLine(value: string): string {
  return value.replace(/[\r\n]+/g, ' ').trim();
}

function stripHtmlTags(html: string): string {
  return html
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function extractAddresses(
  field: { value?: Array<{ address?: string | undefined; name?: string | undefined }> } | undefined,
): string[] {
  if (!field?.value?.length) return [];
  return field.value
    .map((entry) => entry.address?.trim())
    .filter((addr): addr is string => Boolean(addr));
}

function formatFromAddress(displayName: string, address: string): string {
  const safeName = sanitizeHeaderLine(displayName).replace(/["\\]/g, '');
  return safeName ? `"${safeName}" <${address}>` : address;
}

export function normalizeRecipientList(to: string | string[]): string[] {
  const raw = Array.isArray(to) ? to : to.split(/[,;]+/);
  const cleaned = raw
    .map((entry) => sanitizeHeaderLine(entry))
    .filter((entry) => EMAIL_ADDRESS_RE.test(entry));
  return [...new Set(cleaned)];
}

export function formatTelegramAuditMessage(
  record: Pick<
    EmailMessageRecord,
    '_id' | 'direction' | 'from' | 'to' | 'subject' | 'textBody' | 'receivedAt'
  >,
): string {
  const badge =
    record.direction === 'inbound' ? '📥 EMAIL RICEVUTA (Gooneuro)' : '📤 EMAIL INVIATA (Gooneuro)';
  const header = [
    badge,
    `Da: ${record.from}`,
    `A: ${record.to.join(', ') || '(nessuno)'}`,
    `Oggetto: ${record.subject || '(senza oggetto)'}`,
    `Data: ${record.receivedAt.toISOString()}`,
    `ID: ${record._id}`,
  ].join('\n');
  const body = (record.textBody || '(corpo vuoto)').slice(0, MAX_AUDIT_BODY_CHARS);
  return `${header}\n\n${body}`.slice(0, MAX_TELEGRAM_AUDIT_CHARS);
}

export class EmailService {
  private telegramApi?: Pick<Api, 'sendMessage'>;
  private smtpTransport?: SmtpTransportLike;
  private readonly authorized: (id: number) => Promise<boolean>;
  private readonly createImapClient: () => ImapClientLike;

  constructor(
    private readonly config: EmailConfig,
    private readonly emails: EmailStore,
    _users?: {
      findByHandle(handle: string): Promise<{ telegramId: number } | null>;
    },
    options?: {
      authorized?: (id: number) => Promise<boolean>;
      createImapClient?: () => ImapClientLike;
      smtpTransport?: SmtpTransportLike;
    },
  ) {
    this.authorized = options?.authorized ?? (async () => true);
    if (config.ownerTelegramId) emails.bindOwner(config.ownerTelegramId);
    this.smtpTransport = options?.smtpTransport;
    this.createImapClient =
      options?.createImapClient ??
      (() =>
        new ImapFlow({
          host: this.config.imap.host ?? '',
          port: this.config.imap.port,
          secure: this.config.imap.secure,
          auth: {
            user: this.config.imap.user ?? '',
            pass: this.config.imap.pass ?? '',
          },
          logger: false,
        }) as unknown as ImapClientLike);
  }

  get enabled(): boolean {
    const owner = this.config.ownerTelegramId;
    return Boolean(
      this.config.enabled &&
      owner &&
      Number.isSafeInteger(owner) &&
      owner > 0 &&
      (this.config.auditChatId === undefined || this.config.auditChatId === owner),
    );
  }

  get canReceive(): boolean {
    return this.enabled && this.config.canReceive;
  }

  get canSend(): boolean {
    return this.enabled && this.config.canSend;
  }

  get address(): string | undefined {
    return this.config.address;
  }

  attachTelegramApi(api: Pick<Api, 'sendMessage'>): void {
    this.telegramApi = api;
  }

  statusSummary(): string {
    if (!this.enabled || !this.config.address) {
      return 'Email non configurata o disabilitata.';
    }
    const auditTarget = this.config.ownerTelegramId;
    return `Casella Gooneuro: ${this.config.address} (ricezione=${this.canReceive ? 'attiva' : 'off'}, invio=${this.canSend ? 'attivo' : 'off'}, copia audit -> ${auditTarget}).`;
  }

  private getSmtpTransport(): SmtpTransportLike {
    if (this.smtpTransport) return this.smtpTransport;
    this.smtpTransport = nodemailer.createTransport({
      host: this.config.smtp.host,
      port: this.config.smtp.port,
      secure: this.config.smtp.secure,
      auth: {
        user: this.config.smtp.user,
        pass: this.config.smtp.pass,
      },
    });
    return this.smtpTransport;
  }

  isOwner(person: Person, context: ChatContext): boolean {
    return (
      this.enabled &&
      !context.withoutHistory &&
      !context.isGroup &&
      context.chatId === person.telegramId &&
      person.telegramId === this.config.ownerTelegramId
    );
  }

  async mayAccess(person: Person, context: ChatContext) {
    return this.isOwner(person, context) && (await this.authorized(person.telegramId));
  }

  private async assertOwner(person: Person, context: ChatContext) {
    if (!(await this.mayAccess(person, context)))
      throw new Error('Casella riservata alla chat privata del titolare.');
  }

  private async deliverAuditCopy(record: EmailMessageRecord): Promise<boolean> {
    const chatId = this.config.ownerTelegramId;
    if (!this.enabled || !chatId || record.ownerTelegramId !== chatId || !this.telegramApi)
      return false;
    if (!(await this.authorized(chatId))) return false;
    if (!(await this.emails.claimAudit(record.direction, record.messageId))) return false;
    try {
      await this.telegramApi.sendMessage(chatId, formatTelegramAuditMessage(record), {
        protect_content: true,
        link_preview_options: { is_disabled: true },
      });
      await this.emails.markAuditNotified(record.direction, record.messageId);
      return true;
    } catch (error) {
      // Only a definitive rejection can be retried without duplicating an audit copy.
      const code =
        error && typeof error === 'object' && 'error_code' in error ? error.error_code : undefined;
      if (typeof code === 'number' && code >= 400 && code < 500)
        await this.emails.releaseAudit(record.direction, record.messageId);
      log.warn({ direction: record.direction, code }, 'email audit delivery unconfirmed');
      return false;
    }
  }

  async flushPendingAudits(): Promise<number> {
    if (
      !this.enabled ||
      !this.telegramApi ||
      !(await this.authorized(this.config.ownerTelegramId!))
    )
      return 0;
    const pending = await this.emails.listPendingAudit(20);
    let sent = 0;
    for (const record of pending) {
      if (await this.deliverAuditCopy(record)) sent += 1;
    }
    return sent;
  }

  async prepareDraft(
    person: Person,
    context: ChatContext,
    input: SendEmailInput,
  ): Promise<EmailDraft> {
    await this.assertOwner(person, context);
    if (!this.canSend || !this.config.address) throw new Error('SMTP disabilitato.');
    const addresses = Array.isArray(input.to) ? input.to : input.to.split(/[,;]+/);
    const to = normalizeRecipientList(input.to);
    const subject = sanitizeHeaderLine(input.subject || '(senza oggetto)');
    const text = input.text.trim();
    if (
      !to.length ||
      to.length > 5 ||
      addresses.length !== to.length ||
      addresses.some((a) => /[\r\n]/.test(a)) ||
      !text ||
      subject.length > 300 ||
      text.length + subject.length + to.join(', ').length > 3000 ||
      (input.inReplyTo && !/^<[^<>\s]{1,250}>$/.test(input.inReplyTo))
    )
      throw new Error(
        'Verifica destinatari e contenuto. Massimo 5 destinatari e 3000 caratteri complessivi.',
      );
    const token = randomUUID();
    const draft: EmailDraft = {
      token,
      ownerTelegramId: person.telegramId,
      address: this.config.address,
      to,
      subject,
      text,
      ...(input.inReplyTo ? { inReplyTo: input.inReplyTo } : {}),
      state: 'draft',
      expiresAt: new Date(Date.now() + 600_000),
      messageId: `<${token}@${this.config.address.split('@').at(-1)}>`,
    };
    await this.emails.saveDraft(draft);
    return draft;
  }

  async confirmDraft(
    person: Person,
    context: ChatContext,
    token: string,
    cancel = false,
  ): Promise<SendEmailResult | 'cancelled' | 'expired' | 'unknown'> {
    await this.assertOwner(person, context);
    if (!this.canSend || !this.config.address || !this.telegramApi) return 'expired';
    const draft = await this.emails.takeDraft(
      token,
      person.telegramId,
      this.config.address,
      cancel,
    );
    if (!draft) return 'expired';
    if (cancel) return 'cancelled';
    if (!(await this.mayAccess(person, context))) return 'expired';
    // The durable latch is set BEFORE the SMTP call. A lost response must not trigger a replay.
    const { to, subject, text, inReplyTo, messageId } = draft;
    try {
      await this.getSmtpTransport().sendMail({
        messageId,
        from: formatFromAddress(this.config.displayName, draft.address),
        to,
        subject,
        text,
        ...(inReplyTo ? { inReplyTo } : {}),
      });
      const { record } = await this.emails.recordIfNew({
        direction: 'outbound',
        ownerTelegramId: person.telegramId,
        messageId,
        from: draft.address,
        to,
        subject,
        textBody: text,
        snippet: text.replace(/\s+/g, ' ').slice(0, 240),
        ...(inReplyTo ? { inReplyTo } : {}),
        receivedAt: new Date(),
        auditNotifiedAt: null,
      });
      if (!record) return 'unknown';
      await this.emails.completeDraft(token);
      const audited = await this.deliverAuditCopy(record).catch(() => false);
      return { messageId, recordId: record._id, sentTo: to, audited };
    } catch {
      log.warn('SMTP or persistence outcome unknown, automatic retry suppressed');
      return 'unknown';
    }
  }

  async pollInbox(): Promise<{ fetched: number; audited: number }> {
    const owner = this.config.ownerTelegramId;
    if (!this.enabled || !owner || !(await this.authorized(owner)))
      return { fetched: 0, audited: 0 };
    let audited = await this.flushPendingAudits();
    if (!this.canReceive) {
      return { fetched: 0, audited };
    }

    const client = this.createImapClient();
    let lock: { release(): void } | undefined;
    let fetched = 0;

    try {
      await client.connect();
      lock = await client.getMailboxLock('INBOX');
      const maxUid = await this.emails.maxImapUid();
      const allUids = await client.search({ all: true }, { uid: true });
      const uidList = Array.isArray(allUids) ? [...allUids].sort((a, b) => a - b) : [];
      const targetUids =
        maxUid !== null ? uidList.filter((uid) => uid > maxUid) : uidList.slice(-10);

      if (targetUids.length > 0) {
        for await (const msg of client.fetch(
          targetUids,
          { uid: true, source: true },
          { uid: true },
        )) {
          if (!msg.source) continue;
          const parsed = await simpleParser(msg.source);
          const messageId =
            parsed.messageId?.trim() || `imap-uid-${msg.uid}-${parsed.date?.getTime() ?? 0}`;
          const from =
            extractAddresses(parsed.from)[0] || parsed.from?.text?.trim() || 'unknown@sender';
          const to = extractAddresses(Array.isArray(parsed.to) ? parsed.to[0] : parsed.to);
          const cc = extractAddresses(Array.isArray(parsed.cc) ? parsed.cc[0] : parsed.cc);
          const subject = sanitizeHeaderLine(parsed.subject || '(senza oggetto)').slice(0, 300);
          const rawBody =
            parsed.text?.trim() ||
            (typeof parsed.html === 'string' ? stripHtmlTags(parsed.html) : '') ||
            '(nessun testo leggibile)';
          const textBody = rawBody.slice(0, MAX_STORED_BODY_CHARS);
          const snippet = rawBody.replace(/\s+/g, ' ').trim().slice(0, 240);
          const receivedAt =
            parsed.date instanceof Date && Number.isFinite(parsed.date.getTime())
              ? parsed.date
              : new Date();

          if (!(await this.authorized(owner))) break;
          const saved = await this.emails.recordIfNew({
            direction: 'inbound',
            ownerTelegramId: this.config.ownerTelegramId!,
            messageId,
            imapUid: msg.uid,
            from,
            to,
            ...(cc.length ? { cc } : {}),
            subject,
            textBody,
            snippet,
            ...(parsed.inReplyTo ? { inReplyTo: parsed.inReplyTo } : {}),
            receivedAt,
            auditNotifiedAt: null,
          });
          if (saved.inserted) {
            fetched += 1;
          }
          if (saved.record && !saved.record.auditNotifiedAt) {
            if (await this.deliverAuditCopy(saved.record)) {
              audited += 1;
            }
          }
        }
      }
    } catch {
      log.warn('IMAP inbox poll failed');
    } finally {
      try {
        lock?.release();
      } catch {
        // ignore lock release failures during disconnect
      }
      await client.logout().catch(() => {
        try {
          client.close();
        } catch {
          // ignore close errors
        }
      });
    }

    return { fetched, audited };
  }

  async listRecent(
    person: Person,
    context: ChatContext,
    limit = 10,
    direction?: EmailDirection,
  ): Promise<EmailMessageRecord[]> {
    await this.assertOwner(person, context);
    return this.emails.listRecent(limit, direction);
  }

  async search(
    person: Person,
    context: ChatContext,
    query: string,
    limit = 10,
  ): Promise<EmailMessageRecord[]> {
    await this.assertOwner(person, context);
    return this.emails.search(query, limit);
  }

  async read(
    person: Person,
    context: ChatContext,
    idOrMessageId: string,
  ): Promise<EmailMessageRecord | null> {
    await this.assertOwner(person, context);
    return this.emails.getById(idOrMessageId);
  }
}
