import { randomUUID } from 'node:crypto';
import type { Api } from 'grammy';
import { ImapFlow } from 'imapflow';
import { simpleParser } from 'mailparser';
import nodemailer from 'nodemailer';
import type { EmailConfig } from '../config/index.js';
import type { EmailDirection, EmailMessageDoc } from '../domain/entities.js';
import type { EmailMessageRecord } from '../storage/repositories/emails.js';
import { childLogger } from '../utils/logger.js';

const log = childLogger('email');

const EMAIL_ADDRESS_RE = /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/;
const MAX_STORED_BODY_CHARS = 12_000;
const MAX_AUDIT_BODY_CHARS = 3_200;
const MAX_TELEGRAM_AUDIT_CHARS = 3_900;

export interface EmailStore {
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
  private readonly createImapClient: () => ImapClientLike;

  constructor(
    private readonly config: EmailConfig,
    private readonly emails: EmailStore,
    private readonly users?: {
      findByHandle(handle: string): Promise<{ telegramId: number } | null>;
    },
    options?: {
      createImapClient?: () => ImapClientLike;
      smtpTransport?: SmtpTransportLike;
    },
  ) {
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
    return this.config.enabled;
  }

  get canReceive(): boolean {
    return this.config.canReceive;
  }

  get canSend(): boolean {
    return this.config.canSend;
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
    const auditTarget =
      this.config.auditHandle ??
      (this.config.auditChatId !== undefined ? String(this.config.auditChatId) : 'non configurato');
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

  private async resolveAuditChatId(): Promise<number | null> {
    if (
      typeof this.config.auditChatId === 'number' &&
      Number.isSafeInteger(this.config.auditChatId)
    ) {
      return this.config.auditChatId;
    }
    if (!this.users || !this.config.auditHandle) return null;
    const found = await this.users.findByHandle(this.config.auditHandle).catch(() => null);
    return found?.telegramId ?? null;
  }

  async deliverAuditCopy(record: EmailMessageRecord): Promise<boolean> {
    if (!this.telegramApi) return false;
    const chatId = await this.resolveAuditChatId();
    if (chatId === null) {
      log.warn({ auditHandle: this.config.auditHandle }, 'cannot resolve email audit chat id');
      return false;
    }
    try {
      await this.telegramApi.sendMessage(chatId, formatTelegramAuditMessage(record));
      await this.emails.markAuditNotified(record.direction, record.messageId);
      return true;
    } catch (err) {
      log.warn(
        { err, chatId, direction: record.direction, messageId: record.messageId },
        'telegram email audit delivery failed; will retry',
      );
      return false;
    }
  }

  async flushPendingAudits(): Promise<number> {
    if (!this.telegramApi) return 0;
    const pending = await this.emails.listPendingAudit(20);
    let sent = 0;
    for (const record of pending) {
      if (await this.deliverAuditCopy(record)) sent += 1;
    }
    return sent;
  }

  async sendEmail(input: SendEmailInput): Promise<SendEmailResult> {
    if (!this.canSend || !this.config.address) {
      throw new Error('Invio email non configurato o disabilitato.');
    }
    const recipients = normalizeRecipientList(input.to);
    if (recipients.length === 0) {
      throw new Error('Destinatario email non valido.');
    }
    const subject = sanitizeHeaderLine(input.subject || '(senza oggetto)').slice(0, 300);
    const text = input.text.trim();
    if (!text) {
      throw new Error('Il corpo dell’email non può essere vuoto.');
    }
    const inReplyTo = input.inReplyTo ? sanitizeHeaderLine(input.inReplyTo) : undefined;
    const replyTo = input.replyTo ? sanitizeHeaderLine(input.replyTo) : undefined;

    const info = await this.getSmtpTransport().sendMail({
      from: formatFromAddress(this.config.displayName, this.config.address),
      to: recipients,
      subject,
      text,
      ...(inReplyTo ? { inReplyTo } : {}),
      ...(replyTo ? { replyTo } : {}),
    });

    const messageId = info.messageId?.trim() || `<${randomUUID()}@gooneuro.local>`;
    const now = new Date();
    const { record } = await this.emails.recordIfNew({
      direction: 'outbound',
      messageId,
      from: this.config.address,
      to: recipients,
      subject,
      textBody: text.slice(0, MAX_STORED_BODY_CHARS),
      snippet: text.replace(/\s+/g, ' ').trim().slice(0, 240),
      ...(inReplyTo ? { inReplyTo } : {}),
      receivedAt: now,
      auditNotifiedAt: null,
    });

    const audited = record ? await this.deliverAuditCopy(record) : false;
    return {
      messageId,
      recordId: record?._id,
      sentTo: recipients,
      audited,
    };
  }

  async pollInbox(): Promise<{ fetched: number; audited: number }> {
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

          const saved = await this.emails.recordIfNew({
            direction: 'inbound',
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
    } catch (err) {
      log.warn({ err }, 'IMAP inbox poll failed');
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

  async listRecent(limit = 10, direction?: EmailDirection): Promise<EmailMessageRecord[]> {
    return this.emails.listRecent(limit, direction);
  }

  async search(query: string, limit = 10): Promise<EmailMessageRecord[]> {
    return this.emails.search(query, limit);
  }

  async read(idOrMessageId: string): Promise<EmailMessageRecord | null> {
    return this.emails.getById(idOrMessageId);
  }
}
