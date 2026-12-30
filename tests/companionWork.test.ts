import { describe, expect, it, vi } from 'vitest';
import { startModelAttempt, recentModelAttempts } from '../src/providers/llm/requestContext.js';
import { CompanionWorkService } from '../src/services/companionWork.js';
import {
  createRequestContract,
  type CompanionTask,
  type TaskOutcome,
} from '../src/companion/tasks/contracts.js';
import type { TaskExecutionContext } from '../src/companion/tasks/service.js';
import type { AgentRuntimeInput } from '../src/services/agentRuntime.js';

function fixture() {
  const input: AgentRuntimeInput = {
    request: 'Crea due immagini diverse',
    language: 'italian',
    person: { telegramId: 10, userHandle: '@alice' },
    context: {
      chatId: -20,
      threadId: 3,
      messageId: 4,
      isGroup: true,
      isBotMentioned: true,
      isGroupAdmin: false,
      isReplyToBot: false,
    },
    recentMessages: [],
    requestedActions: [{ tool: 'image_gen', reason: 'due immagini', query: 'due immagini' }],
  };
  const now = new Date();
  const task: CompanionTask = {
    id: 'task-a',
    key: 'bot:1:update:2',
    contract: createRequestContract({
      goal: input.request,
      actorTelegramId: 10,
      chatId: -20,
      threadId: 3,
    }),
    payload: { input, groupPlan: 'free' },
    status: 'running',
    version: 1,
    fence: 1,
    ownerId: 'worker',
    leaseUntil: new Date(now.getTime() + 60000),
    startedAt: now,
    resumeAt: null,
    createdAt: now,
    updatedAt: now,
    attempts: 1,
    revisions: 0,
    consumedMs: 0,
    replaySafe: true,
    summary: '',
    checkpoints: [],
    effects: [],
    events: [],
    messageIds: [4],
  };
  const runtime = {
    run: vi.fn().mockResolvedValue({
      text: 'Eccole, una per ciascuna idea.',
      sources: [],
      status: 'complete',
      runtimeArtifacts: [
        { actionId: 'image-a', data: { kind: 'image', buffer: Buffer.from('first') } },
        { actionId: 'image-b', data: { kind: 'image', buffer: Buffer.from('second') } },
      ],
    }),
  };
  const repository = {
    attachMessage: vi.fn().mockResolvedValue(true),
    listVisible: vi.fn().mockResolvedValue([task]),
    control: vi.fn().mockResolvedValue({ ...task, status: 'cancelled', version: 2 }),
    patchPresentation: vi.fn().mockResolvedValue(true),
    resolveClarification: vi.fn().mockResolvedValue(task),
  };
  const blobs = new Map<string, Buffer>();
  let index = 0;
  const artifacts = {
    put: vi.fn(async (buffer: Buffer, metadata: Record<string, unknown>) => {
      const id = `artifact-${++index}`;
      blobs.set(id, buffer);
      return { ...metadata, id };
    }),
    read: vi.fn(async (ref: { id: string }) => blobs.get(ref.id)),
  };
  const deliverLink = vi.fn();
  const remember = vi.fn().mockResolvedValue(undefined);
  const service = new CompanionWorkService({
    deliverLink,
    repository,
    runtime,
    artifacts,
    enabled: true,
    concurrency: 1,
    authorize: vi.fn().mockResolvedValue(true),
    recordUsage: vi.fn().mockResolvedValue(undefined),
    remember,
  } as never);
  const api = {
    sendMessage: vi.fn().mockResolvedValue({ message_id: 40 }),
    sendDocument: vi.fn().mockResolvedValue({ message_id: 60 }),
    sendPhoto: vi
      .fn()
      .mockResolvedValueOnce({ message_id: 41 })
      .mockResolvedValueOnce({ message_id: 42 }),
    editMessageText: vi.fn().mockResolvedValue(true),
    deleteMessage: vi.fn().mockResolvedValue(true),
  };
  // Attach the test sender without starting the real poller.
  (service as unknown as { api: unknown }).api = api;
  const receipts = new Map<string, unknown>();
  const checkpoints = new Map<string, unknown>();
  const context: TaskExecutionContext = {
    task,
    signal: new AbortController().signal,
    assertAuthority: vi.fn(),
    checkpoint: async (key, value) => {
      checkpoints.set(key, value);
    },
    getCheckpoint: <T>(key: string) => checkpoints.get(key) as T | undefined,
    phase: vi.fn(),
    effect: async <T>(key: string, run: () => Promise<T>): Promise<T> => {
      if (receipts.has(key)) return receipts.get(key) as T;
      const result = await run();
      receipts.set(key, result);
      return result;
    },
  };
  const execute = () =>
    (service as unknown as { execute(ctx: TaskExecutionContext): Promise<TaskOutcome> }).execute(
      context,
    );
  return {
    input,
    task,
    runtime,
    repository,
    artifacts,
    service,
    api,
    receipts,
    context,
    execute,
    remember,
    deliverLink,
  };
}

