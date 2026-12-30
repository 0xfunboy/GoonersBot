import type { CommandResponse } from '../../../domain/types.js';
import type { ModeView } from '../../../storage/repositories/modes.js';
import { formatModeInstruction } from '../../../prompts/index.js';
import type { CommandSpec } from '../types.js';
import { Priority } from '../types.js';
import { DELETE_MODE_CALLBACK, SET_MODE_CALLBACK, modesKeyboard } from '../shared.js';

const INFO_SUBCOMMANDS = new Set([
  'preview',
  'anteprima',
  'info',
  'show',
  'inspect',
  'mostra',
  'dettagli',
]);
const LIST_SUBCOMMANDS = new Set(['list', 'lista', 'all', 'tutti']);
const EDIT_SUBCOMMANDS = new Set(['edit', 'update', 'modifica', 'setdesc']);

const stripModeDecorator = (value: string): string =>
  value
    .replace(/^[^\p{L}\p{N}]+/u, '')
    .trim()
    .toLowerCase();

async function findMode(
  modesService: Parameters<CommandSpec['handle']>[0]['services']['modes'],
  chatId: number,
  query: string,
): Promise<ModeView | null> {
  if (typeof modesService.findByName === 'function') {
    return modesService.findByName(chatId, query);
  }
  const items = await modesService.list(chatId);
  const lower = query.trim().toLowerCase();
  const norm = stripModeDecorator(query);
  return (
    items.find(
      (m) => m.name.trim().toLowerCase() === lower || stripModeDecorator(m.name) === norm,
    ) ??
    items.find(
      (m) =>
        m.name.trim().toLowerCase().startsWith(lower) ||
        stripModeDecorator(m.name).startsWith(norm),
    ) ??
    items.find((m) => m.name.toLowerCase().includes(lower)) ??
    null
  );
}

function splitEditTargetAndBody(tail: string): { target: string; body: string } | null {
  const trimmed = tail.trim();
  if (!trimmed) return null;
  const pipeIdx = trimmed.indexOf('|');
  if (pipeIdx > 0) {
    const target = trimmed.slice(0, pipeIdx).trim();
    const body = trimmed.slice(pipeIdx + 1).trim();
    return target && body ? { target, body } : null;
  }
  const nlIdx = trimmed.indexOf('\n');
  if (nlIdx > 0) {
    const target = trimmed.slice(0, nlIdx).trim();
    const body = trimmed.slice(nlIdx + 1).trim();
    return target && body ? { target, body } : null;
  }
  const colonIdx = trimmed.indexOf(':');
  if (colonIdx > 0 && colonIdx <= 64) {
    const target = trimmed.slice(0, colonIdx).trim();
    const body = trimmed.slice(colonIdx + 1).trim();
    return target && body ? { target, body } : null;
  }
  return null;
}

function modeBadges(mode: ModeView, lang: string): string {
  const activeLabel =
    lang === 'english'
      ? 'active'
      : lang === 'spanish'
        ? 'activo'
        : lang === 'russian'
          ? 'активен'
          : 'attiva';
  const builtinLabel = 'built-in';
  const customLabel = mode.createdByHandle ? `custom ${mode.createdByHandle}` : 'custom';
  const tags: string[] = [];
  if (mode.isActive) tags.push(activeLabel);
  if (mode.isBuiltin !== undefined) tags.push(mode.isBuiltin ? builtinLabel : customLabel);
  if (mode.nsfw) tags.push('NSFW');
  return tags.length > 0 ? ` (${tags.join(' · ')})` : '';
}

function editHintForMode(mode: ModeView, lang: string): string {
  if (mode.isBuiltin !== false) return '';
  if (lang === 'english') return `\n\nEdit: /mode edit ${mode.name} | <new instructions>`;
  if (lang === 'spanish') return `\n\nEditar: /mode edit ${mode.name} | <nuevas instrucciones>`;
  if (lang === 'russian') return `\n\nИзменить: /mode edit ${mode.name} | <новые инструкции>`;
  return `\n\nModifica: /mode edit ${mode.name} | <nuove istruzioni>`;
}

/**
 * /mode - picker keyboard, or inspect/edit mode instructions via subcommands:
 *   /mode info [name] | /mode show [name] | /mode list | /mode edit <name> | <instructions>
 */
