import { describe, expect, it, vi } from 'vitest';
import { ResponseRanker } from '../src/brain/responseRanker.js';
import { rankCandidatesSafely } from '../src/brain/responseRanker.js';
import {
  candidateCountForModel,
  ReplyGenerationUnavailableError,
  ResponseGenerator,
  shouldSuppressUnavailableSocialReply,
} from '../src/brain/responseGenerator.js';
import { RepetitionGuard } from '../src/brain/repetitionGuard.js';
import { decideReplyAcceptance } from '../src/brain/replyAcceptance.js';
import { ReplyPlanner } from '../src/brain/replyPlanner.js';
import { StyleEngine } from '../src/brain/styleEngine.js';
import type {
  BotReplyRecord,
  ReplyPlan,
  SceneAnalysis,
  TurnEvaluation,
} from '../src/brain/types.js';
import { TurnEvaluator } from '../src/brain/turnEvaluator.js';
import { fakeLLM } from './helpers.js';
import {
  conversationContractPrompt,
  createConversationContract,
  guardConversationalPromises,
} from '../src/companion/expression/index.js';
import { buildGeneratorSystem } from '../src/prompts/generator.js';
import { buildModeSection, formatModeInstruction } from '../src/prompts/index.js';
import { compactSocialLine, shouldUseDirectCortexReply } from '../src/services/reply.js';

const emptyPlan = (over: Partial<ReplyPlan> = {}): ReplyPlan => ({
  replyIntent: 'roast_user',
  action: 'banter_only',
  valueTarget: 'joke',
  roastBudget: 'heavy',
  socialRole: 'banter',
  mustBringValue: false,
  targetHandles: ['@bob'],
  tone: 'group-native',
  maxLines: 2,
  maxChars: 420,
  memoryIdsToUse: [],
  memoryUseMode: 'none',
  forbiddenReferences: [],
  bannedPhrases: [],
  noveltyInstruction: '',
  mustAnswer: true,
  ...over,
});

const scene = (over: Partial<SceneAnalysis> = {}): SceneAnalysis => ({
  currentTopic: '',
  energy: 'medium',
  humorStyle: [],
  activeUsers: [],
  mentionedUsers: [],
  openThreads: [],
  botIsBeingAddressed: true,
  botIsBeingCriticized: false,
  userIntent: 'continue_banter',
  shouldUseMemory: false,
  shouldBeDefensive: false,
  bestAngle: '',
  risk: 'low',
  ...over,
});

const evaluation = (over: Partial<TurnEvaluation> = {}): TurnEvaluation => ({
  shouldAct: true,
  action: 'answer',
  providerRequests: ['group_rag', 'knowledge_rag'],
  valueTarget: 'truth',
  roastBudget: 'light',
  socialRole: 'friend',
  confidence: 0.8,
  reason: 'test',
  ...over,
});

const reply = (text: string): BotReplyRecord => ({
  chatId: -1,
  text,
  normalizedText: text.toLowerCase().replace(/\s+/g, ' ').trim(),
  fingerprint: 'x',
  createdAt: new Date(),
  usedMemoryIds: [],
});

describe('ResponseRanker', () => {
  it('penalizes assistant tone and prefers punchy novel candidates', () => {
    const ranker = new ResponseRanker();
    const ranked = ranker.rank(
      [
        'Certo! Posso aiutarti con questo, spero ti sia utile.',
        'ma chi cazzo te lo ha chiesto, vai a dormire',
      ],
      { recent: [], plan: emptyPlan(), memories: [], maxChars: 420 },
    );
    expect(ranked[0]?.index).toBe(1);
  });

  it('prefers useful factual content over roast-only when the turn must bring value', () => {
    const ranker = new ResponseRanker();
    const ranked = ranker.rank(
      [
        'sei un coglione, fine analisi',
        'In realtà è falso: la RTX 5090 non costa sempre uguale, dipende da modello e disponibilità. Poi sì, comprarla a caso è da criminale del portafoglio.',
      ],
      {
        recent: [],
        plan: emptyPlan({
          replyIntent: 'answer_question',
          action: 'challenge_claim',
          valueTarget: 'truth',
          roastBudget: 'light',
          socialRole: 'truth_checker',
          mustBringValue: true,
        }),
        memories: [],
        maxChars: 420,
        userMessage: 'la rtx 5090 costa sempre 1000 euro',
      },
    );
    expect(ranked[0]?.index).toBe(1);
  });

  it('falls back to generation order when ranking fails instead of losing valid replies', () => {
    const candidates = ['prima risposta utile', 'seconda risposta utile'];
    const onError = vi.fn();
    const ranked = rankCandidatesSafely(
      {
        rank() {
          throw new Error('ranker offline');
        },
      },
      candidates,
      { recent: [], plan: emptyPlan(), memories: [], maxChars: 420 },
      onError,
    );

    expect(ranked.map((candidate) => candidate.index)).toEqual([0, 1]);
    expect(ranked.every((candidate) => candidate.reason === 'generation-order fallback')).toBe(
      true,
    );
    expect(onError).toHaveBeenCalledOnce();
  });
});

