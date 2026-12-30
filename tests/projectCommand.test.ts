import { describe, expect, it, vi } from 'vitest';
import { ProjectsRepo } from '../src/storage/repositories/projects.js';
import { projectCommand } from '../src/telegram/handlers/commands/project.js';
import type { HandlerInput } from '../src/telegram/handlers/types.js';
import { scopedReply, buildIncomingMessageMetadata } from '../src/telegram/context.js';

interface RecordFixture {
  _id: string;
  ownerTelegramId: number;
  version: string;
  expiresAt: Date;
}
interface Filter {
  _id: string;
  version?: string;
  expiresAt?: { $lte?: Date; $gt?: Date };
}

function setup() {
  const data = new Map<string, RecordFixture>();
  const collection = {
    createIndex: vi.fn(),
    findOne: async (f: Filter) => {
      const r = data.get(f._id);
      return r && f.expiresAt?.$gt && r.expiresAt > f.expiresAt.$gt ? structuredClone(r) : null;
    },
    replaceOne: vi.fn(async (f: Filter, doc: RecordFixture, options?: { upsert?: boolean }) => {
      const r = data.get(f._id);
      if (
        r &&
        ((f.version && r.version !== f.version) ||
          (f.expiresAt?.$lte && r.expiresAt > f.expiresAt.$lte))
      )
        return { matchedCount: 0, upsertedCount: 0 };
      if (!r && !options?.upsert) return { matchedCount: 0, upsertedCount: 0 };
      data.set(f._id, structuredClone(doc));
      return { matchedCount: r ? 1 : 0, upsertedCount: r ? 0 : 1 };
    }),
    deleteOne: async (f: Filter) => {
      const r = data.get(f._id);
      if (!r || (f.version && f.version !== r.version)) return { deletedCount: 0 };
      data.delete(f._id);
      return { deletedCount: 1 };
    },
    deleteMany: async (f: { ownerTelegramId: number }) => {
      for (const [key, r] of data) if (r.ownerTelegramId === f.ownerTelegramId) data.delete(key);
    },
  };
  const terms = {
    revision: vi.fn<() => Promise<number | null>>().mockResolvedValue(1),
    withoutHistory: vi.fn<() => Promise<boolean>>().mockResolvedValue(false),
  };
  const projects = new ProjectsRepo({ collection: () => collection } as never, terms);
  const getLanguage = vi.fn().mockResolvedValue('italian');
  const scope = { ownerTelegramId: 7, chatId: -1001234, threadId: 3 };
  const input: HandlerInput = {
    services: { storage: { projects }, getLanguage } as never,
    person: { telegramId: 7, userHandle: 'alice' },
    context: {
      chatId: scope.chatId,
      threadId: scope.threadId,
      isGroup: true,
      isGroupAdmin: true,
      isBotMentioned: false,
      isReplyToBot: false,
      repliedToTelegramId: 7,
      repliedToMessageId: 104,
    },
    message: { messageText: '/progetto', timestamp: new Date() },
    addressed: true,
    args: [],
    botUsername: 'gooneuro',
  };
  const run = async (cmd = '') =>
    projectCommand.handle({ ...input, args: cmd ? cmd.split(' ') : [] });
  const text = async (cmd = '') => (await run(cmd))?.rawText;
  return { data, terms, collection, projects, input, scope, getLanguage, run, text };
}

