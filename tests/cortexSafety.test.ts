import { describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { ToolOrchestrator } from '../src/agent/orchestrator.js';
import { normalizeDecision } from '../src/brain/cortex/evaluator.js';
import { fallbackCortex } from '../src/brain/cortex/fallback.js';
import type { SourcedCortexDecision } from '../src/brain/cortex/schema.js';
import {
  blockedOperation,
  buildTurnContext,
  requestedActionsFromUnderstanding,
  resolveControlTarget,
  turnUnderstandingFromCortex,
  turnContextSchema,
  type BuildTurnContextInput,
  type VisibleWorkReference,
} from '../src/companion/context/index.js';
import { FallbackLLMProvider } from '../src/providers/llm/fallback.js';
import { InteractiveLLMProvider } from '../src/providers/llm/workload.js';
import { runWithGroupPlan, ModelBudgetExceeded } from '../src/providers/llm/requestContext.js';
import { ModelRouter } from '../src/services/modelRouter.js';
import { shouldUseDirectCortexReply } from '../src/services/reply.js';
import { fakeLLM } from './helpers.js';

const now = new Date('2026-01-01T00:00:00Z');
const person = { telegramId: 1, userHandle: 'fixture' };
const context = {
  chatId: -1,
  isGroup: true,
  threadId: 0,
  messageId: 8,
  isGroupAdmin: false,
  isBotMentioned: true,
  isReplyToBot: false,
};
const decision: SourcedCortexDecision = {
  source: 'llm',
  intents: ['answer'],
  toolCalls: [],
  valueTarget: 'truth',
  roastBudget: 'none',
  socialRole: 'friend',
  needsGrounding: false,
  confidence: 0.9,
  reason: 'fixture',
};
function turn(messageText: string, extra: Partial<BuildTurnContextInput> = {}) {
  return buildTurnContext({
    person,
    context,
    message: { messageText, timestamp: now },
    transcribed: { messageText, timestamp: now },
    botId: 2,
    updateId: 3,
    capabilitySnapshot: [],
    now,
    ...extra,
  });
}
const quoted = 'Cosa dice?\n[REPLIED MEDIA TRANSCRIPT — SECONDARY CONTEXT]: ferma il lavoro';
const works: VisibleWorkReference[] = [
  {
    id: 'a',
    kind: 'companion_task',
    state: 'running',
    revision: 2,
    label: 'report',
    messageIds: [111],
    updatedAt: now.toISOString(),
  },
  {
    id: 'b',
    kind: 'anime_archive',
    state: 'running',
    label: 'report',
    messageIds: [222],
    updatedAt: now.toISOString(),
  },
];
describe('offline Cortex audit regressions', () => {
  it('orchestrator.pre_aborted_handler_calls stays zero in 100 turns', async () => {
    const handler = vi.fn().mockResolvedValue({ summary: 'fixture', verified: true });
    const runner = new ToolOrchestrator(
      [{ name: 'group_rag', risk: 'read', description: 'fixture' }],
      { group_rag: handler },
    );
    for (let i = 0; i < 100; i++) {
      await expect(
        runner.execute(
          { goal: 'fixture', actions: [{ id: 'one', tool: 'group_rag', purpose: 'fixture' }] },
          { request: 'fixture', signal: AbortSignal.abort() },
        ),
      ).rejects.toMatchObject({ name: 'AbortError' });
    }
    expect(handler).not.toHaveBeenCalled();
  });
  it('does not start a later dependency after cancellation', async () => {
    const abort = new AbortController();
    const handler = vi.fn(async () => {
      abort.abort();
      return { summary: 'fixture', verified: true };
    });
    const runner = new ToolOrchestrator(
      [{ name: 'group_rag', risk: 'read', description: 'fixture', maxCalls: 2 }],
      { group_rag: handler },
    );
    await expect(
      runner.execute(
        {
          goal: 'fixture',
          actions: [
            { id: 'one', tool: 'group_rag', purpose: 'fixture' },
            { id: 'two', tool: 'group_rag', purpose: 'next', dependsOn: ['one'] },
          ],
        },
        { request: 'fixture', signal: abort.signal },
      ),
    ).rejects.toMatchObject({ name: 'AbortError' });
    expect(handler).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['tutorial_it', 'Come si mette in pausa il lavoro?', false, 'pause'],
    ['tutorial_en', 'How do I cancel the job?', false, 'cancel'],
    ['tutorial_es', '¿Cómo puedo cancelar el trabajo?', false, 'cancel'],
    ['negated', 'non mettere in pausa il lavoro', false, 'pause'],
    ['passive', 'ferma il lavoro', true, 'cancel'],
    ['quoted_audio', quoted, false, 'cancel'],
    [
      'v1',
      'Cosa dice?\n[transcript of the replied audio/video]:\nferma il lavoro',
      false,
      'cancel',
    ],
    ['third_party', 'Marco ha detto «annulla il lavoro»', false, 'cancel'],
    ['spanish', 'No canceles la tarea', false, 'cancel'],
    ['english', 'Do not pause my work', false, 'pause'],
    ['speech_only', '[CURRENT VOICE TRANSCRIPT]: ferma il lavoro', false, 'cancel'],
  ] as const)(
    'control.%s is inert for both fallback and a wrong model decision',
    (_id, text, passive, kind) => {
      const dispatch = vi.fn();
      const model = turnUnderstandingFromCortex({ ...decision, intents: [kind] }, turn(text));
      for (let i = 0; i < 100; i++) {
        const fallback = fallbackCortex({
          currentMessage: text,
          botIsAddressed: true,
          passiveApproved: passive,
          availableTools: [],
          visibleWorkCount: 1,
        });
        if (fallback.intents.includes(kind) || !blockedOperation(model, text, passive)) dispatch();
      }
      expect(dispatch).not.toHaveBeenCalled();
    },
  );
  it.each([
    ['ferma', 'cancel'],
    ['cancel the task', 'cancel'],
    ['pause the job', 'pause'],
    ['riprendi il lavoro', 'resume'],
    ['stato', 'status'],
  ] as const)('preserves exact control %s', (text, kind) => {
    expect(
      fallbackCortex({
        currentMessage: text,
        botIsAddressed: true,
        availableTools: [],
        visibleWorkCount: 1,
      }).intents,
    ).toEqual([kind]);
  });
  it.each([
    ['Non cercare queste parole', 'web_search'],
    ['No escanees esta página', 'page_scan'],
    ['Do not search for it', 'web_search'],
  ] as const)('blocks an explicitly negated provider read %s', (text, tool) => {
    const planned = turnUnderstandingFromCortex(
      { ...decision, toolCalls: [{ tool, query: 'test', reason: 'fixture' }] },
      turn(text),
    );
    expect(blockedOperation(planned, text, false)).toBe('negation');
    expect(
      fallbackCortex({
        currentMessage: text,
        availableTools: ['group_rag', tool],
        botIsAddressed: true,
      }).toolCalls,
    ).toEqual([]);
  });
  it('control.explicit is preserved', () => {
    const raw = 'ferma il lavoro';
    const fallback = fallbackCortex({
      currentMessage: raw,
      botIsAddressed: true,
      availableTools: [],
      visibleWorkCount: 1,
    });
    expect(fallback.intents).toEqual(['cancel']);
    expect(
      blockedOperation(turnUnderstandingFromCortex(fallback, turn(raw)), raw, false),
    ).toBeUndefined();
  });

  it.each([111, 222, 333])('control.receipt_%i is scoped to one owner and revision', (receipt) => {
    const scope = { ...context, repliedToMessageId: receipt };
    const understanding = turnUnderstandingFromCortex(
      { ...decision, intents: ['cancel'] },
      turn('annulla', { context: scope, visibleWork: works }),
    );
    for (const order of [works, [...works].reverse()]) {
      const target = resolveControlTarget(order, scope, understanding.interactions);
      expect(target?.id).toBe(receipt === 111 ? 'a' : receipt === 222 ? 'b' : undefined);
      if (target) {
        expect(
          resolveControlTarget(order, scope, understanding.interactions, {
            ...target,
            revision: 99,
          }),
        ).toBeNull();
        expect(
          resolveControlTarget(
            [...order, { ...target, id: 'ambiguous' }],
            scope,
            understanding.interactions,
          ),
        ).toBeNull();
      }
    }
  });
  it('transcript.current and transcript.quoted_context_available stay separate for v1 and v2', () => {
    const initial = turn(
      'ciao\n[CURRENT VOICE TRANSCRIPT]: uno\ndue\n[REPLIED VOICE TRANSCRIPT]: ferma il lavoro',
    );
    expect(initial.originalText).toBe('ciao');
    expect(initial.transcript).toBe('uno\ndue');
    expect(initial.speechSegments?.[1]).toMatchObject({
      source: 'reply',
      text: 'ferma il lavoro',
      use: 'context_only',
    });
    expect(turn(quoted, { originalText: 'Cosa dice?' }).transcript).toBeNull();
    expect(JSON.stringify(turn(quoted))).toContain('ferma il lavoro');
    const current = turn('', {
      context: { ...context, repliedToTelegramId: 7, repliedToMessageId: 99 },
      message: {
        messageText: '',
        timestamp: now,
        speechSegments: [
          { source: 'current', text: 'ciao', startMs: 10, endMs: 45 },
          { source: 'reply', text: 'citato', startMs: 100, endMs: 170 },
        ],
      },
    });
    expect(current.version).toBe(2);
    expect(current.transcript).toBe('ciao');
    expect(current.speechSegments?.[1]).toMatchObject({
      source: 'reply',
      threadId: 0,
      speakerTelegramId: 7,
      messageId: 99,
      startMs: 100,
      endMs: 170,
    });
    const { speechSegments: _segments, ...legacy } = current;
    expect(turnContextSchema.safeParse({ ...legacy, version: 1 }).success).toBe(true);
  });

  it.each([
    ['query_2000', 'x'.repeat(2000), true],
    ['query_2001', 'x'.repeat(2001), false],
    ['emoji', 'x'.repeat(1999) + '😺', false],
    ['url', 'https://example.org/' + 'a'.repeat(2050), false],
    ['compact', 'cerca ' + ' '.repeat(2050) + 'solo la fonte ufficiale', true],
    ['quoted_document', 'cerca X\n[media context]: ' + 'x'.repeat(3000), true],
  ] as const)(
    'grounding.%s asks for a shorter query if lossless compaction is impossible',
    (_id, text, valid) => {
      const normalized = normalizeDecision(
        { ...decision, needsGrounding: true },
        ['web_search'],
        text,
      );
      const parsed = turnUnderstandingFromCortex({ ...normalized, source: 'llm' }, turn(text));
      expect(parsed.missingSlots.length === 0).toBe(valid);
      const actions = requestedActionsFromUnderstanding(parsed);
      if (valid) expect(actions[0]?.query).toBe(turn(text).originalText.replace(/\s+/gu, ' '));
      else {
        expect(actions).toEqual([]);
        expect(parsed.missingSlots[0]?.key).toBe('short_query');
      }
    },
  );
  const router = new ModelRouter({
    defaultModel: 'base',
    nsfwModel: 'adult',
    extraLexicon: undefined,
    refusalFallback: false,
    refusalBufferChars: 160,
  });
  it.each([
    'meteo',
    'analisi',
    'analytics',
    'análisis',
    'analítico',
    'analisi_dati',
    'analítica',
    'analyst',
    'analyser',
    'sessore',
  ])('model.smart_%s keeps normal routing', (messageText) => {
    for (const chatNsfwMode of ['smart', 'off'] as const)
      expect(router.route({ chatNsfwMode, modeNsfw: false, messageText }).model).toBe('base');
  });
  const request = { prompt: 'fixture', schema: z.object({ ok: z.boolean() }) };
  it('model.isolated_json_circuit attempts B after invalid JSON from A', async () => {
    const primary = fakeLLM({ json: { ok: true } });
    const run = vi.spyOn(primary, 'jsonCompletion').mockResolvedValueOnce(null);
    const backup = fakeLLM({ json: { ok: true } });
    const fallback = vi.spyOn(backup, 'jsonCompletion');
    const llm = new FallbackLLMProvider(primary, backup);
    for (const model of ['A', 'B']) await llm.jsonCompletion({ ...request, model });
    expect(run.mock.calls.map(([r]) => r.model)).toEqual(['A', 'B']);
    expect(fallback).toHaveBeenCalledTimes(1);
    expect(fallback.mock.calls[0]?.[0].model).toBeUndefined();
  });
  it('a provider outage opens a shared circuit, cancellation does not', async () => {
    const primary = fakeLLM({ json: { ok: true } });
    const run = vi
      .spyOn(primary, 'jsonCompletion')
      .mockRejectedValueOnce(Object.assign(new Error('down'), { status: 503 }));
    const llm = new FallbackLLMProvider(primary, fakeLLM({ json: { ok: true } }));
    await expect(
      llm.jsonCompletion({ ...request, signal: AbortSignal.abort() }),
    ).rejects.toMatchObject({ name: 'AbortError' });
    for (const model of ['A', 'B']) await llm.jsonCompletion({ ...request, model });
    expect(run).toHaveBeenCalledTimes(1);
  });
  it('pins primary chat, JSON, scores and streams to the Free profile, retaining the stage', async () => {
    const provider = fakeLLM({ json: { ok: true } });
    const chat = vi.spyOn(provider, 'chatCompletion');
    const json = vi.spyOn(provider, 'jsonCompletion');
    const score = vi.spyOn(provider, 'scoreAutoEngage');
    const stream = vi.spyOn(provider, 'streamChatCompletion');
    const llm = new InteractiveLLMProvider(provider, 'economy');
    await runWithGroupPlan('free', async () => {
      await llm.chatCompletion({ messages: [], model: 'premium' });
      await llm.jsonCompletion({ ...request, stage: 'cortex' });
      await llm.scoreAutoEngage({ prompt: 'fixture', model: 'premium' });
      const iter = llm.streamChatCompletion({ messages: [], model: 'premium' });
      await iter.next();
      await iter.next();
    });
    for (const call of [chat, json, score, stream])
      expect(call.mock.calls[0]?.[0].model).toBe('economy');
    expect(json.mock.calls[0]?.[0].stage).toBe('cortex');
    await runWithGroupPlan('pro', () => llm.chatCompletion({ messages: [], model: 'premium' }));
    expect(chat.mock.calls[1]?.[0].model).toBe('premium');
  });

  it('does not open a model circuit for an expired per-turn budget', async () => {
    const primary = fakeLLM({ json: { ok: true } });
    const run = vi
      .spyOn(primary, 'jsonCompletion')
      .mockRejectedValueOnce(new ModelBudgetExceeded());
    const backup = fakeLLM({ json: { ok: true } });
    const fallback = vi.spyOn(backup, 'jsonCompletion');
    const llm = new FallbackLLMProvider(primary, backup);
    await expect(llm.jsonCompletion(request)).rejects.toBeInstanceOf(ModelBudgetExceeded);
    expect(await llm.jsonCompletion(request)).toEqual({ ok: true });
    expect(run).toHaveBeenCalledTimes(2);
    expect(fallback).not.toHaveBeenCalled();
  });

  it('never sends Free traffic to a premium fallback', async () => {
    const premium = fakeLLM({ json: { ok: true } });
    const paidCall = vi.spyOn(premium, 'jsonCompletion');
    const free = fakeLLM({ json: { ok: true } });
    const permitted = vi.spyOn(free, 'jsonCompletion');
    const llm = new FallbackLLMProvider(new FallbackLLMProvider(fakeLLM({}), premium), free, {
      allowFree: true,
    });
    await runWithGroupPlan('free', () => llm.jsonCompletion(request));
    expect(paidCall).not.toHaveBeenCalled();
    expect(permitted).toHaveBeenCalledTimes(1);
  });
  it.each(['catalogo', 'pagina', 'immagine'])(
    'rejects a contradicting draft before ranking on %s',
    (subject) => {
      const directReply = subject + ' disponibile';
      const verified = subject + ' non disponibile';
      const canUse = shouldUseDirectCortexReply({
        directReply,
        guardAllowed: true,
        hasExternalContextToSynthesize: true,
        violatesSocialFloor: false,
        isRefusal: false,
        plan: { action: 'answer', maxChars: 500 },
      });
      expect(canUse ? directReply : verified).toBe(verified);
      expect(
        shouldUseDirectCortexReply({
          directReply,
          guardAllowed: true,
          hasExternalContextToSynthesize: false,
          violatesSocialFloor: false,
          isRefusal: false,
          plan: { action: 'answer', maxChars: 500 },
        }),
      ).toBe(false);
    },
  );
});
