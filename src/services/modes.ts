import { BUILTIN_MODES } from '../config/modes.js';
import { formatModeInstruction } from '../prompts/index.js';
import type { ModeView } from '../storage/repositories/modes.js';
import type { Storage } from '../storage/index.js';

const stripModeDecorator = (value: string): string =>
  value
    .replace(/^[^\p{L}\p{N}]+/u, '')
    .trim()
    .toLowerCase();

export type UpdateCustomModeResult =
  | { status: 'updated'; mode: ModeView }
  | { status: 'not_found' | 'builtin' | 'invalid' };

export class ModeService {
  constructor(private readonly storage: Storage) {}

  seedDefaults(chatId: number): Promise<void> {
    return this.storage.modes.seedDefaults(chatId, BUILTIN_MODES);
  }

  list(chatId: number): Promise<ModeView[]> {
    return this.storage.modes.list(chatId);
  }

  getActive(chatId: number): Promise<ModeView | null> {
    return this.storage.modes.getActive(chatId);
  }

  getNameById(chatId: number, modeId: string): Promise<string | null> {
    return this.storage.modes.getNameById(chatId, modeId);
  }

  setActive(chatId: number, modeId: string, activatedByHandle?: string): Promise<boolean> {
    return activatedByHandle !== undefined
      ? this.storage.modes.setActive(chatId, modeId, activatedByHandle)
      : this.storage.modes.setActive(chatId, modeId);
  }

  delete(chatId: number, modeId: string): Promise<boolean> {
    return this.storage.modes.delete(chatId, modeId);
  }

  async findByName(chatId: number, query: string): Promise<ModeView | null> {
    const trimmed = query.trim();
    if (!trimmed) return null;
    if (typeof this.storage.modes.findByName === 'function') {
      return this.storage.modes.findByName(chatId, trimmed);
    }
    const items = await this.list(chatId);
    const lower = trimmed.toLowerCase();
    const norm = stripModeDecorator(trimmed);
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

  /**
   * Add a custom mode. The mode name is derived from the first sentence/line of the description
   * (mirrors the original addmode_handler heuristic). A leading `[nsfw]` token flags the mode so it
   * always routes to the NSFW model (in chats that allow NSFW). Strips redundant `<name>.` prefix
   * from stored instructions when body text follows it.
   */
  async add(chatId: number, description: string, createdByHandle: string): Promise<string | null> {
    let desc = description.trim();
    if (desc.length === 0) return null;
    let nsfw = false;
    const nsfwTag = /^\[nsfw\]\s*/i;
    if (nsfwTag.test(desc)) {
      nsfw = true;
      desc = desc.replace(nsfwTag, '').trim();
    }
    if (desc.length === 0) return null;
    const firstLine = desc.split('\n')[0] ?? desc;
    const name = (firstLine.split('.')[0] ?? firstLine).trim().slice(0, 64);
    if (name.length === 0) return null;
    const cleanDesc = formatModeInstruction(name, desc);
    const ok = await this.storage.modes.add(chatId, name, cleanDesc, createdByHandle, nsfw);
    return ok ? name : null;
  }

  /** Update an existing custom mode's instructions (rejects built-in modes). */
  async updateCustom(
    chatId: number,
    targetQuery: string,
    rawDescription: string,
    updatedByHandle?: string,
  ): Promise<UpdateCustomModeResult> {
    let body = rawDescription.trim();
    if (!body) return { status: 'invalid' };
    let nsfw: boolean | undefined;
    if (/^\[nsfw\]\s*/i.test(body)) {
      nsfw = true;
      body = body.replace(/^\[nsfw\]\s*/i, '').trim();
    } else if (/^\[sfw\]\s*/i.test(body)) {
      nsfw = false;
      body = body.replace(/^\[sfw\]\s*/i, '').trim();
    }
    if (!body) return { status: 'invalid' };
    const target = await this.findByName(chatId, targetQuery);
    if (!target) return { status: 'not_found' };
    if (target.isBuiltin) return { status: 'builtin' };
    const cleanDesc = formatModeInstruction(target.name, body);
    const ok =
      updatedByHandle !== undefined
        ? await this.storage.modes.updateDescription(
            chatId,
            target.id,
            cleanDesc,
            nsfw,
            updatedByHandle,
          )
        : await this.storage.modes.updateDescription(chatId, target.id, cleanDesc, nsfw);
    if (!ok) return { status: 'not_found' };
    return {
      status: 'updated',
      mode: {
        ...target,
        description: cleanDesc,
        ...(nsfw !== undefined ? { nsfw } : {}),
        ...(updatedByHandle !== undefined ? { updatedByHandle, updatedAt: new Date() } : {}),
      },
    };
  }
}
