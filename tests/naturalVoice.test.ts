import type { Context } from 'grammy';
import { describe, expect, it, vi } from 'vitest';
import { plannedActionSchema } from '../src/agent/schemas.js';
import type { ToolExecutionOutput } from '../src/agent/types.js';
import { cortexToolCallSchema } from '../src/brain/cortex/schema.js';
import { turnEvaluationSchema } from '../src/brain/schemas.js';
import { TurnEvaluator } from '../src/brain/turnEvaluator.js';
import {
  buildTurnContext,
  requestedActionsFromUnderstanding,
  turnUnderstandingFromEvaluation,
} from '../src/companion/context/contracts.js';
import type {
  AgentRuntimeDependencies,
  AgentRuntimeInput,
} from '../src/services/runtimeTools/contracts.js';
import { runtimeDefinitions } from '../src/services/runtimeTools/definitions.js';
import { mediaTools } from '../src/services/runtimeTools/media.js';
import { buildChatContext } from '../src/telegram/context.js';
import { fakeLLM } from './helpers.js';

const full = 'È una storia lunga.\n\n' + 'Questo è il testo completo. '.repeat(130) + 'Fine 👋';
const request = '@GooneuroBot leggimi questo commento per intero';
const chat = { id: 1, type: 'private' };
const baseInput: AgentRuntimeInput = {
  request,
  language: 'it',
  person: { telegramId: 1, userHandle: '@alice' },
  context: {
    chatId: 1,
    isGroup: false,
    isBotMentioned: true,
    isGroupAdmin: true,
    isReplyToBot: false,
  },
  recentMessages: [],
};

function fixtures(timeoutMs = 60_000) {
  const synth = vi.fn(async () => Buffer.from('audio'));
  const disabled = { enabled: false };
  const deps = {
    tts: { enabled: true, synth },
    config: { voice: { tts: { maxChars: 600, timeoutMs } }, linkMedia: disabled },
    knowledge: disabled,
    anime: disabled,
    animeArchive: disabled,
    grounding: disabled,
    video: disabled,
    music: disabled,
    capabilities: disabled,
    media: { canGenerateImage: false },
    llm: { capabilities: { chat: false } },
  } as unknown as AgentRuntimeDependencies;
  return { synth, deps };
}

async function run(
  overrides: Partial<AgentRuntimeInput>,
  args: Record<string, unknown> = {},
  query?: string,
  dependency?: ToolExecutionOutput,
) {
  const { synth, deps } = fixtures();
  const input = { ...baseInput, ...overrides };
  const signal = new AbortController().signal;
  const output = await mediaTools(deps, input).tts({
    request: input.request,
    signal,
    metadata: {},
    action: plannedActionSchema.parse({ id: 'speak', tool: 'tts', purpose: 'read', args, query }),
    dependencies: dependency ? new Map([['translation', dependency]]) : new Map(),
  });
  return { output, synth, signal };
}