export const modeCommand: CommandSpec = {
  command: 'mode',
  permissions: ['allowed_user', 'not_banned'],
  needsTermsAccepted: false,
  priority: Priority.DEFAULT,
  async handle({ services, context, person, args, message }): Promise<CommandResponse | null> {
    if (args.length === 0) {
      return {
        text: 'choose_mode',
        keyboard: await modesKeyboard(services, context.chatId, SET_MODE_CALLBACK),
      };
    }

    const sub = (args[0] ?? '').toLowerCase();
    const lang = (await services.getLanguage?.(context.chatId)) ?? 'italian';

    if (['undo', 'ripristina', 'lunghezza', 'length'].includes(sub)) {
      if (!(context.isGroupAdmin || services.permissions.isBotAdminPerson(person)))
        return { text: 'mode_admin_only' };
      if (sub === 'lunghezza' || sub === 'length') {
        const limit = args[1] === 'auto' ? 0 : Number(args[1]);
        if (!Number.isInteger(limit) || (args[1] !== 'auto' && (limit < 120 || limit > 3500)))
          return { rawText: 'Usa /mode lunghezza 120–3500 oppure /mode lunghezza auto.' };
        await services.storage.chats.setReplyLimit(context.chatId, context.threadId ?? null, limit);
        return {
          rawText: limit
            ? `Obiettivo per questo topic · fino a ${limit} caratteri per risposta.`
            : 'Lunghezza automatica ripristinata.',
        };
      }
      const current = await services.modes.getActive(context.chatId);
      const old = current?.previousModeId;
      if (!old || !(await services.modes.setActive(context.chatId, old, person.userHandle)))
        return { rawText: 'Nessuna modalità precedente disponibile.' };
      return {
        rawText:
          'Modalità ripristinata · ' +
          ((await services.modes.getNameById(context.chatId, old)) ?? 'Default'),
        textFormat: 'plain',
      };
    }
    if (LIST_SUBCOMMANDS.has(sub)) {
      const items = await services.modes.list(context.chatId);
      if (items.length === 0) return { text: 'mode_not_found', vars: { mode_name: 'Default' } };
      const lines = items.map((m) => {
        const prefix = m.isActive ? '▶' : '•';
        const clean = formatModeInstruction(m.name, m.description).replace(/\s+/g, ' ').trim();
        const limit = m.isBuiltin === false ? 220 : 90;
        const preview = clean.length > limit ? `${clean.slice(0, limit - 1)}…` : clean;
        return `${prefix} ${m.name}${modeBadges(m, lang)}\n   ${preview}`;
      });
      return { text: 'modes_list', vars: { modes_list: lines.join('\n\n') } };
    }

    if (EDIT_SUBCOMMANDS.has(sub)) {
      const isAdmin =
        context.isGroupAdmin || Boolean(services.permissions?.isBotAdminPerson?.(person));
      if (!isAdmin) return { text: 'mode_admin_only' };
      const rawText = message.messageText ?? '';
      const rawTail = rawText.trimStart().startsWith('/')
        ? rawText.replace(/^\/\S+\s*/u, '')
        : args.join(' ');
      const editTail = rawTail.replace(/^\S+\s*/u, '');
      const parsed = splitEditTargetAndBody(editTail);
      if (!parsed) return { text: 'mode_edit_usage' };
      const result = await services.modes.updateCustom(
        context.chatId,
        parsed.target,
        parsed.body,
        person.userHandle,
      );
      if (result.status !== 'updated') {
        if (result.status === 'invalid') return { text: 'mode_edit_usage' };
        if (result.status === 'builtin') {
          return { text: 'mode_builtin_readonly', vars: { mode_name: parsed.target } };
        }
        return { text: 'mode_not_found', vars: { mode_name: parsed.target } };
      }
      return {
        text: 'mode_updated',
        vars: {
          mode_name: result.mode.name,
          nsfw_badge: result.mode.nsfw ? ' [NSFW]' : '',
          mode_description: result.mode.description,
        },
      };
    }

    const query = INFO_SUBCOMMANDS.has(sub)
      ? args.slice(1).join(' ').trim()
      : args.join(' ').trim();
    const target = query
      ? await findMode(services.modes, context.chatId, query)
      : ((await services.modes.getActive(context.chatId)) ??
        (await services.modes.list(context.chatId))[0] ??
        null);
    if (!target) {
      return { text: 'mode_not_found', vars: { mode_name: query || 'Default' } };
    }
    return {
      text: 'mode_details',
      vars: {
        mode_name: target.name,
        badges: modeBadges(target, lang),
        mode_description: formatModeInstruction(target.name, target.description),
        edit_hint: editHintForMode(target, lang),
      },
    };
  },
};

/** /addmode <description> - add a custom mode (name derived from the first sentence). */
export const addmodeCommand: CommandSpec = {
  command: 'addmode',
  permissions: ['allowed_user', 'admin', 'not_banned'],
  needsTermsAccepted: false,
  priority: Priority.DEFAULT,
  async handle({ services, context, person, args }) {
    const description = args.join(' ').trim();
    if (description.length === 0) return { text: 'invalid_mode_args' };
    const name = await services.modes.add(context.chatId, description, person.userHandle);
    if (!name) return { text: 'inappropriate_mode' };
    return { text: 'mode_added', vars: { mode_name: name } };
  },
};