describe('reply acceptance', () => {
  const guard = new RepetitionGuard(0.72);

  it('ships a useful group-lore answer immediately when only its comic premise is familiar', () => {
    const answer =
      'Le cinque norme sono: niente referral truffa, fonti quando fai affermazioni, niente spam, il dissocio non è una licenza e chi chiede aiuto riceve aiuto. Poi torniamo pure a insultare i tuoi neuroni e il wallet.';
    const check = guard.check(
      answer,
      [
        reply('Il tuo wallet ha chiesto la protezione testimoni dopo l’ultima shitcoin.'),
        reply('Hai perso gli ultimi neuroni cercando un PDF fantasma.'),
      ],
      emptyPlan({
        replyIntent: 'answer_question',
        action: 'use_group_lore',
        valueTarget: 'joke',
        roastBudget: 'medium',
        mustBringValue: true,
      }),
      [],
    );
    const decision = decideReplyAcceptance([
      {
        text: answer,
        rank: { index: 0, score: 2.4, reason: 'clean', problems: [] },
        repetition: check,
        violatesSocialFloor: false,
      },
    ]);

    expect(check.repeatedPremises).toContain('money_trading');
    expect(check.hardBlocked).toBe(false);
    expect(decision.accepted?.text).toBe(answer);
    expect(decision.shouldRegenerate).toBe(false);
  });

  it('regenerates a true duplicate but retains it as a substantive last resort', () => {
    const answer = 'Le regole sono: niente spam e cita le fonti.';
    const check = guard.check(answer, [reply(answer)], emptyPlan(), []);
    const decision = decideReplyAcceptance([
      {
        text: answer,
        rank: { index: 0, score: 1.8, reason: 'repetitive', problems: ['repetitive'] },
        repetition: check,
        violatesSocialFloor: false,
      },
    ]);

    expect(check.hardBlocked).toBe(true);
    expect(decision.accepted).toBeNull();
    expect(decision.shouldRegenerate).toBe(true);
    expect(decision.recovery?.text).toBe(answer);
  });

  it('never recovers the old internal-failure deflections as if they were answers', () => {
    const text = 'La risposta generata stava riciclando troppo: riformulamene il punto importante.';
    const check = guard.check(
      text,
      [],
      emptyPlan({ replyIntent: 'answer_question', mustBringValue: true }),
      [],
    );
    const decision = decideReplyAcceptance([
      {
        text,
        rank: { index: 0, score: 1, reason: 'clean', problems: [] },
        repetition: check,
        violatesSocialFloor: false,
      },
    ]);

    expect(check.hardBlocked).toBe(true);
    expect(decision.accepted).toBeNull();
    expect(decision.recovery).toBeNull();
  });

  it('never recovers a rejected candidate that exposes non-authorized memory', () => {
    const text = 'Bob ha confidato una cosa privata';
    const check = guard.check(text, [], emptyPlan(), []);
    const decision = decideReplyAcceptance([
      {
        text,
        rank: { index: 0, score: 3, reason: 'clean', problems: [] },
        repetition: {
          ...check,
          allowed: false,
          hardBlocked: true,
          overusedMemoryIds: ['private-memory'],
        },
        violatesSocialFloor: false,
      },
    ]);

    expect(decision.accepted).toBeNull();
    expect(decision.recovery).toBeNull();
    expect(decision.shouldRegenerate).toBe(true);
  });
});

