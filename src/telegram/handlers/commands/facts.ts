import type { CommandResponse } from '../../../domain/types.js';
import type { HandlerInput, CommandSpec } from '../types.js';
import { Priority } from '../types.js';
import { normalizeHandle } from '../../../utils/handles.js';

/**
 * /introduce <text> - save the caller's self-introduction as durable lore (role).
 */
export const introduceCommand: CommandSpec = {
  command: 'introduce',
  permissions: ['allowed_user', 'not_banned'],
  needsTermsAccepted: true,
  priority: Priority.DEFAULT,
  async handle({ services, context, person, args }) {
    const introduction = args.join(' ').trim();
    if (introduction.length === 0) return { text: 'inappropriate_introduction' };
    const ok = await services.lore.addManual({
      chatId: context.chatId,
      subjectHandle: person.userHandle,
      telegramTopicId: context.threadId ?? null,
      subjectTelegramId: person.telegramId,
      ...(context.messageId ? { sourceMessageId: context.messageId } : {}),
      text: introduction,
      createdByHandle: person.userHandle,
      category: 'role',
      source: 'self_declared',
    });
    if (!ok) return { text: 'inappropriate_introduction' };
    return { text: 'introduction_added', vars: { user_handle: person.userHandle } };
  },
};

/**
 * /setfact @handle <text> | /setfact <group lore> - admin-only manual memory insertion.
 */
export const setfactCommand: CommandSpec = {
  command: 'setfact',
  permissions: ['admin', 'allowed_user', 'not_banned'],
  needsTermsAccepted: true,
  priority: Priority.ADMIN,
  adminOnly: true,
  async handle({ services, context, person, args }) {
    const hasHandle = args[0]?.startsWith('@') ?? false;
    const target = hasHandle ? normalizeHandle(args[0] as string) : null;
    const text = (hasHandle ? args.slice(1) : args).join(' ').trim();
    if (text.length === 0) return { text: 'setfact_usage' };
    const owner = target ? await services.storage.users.findByHandle(target) : null;
    if (
      target &&
      (!owner ||
        !(await services.terms.hasAccepted(owner.handle, owner.telegramId)) ||
        (await services.storage.terms.withoutHistory(
          owner.telegramId,
          context.chatId,
          context.threadId ?? null,
        )))
    )
      return { text: 'inappropriate_fact' };
    const ok = await services.lore.addManual({
      chatId: context.chatId,
      subjectHandle: owner?.handle ?? null,
      telegramTopicId: context.threadId ?? null,
      subjectTelegramId: owner?.telegramId ?? null,
      ...(context.messageId ? { sourceMessageId: context.messageId } : {}),
      text,
      createdByHandle: person.userHandle,
    });
    if (!ok) return { text: 'inappropriate_fact' };
    return { text: 'setfact_added', vars: { user_handle: target ?? 'group' } };
  },
};

async function subjectOf(input: HandlerInput, handle: string) {
  const { services, person, context } = input;
  const self = handle.toLowerCase() === person.userHandle.toLowerCase();
  if (!self && !(context.isGroupAdmin || services.permissions.isBotAdminPerson(person)))
    return null;
  const id = self
    ? person.telegramId
    : (await services.storage.users.findByHandle(handle))?.telegramId;
  if (!id) return null;
  return { telegramId: id, aliases: await services.storage.users.listAliasesByTelegramId(id) };
}