/** /deletemode - show the inline keyboard of modes to delete. */
export const deletemodeCommand: CommandSpec = {
  command: 'deletemode',
  permissions: ['admin', 'allowed_user', 'not_banned'],
  needsTermsAccepted: false,
  priority: Priority.DEFAULT,
  async handle({ services, context }) {
    return {
      text: 'choose_mode_to_delete',
      keyboard: await modesKeyboard(services, context.chatId, DELETE_MODE_CALLBACK),
    };
  },
};

interface ModeAuditLabels {
  createdBy: string;
  createdAt: string;
  updated: string;
  activated: string;
  systemAuthor: string;
  unknownAuthor: string;
  unknownDate: string;
  adminFallback: string;
}

const MODE_AUDIT_LABELS: Record<string, ModeAuditLabels> = {
  italian: {
    createdBy: 'Creata da (chi)',
    createdAt: 'Creata il (quando)',
    updated: 'Ultima modifica',
    activated: 'Ultima attivazione',
    systemAuthor: 'sistema (built-in)',
    unknownAuthor: 'autore non registrato',
    unknownDate: 'data non registrata',
    adminFallback: 'admin',
  },
  english: {
    createdBy: 'Created by (who)',
    createdAt: 'Created at (when)',
    updated: 'Last edited',
    activated: 'Last activated',
    systemAuthor: 'system (built-in)',
    unknownAuthor: 'unrecorded author',
    unknownDate: 'unrecorded date',
    adminFallback: 'admin',
  },
  spanish: {
    createdBy: 'Creado por (quién)',
    createdAt: 'Creado el (cuándo)',
    updated: 'Última edición',
    activated: 'Última activación',
    systemAuthor: 'sistema (integrado)',
    unknownAuthor: 'autor no registrado',
    unknownDate: 'fecha no registrada',
    adminFallback: 'admin',
  },
  russian: {
    createdBy: 'Кто создал',
    createdAt: 'Когда создан',
    updated: 'Последнее изменение',
    activated: 'Последняя активация',
    systemAuthor: 'система (встроенный)',
    unknownAuthor: 'автор неизвестен',
    unknownDate: 'дата неизвестна',
    adminFallback: 'админ',
  },
};

function formatModeTimestamp(date: Date | string | null | undefined, unknownDate: string): string {
  if (!date) return unknownDate;
  const parsed = date instanceof Date ? date : new Date(date);
  if (Number.isNaN(parsed.getTime())) return unknownDate;
  return `${parsed.toISOString().replace('T', ' ').slice(0, 16)} UTC`;
}

function buildModeAuditLines(mode: ModeView, lang: string): string {
  const labels = MODE_AUDIT_LABELS[lang] ?? MODE_AUDIT_LABELS['italian']!;
  const creator = mode.isBuiltin
    ? labels.systemAuthor
    : (mode.createdByHandle ?? labels.unknownAuthor);
  const lines = [
    `• ${labels.createdBy}: ${creator}`,
    `• ${labels.createdAt}: ${formatModeTimestamp(mode.createdAt, labels.unknownDate)}`,
  ];
  if (mode.updatedAt || mode.updatedByHandle) {
    lines.push(
      `• ${labels.updated}: ${mode.updatedByHandle ?? labels.adminFallback} (${formatModeTimestamp(mode.updatedAt, labels.unknownDate)})`,
    );
  }
  if (mode.activatedAt || mode.activatedByHandle) {
    lines.push(
      `• ${labels.activated}: ${mode.activatedByHandle ?? labels.adminFallback} (${formatModeTimestamp(mode.activatedAt, labels.unknownDate)})`,
    );
  }
  return lines.join('\n');
}

/** /modedesc [name] - inspect who configured a mode, when, and its stored instructions. */
export const modedescCommand: CommandSpec = {
  command: 'modedesc',
  permissions: ['allowed_user', 'not_banned'],
  needsTermsAccepted: false,
  priority: Priority.DEFAULT,
  async handle({ services, context, args }): Promise<CommandResponse | null> {
    const query = args.join(' ').trim();
    const target = query
      ? await findMode(services.modes, context.chatId, query)
      : ((await services.modes.getActive(context.chatId)) ??
        (await services.modes.list(context.chatId))[0] ??
        null);
    if (!target) {
      return { text: 'mode_not_found', vars: { mode_name: query || 'Default' } };
    }
    const lang = (await services.getLanguage?.(context.chatId)) ?? 'italian';
    return {
      text: 'mode_desc_report',
      vars: {
        mode_name: target.name,
        badges: modeBadges(target, lang),
        audit_lines: buildModeAuditLines(target, lang),
        mode_description: formatModeInstruction(target.name, target.description),
      },
    };
  },
};