describe('ResponseGenerator', () => {
  it('carries no-new-work evidence through ordinary generation and repairs promises without another model call', async () => {
    const llm = fakeLLM({});
    const generated = 'Hai ragione, è uscito completamente bianco. Te lo rifaccio per bene.';
    const completion = vi.spyOn(llm, 'chatCompletion').mockResolvedValue({
      text: generated,
      usage: { estimated: true },
      model: 'fake',
    });
    const styleEngine = new StyleEngine();
    const currentScene = scene({ botIsBeingCriticized: true });
    const generator = new ResponseGenerator(llm, styleEngine, {
      model: 'fake',
      temperature: 0.5,
      topP: 0.9,
      frequencyPenalty: 0,
      presencePenalty: 0,
      candidateCount: 1,
      maxReplyChars: 420,
    });
    const result = await generator.generate({
      botUsername: '@bot',
      chatName: 'test',
      language: 'italian',
      modeName: 'Default',
      modeDescription: 'natural',
      nsfwEnabled: false,
      scene: currentScene,
      plan: emptyPlan({ action: 'answer', roastBudget: 'none' }),
      style: styleEngine.sample({
        modeName: 'Default',
        modeDescription: 'natural',
        scene: currentScene,
        recentBotReplies: [],
        nsfwEnabled: false,
        valueTarget: 'truth',
        roastBudget: 'none',
        socialRole: 'friend',
      }),
      history: [],
      currentUser: { telegramId: 1, userHandle: '@bob' },
      currentMessage: { messageText: 'il pdf è vuoto ma ok', timestamp: new Date() },
      retrievedMemories: [],
      botLabel: 'bot',
      grounding: conversationContractPrompt(createConversationContract(), {
        newWorkStarted: false,
      }),
    });
    expect(result.userPrompt).toContain('new work/retry/redelivery/schedule receipts = NONE');
    expect(result.userPrompt).toContain('Never blame the user, their links or their tone');
    expect(guardConversationalPromises(result.candidates[0] ?? '').text).toBe(
      'Hai ragione, è uscito completamente bianco.',
    );
    expect(completion).toHaveBeenCalledOnce();
  });

  it('suppresses provider outages only for disposable social turns', () => {
    expect(
      shouldSuppressUnavailableSocialReply(
        emptyPlan({ action: 'react_short', replyIntent: 'react_short', mustBringValue: false }),
      ),
    ).toBe(true);
    expect(
      shouldSuppressUnavailableSocialReply(
        emptyPlan({ action: 'banter_only', replyIntent: 'roast_user', mustBringValue: false }),
      ),
    ).toBe(true);
    expect(
      shouldSuppressUnavailableSocialReply(
        emptyPlan({ action: 'answer', replyIntent: 'answer_question', mustBringValue: true }),
      ),
    ).toBe(false);
  });

  it('uses one candidate for token-constrained Gemma and preserves fan-out for larger models', () => {
    expect(candidateCountForModel(3, 'gemma-4-26b-a4b-it')).toBe(1);
    expect(candidateCountForModel(3, 'google/gemma-4-31b-it')).toBe(1);
    expect(candidateCountForModel(3, 'gemini-3.6-flash')).toBe(3);
  });

  it('retries empty visible replies before giving up on the candidate', async () => {
    const chatCompletion = vi
      .fn()
      .mockResolvedValueOnce({
        text: '',
        model: 'gemma-4-26b-a4b-it',
        finishReason: 'length',
        usage: { inputTokens: 10, outputTokens: 1, estimated: false },
      })
      .mockResolvedValueOnce({
        text: 'Respira: la paura di volare si batte con esposizione graduale e controllo dei dati, non col jet privato immaginario.',
        model: 'gemma-4-26b-a4b-it',
        finishReason: 'stop',
        usage: { inputTokens: 11, outputTokens: 24, estimated: false },
      });
    const generator = new ResponseGenerator({ chatCompletion } as never, new StyleEngine(), {
      model: 'gemma-4-26b-a4b-it',
      temperature: 0.8,
      topP: 0.9,
      frequencyPenalty: 0,
      presencePenalty: 0,
      candidateCount: 1,
      maxReplyChars: 420,
    });
    const callOne = (
      generator as unknown as {
        callOne(
          system: string,
          prompt: string,
          model?: string,
        ): Promise<{
          text: string;
          usage: { inputTokens?: number; outputTokens?: number };
        }>;
      }
    ).callOne.bind(generator);

    const result = await callOne('system', 'prompt', 'gemma-4-26b-a4b-it');

    expect(chatCompletion).toHaveBeenCalledTimes(2);
    expect(chatCompletion.mock.calls[1]?.[0].maxTokens).toBeGreaterThan(
      chatCompletion.mock.calls[0]?.[0].maxTokens ?? 0,
    );
    expect(result.text).toMatch(/paura di volare/i);
    expect(result.usage).toMatchObject({ inputTokens: 11, outputTokens: 24 });
  });

  it('throws after repeated empty visible replies', async () => {
    const chatCompletion = vi.fn().mockResolvedValue({
      text: '',
      model: 'gemma-4-26b-a4b-it',
      finishReason: 'stop',
      usage: { inputTokens: 10, outputTokens: 1, estimated: false },
    });
    const generator = new ResponseGenerator({ chatCompletion } as never, new StyleEngine(), {
      model: 'gemma-4-26b-a4b-it',
      temperature: 0.8,
      topP: 0.9,
      frequencyPenalty: 0,
      presencePenalty: 0,
      candidateCount: 1,
      maxReplyChars: 420,
    });
    const callOne = (
      generator as unknown as {
        callOne(system: string, prompt: string, model?: string): Promise<{ text: string }>;
      }
    ).callOne.bind(generator);

    await expect(callOne('system', 'prompt', 'gemma-4-26b-a4b-it')).rejects.toThrow(
      /empty visible reply/i,
    );
    expect(chatCompletion).toHaveBeenCalledTimes(2);
  });

  it('uses the distinct rescue model once when every primary reply candidate rejects', async () => {
    const chatCompletion = vi.fn(async (request: { model?: string }) => {
      if (request.model === 'gemini-3.7-flash') throw new Error('503 upstream exhausted');
      return {
        text: 'rescue riuscito',
        model: request.model ?? null,
        finishReason: 'stop',
        usage: { inputTokens: 12, outputTokens: 4, estimated: false },
      };
    });
    const styleEngine = new StyleEngine();
    const currentScene = scene({ userIntent: 'random_chatter' });
    const generator = new ResponseGenerator({ chatCompletion } as never, styleEngine, {
      model: 'gemini-3.7-flash',
      rescueModel: 'qwen/qwen3.5-397b-a17b',
      temperature: 0.8,
      topP: 0.9,
      frequencyPenalty: 0,
      presencePenalty: 0,
      candidateCount: 1,
      maxReplyChars: 420,
    });
    const result = await generator.generate({
      botUsername: '@bot',
      chatName: 'test',
      language: 'italian',
      modeName: 'Default',
      modeDescription: 'natural',
      nsfwEnabled: false,
      scene: currentScene,
      plan: emptyPlan({ action: 'react_short', replyIntent: 'react_short', maxChars: 90 }),
      style: styleEngine.sample({
        modeName: 'Default',
        modeDescription: 'natural',
        scene: currentScene,
        recentBotReplies: [],
        nsfwEnabled: false,
        valueTarget: 'social_glue',
        roastBudget: 'none',
        socialRole: 'friend',
      }),
      history: [],
      currentUser: { telegramId: 1, userHandle: '@bob' },
      currentMessage: { messageText: 'ciao', timestamp: new Date() },
      retrievedMemories: [],
      botLabel: 'bot',
      model: 'gemini-3.7-flash',
    });

    expect(result.candidates).toEqual(['rescue riuscito']);
    expect(result.model).toBe('qwen/qwen3.5-397b-a17b');
    expect(chatCompletion).toHaveBeenCalledTimes(2);
  });

  it('cascades through comma-separated rescue models until one succeeds', async () => {
    const chatCompletion = vi
      .fn()
      .mockRejectedValueOnce(new Error('primary timeout'))
      .mockRejectedValueOnce(new Error('rescue1 overloaded'))
      .mockResolvedValueOnce({
        text: 'second rescue succeeded',
        model: 'gemini-2.5-flash',
        finishReason: 'stop',
        usage: { inputTokens: 10, outputTokens: 20, estimated: false },
      });
    const styleEngine = new StyleEngine();
    const currentScene = scene({ userIntent: 'random_chatter' });
    const generator = new ResponseGenerator({ chatCompletion } as never, styleEngine, {
      model: 'gemini-3.7-flash',
      rescueModel: 'gemini-3.1-flash-lite,gemini-2.5-flash',
      temperature: 0.8,
      topP: 0.9,
      frequencyPenalty: 0,
      presencePenalty: 0,
      candidateCount: 1,
      maxReplyChars: 420,
    });
    const result = await generator.generate({
      botUsername: '@bot',
      chatName: 'test',
      language: 'italian',
      modeName: 'Default',
      modeDescription: 'natural',
      nsfwEnabled: false,
      scene: currentScene,
      plan: emptyPlan({ action: 'react_short', replyIntent: 'react_short', maxChars: 90 }),
      style: styleEngine.sample({
        modeName: 'Default',
        modeDescription: 'natural',
        scene: currentScene,
        recentBotReplies: [],
        nsfwEnabled: false,
        valueTarget: 'social_glue',
        roastBudget: 'none',
        socialRole: 'friend',
      }),
      history: [],
      currentUser: { telegramId: 1, userHandle: '@bob' },
      currentMessage: { messageText: 'ciao', timestamp: new Date() },
      retrievedMemories: [],
      botLabel: 'bot',
      model: 'gemini-3.7-flash',
    });

    expect(result.candidates).toEqual(['second rescue succeeded']);
    expect(result.model).toBe('gemini-2.5-flash');
    expect(chatCompletion).toHaveBeenCalledTimes(3);
    expect(chatCompletion.mock.calls[0]?.[0].model).toBe('gemini-3.7-flash');
    expect(chatCompletion.mock.calls[1]?.[0].model).toBe('gemini-3.1-flash-lite');
    expect(chatCompletion.mock.calls[2]?.[0].model).toBe('gemini-2.5-flash');
  });

  it('preserves provider failure reasons when primary and rescue generation both reject', async () => {
    const chatCompletion = vi.fn(async (request: { model?: string }) => {
      throw new Error(`${request.model}: upstream unavailable`);
    });
    const styleEngine = new StyleEngine();
    const currentScene = scene({ userIntent: 'random_chatter' });
    const generator = new ResponseGenerator({ chatCompletion } as never, styleEngine, {
      model: 'gemini-3.7-flash',
      rescueModel: 'qwen/qwen3.5-397b-a17b',
      temperature: 0.8,
      topP: 0.9,
      frequencyPenalty: 0,
      presencePenalty: 0,
      candidateCount: 1,
      maxReplyChars: 420,
    });
    const promise = generator.generate({
      botUsername: '@bot',
      chatName: 'test',
      language: 'italian',
      modeName: 'Default',
      modeDescription: 'natural',
      nsfwEnabled: false,
      scene: currentScene,
      plan: emptyPlan({ action: 'react_short', replyIntent: 'react_short', maxChars: 90 }),
      style: styleEngine.sample({
        modeName: 'Default',
        modeDescription: 'natural',
        scene: currentScene,
        recentBotReplies: [],
        nsfwEnabled: false,
        valueTarget: 'social_glue',
        roastBudget: 'none',
        socialRole: 'friend',
      }),
      history: [],
      currentUser: { telegramId: 1, userHandle: '@bob' },
      currentMessage: { messageText: 'ciao', timestamp: new Date() },
      retrievedMemories: [],
      botLabel: 'bot',
      model: 'gemini-3.7-flash',
    });

    await expect(promise).rejects.toBeInstanceOf(ReplyGenerationUnavailableError);
    await expect(promise).rejects.toMatchObject({
      failures: expect.arrayContaining([
        expect.stringMatching(/gemini-3\.7-flash.*upstream unavailable/i),
        expect.stringMatching(/qwen\/qwen3\.5-397b-a17b.*upstream unavailable/i),
      ]),
    });
  });

  it('rewrites a candidate only when the upstream reports an output-length stop', async () => {
    const chatCompletion = vi
      .fn()
      .mockResolvedValueOnce({
        text: 'Siete talmente disper',
        model: 'gemini-3.5-flash',
        finishReason: 'length',
        usage: { inputTokens: 10, outputTokens: 20, estimated: false },
      })
      .mockResolvedValueOnce({
        text: 'Siete talmente disperati che pure i ciottoli vi fanno concorrenza.',
        model: 'gemini-3.5-flash',
        finishReason: 'stop',
        usage: { inputTokens: 12, outputTokens: 14, estimated: false },
      });
    const generator = new ResponseGenerator({ chatCompletion } as never, new StyleEngine(), {
      model: 'gemini-3.5-flash',
      temperature: 0.8,
      topP: 0.9,
      frequencyPenalty: 0,
      presencePenalty: 0,
      candidateCount: 1,
      maxReplyChars: 420,
    });
    const callOne = (
      generator as unknown as {
        callOne(
          system: string,
          prompt: string,
          model?: string,
        ): Promise<{
          text: string;
          usage: { inputTokens?: number; outputTokens?: number };
        }>;
      }
    ).callOne.bind(generator);

    const result = await callOne('system', 'prompt', 'gemini-3.5-flash');

    expect(chatCompletion).toHaveBeenCalledTimes(2);
    expect(chatCompletion.mock.calls[1]?.[0].messages).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ role: 'assistant', content: 'Siete talmente disper' }),
      ]),
    );
    expect(result).toMatchObject({
      text: 'Siete talmente disperati che pure i ciottoli vi fanno concorrenza.',
      usage: { inputTokens: 22, outputTokens: 34 },
    });
  });
});

