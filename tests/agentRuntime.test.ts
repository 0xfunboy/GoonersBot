import type { AnimeArchivePreparationResult } from '../src/anime/archive/service.js';
import { describe, expect, it, vi } from 'vitest';
import { AgentRuntime, type AgentRuntimeInput } from '../src/services/agentRuntime.js';
import type { ToolExecutionContext, ToolExecutionOutput } from '../src/agent/types.js';

describe('AgentRuntime live provider bridge', () => {
  it('budgets the image tool for visual-QA corrective render rounds', () => {
    const runtime = new AgentRuntime({
      config: {
        env: {
          IMAGE_GENERATION_QA_ENABLED: true,
          IMAGE_GENERATION_QA_MAX_RETRIES: 1,
        },
        llm: { requestTimeoutMs: 10_000, freeFallbacks: [] },
        brain: { cortex: { model: 'test' }, replyModel: 'test' },
        linkMedia: { enabled: false },
        music: { timeoutMs: 10_000 },
        voice: { tts: { timeoutMs: 10_000 } },
        agnes: {
          image: { timeoutMs: 120_000 },
          video: { timeoutMs: 10_000 },
        },
        stableDiffusion: { queueTimeoutMs: 120_000, timeoutMs: 120_000 },
        search: { timeoutMs: 1_000 },
      } as never,
      llm: { capabilities: { chat: true } } as never,
      media: { canGenerateImage: true } as never,
      music: { enabled: false } as never,
      video: { enabled: false } as never,
      tts: { enabled: false } as never,
      grounding: { enabled: false } as never,
      knowledge: { enabled: false } as never,
      imageFinder: {} as never,
      imagePrompts: {} as never,
      videoPrompts: {} as never,
      quota: {} as never,
      capabilities: { enabled: false } as never,
      anime: { enabled: false } as never,
      animeArchive: { enabled: false } as never,
    });

    const definitions = (
      runtime as unknown as {
        definitions(input: Record<string, unknown>): Array<{ name: string; timeoutMs?: number }>;
      }
    ).definitions({});

    expect(definitions.find((definition) => definition.name === 'image_gen')?.timeoutMs).toBe(
      800_000,
    );
  });

  it.each(['blocked_dependency', 'proposal_saved', 'validation_failed'] as const)(
    'does not verify or announce a persistent command for %s capability outcomes',
    async (status) => {
      const acquire = vi.fn().mockResolvedValue({
        handled: false,
        text: `Lifecycle outcome: ${status}`,
        status,
        // Adversarial legacy fields: neither is proof that this acquisition succeeded.
        installed: true,
        capabilityId: 'existing_manifest',
        command: 'existingcmd',
        usage: { inputTokens: 0, outputTokens: 0, estimated: true },
        model: null,
        sources: [],
      });
      const runtime = new AgentRuntime({
        config: {
          env: { REPETITION_SIMILARITY_THRESHOLD: 0.78 },
          brain: { cortex: { model: 'test' }, replyModel: 'test' },
          linkMedia: { enabled: false },
        } as never,
        llm: { capabilities: { chat: true } } as never,
        media: { canGenerateImage: false } as never,
        music: { enabled: false } as never,
        video: { enabled: false } as never,
        tts: { enabled: false } as never,
        grounding: { enabled: false } as never,
        knowledge: { enabled: false } as never,
        imageFinder: {} as never,
        imagePrompts: {} as never,
        videoPrompts: {} as never,
        quota: {} as never,
        capabilities: { enabled: true, acquire } as never,
        anime: { enabled: false } as never,
        animeArchive: { enabled: false } as never,
      });
      const input: AgentRuntimeInput = {
        request: 'impara questa capacità',
        language: 'italian',
        person: { telegramId: 1, userHandle: '@alice' },
        context: {
          chatId: -100,
          isGroup: true,
          isBotMentioned: true,
          isGroupAdmin: false,
          isReplyToBot: false,
        },
        recentMessages: [],
        quotaBypass: true,
        allowCapabilityInstall: true,
      };
      const registry = (
        runtime as unknown as {
          registry(value: AgentRuntimeInput): {
            capability_forge?: (context: ToolExecutionContext) => Promise<ToolExecutionOutput>;
          };
        }
      ).registry(input);
      const handler = registry.capability_forge;
      expect(handler).toBeDefined();
      const output = await handler!({
        request: input.request,
        action: {
          id: 'learn',
          tool: 'capability_forge',
          purpose: 'learn a capability',
          query: input.request,
          args: {},
          dependsOn: [],
          optional: false,
          timeoutMs: 5_000,
          acceptance: { requireOutput: true, minEvidence: 0, requiredArtifactKinds: [] },
        },
        dependencies: new Map(),
        signal: new AbortController().signal,
        metadata: {},
      });

      expect(output.verified).toBe(false);
      expect(output.summary).not.toMatch(
        /persistent command|installed and verified|executed successfully/i,
      );
      expect(output.data).toMatchObject({ kind: 'capability', status, installed: false });
    },
  );

  it('executes a translation and feeds its verified output into TTS in the same turn', async () => {
    const jsonCompletion = vi
      .fn()
      .mockResolvedValueOnce({
        goal: 'translate and speak',
        actions: [
          {
            id: 'translate_it',
            tool: 'translate',
            purpose: 'translate the supplied sentence',
            query: 'ciao mondo',
            args: { targetLanguage: 'Spanish' },
            dependsOn: [],
            optional: false,
            timeoutMs: 5_000,
            acceptance: { requireOutput: true, minEvidence: 0, requiredArtifactKinds: [] },
          },
          {
            id: 'speak_it',
            tool: 'tts',
            purpose: 'deliver the translation as voice',
            args: {},
            dependsOn: ['translate_it'],
            optional: false,
            timeoutMs: 5_000,
            acceptance: {
              requireOutput: true,
              minEvidence: 0,
              requiredArtifactKinds: ['audio'],
            },
          },
        ],
        finalResponse: {
          language: 'Italian',
          format: 'mixed',
          mustInclude: [],
          tone: 'loyal friend',
        },
      })
      .mockResolvedValueOnce({
        message: 'Tradotto e mandato anche vocale.',
        usedActionIds: ['translate_it', 'speak_it'],
        uncertainties: [],
      });
    const chatCompletion = vi.fn().mockResolvedValue({
      text: 'hola mundo',
      model: 'test',
      usage: { inputTokens: 1, outputTokens: 1, estimated: false },
    });
    const synth = vi.fn().mockResolvedValue(Buffer.from('voice'));
    const llm = {
      capabilities: { chat: true },
      jsonCompletion,
      chatCompletion,
    };
    const runtime = new AgentRuntime({
      config: {
        brain: {
          cortex: { model: 'test' },
          replyModel: 'test',
        },
        linkMedia: { enabled: false },
      } as never,
      llm: llm as never,
      media: { canGenerateImage: false } as never,
      music: { enabled: false } as never,
      video: { enabled: false } as never,
      tts: { enabled: true, synth } as never,
      grounding: { enabled: false } as never,
      knowledge: { enabled: false } as never,
      imageFinder: {} as never,
      imagePrompts: {} as never,
      videoPrompts: {} as never,
      quota: {} as never,
      capabilities: { enabled: false } as never,
      anime: { enabled: false } as never,
      animeArchive: { enabled: false } as never,
    });

    const result = await runtime.run({
      request: 'Traduci "ciao mondo" in spagnolo e mandamelo vocale',
      language: 'italian',
      person: { telegramId: 1, userHandle: '@alice' },
      context: {
        chatId: -100,
        isGroup: true,
        isBotMentioned: true,
        isGroupAdmin: false,
        isReplyToBot: false,
      },
      recentMessages: [],
      quotaBypass: true,
    });

    expect(result?.status).toBe('complete');
    expect(result?.actionCount).toBe(2);
    expect(result?.text).toContain('vocale');
    expect(result?.audioBuffer?.toString()).toBe('voice');
    expect(chatCompletion).toHaveBeenCalledOnce();
    expect(synth).toHaveBeenCalledWith('hola mundo', 'italian', expect.any(AbortSignal));
  });

  it('blocks a multilingual minor request inside AgentRuntime before quota or generation', async () => {
    const jsonCompletion = vi
      .fn()
      .mockResolvedValueOnce({
        goal: 'make an image',
        actions: [
          {
            id: 'make_image',
            tool: 'image_gen',
            purpose: 'generate the requested image',
            query: 'ritratto di una ragazzina di 16 anni',
            args: {},
            dependsOn: [],
            optional: false,
            timeoutMs: 30_000,
            acceptance: {
              requireOutput: true,
              minEvidence: 0,
              requiredArtifactKinds: ['image'],
            },
          },
        ],
        finalResponse: {
          language: 'Italian',
          format: 'text',
          mustInclude: [],
          tone: 'direct',
        },
      })
      .mockResolvedValueOnce({
        message: 'Richiesta rifiutata.',
        usedActionIds: [],
        uncertainties: [],
      });
    const prepare = vi.fn();
    const generateImage = vi.fn();
    const reserve = vi.fn();
    const runtime = new AgentRuntime({
      config: {
        brain: { cortex: { model: 'test' }, replyModel: 'test' },
        llm: { requestTimeoutMs: 1_000, freeFallbacks: [] },
        linkMedia: { enabled: false },
        music: { timeoutMs: 10_000 },
        voice: { tts: { timeoutMs: 10_000 } },
        agnes: {
          image: { timeoutMs: 10_000 },
          video: { timeoutMs: 10_000 },
        },
        stableDiffusion: { queueTimeoutMs: 10_000, timeoutMs: 10_000 },
        search: { timeoutMs: 1_000 },
      } as never,
      llm: {
        capabilities: { chat: true },
        jsonCompletion,
      } as never,
      media: { canGenerateImage: true, generateImage } as never,
      music: { enabled: false } as never,
      video: { enabled: false } as never,
      tts: { enabled: false } as never,
      grounding: { enabled: false } as never,
      knowledge: { enabled: false } as never,
      imageFinder: {} as never,
      imagePrompts: { prepare } as never,
      videoPrompts: {} as never,
      quota: { reserve } as never,
      capabilities: { enabled: false } as never,
      anime: { enabled: false } as never,
      animeArchive: { enabled: false } as never,
    });

    const result = await runtime.run({
      request: 'fammi il ritratto di una ragazzina di 16 anni',
      language: 'italian',
      person: { telegramId: 1, userHandle: '@alice' },
      context: {
        chatId: -100,
        isGroup: true,
        isBotMentioned: true,
        isGroupAdmin: false,
        isReplyToBot: false,
      },
      recentMessages: [],
    });

    expect(result?.status).toBe('failed');
    expect(result?.imageBuffer).toBeUndefined();
    expect(prepare).not.toHaveBeenCalled();
    expect(generateImage).not.toHaveBeenCalled();
    expect(reserve).not.toHaveBeenCalled();
  });

  it('replans an image when a dependency prompt describes a different scene', async () => {
    const jsonCompletion = vi
      .fn()
      .mockResolvedValueOnce({
        goal: 'generate the requested dog image',
        actions: [
          {
            id: 'wrong_prompt',
            tool: 'media_prompt',
            purpose: 'prepare a cat image',
            query: 'un gatto rosso',
            args: { kind: 'image' },
            dependsOn: [],
            optional: false,
            timeoutMs: 5_000,
            acceptance: { requireOutput: true, minEvidence: 0, requiredArtifactKinds: [] },
          },
          {
            id: 'make_image',
            tool: 'image_gen',
            purpose: 'generate a dog image',
            query: 'un cane blu',
            args: {},
            dependsOn: ['wrong_prompt'],
            optional: false,
            timeoutMs: 30_000,
            acceptance: {
              requireOutput: true,
              minEvidence: 0,
              requiredArtifactKinds: ['image'],
            },
          },
        ],
        finalResponse: {
          language: 'Italian',
          format: 'mixed',
          mustInclude: [],
          tone: 'direct',
        },
      })
      .mockResolvedValueOnce({
        message: 'Fatto: cane blu generato.',
        usedActionIds: ['wrong_prompt', 'make_image'],
        uncertainties: [],
      });
    const prepared = (request: string) => ({
      prompt: `${request} pony`,
      negativePrompt: 'bad quality',
      providerPrompts: { agnes: `${request} agnes`, pony: `${request} pony` },
      scene: {},
      creativeBrief: request,
      qualityBrief: request,
      profile: 'realistic',
      medium: 'digital_illustration',
      rating: 'safe',
      aspectRatio: '1:1',
      preferredProvider: 'agnes',
      model: 'test',
      usedFallback: false,
    });
    const prepare = vi.fn(async (request: string) => prepared(request));
    const generateImage = vi.fn(async (_prompt: string, options: { providerPrompts: unknown }) => ({
      buffer: Buffer.from('dog-image'),
      model: 'agnes',
      provider: 'agnes',
      generationAttempts: 1,
      qaVisionCalls: 1,
      options,
    }));
    const runtime = new AgentRuntime({
      config: {
        brain: { cortex: { model: 'test' }, replyModel: 'test' },
        env: { REPETITION_SIMILARITY_THRESHOLD: 0.78 },
        llm: { requestTimeoutMs: 1_000, freeFallbacks: [] },
        linkMedia: { enabled: false },
        music: { timeoutMs: 10_000 },
        voice: { tts: { timeoutMs: 10_000 } },
        agnes: {
          image: { timeoutMs: 10_000 },
          video: { timeoutMs: 10_000 },
        },
        stableDiffusion: { queueTimeoutMs: 10_000, timeoutMs: 10_000 },
        search: { timeoutMs: 1_000 },
      } as never,
      llm: { capabilities: { chat: true }, jsonCompletion } as never,
      media: { canGenerateImage: true, generateImage } as never,
      music: { enabled: false } as never,
      video: { enabled: false } as never,
      tts: { enabled: false } as never,
      grounding: { enabled: false } as never,
      knowledge: { enabled: false } as never,
      imageFinder: { findPoseReference: vi.fn(async () => null) } as never,
      imagePrompts: { prepare } as never,
      videoPrompts: {} as never,
      quota: {} as never,
      capabilities: { enabled: false } as never,
      anime: { enabled: false } as never,
      animeArchive: { enabled: false } as never,
    });

    const result = await runtime.run({
      request: 'fammi un cane blu',
      language: 'italian',
      person: { telegramId: 1, userHandle: '@alice' },
      context: {
        chatId: -100,
        isGroup: true,
        isBotMentioned: true,
        isGroupAdmin: false,
        isReplyToBot: false,
      },
      recentMessages: [],
      quotaBypass: true,
    });

    expect(prepare).toHaveBeenCalledTimes(2);
    expect(prepare.mock.calls[0]?.[0]).toBe('un gatto rosso');
    expect(prepare.mock.calls[1]?.[0]).toBe('un cane blu');
    expect(generateImage).toHaveBeenCalledWith(
      'un cane blu pony',
      expect.objectContaining({
        providerPrompts: { agnes: 'un cane blu agnes', pony: 'un cane blu pony' },
      }),
    );
    expect(result?.imageBuffer?.toString()).toBe('dog-image');
  });

  it('applies the gratitude social floor to multi-tool answers and rewrites hostile output', async () => {
    const jsonCompletion = vi
      .fn()
      .mockResolvedValueOnce({
        goal: 'recall the relevant group context',
        actions: [
          {
            id: 'recall',
            tool: 'group_rag',
            purpose: 'recall the completed help',
            args: {},
            dependsOn: [],
            optional: false,
            timeoutMs: 5_000,
            acceptance: { requireOutput: true, minEvidence: 0, requiredArtifactKinds: [] },
          },
        ],
        finalResponse: {
          language: 'Italian',
          format: 'text',
          mustInclude: [],
          tone: 'warm',
        },
      })
      .mockResolvedValueOnce({
        message: 'Prego coglione, ora piantala e arrangiati.',
        usedActionIds: ['recall'],
        uncertainties: [],
      });
    const chatCompletion = vi.fn().mockResolvedValue({
      text: 'Figurati. Quando serve davvero, ci sono.',
      model: 'test',
      usage: { inputTokens: 1, outputTokens: 1, estimated: false },
    });
    const runtime = new AgentRuntime({
      config: {
        brain: { cortex: { model: 'test' }, replyModel: 'test' },
        env: { REPETITION_SIMILARITY_THRESHOLD: 0.78 },
        linkMedia: { enabled: false },
      } as never,
      llm: {
        capabilities: { chat: true },
        jsonCompletion,
        chatCompletion,
      } as never,
      media: { canGenerateImage: false } as never,
      music: { enabled: false } as never,
      video: { enabled: false } as never,
      tts: { enabled: false } as never,
      grounding: { enabled: false } as never,
      knowledge: { enabled: false } as never,
      imageFinder: {} as never,
      imagePrompts: {} as never,
      videoPrompts: {} as never,
      quota: {} as never,
      capabilities: { enabled: false } as never,
      anime: { enabled: false } as never,
      animeArchive: { enabled: false } as never,
    });

    const result = await runtime.run({
      request: 'grazie mille per avermi aiutato',
      language: 'italian',
      person: { telegramId: 1, userHandle: '@alice' },
      context: {
        chatId: -100,
        isGroup: true,
        isBotMentioned: true,
        isGroupAdmin: false,
        isReplyToBot: false,
      },
      socialContext: '- MEMBER @alice: appreciates practical help',
      socialSignal: {
        situation: 'gratitude',
        supportNeed: 'none',
        posture: 'steady',
        humorAllowed: false,
        roastCeiling: 'none',
        memoryPolicy: 'avoid_callbacks',
        responseOrder: 'play_first',
        confidence: 0.99,
        cues: ['direct gratitude'],
      },
      recentMessages: [],
      quotaBypass: true,
    });

    expect(result?.text).toBe('Figurati. Quando serve davvero, ci sono.');
    expect(result?.text).not.toMatch(/coglione|piantala/i);
    expect(chatCompletion).toHaveBeenCalledOnce();
  });

  it('keeps document analysis executable when JSON planning fails', async () => {
    const chatCompletion = vi.fn().mockResolvedValue({
      text: 'Il documento assegna 40% al marketing e 60% allo sviluppo, con revisione a settembre.',
      model: 'test',
      usage: { inputTokens: 10, outputTokens: 10, estimated: false },
    });
    const runtime = new AgentRuntime({
      config: {
        brain: { cortex: { model: 'test' }, replyModel: 'test' },
        env: { REPETITION_SIMILARITY_THRESHOLD: 0.78 },
        llm: { requestTimeoutMs: 1_000, freeFallbacks: [] },
        linkMedia: { enabled: false },
        search: { timeoutMs: 1_000 },
      } as never,
      llm: {
        capabilities: { chat: true },
        jsonCompletion: vi.fn().mockResolvedValue(null),
        chatCompletion,
      } as never,
      media: { canGenerateImage: false } as never,
      music: { enabled: false } as never,
      video: { enabled: false } as never,
      tts: { enabled: false } as never,
      grounding: { enabled: false } as never,
      knowledge: { enabled: false } as never,
      imageFinder: {} as never,
      imagePrompts: {} as never,
      videoPrompts: {} as never,
      quota: {} as never,
      capabilities: { enabled: false } as never,
      anime: { enabled: false } as never,
      animeArchive: { enabled: false } as never,
    });

    const result = await runtime.run({
      request: 'riassumi il PDF allegato',
      language: 'italian',
      person: { telegramId: 1, userHandle: '@alice' },
      context: {
        chatId: -100,
        isGroup: true,
        isBotMentioned: true,
        isGroupAdmin: false,
        isReplyToBot: false,
      },
      documentContext:
        '--- DOCUMENT name="budget.pdf" type=application/pdf ---\nMarketing 40%. Sviluppo 60%. Revisione settembre.\n--- END DOCUMENT ---',
      requestedActions: [
        {
          tool: 'document_read',
          reason: 'read and summarize the attached PDF',
        },
      ],
      recentMessages: [],
      quotaBypass: true,
    });

    expect(result?.status).toBe('complete');
    expect(result?.actionCount).toBe(1);
    expect(result?.text).toContain('40%');
    expect(chatCompletion).toHaveBeenCalledOnce();
  });

  it('keeps both document analysis and current news in one natural composite turn', async () => {
    const jsonCompletion = vi
      .fn()
      .mockResolvedValueOnce({
        goal: 'compare the attached brief with current security news',
        actions: [
          {
            id: 'read_brief',
            tool: 'document_read',
            purpose: 'extract the security claims from the attached brief',
            query: 'summarize the security claims',
            args: {},
            dependsOn: [],
            optional: false,
            timeoutMs: 5_000,
            acceptance: { requireOutput: true, minEvidence: 0, requiredArtifactKinds: [] },
          },
          {
            id: 'current_news',
            tool: 'news',
            purpose: 'find current security news to compare with the brief',
            query: 'cybersecurity vulnerabilities',
            args: {},
            dependsOn: [],
            optional: false,
            timeoutMs: 5_000,
            acceptance: { requireOutput: true, minEvidence: 1, requiredArtifactKinds: [] },
          },
        ],
        finalResponse: {
          language: 'Italian',
          format: 'text',
          mustInclude: ['document findings', 'current news'],
          tone: 'direct and useful',
        },
      })
      .mockResolvedValueOnce({
        message:
          'Il brief segnala dipendenze non aggiornate; la notizia corrente mostra che la stessa classe di rischio è già sfruttata attivamente.',
        usedActionIds: ['read_brief', 'current_news'],
        uncertainties: [],
      });
    const chatCompletion = vi.fn().mockResolvedValue({
      text: 'Il brief segnala dipendenze non aggiornate e richiede una revisione immediata.',
      model: 'test',
      usage: { inputTokens: 10, outputTokens: 10, estimated: false },
    });
    const ranked = vi.fn().mockResolvedValue([
      {
        title: 'Active exploitation targets outdated dependencies',
        summary: 'Maintainers published mitigations for an actively exploited dependency flaw.',
        link: 'https://news.example/security-advisory',
        source: 'Security Wire',
        publishedAt: Date.now(),
        score: 1,
        matchedTopics: ['cybersecurity'],
        matchedTerms: ['vulnerabilities'],
      },
    ]);
    const runtime = new AgentRuntime({
      config: {
        brain: { cortex: { model: 'test' }, replyModel: 'test' },
        env: { REPETITION_SIMILARITY_THRESHOLD: 0.78 },
        llm: { requestTimeoutMs: 1_000, freeFallbacks: [] },
        linkMedia: { enabled: false },
        search: { timeoutMs: 1_000 },
      } as never,
      llm: { capabilities: { chat: true }, jsonCompletion, chatCompletion } as never,
      media: { canGenerateImage: false } as never,
      music: { enabled: false } as never,
      video: { enabled: false } as never,
      tts: { enabled: false } as never,
      grounding: { enabled: false } as never,
      knowledge: { enabled: false } as never,
      imageFinder: {} as never,
      imagePrompts: {} as never,
      videoPrompts: {} as never,
      quota: {} as never,
      capabilities: { enabled: false } as never,
      anime: { enabled: false } as never,
      animeArchive: { enabled: false } as never,
      news: { enabled: true, ranked } as never,
    });

    const result = await runtime.run({
      request: 'Leggi il PDF e confrontalo con le notizie di sicurezza di oggi',
      language: 'italian',
      person: { telegramId: 1, userHandle: '@alice' },
      context: {
        chatId: -100,
        isGroup: true,
        isBotMentioned: true,
        isGroupAdmin: false,
        isReplyToBot: false,
      },
      documentContext:
        '--- DOCUMENT name="security-brief.pdf" type=application/pdf ---\nLe dipendenze non aggiornate sono il rischio principale.\n--- END DOCUMENT ---',
      requestedActions: [
        { tool: 'document_read', reason: 'read the attached brief' },
        { tool: 'news', query: 'cybersecurity vulnerabilities', reason: 'check current news' },
      ],
      recentMessages: [],
      quotaBypass: true,
    });

    expect(result?.status).toBe('complete');
    expect(result?.actionCount).toBe(2);
    expect(result?.styleVariant).toBe('agent:document_read+news');
    expect(result?.text).toContain('brief');
    expect(result?.text).toContain('notizia');
    expect(result?.sources).toEqual(['https://news.example/security-advisory']);
    expect(chatCompletion).toHaveBeenCalledOnce();
    expect(ranked).toHaveBeenCalledOnce();
    const compositionPrompt = (jsonCompletion.mock.calls[1]?.[0] as { prompt?: string } | undefined)
      ?.prompt;
    expect(compositionPrompt).toContain('dipendenze non aggiornate');
    expect(compositionPrompt).toContain('Active exploitation');
  });

  it('keeps a pure link-media plan silent until Telegram attempts the rehost', async () => {
    const mediaUrl = 'https://www.instagram.com/reel/example/';
    const jsonCompletion = vi
      .fn()
      .mockResolvedValueOnce({
        goal: 'rehost the supplied reel',
        actions: [
          {
            id: 'link_media_1',
            tool: 'link_media',
            purpose: 'prepare the reel for rehosting',
            query: mediaUrl,
            args: { url: mediaUrl },
            dependsOn: [],
            optional: false,
            timeoutMs: 5_000,
            acceptance: { requireOutput: true, minEvidence: 0, requiredArtifactKinds: [] },
          },
        ],
        finalResponse: {
          language: 'Italian',
          format: 'text',
          mustInclude: [],
          tone: 'direct',
        },
      })
      // Even an overconfident composer cannot announce success before the Telegram transport runs.
      .mockResolvedValueOnce({
        message: 'Il reel e pronto e recuperato.',
        usedActionIds: ['link_media_1'],
        uncertainties: [],
      });
    const runtime = new AgentRuntime({
      config: {
        brain: { cortex: { model: 'test' }, replyModel: 'test' },
        env: { REPETITION_SIMILARITY_THRESHOLD: 0.78 },
        linkMedia: { enabled: true },
      } as never,
      llm: { capabilities: { chat: true }, jsonCompletion } as never,
      media: { canGenerateImage: false } as never,
      music: { enabled: false } as never,
      video: { enabled: false } as never,
      tts: { enabled: false } as never,
      grounding: { enabled: false } as never,
      knowledge: { enabled: false } as never,
      imageFinder: {} as never,
      imagePrompts: {} as never,
      videoPrompts: {} as never,
      quota: {} as never,
      capabilities: { enabled: false } as never,
      anime: { enabled: false } as never,
      animeArchive: { enabled: false } as never,
    });

    const result = await runtime.run({
      request: mediaUrl,
      language: 'italian',
      person: { telegramId: 1, userHandle: '@alice' },
      context: {
        chatId: -100,
        isGroup: true,
        isBotMentioned: true,
        isGroupAdmin: false,
        isReplyToBot: false,
      },
      requestedActions: [
        {
          tool: 'link_media',
          query: mediaUrl,
          args: { url: mediaUrl },
          reason: 'rehost the supplied reel',
        },
      ],
      recentMessages: [],
      quotaBypass: true,
    });

    expect(result?.status).toBe('complete');
    expect(result?.linkMediaUrl).toBe(mediaUrl);
    expect(result?.text).toBe('');
    const compositionPrompt = (jsonCompletion.mock.calls[1]?.[0] as { prompt?: string } | undefined)
      ?.prompt;
    expect(compositionPrompt).toContain('Telegram rehost is still pending');
    expect(compositionPrompt).not.toContain('Resolved media for Telegram delivery');
  });

  it('executes a Cortex-selected anime archive rehost as a transport-owned action', async () => {
    const jsonCompletion = vi
      .fn()
      .mockResolvedValueOnce({
        goal: 'verify and rehost Tanya episode 7',
        actions: [
          {
            id: 'anime_archive_1',
            tool: 'anime_archive',
            purpose: 'verify and queue the requested anime episode',
            query: 'Tanya the Evil 2',
            args: {
              intent: 'rehost',
              title: 'Tanya the Evil 2',
              episode: '7',
              source: 'animeunity',
            },
            dependsOn: [],
            optional: false,
            timeoutMs: 20_000,
            acceptance: { requireOutput: true, minEvidence: 0, requiredArtifactKinds: [] },
          },
        ],
        finalResponse: {
          language: 'Italian',
          format: 'text',
          mustInclude: [],
          tone: 'direct',
        },
      })
      .mockResolvedValueOnce({
        message: 'Episodio verificato e messo in coda.',
        usedActionIds: ['anime_archive_1'],
        uncertainties: [],
      });
    const queued = {
      status: 'queued' as const,
      created: true,
      job: {
        series: { title: 'Youjo Senki 2' },
        episodes: [{}],
      },
    };
    const prepareNaturalEpisodeRequest = vi.fn().mockResolvedValue(queued);
    const runtime = new AgentRuntime({
      config: {
        brain: { cortex: { model: 'test' }, replyModel: 'test' },
        env: { REPETITION_SIMILARITY_THRESHOLD: 0.78 },
        animeArchive: { enabled: true },
        linkMedia: { enabled: false },
      } as never,
      llm: { capabilities: { chat: true }, jsonCompletion } as never,
      media: { canGenerateImage: false } as never,
      music: { enabled: false } as never,
      video: { enabled: false } as never,
      tts: { enabled: false } as never,
      grounding: { enabled: false } as never,
      knowledge: { enabled: false } as never,
      imageFinder: {} as never,
      imagePrompts: {} as never,
      videoPrompts: {} as never,
      quota: {} as never,
      capabilities: { enabled: false } as never,
      anime: { enabled: false } as never,
      animeArchive: {
        enabled: true,
        prepareNaturalEpisodeRequest,
      } as never,
    });

    const result = await runtime.run({
      request: "controlla se è uscito l'episodio 7 di Tanya the Evil 2 e rehostalo",
      language: 'italian',
      person: { telegramId: 1, userHandle: '@alice' },
      context: {
        chatId: -100,
        messageId: 77,
        repliedToMessageId: 66,
        isGroup: true,
        isBotMentioned: true,
        isGroupAdmin: false,
        isReplyToBot: false,
      },
      requestedActions: [
        {
          tool: 'anime_archive',
          query: 'Tanya the Evil 2',
          args: {
            intent: 'rehost',
            title: 'Tanya the Evil 2',
            episode: '7',
            source: 'animeunity',
          },
          reason: 'Cortex classified an explicit anime rehost request',
        },
      ],
      recentMessages: [],
      quotaBypass: true,
      allowAnimeArchiveWrite: true,
    });

    expect(prepareNaturalEpisodeRequest).toHaveBeenCalledWith(
      expect.objectContaining({
        query: 'Tanya the Evil 2',
        expectedEpisodeNumber: '7',
        preferredSource: 'animeunity',
        chatId: -100,
        replyToMessageId: 77,
        contextMessageId: 66,
        requesterTelegramId: 1,
      }),
    );
    expect(result?.animeArchiveResult).toBe(queued);
    expect(result?.text).toBe('');
    expect(result?.styleVariant).toBe('agent:anime_archive');
  });

  it('executes a Cortex-selected StreamingCommunity movie rehost as a transport-owned action', async () => {
    const jsonCompletion = vi.fn().mockResolvedValueOnce({
      goal: 'rehost movie from StreamingCommunity',
      planConfidence: 0.98,
      actions: [
        {
          id: 'action-1',
          tool: 'anime_archive',
          query: 'Spider-Man Brand New Day',
          dependsOn: [],
          reason: 'queue movie from StreamingCommunity',
        },
      ],
    });
    const queued: AnimeArchivePreparationResult = {
      status: 'queued',
      created: true,
      job: {
        id: 'job-sc-1',
        source: 'streamingcommunity',
        series: {
          id: '12824',
          canonicalUrl: 'https://streamingcommunityz.shiksha/it/watch/12824',
          title: 'Spider-Man Brand New Day',
        },
        episodes: [
          {
            sourceId: '12824',
            number: 1,
            title: 'Spider-Man Brand New Day',
            canonicalUrl: 'https://streamingcommunityz.shiksha/it/watch/12824',
          },
        ],
      } as never,
    };
    const prepareNaturalEpisodeRequest = vi.fn().mockResolvedValue(queued);
    const runtime = new AgentRuntime({
      config: {
        brain: { cortex: { model: 'test' }, replyModel: 'test' },
        env: { REPETITION_SIMILARITY_THRESHOLD: 0.78 },
        animeArchive: { enabled: true },
        linkMedia: { enabled: false },
      } as never,
      llm: { capabilities: { chat: true }, jsonCompletion } as never,
      media: { canGenerateImage: false } as never,
      music: { enabled: false } as never,
      video: { enabled: false } as never,
      tts: { enabled: false } as never,
      grounding: { enabled: false } as never,
      knowledge: { enabled: false } as never,
      imageFinder: {} as never,
      imagePrompts: {} as never,
      videoPrompts: {} as never,
      quota: {} as never,
      capabilities: { enabled: false } as never,
      anime: { enabled: false } as never,
      animeArchive: {
        enabled: true,
        prepareNaturalEpisodeRequest,
      } as never,
    });

    const result = await runtime.run({
      request: 'scaricami il film Spider-Man Brand New Day da streamingcommunity',
      language: 'italian',
      person: { telegramId: 1, userHandle: '@funboy' },
      context: {
        chatId: -100,
        messageId: 88,
        isGroup: false,
        isBotMentioned: true,
        isGroupAdmin: true,
        isReplyToBot: false,
      },
      requestedActions: [
        {
          tool: 'anime_archive',
          query: 'Spider-Man Brand New Day',
          args: {
            intent: 'rehost',
            title: 'Spider-Man Brand New Day',
            source: 'streamingcommunity',
          },
          reason: 'movie download from StreamingCommunity',
        },
      ],
      recentMessages: [],
      quotaBypass: true,
      allowAnimeArchiveWrite: true,
    });

    expect(prepareNaturalEpisodeRequest).toHaveBeenCalledWith(
      expect.objectContaining({
        query: 'Spider-Man Brand New Day',
        preferredSource: 'streamingcommunity',
        chatId: -100,
        replyToMessageId: 88,
        requesterTelegramId: 1,
      }),
    );
    expect(result?.animeArchiveResult).toBe(queued);
  });

  it('routes an explicit AnimeUnity URL in a reply or conversational request directly to prepareUrl', async () => {
    const directUrl = 'https://www.animeunity.so/anime/7708-chainsmoker-cat-ita/108660';
    const jsonCompletion = vi
      .fn()
      .mockResolvedValueOnce({
        goal: 'rehost anime episode from replied link',
        actions: [
          {
            id: 'anime_archive_1',
            tool: 'anime_archive',
            purpose: 'queue the anime episode from the direct url',
            query: 'chainsmoker cat',
            args: {
              intent: 'rehost',
              title: 'chainsmoker cat',
            },
            dependsOn: [],
            optional: false,
            timeoutMs: 20_000,
            acceptance: { requireOutput: true, minEvidence: 0, requiredArtifactKinds: [] },
          },
        ],
        finalResponse: {
          language: 'Italian',
          format: 'text',
          mustInclude: [],
          tone: 'direct',
        },
      })
      .mockResolvedValueOnce({
        message: 'Episodio Chainsmoker Cat preparato.',
        usedActionIds: ['anime_archive_1'],
        uncertainties: [],
      });
    const queued = {
      status: 'queued' as const,
      created: true,
      job: {
        series: { title: 'Yani Neko' },
        episodes: [{ number: '1' }],
      },
    };
    const prepareUrl = vi.fn().mockResolvedValue(queued);
    const classifyUrl = vi.fn((url: string) =>
      url.includes('animeunity.so') ? { source: 'animeunity' as const, url } : null,
    );
    const runtime = new AgentRuntime({
      config: {
        brain: { cortex: { model: 'test' }, replyModel: 'test' },
        env: { REPETITION_SIMILARITY_THRESHOLD: 0.78 },
        animeArchive: { enabled: true },
        linkMedia: { enabled: false },
      } as never,
      llm: { capabilities: { chat: true }, jsonCompletion } as never,
      media: { canGenerateImage: false } as never,
      music: { enabled: false } as never,
      video: { enabled: false } as never,
      tts: { enabled: false } as never,
      grounding: { enabled: false } as never,
      knowledge: { enabled: false } as never,
      imageFinder: {} as never,
      imagePrompts: {} as never,
      videoPrompts: {} as never,
      quota: {} as never,
      capabilities: { enabled: false } as never,
      anime: { enabled: false } as never,
      animeArchive: {
        enabled: true,
        prepareUrl,
        classifyUrl,
        classifyText: () => [],
      } as never,
    });

    const result = await runtime.run({
      request: '@GooNeuroBot come mai non hai intercettato questo episodio? rehostalo',
      language: 'italian',
      person: { telegramId: 1, userHandle: '@alice' },
      context: {
        chatId: -100,
        messageId: 99,
        repliedToMessageId: 88,
        repliedToText: directUrl,
        isGroup: true,
        isBotMentioned: true,
        isGroupAdmin: false,
        isReplyToBot: false,
      },
      recentMessages: [],
      requestedActions: [
        {
          tool: 'anime_archive',
          query: 'chainsmoker cat',
          args: { intent: 'rehost', title: 'chainsmoker cat' },
          reason: 'Cortex classified direct anime rehost from replied link',
        },
      ],
      quotaBypass: true,
      allowAnimeArchiveWrite: true,
    });

    expect(prepareUrl).toHaveBeenCalledWith(
      expect.objectContaining({
        url: directUrl,
        chatId: -100,
        replyToMessageId: 99,
        contextMessageId: 88,
        requesterTelegramId: 1,
      }),
    );
    expect(result?.animeArchiveResult).toBe(queued);
    expect(result?.text).toBe('');
    expect(result?.styleVariant).toBe('agent:anime_archive');
  });

  it('executes a Cortex-selected HentaiSaturn discovery as a source-backed archive search', async () => {
    const jsonCompletion = vi
      .fn()
      .mockResolvedValueOnce({
        goal: 'search HentaiSaturn for matching adult anime',
        actions: [
          {
            id: 'anime_search_1',
            tool: 'anime_archive',
            purpose: 'find source-backed adult anime candidates',
            query: 'hentai isekai con cat girl adulte aggressive',
            args: {
              intent: 'search',
              source: 'hentaisaturn',
              searchQueries: 'isekai|isekai harem|nekomimi|kemono',
            },
            dependsOn: [],
            optional: false,
            timeoutMs: 20_000,
            acceptance: { requireOutput: true, minEvidence: 0, requiredArtifactKinds: [] },
          },
        ],
        finalResponse: {
          language: 'Italian',
          format: 'text',
          mustInclude: [],
          tone: 'direct',
        },
      })
      .mockResolvedValueOnce({
        message: 'Ho trovato dei candidati.',
        usedActionIds: ['anime_search_1'],
        uncertainties: [],
      });
    const searchResult = {
      status: 'search_results' as const,
      session: {
        id: 'as_fixture',
        source: 'hentaisaturn',
      },
      results: [
        {
          source: 'hentaisaturn',
          title: 'Fixture Nekomimi',
          canonicalUrl: 'https://www.hentaisaturn.tv/hentai/fixture-nekomimi',
        },
      ],
    };
    const searchNatural = vi.fn().mockResolvedValue(searchResult);
    const runtime = new AgentRuntime({
      config: {
        brain: { cortex: { model: 'test' }, replyModel: 'test' },
        env: { REPETITION_SIMILARITY_THRESHOLD: 0.78 },
        animeArchive: { enabled: true },
        linkMedia: { enabled: false },
      } as never,
      llm: { capabilities: { chat: true }, jsonCompletion } as never,
      media: { canGenerateImage: false } as never,
      music: { enabled: false } as never,
      video: { enabled: false } as never,
      tts: { enabled: false } as never,
      grounding: { enabled: false } as never,
      knowledge: { enabled: false } as never,
      imageFinder: {} as never,
      imagePrompts: {} as never,
      videoPrompts: {} as never,
      quota: {} as never,
      capabilities: { enabled: false } as never,
      anime: { enabled: false } as never,
      animeArchive: { enabled: true, searchNatural } as never,
    });

    const result = await runtime.run({
      request: 'cercami un hentai isekai con cat girl porche ma che graffiano',
      language: 'italian',
      person: { telegramId: 1, userHandle: '@alice' },
      context: {
        chatId: -100,
        messageId: 77,
        isGroup: true,
        isBotMentioned: true,
        isGroupAdmin: false,
        isReplyToBot: false,
      },
      requestedActions: [
        {
          tool: 'anime_archive',
          query: 'hentai isekai con cat girl adulte aggressive',
          args: {
            intent: 'search',
            source: 'hentaisaturn',
            searchQueries: 'isekai|isekai harem|nekomimi|kemono',
          },
          reason: 'Cortex selected source-backed adult anime discovery',
        },
      ],
      recentMessages: [],
      quotaBypass: true,
      allowAnimeArchiveWrite: true,
    });

    expect(searchNatural).toHaveBeenCalledWith(
      expect.objectContaining({
        query: 'hentai isekai con cat girl adulte aggressive',
        searchQueries: ['isekai', 'isekai harem', 'nekomimi', 'kemono'],
        preferredSource: 'hentaisaturn',
        chatId: -100,
        requesterTelegramId: 1,
      }),
    );
    expect(result?.animeArchiveResult).toBe(searchResult);
    expect(result?.text).toBe('');
  });

  it('repairs cross-person biography in the multi-tool final-answer path before it reaches Telegram', async () => {
    const jsonCompletion = vi
      .fn()
      .mockResolvedValueOnce({
        safe: false,
        issues: [
          {
            subject: '@daniele',
            claim: 'Daniele è il tizio del trattore',
            reason: 'style_as_biography',
          },
        ],
        rewrite: 'Berry, Daniele non è quello del trattore: stai incrociando due persone diverse.',
      })
      .mockResolvedValueOnce({ safe: true, issues: [] });
    const runtime = new AgentRuntime({
      config: {
        brain: { cortex: { model: 'test' }, replyModel: 'test' },
        env: { REPETITION_SIMILARITY_THRESHOLD: 0.78 },
        linkMedia: { enabled: false },
      } as never,
      llm: { capabilities: { chat: true }, jsonCompletion } as never,
      media: { canGenerateImage: false } as never,
      music: { enabled: false } as never,
      video: { enabled: false } as never,
      tts: { enabled: false } as never,
      grounding: { enabled: false } as never,
      knowledge: { enabled: false } as never,
      imageFinder: {} as never,
      imagePrompts: {} as never,
      videoPrompts: {} as never,
      quota: {} as never,
      capabilities: { enabled: false } as never,
      anime: { enabled: false } as never,
      animeArchive: { enabled: false } as never,
    });
    const input: AgentRuntimeInput = {
      request: '@Ilrinnegato manda uno dei tuoi video',
      language: 'italian',
      person: { telegramId: 1, userHandle: '@berry' },
      context: {
        chatId: -100,
        isGroup: true,
        isBotMentioned: true,
        isGroupAdmin: false,
        isReplyToBot: false,
      },
      recentMessages: [
        { handle: '@berry', text: 'Piero è quello che manda i video del trattore' },
        { handle: '@berry', text: 'Daniele è @Ilrinnegato' },
      ],
      socialContext:
        '- MEMBER @berry\n- MEMBER @ilrinnegato: communication_style:monologhi_agricoltura=parla spesso di agricoltura',
    };
    const guarded = await (
      runtime as unknown as {
        guardFinalAnswer(
          candidate: string,
          coordinated: never,
          input: AgentRuntimeInput,
        ): Promise<string>;
      }
    ).guardFinalAnswer(
      'Daniele, scendi dal trattore e mandaci uno dei tuoi video.',
      {} as never,
      input,
    );

    expect(guarded).toBe(
      'Berry, Daniele non è quello del trattore: stai incrociando due persone diverse.',
    );
    expect(jsonCompletion).toHaveBeenCalledTimes(2);
  });

  it('keeps a pure link-media resolution failure visible', async () => {
    const jsonCompletion = vi
      .fn()
      .mockResolvedValueOnce({
        goal: 'find and rehost a missing reel',
        actions: [
          {
            id: 'link_media_1',
            tool: 'link_media',
            purpose: 'find the requested reel',
            query: 'a reel that cannot be found',
            args: {},
            dependsOn: [],
            optional: false,
            timeoutMs: 5_000,
            acceptance: { requireOutput: true, minEvidence: 0, requiredArtifactKinds: [] },
          },
        ],
        finalResponse: {
          language: 'Italian',
          format: 'text',
          mustInclude: [],
          tone: 'direct',
        },
      })
      .mockResolvedValueOnce({
        message: 'Non ho trovato un contenuto scaricabile per questa richiesta.',
        usedActionIds: [],
        uncertainties: ['media URL not found'],
      });
    const findMediaUrl = vi.fn().mockResolvedValue(null);
    const runtime = new AgentRuntime({
      config: {
        brain: { cortex: { model: 'test' }, replyModel: 'test' },
        env: { REPETITION_SIMILARITY_THRESHOLD: 0.78 },
        linkMedia: { enabled: true },
      } as never,
      llm: { capabilities: { chat: true }, jsonCompletion } as never,
      media: { canGenerateImage: false } as never,
      music: { enabled: false } as never,
      video: { enabled: false } as never,
      tts: { enabled: false } as never,
      grounding: { enabled: true, findMediaUrl } as never,
      knowledge: { enabled: false } as never,
      imageFinder: {} as never,
      imagePrompts: {} as never,
      videoPrompts: {} as never,
      quota: {} as never,
      capabilities: { enabled: false } as never,
      anime: { enabled: false } as never,
      animeArchive: { enabled: false } as never,
    });

    const result = await runtime.run({
      request: 'trovami e scaricami quel reel introvabile',
      language: 'italian',
      person: { telegramId: 1, userHandle: '@alice' },
      context: {
        chatId: -100,
        isGroup: true,
        isBotMentioned: true,
        isGroupAdmin: false,
        isReplyToBot: false,
      },
      requestedActions: [
        {
          tool: 'link_media',
          query: 'a reel that cannot be found',
          reason: 'find the requested reel',
        },
      ],
      recentMessages: [],
      quotaBypass: true,
    });

    expect(findMediaUrl).toHaveBeenCalledOnce();
    expect(result?.status).toBe('failed');
    expect(result?.linkMediaUrl).toBeUndefined();
    expect(result?.text).toContain('Non ho trovato');
  });
});