describe('personal project by chat and topic', () => {
  it('stores only titles and scoped pointers, never captions, URLs or media', async () => {
    const f = setup();
    expect(projectCommand.aliases).toContain('project');
    expect(projectCommand.needsTermsAccepted).toBe(true);
    expect(await f.text('crea Report energia')).toContain('Report energia');
    f.input.context.repliedToText = 'riservato https://private.test/secret';
    f.input.message.repliedMediaKind = 'document';
    f.input.message.repliedAudioBuffer = Buffer.from('riservato');
    expect(await f.text('aggiungi file 7g')).toContain('#104');
    delete f.input.message.repliedMediaKind;
    f.input.context.repliedToMessageId = 105;
    expect(await f.text('aggiungi')).toContain('fonte');
    const result = await f.run('cerca file');
    expect(result?.rawText).toContain('#104');
    expect(result?.rawText).not.toContain('#105');
    expect(result?.customInlineKeyboard).toEqual([
      [{ text: '#104', url: 'https://t.me/c/1234/3/104' }],
    ]);
    const records = JSON.stringify([...f.data.values()]);
    expect(records).not.toMatch(/riservato|private|secret|Buffer|alice/u);
    expect(await f.text('cerca energia')).toContain('#105');
    expect(await f.text('cerca #105')).not.toContain('#104');
    expect(await f.text('rimuovi #104')).toContain('rimosso');
    expect(await f.text('lista')).not.toContain('#104');
    expect(await f.text('rimuovi')).toContain('rimosso');
    expect(await f.text('elimina tutto')).toContain('/help');
    expect(await f.text('elimina')).toContain('eliminato');
    expect(f.data.size).toBe(0);
  });
  it('requires an eligible reply, checks media provenance and labels bot reminders and results', async () => {
    const f = setup();
    await f.run('crea Report');
    f.input.context.repliedToTelegramId = 999;
    expect(await f.text('aggiungi')).toContain('Rispondi');
    f.input.context.repliedToTelegramId = 7;
    f.input.message.repliedMediaForwarded = true;
    expect(await f.text('aggiungi')).toContain('Rispondi');
    delete f.input.message.repliedMediaForwarded;
    for (const cmd of ['file', 'fonte', 'messaggio 91g', 'tipo'])
      expect(await f.text('aggiungi ' + cmd)).toContain('/help');
    expect(await f.text('aggiungi risultato')).toContain('Rispondi');
    expect(await f.text('aggiungi promemoria')).toContain('Rispondi');
    f.input.context.isReplyToBot = true;
    f.input.context.repliedToTelegramId = 888;
    expect(await f.text('aggiungi risultato')).toContain('risultato');
    f.input.context.repliedToMessageId = 105;
    expect(await f.text('aggiungi promemoria')).toContain('promemoria');
    expect(await f.text()).toMatch(/#105 · promemoria[\s\S]+#104 · risultato/u);
    delete f.input.context.repliedToMessageId;
    expect(await f.text('aggiungi')).toContain('Rispondi');
  });
  it('does not trust forwarded text, cross-chat or cross-topic reply metadata', () => {
    const reply = {
      chat: { id: 5 },
      message_thread_id: 2,
      message_id: 7,
      forward_origin: { type: 'user' },
      text: 'a',
    };
    const message = { chat: { id: 5 }, message_thread_id: 2, reply_to_message: reply };
    expect(buildIncomingMessageMetadata({ message } as never).repliedMediaForwarded).toBe(true);
    expect(scopedReply({ ...message, message_thread_id: 4 } as never)).toBeUndefined();
    expect(scopedReply({ ...message, chat: { id: 6 } } as never)).toBeUndefined();
  });
  it('isolates principals even for group admins, hides other topics, prevents private writes', async () => {
    const f = setup();
    await f.run('crea Originale');
    f.input.person.telegramId = 8;
    expect(await f.text()).not.toContain('Originale');
    await f.run('crea Secondo');
    f.input.person.telegramId = 7;
    f.input.context.threadId = 4;
    expect(await f.text()).not.toContain('Originale');
    f.input.context.threadId = 3;
    f.input.context.chatId = -100876;
    expect(await f.text()).not.toContain('Originale');
    f.input.context.chatId = f.scope.chatId;
    f.input.context.withoutHistory = true;
    expect(await f.text('elimina')).toContain('non disponibile');
    delete f.input.context.withoutHistory;
    f.terms.withoutHistory.mockResolvedValue(true);
    expect(await f.text('rinomina Altro')).toContain('non disponibile');
    f.terms.withoutHistory.mockResolvedValue(false);
    expect(await f.text()).toContain('Originale');
    await f.projects.eraseActor(7);
    expect(await f.text()).not.toContain('Originale');
    f.input.person.telegramId = 8;
    expect(await f.text()).toContain('Secondo');
  });
  it('rolls back only its own write if private mode starts in flight', async () => {
    const f = setup();
    f.terms.withoutHistory.mockResolvedValueOnce(false).mockResolvedValueOnce(true);
    expect(await f.text('crea Privato')).toContain('non disponibile');
    expect(f.data.size).toBe(0);
    await f.run('crea Titolo');
    f.terms.withoutHistory.mockResolvedValueOnce(false).mockResolvedValueOnce(true);
    expect(await f.text('rinomina Privato')).toContain('non disponibile');
    expect(await f.text()).toContain('Titolo');
  });
  it('fences lost writes and revocation during create or read', async () => {
    const f = setup();
    f.terms.revision.mockResolvedValueOnce(1).mockResolvedValueOnce(null);
    expect(await f.text('crea Ritardo')).toContain('non disponibile');
    expect(f.data.size).toBe(0);
    await f.run('crea Titolo');
    f.collection.replaceOne.mockResolvedValueOnce({ matchedCount: 0, upsertedCount: 0 });
    expect(await f.text('rinomina Modificato')).toContain('cambiato');
    expect(await f.text()).toContain('Titolo');
    f.terms.revision.mockResolvedValueOnce(1).mockResolvedValueOnce(2);
    expect(await f.text()).not.toContain('Titolo');
    expect(f.data.size).toBe(0);
    f.terms.revision.mockResolvedValue(null);
    expect(await f.text('crea Bloccato')).toContain('non disponibile');
  });
  it('enforces expiry before MongoDB TTL, deduplicates pointers and caps references', async () => {
    const f = setup();
    const day = (n: number) => new Date(Date.UTC(2026, 0, 1) + n * 86_400_000);
    await f.projects.ensureIndexes();
    expect(f.collection.createIndex).toHaveBeenCalledWith(
      { expiresAt: 1 },
      { expireAfterSeconds: 0 },
    );
    const { projects, scope } = f;
    await projects.execute(scope, { action: 'create', title: 'Lista' }, day(0));
    for (let id = 1; id <= 50; id++)
      expect(
        (await projects.execute(scope, { action: 'add', kind: 'file', messageId: id }, day(0)))
          .status,
      ).toBe('ok');
    expect(
      (await projects.execute(scope, { action: 'add', kind: 'message', messageId: 51 }, day(0)))
        .status,
    ).toBe('full');
    expect(
      (
        await projects.execute(
          scope,
          { action: 'add', kind: 'message', messageId: 1, days: 10 },
          day(0),
        )
      ).status,
    ).toBe('ok');
    expect(await projects.execute(scope, { action: 'list' }, day(7))).toMatchObject({
      status: 'ok',
      references: [{ messageId: 1 }],
    });
    expect(await projects.execute(scope, { action: 'list' }, day(10))).toMatchObject({
      status: 'ok',
      references: [],
    });
    expect(await projects.execute(scope, { action: 'list' }, day(90))).toEqual({ status: 'empty' });
    expect(
      await projects.execute(scope, { action: 'create', title: 'Nuovo' }, day(90)),
    ).toMatchObject({ status: 'ok', references: [] });
  });
  it('accepts localized aliases and keeps private messages free of public links', async () => {
    const f = setup();
    f.input.context.chatId = 7;
    delete f.input.context.threadId;
    f.getLanguage.mockResolvedValue('english');
    expect(await f.text('new Plan')).toContain('Saved');
    expect(await f.text('add message 1d')).toContain('#104');
    expect((await f.run('find message'))?.customInlineKeyboard).toBeUndefined();
    f.getLanguage.mockResolvedValue('spanish');
    expect(await f.text('renombrar Plan general')).toContain('Guardado');
    expect(await f.text('buscar mensaje')).toContain('mensaje');
    expect(await f.text('quitar 104')).toContain('eliminada');
  });
});