describe('RepetitionGuard', () => {
  const guard = new RepetitionGuard(0.72);
  it('blocks near-identical repeats', () => {
    const recent = [reply('il raid è alle otto, portate le munizioni')];
    const c = guard.check('il raid è alle otto, portate le munizioni', recent, emptyPlan(), []);
    expect(c.allowed).toBe(false);
  });
  it('blocks banned phrases', () => {
    const c = guard.check('Ah fra, che si dice', [], emptyPlan({ bannedPhrases: ['Ah fra'] }), []);
    expect(c.allowed).toBe(false);
    expect(c.repeatedPhrases.length).toBeGreaterThan(0);
  });
  it('allows fresh replies', () => {
    const c = guard.check(
      'una battuta completamente nuova e diversa',
      [reply('vecchia roba')],
      emptyPlan(),
      [],
    );
    expect(c.allowed).toBe(true);
  });
});

describe('ReplyPlanner', () => {
  const planner = new ReplyPlanner();
  const baseInput = {
    evaluation: evaluation(),
    retrievedMemories: [],
    bannedOpenings: [],
    currentHandle: '@bob',
    maxLines: 3,
    maxChars: 420,
  };
  it('criticism → roast_self with no memory', () => {
    const p = planner.plan({
      ...baseInput,
      evaluation: evaluation({ action: 'banter_only', valueTarget: 'social_glue' }),
      scene: scene({ botIsBeingCriticized: true, userIntent: 'insult_bot' }),
    });
    expect(p.replyIntent).toBe('roast_self');
    expect(p.memoryUseMode).toBe('none');
    expect(p.noveltyInstruction).toMatch(/structur/i);
  });
  it('dangerous → answer', () => {
    const p = planner.plan({
      ...baseInput,
      evaluation: evaluation({ action: 'answer', valueTarget: 'truth' }),
      scene: scene({ userIntent: 'dangerous_request', risk: 'high' }),
    });
    expect(p.replyIntent).toBe('answer_question');
    expect(p.mustAnswer).toBe(true);
  });
  it('question → answer', () => {
    const p = planner.plan({
      ...baseInput,
      evaluation: evaluation({ action: 'answer', valueTarget: 'truth' }),
      scene: scene({ userIntent: 'ask_bot' }),
    });
    expect(p.replyIntent).toBe('answer_question');
    expect(p.mustAnswer).toBe(true);
    expect(p.maxChars).toBeLessThanOrEqual(900);
    expect(p.maxLines).toBeLessThanOrEqual(6);
  });

  it('demotes casual banter routing into a chat-sized human reaction', () => {
    const casualSignal: NonNullable<SceneAnalysis['socialSignal']> = {
      situation: 'casual',
      supportNeed: 'none',
      posture: 'playful',
      humorAllowed: true,
      roastCeiling: 'none',
      memoryPolicy: 'implicit_only',
      responseOrder: 'play_first',
      confidence: 0.8,
      cues: [],
    } as const;
    const p = planner.plan({
      ...baseInput,
      evaluation: evaluation({
        action: 'banter_only',
        valueTarget: 'joke',
        roastBudget: 'heavy',
        socialRole: 'banter',
        socialSignal: casualSignal,
      }),
      scene: scene({
        userIntent: 'random_chatter',
        socialSignal: casualSignal,
      }),
      recentHumanMessageLengths: [22, 31, 33, 44, 67],
      comedyStrategy: 'absurd_analogy',
    });
    expect(p.action).toBe('react_short');
    expect(p.replyIntent).toBe('react_short');
    expect(p.valueTarget).toBe('social_glue');
    expect(p.roastBudget).toBe('none');
    expect(p.comedyStrategy).toBe('none');
    expect(p.maxLines).toBe(1);
    expect(p.maxChars).toBeLessThanOrEqual(100);
  });

  it('keeps explicit mutual banter licensed but bounded', () => {
    const banterSignal: NonNullable<SceneAnalysis['socialSignal']> = {
      situation: 'banter',
      supportNeed: 'none',
      posture: 'sparring',
      humorAllowed: true,
      roastCeiling: 'heavy',
      memoryPolicy: 'eligible',
      responseOrder: 'play_first',
      confidence: 0.9,
      cues: ['explicit banter'],
    } as const;
    const p = planner.plan({
      ...baseInput,
      evaluation: evaluation({
        action: 'banter_only',
        valueTarget: 'joke',
        roastBudget: 'heavy',
        socialRole: 'banter',
        socialSignal: banterSignal,
      }),
      scene: scene({ userIntent: 'insult_bot', socialSignal: banterSignal }),
      recentHumanMessageLengths: [30, 33, 40],
    });
    expect(p.action).toBe('banter_only');
    expect(p.replyIntent).toBe('roast_user');
    expect(p.maxChars).toBeLessThanOrEqual(260);
    expect(p.maxLines).toBeLessThanOrEqual(2);
  });

  it('recent negative feedback disables another performative comeback', () => {
    const banterSignal: NonNullable<SceneAnalysis['socialSignal']> = {
      situation: 'banter',
      supportNeed: 'none',
      posture: 'sparring',
      humorAllowed: true,
      roastCeiling: 'heavy',
      memoryPolicy: 'eligible',
      responseOrder: 'play_first',
      confidence: 0.9,
      cues: ['banter'],
    } as const;
    const p = planner.plan({
      ...baseInput,
      evaluation: evaluation({
        action: 'banter_only',
        valueTarget: 'joke',
        roastBudget: 'heavy',
        socialRole: 'banter',
        socialSignal: banterSignal,
      }),
      scene: scene({ userIntent: 'insult_bot', socialSignal: banterSignal }),
      recentNegativeFeedback: true,
      recentHumanMessageLengths: [25, 32, 40],
    });
    expect(p.action).toBe('react_short');
    expect(p.roastBudget).toBe('none');
    expect(p.comedyStrategy).toBe('none');
  });

  it('challenge claim plans must bring value and avoid explicit lore callbacks', () => {
    const p = planner.plan({
      ...baseInput,
      evaluation: evaluation({ action: 'challenge_claim', valueTarget: 'truth' }),
      scene: scene({ userIntent: 'random_chatter' }),
    });
    expect(p.replyIntent).toBe('answer_question');
    expect(p.mustBringValue).toBe(true);
    expect(p.roastBudget).toBe('light');
  });
});