const PAGE = 5;
const why = {
  italian: {
    auto: 'dedotto dalla conversazione',
    admin: 'inserito da un amministratore',
    manual_extract: 'estrazione richiesta',
    self_declared: 'presentazione personale',
    migration: 'archivio storico',
    imported: 'importazione',
    task: 'lavoro',
    human: 'salvataggio richiesto',
    duration: 'senza scadenza automatica',
  },
  english: {
    auto: 'inferred from conversation',
    admin: 'added by an administrator',
    manual_extract: 'requested extraction',
    self_declared: 'self-introduction',
    migration: 'legacy archive',
    imported: 'imported',
    task: 'task',
    human: 'requested save',
    duration: 'no automatic expiry',
  },
  spanish: {
    auto: 'deducido de la conversación',
    admin: 'añadido por un administrador',
    manual_extract: 'extracción solicitada',
    self_declared: 'presentación personal',
    migration: 'archivo histórico',
    imported: 'importación',
    task: 'tarea',
    human: 'guardado solicitado',
    duration: 'sin caducidad automática',
  },
  russian: {
    auto: 'из беседы',
    admin: 'добавлено администратором',
    manual_extract: 'извлечено по запросу',
    self_declared: 'представление',
    migration: 'архив',
    imported: 'импорт',
    task: 'задача',
    human: 'сохранено по запросу',
    duration: 'без автоматического удаления',
  },
};

/** Only the actor can see their private companion memories, and only in their original DM. */
export const factsCommand: CommandSpec = {
  command: 'facts',
  permissions: ['allowed_user', 'not_banned'],
  needsTermsAccepted: true,
  priority: Priority.DEFAULT,
  async handle(input) {
    const { services, context, person, args } = input;
    const named = Boolean(args[0] && !/^\d+$/.test(args[0]));
    const target = named ? normalizeHandle(args[0]!) : person.userHandle;
    const pageRaw = args[named ? 1 : 0] ?? '1';
    if (args.length > (named ? 2 : 1) || !/^[1-9]\d{0,4}$/.test(pageRaw))
      return { text: 'facts_usage' };
    const page = Number(pageRaw);
    const subject = await subjectOf(input, target);
    const topic = context.threadId ?? null;
    if (
      !subject ||
      !(await services.terms.hasAccepted(target, subject.telegramId)) ||
      (await services.storage.terms.withoutHistory(subject.telegramId, context.chatId, topic))
    )
      return { text: 'facts_forbidden' };
    const language = await services.getLanguage(context.chatId);
    const labels =
      why[
        language === 'italian' || language === 'spanish' || language === 'russian'
          ? language
          : 'english'
      ];
    const entries = (
      await services.storage.memoryItems.listForActor(context.chatId, topic, subject)
    ).map((item) => ({
      id: item._id,
      source: labels[item.source],
      ids: item.sourceMessageIds,
      at: item.firstSeenAt ?? item.createdAt,
      text: item.text,
    }));
    if (!context.isGroup && subject.telegramId === person.telegramId) {
      const privateRows = await services.storage.companionMemory.execute(
        { chatId: context.chatId, telegramTopicId: topic, ownerTelegramId: person.telegramId },
        { operation: 'list' },
      );
      for (const row of privateRows.memories) {
        if (row.id.startsWith('legacy:')) continue;
        entries.push({
          id: 'personale:' + row.id,
          source: labels[row.provenance.source],
          ids: row.provenance.messageId ? [row.provenance.messageId] : [],
          at: row.provenance.sourceAt ?? row.createdAt,
          text: row.text,
        });
      }
    }
    const selected = entries.slice((page - 1) * PAGE, page * PAGE);
    if (!selected.length) return { text: 'user_facts_empty', vars: { user_handle: target } };
    const rows = selected.map((item) => {
      const date = new Date(item.at);
      const when = Number.isFinite(date.getTime()) ? date.toISOString().slice(0, 10) : '—';
      const source = item.ids.length ? ' · #' + item.ids.slice(0, 3).join(', #') : '';
      const excerpt = item.text.length > 420 ? item.text.slice(0, 417) + '…' : item.text;
      return [
        excerpt,
        when + ' · ' + item.source + source + ' · ' + labels.duration,
        '/forget ' + item.id,
      ].join('\n');
    });
    if (page * PAGE < entries.length)
      rows.push('/facts ' + (named ? target + ' ' : '') + (page + 1));
    return {
      rawText: [target + ' · ' + page + '/' + Math.ceil(entries.length / PAGE), ...rows].join(
        '\n\n',
      ),
      textFormat: 'plain',
      ephemeralMs: 120_000,
    };
  },
};