describe('companion work host bridge', () => {
  it('never applies an unrelated or expired clarification to a fresh request', async () => {
    const f = fixture();
    f.task.payload['pending'] = { prompt: 'Quando?' };
    const context = { ...f.input.context, repliedToMessageId: 4 };
    expect(await f.service.pendingContext(f.input.person, context)).toContain('Quando?');
    expect(
      await f.service.pendingContext(f.input.person, { ...context, repliedToMessageId: 43 }),
    ).toBeNull();
    f.task.createdAt = new Date(0);
    expect(await f.service.pendingContext(f.input.person, context)).toBeNull();
    expect(
      await f.service.control(
        {
          interactions: [{ kind: 'resume', referentIds: ['work:task-a'] }],
          proposedOperations: [],
        } as never,
        f.input.person,
        context,
        'it',
      ),
    ).toContain('scaduta');
    expect(f.repository.control).not.toHaveBeenCalled();
  });

  it('keeps owner mailbox data away from jobs including old queued payloads', async () => {
    const f = fixture();
    f.input.request = 'Leggi la posta in background';
    f.input.requestedActions = [{ tool: 'email', args: { operation: 'list' } }];
    expect(f.service.canDefer(f.input)).toBe(false);
    await expect(f.service.submit(f.input, { botId: 1, updateId: 2 })).rejects.toThrow(
      'Private turn',
    );
    expect(await f.execute()).toMatchObject({ status: 'failed', reason: 'private_mail' });
    expect(f.runtime.run).not.toHaveBeenCalled();
  });
  it('attributes model attempts in background to the original chat', async () => {
    const f = fixture();
    f.runtime.run.mockImplementationOnce(async () => {
      startModelAttempt('chat', 'local', 'test-background', 1500).finish('ok');
      return { text: 'OK', sources: [], status: 'complete', runtimeArtifacts: [] };
    });
    await f.execute();
    expect(recentModelAttempts(f.input.context.chatId).at(-1)).toMatchObject({
      requested: 'test-background',
      status: 'ok',
    });
  });
  it('delivers two distinct images and reuses each receipt after restart', async () => {
    const f = fixture();
    expect((await f.execute()).status).toBe('completed');
    expect((await f.execute()).status).toBe('completed');
    expect(f.runtime.run).toHaveBeenCalledTimes(1);
    expect(f.artifacts.put.mock.calls.map((call) => call[0].toString())).toEqual([
      'first',
      'second',
    ]);
    expect(f.api.sendPhoto).toHaveBeenCalledTimes(2);
    expect(f.api.sendMessage).toHaveBeenCalledTimes(1);
    expect(f.receipts.get('artifact:v1:0:artifact-1')).toEqual({
      messageId: 41,
      artifactId: 'artifact-1',
    });
    expect(f.receipts.get('artifact:v1:1:artifact-2')).toEqual({
      messageId: 42,
      artifactId: 'artifact-2',
    });
    expect(f.api.editMessageText).toHaveBeenCalled();
    expect(f.api.deleteMessage).not.toHaveBeenCalled();
  });

  it('records mixed text, photo, two links and a rejected document separately, then retries just that item', async () => {
    const f = fixture();
    const ids = ['text', 'picture', 'link1', 'link2', 'report'];
    f.task.contract.deliverables = ids.map((id) => ({
      id,
      description: id,
      requiresDelivery: true,
    }));
    f.runtime.run.mockResolvedValue({
      text: 'Ecco il confronto richiesto.',
      sources: [],
      status: 'complete',
      observations: ids.map((operationId) => ({ operationId, status: 'succeeded' })),
      runtimeArtifacts: [
        { actionId: 'picture', data: { kind: 'image', buffer: Buffer.from('photo') } },
        {
          actionId: 'report:0',
          data: {
            kind: 'document',
            buffer: Buffer.from('doc'),
            mime: 'text/plain',
            name: 'report.txt',
          },
        },
        { actionId: 'link1', data: { kind: 'link_media', url: 'https://example.org/a' } },
        { actionId: 'link2', data: { kind: 'link_media', url: 'https://example.org/b' } },
      ],
    });
    f.deliverLink
      .mockResolvedValueOnce({ handled: true, messageIds: [51] })
      .mockResolvedValueOnce({ handled: true, messageIds: [52] });
    f.api.sendDocument.mockRejectedValueOnce({ error_code: 413 });
    const first = await f.execute();
    expect(first.status).toBe('partial');
    expect(first.deliverables?.filter((d) => !d.delivered).map((d) => d.id)).toEqual(['report']);
    expect(first.result).toMatchObject({
      receipts: expect.arrayContaining([
        expect.objectContaining({ operationId: 'report', status: 'rejected', messageIds: [] }),
        expect.objectContaining({ operationId: 'text', status: 'delivered', messageIds: [40] }),
        expect.objectContaining({ operationId: 'picture', status: 'delivered', messageIds: [41] }),
        expect.objectContaining({ operationId: 'link1', messageIds: [51] }),
        expect.objectContaining({ operationId: 'link2', messageIds: [52] }),
      ]),
    });
    expect(f.remember.mock.calls[0]?.[3].artifactIds).toEqual(['artifact-1']);
    expect(f.api.editMessageText.mock.calls.at(-1)?.[2]).toContain('parziale');
    const retried = await f.execute();
    expect(retried.status).toBe('completed');
    expect(f.api.sendDocument).toHaveBeenCalledTimes(2);
    expect(f.runtime.run).toHaveBeenCalledTimes(1);
    expect(f.api.sendPhoto).toHaveBeenCalledTimes(1);
    expect(f.api.sendMessage).toHaveBeenCalledTimes(1);
    expect(f.deliverLink).toHaveBeenCalledTimes(2);
  });

  it('requires an image receipt even when the observation was successful and text arrived', async () => {
    const f = fixture();
    f.task.contract.deliverables = [
      { id: 'operation:1', description: 'photo', requiresDelivery: true },
    ];
    f.runtime.run.mockResolvedValue({
      text: 'fixture',
      sources: [],
      status: 'complete',
      runtimeArtifacts: [],
      observations: [{ operationId: 'operation:1', status: 'succeeded' }],
    });
    expect(await f.execute()).toMatchObject({
      status: 'partial',
      deliverables: [{ id: 'operation:1', verified: true, delivered: false }],
    });
  });
  it('never promotes an unrelated receipt to evidence for missing work', async () => {
    const f = fixture();
    f.task.contract.deliverables = [{ id: 'missing', description: 'file', requiresDelivery: true }];
    const outcome = await f.execute();
    expect(outcome).toMatchObject({
      status: 'partial',
      deliverables: [{ id: 'missing', verified: false, delivered: false }],
    });
  });

  it('never applies a receipt from another adapter or a stale revision to a companion task', async () => {
    const f = fixture();
    f.task.messageIds = [111];
    const understanding = { interactions: [{ kind: 'cancel', referentIds: ['work:task-a'] }] };
    const run = (repliedToMessageId: number, revision: number) =>
      f.service.control(
        understanding as never,
        f.input.person,
        { ...f.input.context, repliedToMessageId },
        'it',
        'annulla',
        {
          id: 'task-a',
          kind: 'companion_task',
          state: 'running',
          label: 'report',
          revision,
          updatedAt: f.task.updatedAt.toISOString(),
        },
      );
    expect(await run(222, 1)).toBeNull();
    expect(await run(111, 2)).toBeNull();
    expect(f.repository.control).not.toHaveBeenCalled();
    expect(await run(111, 1)).toContain('Ho fermato');
    expect(f.repository.control).toHaveBeenCalledTimes(1);
  });

  it('resolves synchronous and deferred clarification by exact receipt, scope and version', async () => {
    const f = fixture();
    f.task.payload['pending'] = { prompt: 'Quale lingua?' };
    const person = f.input.person;
    expect(
      await f.service.pendingClarification(person, { ...f.input.context, repliedToMessageId: 999 }),
    ).toBeNull();
    const context = { ...f.input.context, repliedToMessageId: 4 };
    const question = (await f.service.pendingClarification(person, context))!;
    expect(await f.service.consumeClarification(person, context, question)).toBe(true);
    expect(f.repository.resolveClarification).toHaveBeenCalledWith({
      taskId: 'task-a',
      expectedVersion: 1,
      scope: { actorTelegramId: 10, chatId: -20, threadId: 3 },
      repliedToMessageId: 4,
    });
    f.repository.resolveClarification.mockResolvedValueOnce(null);
    await expect(
      f.service.submit({ ...f.input, context }, { botId: 1, updateId: 2, clarification: question }),
    ).rejects.toThrow('changed');
    expect(f.repository.resolveClarification.mock.calls.at(-1)?.[0]).toMatchObject({
      taskId: 'task-a',
      expectedVersion: 1,
      deferred: { contract: { goal: f.input.request } },
    });
    expect(f.runtime.run).not.toHaveBeenCalled();
  });

  it('handles status and cancellation without invoking the runtime', async () => {
    const f = fixture();
    const understanding = {
      interactions: [
        { kind: 'status', referentIds: ['work:task-a'] },
        { kind: 'cancel', referentIds: ['work:task-a'] },
      ],
    };
    const text = await f.service.control(
      understanding as never,
      f.input.person,
      f.input.context,
      'italian',
    );
    expect(text).toContain('Ci sto lavorando');
    expect(text).toContain('Ho fermato');
    expect(f.repository.control).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'cancel',
        expectedVersion: 1,
        scope: { actorTelegramId: 10, chatId: -20, threadId: 3 },
      }),
    );
    expect(f.runtime.run).not.toHaveBeenCalled();
  });

  it('keeps missing input waiting without invoking any provider or delivery', async () => {
    const f = fixture();
    f.task.payload['pending'] = { prompt: 'Quale episodio intendi?' };
    expect(await f.execute()).toMatchObject({
      status: 'waiting_for_user',
      reason: 'missing_input',
    });
    expect(f.runtime.run).not.toHaveBeenCalled();
    expect(f.api.sendMessage).not.toHaveBeenCalled();
  });

  it('a request for a serious tone preserves the active plan and execution', async () => {
    const f = fixture();
    const text = await f.service.control(
      {
        interactions: [{ kind: 'amend_work', referentIds: ['work:task-a'] }],
        proposedOperations: [],
        missingSlots: [],
        socialPosture: { socialSignal: { humorAllowed: false } },
      } as never,
      f.input.person,
      f.input.context,
      'it',
      'parla seriamente',
    );
    expect(text).toContain('niente battute');
    expect(f.repository.patchPresentation).toHaveBeenCalledWith(
      'task-a',
      { actorTelegramId: 10, chatId: -20, threadId: 3 },
      1,
      { humorAllowed: false },
    );
    expect(f.repository.control).not.toHaveBeenCalled();
    expect(f.runtime.run).not.toHaveBeenCalled();
  });
});