describe('TurnEvaluator', () => {
  const evaluator = new TurnEvaluator();
  const base = {
    history: [],
    recentBotReplies: [],
    recentNegativeFeedback: false,
    capabilities: {
      webSearch: true,
      imageLookup: true,
      news: true,
      knowledge: true,
      music: true,
      linkMedia: true,
      imageGeneration: true,
      videoGeneration: true,
      translation: true,
      tts: true,
    },
    groundingHints: { wantsWebSearch: false, wantsImageLookup: false },
  };

  it('routes current factual questions to grounded search', async () => {
    const e = await evaluator.evaluate({
      ...base,
      scene: scene({ userIntent: 'ask_bot' }),
      currentMessage: 'quanto costa bitcoin oggi?',
      botIsAddressed: true,
      groundingHints: { wantsWebSearch: true, wantsImageLookup: false },
    });
    expect(e.action).toBe('bring_news_context');
    expect(e.providerRequests).toContain('web_search');
  });

  it('routes an addressed public page audit to page_scan when Cortex is unavailable', async () => {
    const e = await evaluator.evaluate({
      ...base,
      capabilities: { ...base.capabilities, pageScan: true },
      scene: scene({ userIntent: 'ask_bot' }),
      currentMessage: 'controlla header e qualità di troie.vip',
      botIsAddressed: true,
    });
    expect(e.action).toBe('ground_search');
    expect(e.providerRequests).toEqual(['page_scan']);
  });

  it('routes challenged claims to claim checking', async () => {
    const e = await evaluator.evaluate({
      ...base,
      scene: scene({ userIntent: 'random_chatter' }),
      currentMessage: 'non è vero, questa è una cazzata: node non supporta typescript',
      botIsAddressed: true,
    });
    expect(e.action).toBe('challenge_claim');
    expect(e.valueTarget).toBe('truth');
  });

  it('stays quiet on passive low-value chatter', async () => {
    const e = await evaluator.evaluate({
      ...base,
      scene: scene({ userIntent: 'random_chatter' }),
      currentMessage: 'lol',
      botIsAddressed: false,
    });
    expect(e.shouldAct).toBe(false);
    expect(e.action).toBe('stay_quiet');
  });

  it('keeps natural task-status control compatible when Cortex is disabled', async () => {
    const e = await evaluator.evaluate({
      ...base,
      scene: scene({ userIntent: 'ask_bot' }),
      currentMessage: 'a che punto sei col lavoro?',
      botIsAddressed: true,
      visibleWork: [
        {
          id: 'task-1',
          kind: 'companion_task',
          state: 'running',
          label: 'report',
          revision: 2,
          updatedAt: '2026-09-19T07:00:00.000Z',
        },
      ],
    });
    expect(e.action).toBe('answer');
    expect(e.providerRequests).toEqual([]);
    expect(e.interactions).toEqual(['status']);
  });

  it('uses LLM JSON to force explicit online search with a precise query', async () => {
    const llmEvaluator = new TurnEvaluator(
      fakeLLM({
        json: {
          shouldAct: true,
          action: 'ground_search',
          providerRequests: ['web_search'],
          valueTarget: 'truth',
          roastBudget: 'light',
          socialRole: 'truth_checker',
          confidence: 0.96,
          reason: 'explicit online search request',
          searchQuery: 'escort Cecina',
        },
      }),
      { enabled: true, model: 'm', temperature: 0.1 },
    );
    const e = await llmEvaluator.evaluate({
      ...base,
      scene: scene({ userIntent: 'ask_bot' }),
      currentMessage: 'puoi cercare online escort su cecina?',
      botIsAddressed: true,
    });
    expect(e.action).toBe('ground_search');
    expect(e.providerRequests).toContain('web_search');
    expect(e.searchQuery).toBe('escort Cecina');
  });

  it('uses LLM JSON to route YouTube music through the music provider', async () => {
    const llmEvaluator = new TurnEvaluator(
      fakeLLM({
        json: {
          shouldAct: true,
          action: 'download_music',
          providerRequests: ['music'],
          valueTarget: 'support',
          roastBudget: 'light',
          socialRole: 'friend',
          confidence: 0.95,
          reason: 'explicit music request',
          musicQuery: 'bohemian rhapsody queen',
        },
      }),
      { enabled: true, model: 'm', temperature: 0.1 },
    );
    const e = await llmEvaluator.evaluate({
      ...base,
      scene: scene({ userIntent: 'ask_bot' }),
      currentMessage: 'scaricami bohemian rhapsody da youtube',
      botIsAddressed: true,
    });
    expect(e.action).toBe('download_music');
    expect(e.providerRequests).toContain('music');
    expect(e.musicQuery).toBe('bohemian rhapsody queen');
  });

  it.each([
    {
      action: 'generate_image',
      provider: 'image_generation',
      field: 'imagePrompt',
      value: 'meme su funboy',
      message: 'generami un meme su funboy',
    },
    {
      action: 'translate_text',
      provider: 'translation',
      field: 'targetLanguage',
      value: 'English',
      message: 'traduci questo in inglese',
    },
    {
      action: 'make_voice',
      provider: 'tts',
      field: 'voiceText',
      value: 'ciao stronzi',
      message: 'mandalo vocale: ciao stronzi',
    },
    {
      action: 'post_news',
      provider: 'news',
      field: undefined,
      value: undefined,
      message: 'dammi una news di oggi',
    },
  ] as const)('uses LLM JSON to route $action through $provider', async (row) => {
    const json: Record<string, unknown> = {
      shouldAct: true,
      action: row.action,
      providerRequests: [row.provider],
      valueTarget: row.action === 'post_news' ? 'context' : 'support',
      roastBudget: 'light',
      socialRole: 'friend',
      confidence: 0.95,
      reason: 'tool request',
    };
    if (row.field) json[row.field] = row.value;
    const llmEvaluator = new TurnEvaluator(fakeLLM({ json }), {
      enabled: true,
      model: 'm',
      temperature: 0.1,
    });
    const e = await llmEvaluator.evaluate({
      ...base,
      scene: scene({ userIntent: 'ask_bot' }),
      currentMessage: row.message,
      botIsAddressed: true,
    });
    expect(e.action).toBe(row.action);
    expect(e.providerRequests).toContain(row.provider);
    if (row.field) expect(e[row.field]).toBe(row.value);
  });

  it('does not drop image generation when bot is being criticized', async () => {
    const evaluator = new TurnEvaluator(null, {
      enabled: false,
      model: 'm',
      temperature: 0.1,
    });
    const e = await evaluator.evaluate({
      ...base,
      scene: scene({ botIsBeingCriticized: true }),
      currentMessage: 'Genera Johnny e la moglie allo stadio per il derby',
      botIsAddressed: true,
      capabilities: { ...base.capabilities, imageGeneration: true },
    });
    expect(e.action).toBe('generate_image');
    expect(e.providerRequests).toContain('image_generation');
  });
});

