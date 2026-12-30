import { describe, expect, it, vi } from 'vitest';
import { workCommand, workCallbacks } from '../src/telegram/handlers/commands/work.js';
import type { HandlerInput } from '../src/telegram/handlers/types.js';

function setup() {
  const scope = { actorTelegramId: 7, chatId: -12, threadId: 3 };
  const task = {
    id: 'a',
    version: 8,
    status: 'running',
    payload: {},
    effects: [],
    contract: { scope, goal: 'Report' },
    createdAt: new Date(),
    attempts: 1,
  };
  const tasks = {
    listVisible: vi
      .fn()
      .mockResolvedValue([
        task,
        { ...task, id: 'b', status: 'partial' },
        { ...task, id: 'c', status: 'delivery_unknown' },
      ]),
    getVisible: vi.fn().mockResolvedValue(task),
    control: vi.fn().mockResolvedValue({ ...task, status: 'cancelled' }),
  };
  const input: HandlerInput = {
    services: {
      companionWork: { tasks },
      getLanguage: vi.fn().mockResolvedValue('italian'),
    } as never,
    person: { telegramId: 7, userHandle: 'alice' },
    context: {
      chatId: -12,
      threadId: 3,
      isGroup: true,
      isGroupAdmin: true,
      isBotMentioned: false,
      isReplyToBot: false,
    },
    message: { messageText: '/lavori', timestamp: new Date() },
    addressed: true,
    args: ['a', '8'],
    botUsername: 'gooneuro',
  };
  const press = (action: string) =>
    workCallbacks.find((item) => item.action === 'task_' + action)!.handle(input);
  return { input, scope, tasks, task, press };
}

describe('scoped task controls', () => {
  it('disambiguates identical tasks by versioned buttons and avoids replay of uncertain delivery', async () => {
    const f = setup();
    const response = await workCommand.handle(f.input);
    expect(f.tasks.listVisible).toHaveBeenCalledWith(f.scope, 8);
    const rows = response?.customInlineKeyboard?.map((row) =>
      row.map((button) => button.callback_data),
    );
    expect(rows).toEqual([
      ['task_info|a|8', 'task_pause|a|8', 'task_cancel|a|8'],
      ['task_info|b|8', 'task_resume|b|8', 'task_cancel|b|8'],
      ['task_info|c|8'],
    ]);
    expect(response?.rawText).toContain('Invio da verificare');
  });
  it('requires an exact owner and topic even for an admin', async () => {
    const f = setup();
    f.tasks.getVisible.mockResolvedValue(null);
    const result = await f.press('info');
    expect(f.tasks.getVisible).toHaveBeenCalledWith('a', f.scope);
    expect(result?.rawText).not.toContain('Report');
    await f.press('cancel');
    expect(f.tasks.control).not.toHaveBeenCalled();
  });
  it('does not execute stale or unversioned writes, or claim a lost race', async () => {
    const f = setup();
    for (const args of [['a', '7'], ['a']]) {
      f.input.args = args;
      expect((await f.press('cancel'))?.rawText).toContain('/lavori');
    }
    expect(f.tasks.control).not.toHaveBeenCalled();
    f.input.args = ['a', '8'];
    f.tasks.control.mockResolvedValue(null);
    expect((await f.press('pause'))?.rawText).toContain('/lavori');
    expect(f.tasks.control).toHaveBeenCalledWith({
      taskId: 'a',
      scope: f.scope,
      expectedVersion: 8,
      action: 'pause',
    });
  });
});