export const clearfactsCommand: CommandSpec = {
  command: 'clearfacts',
  permissions: ['allowed_user', 'not_banned'],
  needsTermsAccepted: false,
  priority: Priority.DEFAULT,
  async handle(input) {
    const { services, context, person, args } = input;
    const target = args[0] ? normalizeHandle(args[0]) : person.userHandle;
    const subject = await subjectOf(input, target);
    if (!subject || args.length > 1) return { text: 'clearfacts_forbidden' };
    await services.storage.memoryItems.clearForActor(
      context.chatId,
      context.threadId ?? null,
      subject,
    );
    if (context.threadId == null) {
      for (const alias of subject.aliases)
        await services.social?.forgetMember(context.chatId, alias);
    }
    return { text: 'facts_cleared', vars: { user_handle: target } };
  },
};

/** /lore - show top active group lore (max 5). */
export const loreCommand: CommandSpec = {
  command: 'lore',
  permissions: ['allowed_user', 'not_banned'],
  needsTermsAccepted: true,
  priority: Priority.DEFAULT,
  async handle({ services, context }) {
    const items = await services.lore.topLore(context.chatId, 5, context.threadId ?? null);
    if (items.length === 0) {
      const empty: CommandResponse = { text: 'lore_empty' };
      return empty;
    }
    const resp: CommandResponse = {
      text: 'lore_text',
      vars: { lore: items.map((i) => `- ${i.text}`).join('\n') },
    };
    return resp;
  },
};

/**
 * /forget - reply to a message to forget memory mined from it; owners or admins can /forget <memoryId>.
 */
export const forgetCommand: CommandSpec = {
  command: 'forget',
  permissions: ['allowed_user', 'not_banned'],
  needsTermsAccepted: false,
  priority: Priority.DEFAULT,
  async handle({ services, context, person, args }) {
    const isAdmin = context.isGroupAdmin || services.permissions.isBotAdminPerson(person);
    if (args.length > 1) return { text: 'forget_usage' };
    if (args[0]) {
      const raw = args[0];
      if (/^personale:[a-f0-9-]{24,36}$/i.test(raw)) {
        const res = await services.storage.companionMemory.execute(
          {
            chatId: context.chatId,
            telegramTopicId: context.threadId ?? null,
            ownerTelegramId: person.telegramId,
          },
          { operation: 'forget', memoryId: raw.slice('personale:'.length) },
        );
        return { text: res.changed ? 'forget_done' : 'forget_none' };
      }
      const id = raw.replace(/^legacy:/, '');
      if (!/^[a-f0-9]{24}$/i.test(id)) return { text: 'forget_usage' };
      const subject = isAdmin
        ? undefined
        : {
            telegramId: person.telegramId,
            aliases: await services.storage.users.listAliasesByTelegramId(person.telegramId),
          };
      const ok = await services.storage.memoryItems.forgetById(context.chatId, id, {
        telegramTopicId: context.threadId ?? null,
        ...(subject ? { subject } : {}),
      });
      return { text: ok ? 'forget_done' : 'forget_none' };
    }
    if (context.repliedToMessageId) {
      const source = await services.storage.messages.findByMessageId(
        context.chatId,
        context.repliedToMessageId,
        context.threadId ?? null,
      );
      if (!source || source.isBot || (!isAdmin && source.telegramId !== person.telegramId)) {
        return { text: 'forget_forbidden' };
      }
      const [loreRemoved, socialRemoved] = await Promise.all([
        services.lore.expireBySourceMessage(context.chatId, context.repliedToMessageId),
        services.social?.forgetBySourceMessage(context.chatId, context.repliedToMessageId) ??
          Promise.resolve(0),
      ]);
      return loreRemoved + socialRemoved > 0 ? { text: 'forget_done' } : { text: 'forget_none' };
    }
    return { text: 'forget_usage' };
  },
};