describe('StyleEngine', () => {
  const engine = new StyleEngine();
  it('extracts banned openings from recent replies', () => {
    const banned = engine.bannedOpenings([
      reply('Ah fra che si dice oggi'),
      reply('Comunque fra niente'),
    ]);
    expect(banned).toContain('Ah fra che si');
  });
  it('samples 1-2 variants avoiding the last one', () => {
    const style = engine.sample({
      modeName: 'Default',
      modeDescription: 'x',
      scene: scene({ energy: 'chaotic' }),
      recentBotReplies: [{ ...reply('x'), styleVariant: 'secco' }],
      nsfwEnabled: true,
    });
    expect(style.variants.length).toBeGreaterThanOrEqual(1);
    expect(style.variants.length).toBeLessThanOrEqual(2);
  });
});

describe('Mode prompt framing and stale-motif ranking', () => {
  it('strips duplicated leading mode name and instructs variation across turns', () => {
    expect(formatModeInstruction('profeta', 'profeta. Parla per enigmi brevi.')).toBe(
      'Parla per enigmi brevi.',
    );
    expect(buildModeSection('profeta', 'profeta. Parla per enigmi brevi.')).not.toContain(
      'profeta. Parla',
    );
    const system = buildGeneratorSystem({
      botUsername: 'GooNeuroBot',
      chatName: 'test',
      language: 'italian',
      modeName: 'profeta',
      modeDescription: 'profeta. Parla per enigmi brevi.',
      nsfwEnabled: false,
    });
    expect(system).toContain('- Current mode "profeta": Parla per enigmi brevi.');
    expect(system).toContain('NOT mandatory checkboxes on every turn');
  });

  it('penalizes candidates that reuse single-word fatigued motifs from forbiddenReferences', () => {
    const ranker = new ResponseRanker();
    const ranked = ranker.rank(
      [
        'Il corvo guarda il fumo salire sopra la tastiera rotta.',
        'La tastiera si è arresa prima ancora che aprissi il terminale.',
      ],
      {
        recent: [],
        plan: emptyPlan({
          replyIntent: 'answer_question',
          action: 'answer',
          valueTarget: 'truth',
          roastBudget: 'light',
          forbiddenReferences: ['corvo', 'fumo'],
        }),
        memories: [],
        maxChars: 420,
      },
    );
    expect(ranked[0]?.index).toBe(1);
  });
});