describe('natural voice source selection', () => {
  it.each(['text', 'caption'])(
    'uses all Telegram %s despite a short quote and a model preview',
    async (field) => {
      const context = await buildChatContext(
        {
          chat,
          message: {
            chat,
            text: request,
            quote: { text: full.slice(0, 40) },
            reply_to_message: { chat, message_id: 20, [field]: full },
          },
        } as unknown as Context,
        'GooneuroBot',
      );
      expect(context?.repliedToText).toBe(full);
      const { synth, signal, output } = await run(
        { context: context! },
        { voiceText: full.slice(0, 800) },
        full.slice(0, 2000),
      );
      expect(synth.mock.calls).toEqual([[full, 'it', signal]]);
      expect(output.verified).toBe(true);
    },
  );

  it('never promotes a partial quote to a complete Telegram message', async () => {
    const context = await buildChatContext(
      {
        chat,
        message: {
          chat,
          text: request,
          quote: { text: 'Frammento' },
          reply_to_message: { chat, message_id: 20 },
        },
      } as unknown as Context,
      'GooneuroBot',
    );
    expect(context?.repliedToText).toBeUndefined();
    const { synth } = await run({ context: context! }, { source: 'reply' });
    expect(synth).not.toHaveBeenCalled();
  });

  it('keeps long voice payloads out of the bounded query field in either evaluator', () => {
    const call = { tool: 'tts', query: full, reason: 'requested reading' };
    const expected = { tool: 'tts', args: { voiceText: full }, reason: call.reason };
    expect(cortexToolCallSchema.parse(call)).toEqual(expected);
    expect(turnEvaluationSchema.parse({ toolCalls: [call] }).toolCalls).toEqual([expected]);
    expect(cortexToolCallSchema.safeParse({ ...call, tool: 'web_search' }).success).toBe(false);
  });

  it.each(['Leggi ad alta voce: ', 'Mandalo vocale:\n', 'Read aloud: '])(
    'preserves the full inline passage after %s',
    async (prefix) => {
      const { synth, signal } = await run(
        {
          context: { ...baseInput.context, repliedToText: 'Altro testo' },
          request: prefix + full + '\n[media context]: Never read this',
        },
        { voiceText: full.slice(0, 40) },
      );
      expect(synth.mock.calls).toEqual([[full, 'it', signal]]);
    },
  );

  it('uses the entire quotation including nested punctuation', async () => {
    const { synth, signal } = await run({ request: 'Potresti leggermi «' + full + '»?' });
    expect(synth.mock.calls).toEqual([[full, 'it', signal]]);
  });

  it('reads the requested previous message from scoped history instead of the model preview', async () => {
    const { synth, signal } = await run(
      {
        request: 'Leggimi il messaggio precedente',
        recentMessages: [{ handle: 'BOT', text: full }],
      },
      { voiceText: full.slice(0, 650) },
    );
    expect(synth.mock.calls).toEqual([[full, 'it', signal]]);
  });

  it('does not speak the instruction or an unrelated previous message on a missing reply', async () => {
    const { output, synth } = await run(
      { recentMessages: [{ handle: '@other', text: 'Estraneo' }] },
      {},
      request,
    );
    expect(output.verified).toBe(false);
    expect(synth).not.toHaveBeenCalled();
  });

  it('does not read history when the user has disabled it', async () => {
    const { synth } = await run(
      {
        context: { ...baseInput.context, withoutHistory: true },
        recentMessages: [{ handle: 'BOT', text: full }],
      },
      { source: 'latest' },
    );
    expect(synth).not.toHaveBeenCalled();
  });

  it('speaks the full verified translation and leaves its short summary and original reply alone', async () => {
    const { synth, signal } = await run(
      {
        request: 'Traduci questo e leggilo',
        context: { ...baseInput.context, repliedToText: 'Original' },
      },
      {},
      undefined,
      { verified: true, summary: full.slice(0, 50), data: { kind: 'text', text: full } },
    );
    expect(synth.mock.calls).toEqual([[full, 'it', signal]]);
  });

  it('preserves generated text when asked to respond in a voice note', async () => {
    const { synth, signal } = await run(
      {
        request: 'Rispondi con un vocale',
        context: { ...baseInput.context, repliedToText: 'Originale' },
      },
      { voiceText: 'Ciao!' },
    );
    expect(synth.mock.calls).toEqual([['Ciao!', 'it', signal]]);
  });

  it.each([
    [60_000, 900_000],
    [280_000, 900_000],
    [900_000, 900_000],
  ])('budgets longer synthesis for timeout %d', (timeoutMs, expected) => {
    expect(
      runtimeDefinitions(fixtures(timeoutMs).deps, baseInput).find(({ name }) => name === 'tts')
        ?.timeoutMs,
    ).toBe(expected);
  });

  it('carries long evaluator voiceText in args without triggering a short-query clarification', async () => {
    const llm = fakeLLM({
      json: {
        action: 'make_voice',
        providerRequests: ['tts'],
        voiceText: full,
        reason: 'requested reading',
      },
    });
    const evaluator = new TurnEvaluator(llm, { enabled: true, model: 'test', temperature: 0 });
    const evaluation = await evaluator.evaluate({
      currentMessage: request,
      botIsAddressed: true,
      scene: {
        currentTopic: 'test',
        energy: 'medium',
        humorStyle: [],
        activeUsers: [],
        mentionedUsers: [],
        openThreads: [],
        botIsBeingAddressed: true,
        botIsBeingCriticized: false,
        userIntent: 'ask_bot',
        shouldUseMemory: false,
        shouldBeDefensive: false,
        bestAngle: '',
        risk: 'low',
      },
      history: [],
      recentBotReplies: [],
      recentNegativeFeedback: false,
      capabilities: {
        webSearch: false,
        imageLookup: false,
        news: false,
        knowledge: false,
        music: false,
        imageGeneration: false,
        videoGeneration: false,
        translation: false,
        tts: true,
      },
      groundingHints: { wantsWebSearch: false, wantsImageLookup: false },
    });
    expect(evaluation.voiceText).toBe(full);
    const message = { messageText: request, timestamp: new Date() };
    const turn = buildTurnContext({
      botId: 1,
      updateId: 2,
      person: baseInput.person,
      context: baseInput.context,
      message,
      transcribed: message,
      capabilitySnapshot: [],
    });
    const understanding = turnUnderstandingFromEvaluation(evaluation, turn);
    const tts = requestedActionsFromUnderstanding(understanding).find(({ tool }) => tool === 'tts');
    expect(tts?.args?.voiceText).toBe(full);
    expect(tts?.query).toBeUndefined();
  });
});