describe('Short social compaction and direct Cortex reply gating', () => {
  it('compacts multi-sentence replies at sentence boundaries without mid-sentence ellipsis', () => {
    expect(compactSocialLine('Perfetto. Ci sto. Vediamo domani come va.', 25)).toBe(
      'Perfetto. Ci sto.',
    );
    expect(
      compactSocialLine(
        'Minchia, sembrava un monologo di Warhammer 40k scritto da uno che si è scolato tre litri di vinaccio. Comunque tranquillo che appena arrivano i Portatori della Parola ti sistemiamo noi il braccio col fil di ferro.',
        69,
      ),
    ).toBe(
      'Minchia, sembrava un monologo di Warhammer 40k scritto da uno che si è scolato tre litri di vinaccio.',
    );
  });

  it('never cuts a single complete sentence mid-clause with ellipsis when maxChars is tight', () => {
    const line =
      'Ma che cazzo scrivi, sembri uscito da un rave di servitori della peste dopo tre giorni di intossicazione da prometeo.';
    expect(compactSocialLine(line, 65)).toBe(line);
  });

  it('rejects overlong direct Cortex replies on short-social plans while allowing concise or banter plans', () => {
    const longReply =
      'Minchia, sembrava un monologo di Warhammer 40k scritto da uno che si è scolato tre litri di vinaccio. Comunque tranquillo che appena arrivano i Portatori della Parola ti sistemiamo noi il braccio col fil di ferro.';
    expect(
      shouldUseDirectCortexReply({
        directReply: longReply,
        hasExternalContextToSynthesize: false,
        guardAllowed: true,
        violatesSocialFloor: false,
        isRefusal: false,
        plan: { action: 'react_short', maxChars: 69 },
      }),
    ).toBe(false);
    expect(
      shouldUseDirectCortexReply({
        directReply:
          'Ma che cazzo scrivi, sembri uscito da un rave di servitori della peste dopo tre giorni di intossicazione da prometeo.',
        hasExternalContextToSynthesize: false,
        guardAllowed: true,
        violatesSocialFloor: false,
        isRefusal: false,
        plan: { action: 'react_short', maxChars: 65 },
      }),
    ).toBe(true);
    expect(
      shouldUseDirectCortexReply({
        directReply: longReply,
        hasExternalContextToSynthesize: false,
        guardAllowed: true,
        violatesSocialFloor: false,
        isRefusal: false,
        plan: { action: 'banter_only', maxChars: 260 },
      }),
    ).toBe(true);
  });
});
