import {
  AgentCoordinator,
  FinalAnswerComposer,
  MultiActionPlanner,
  ToolOrchestrator,
  defineAgentTools,
  type AgentToolDefinition,
} from '../agent/index.js';
import { childLogger } from '../utils/logger.js';
import { authorizesMail } from '../companion/context/instruction.js';
import { isRefusal } from './modelRouter.js';
import { RepetitionGuard } from '../brain/repetitionGuard.js';
import { violatesSocialFloor } from '../brain/socialAwareness.js';
import { AttributionVerifier, shouldVerifyAttribution } from '../brain/attributionVerifier.js';
import { BOT_LABEL } from './conversation.js';
import type { SocialSignal } from '../brain/types.js';
import type { CoordinatedAgentResult } from '../agent/types.js';
import { reviseFailedReads } from '../agent/progress.js';
import {
  BUILTIN_CAPABILITY_IDS,
  assertCapabilityHandlerCoverage,
  operationIdForInvocation,
  runtimeCapabilityManifest,
  validateCapabilityInvocation,
  validateCapabilityOutput,
} from '../companion/capabilities/catalog.js';
import { executionObservations } from '../companion/capabilities/dispatch.js';
import type {
  RuntimeData,
  AgentRuntimeInput,
  AgentRuntimeResult,
  AgentRuntimeDependencies,
} from './runtimeTools/contracts.js';
import { asRuntimeData } from './runtimeTools/shared.js';
import { runtimeDefinitions } from './runtimeTools/definitions.js';
import { accountTools } from './runtimeTools/account.js';
import { operationTools } from './runtimeTools/operations.js';
import { knowledgeTools } from './runtimeTools/knowledge.js';
import { researchTools } from './runtimeTools/research.js';
import { documentTools } from './runtimeTools/documents.js';
import { generationTools } from './runtimeTools/generation.js';
import { mediaTools } from './runtimeTools/media.js';
import { capabilityTools } from './runtimeTools/capabilities.js';

export type {
  AgentRuntimeInput,
  AgentRuntimeResult,
  AgentRuntimeDependencies,
  RuntimeArtifactData,
} from './runtimeTools/contracts.js';

const log = childLogger('agent-runtime');

/**
 * Live bridge between the generic DAG agent and the bot's real providers.
 *
 * Every executable name is explicitly registered. The planner may combine and order tools, while
 * quotas, provider availability, dependency failures and output verification remain enforced by
 * the host application.
 */
export class AgentRuntime {
  private readonly repetitionGuard: RepetitionGuard;
  private readonly attributionVerifier: AttributionVerifier;

  constructor(private readonly deps: AgentRuntimeDependencies) {
    this.repetitionGuard = new RepetitionGuard(
      deps.config.env?.REPETITION_SIMILARITY_THRESHOLD ?? 0.78,
    );
    this.attributionVerifier = new AttributionVerifier(deps.llm);
  }

  // No planner or composer sees mailbox data, draft tokens or dependency outputs.
  // Mail is a single synchronous, owner-only operation and cannot join a tool graph.
  private async privateMail(input: AgentRuntimeInput): Promise<AgentRuntimeResult> {
    input.signal?.throwIfAborted();
    const out: AgentRuntimeResult = {
      text: 'Operazione di posta non confermata. Usa /posta in privato per controllare la casella o gestire una bozza.',
      sources: [],
      privateMail: true,
      styleVariant: 'agent:email',
      imageCalls: 0,
      visionCalls: 0,
      status: 'failed',
      actionCount: 0,
    };
    const action = input.requestedActions?.[0];
    if (
      !action ||
      input.requestedActions?.length !== 1 ||
      action.tool !== 'email' ||
      input.context.isGroup ||
      input.context.withoutHistory ||
      input.context.chatId !== input.person.telegramId ||
      input.executeAction ||
      input.continuation ||
      input.speechResults?.length ||
      !this.deps.email?.isOwner(input.person, input.context)
    )
      return out;
    const declared = action.operationRequest;
    const args = declared?.input.args ?? action.args ?? {};
    const operation = operationIdForInvocation('email', args);
    if (
      !operation ||
      !authorizesMail(input.request, operation) ||
      (declared &&
        (declared.capabilityId !== 'email' ||
          declared.operationId !== operation ||
          declared.dependencyBindings.length ||
          declared.inputProblems.length))
    )
      return out;
    const manifest = runtimeCapabilityManifest('email');
    const orchestrator = new ToolOrchestrator(
      [
        {
          name: 'email',
          description: manifest.description,
          risk: manifest.adapterRisk,
          maxCalls: 1,
          timeoutMs: manifest.defaultTimeoutMs,
          validateInput: (a) => validateCapabilityInvocation('email', a),
          validateOutput: (a, result) => validateCapabilityOutput('email', a, result),
        },
      ],
      this.registry(input),
    );
    try {
      const report = await orchestrator.execute(
        {
          goal: 'Mailbox',
          actions: [
            {
              id: 'mail',
              tool: 'email',
              purpose: 'Mailbox',
              args,
              query: declared?.input.query ?? action.query,
            },
          ],
        },
        { request: input.request, signal: input.signal },
      );
      input.signal?.throwIfAborted();
      out.actionCount = report.results.length;
      const run = report.results[0];
      if (run?.status !== 'succeeded' || run.output?.verified !== true) return out;
      const data = asRuntimeData(run.output.data);
      if (data?.kind !== 'text' || !data.text.trim()) return out;
      const text =
        data.text.length <= 3950
          ? data.text
          : data.text.slice(0, 3870).replace(/[\uD800-\uDBFF]$/u, '') +
            '\n[Contenuto abbreviato. Usa /posta in privato.]';
      return { ...out, status: 'complete', text };
    } catch {
      input.signal?.throwIfAborted();
      return out;
    }
  }

  async run(input: AgentRuntimeInput): Promise<AgentRuntimeResult | null> {
    if (input.requestedActions?.some((action) => action.tool === 'email'))
      return this.privateMail(input);
    const definitions = this.definitions(input);
    if (definitions.length === 0 && !input.requestedActions?.length) return null;
    const registry = this.registry(input);
    const planner = new MultiActionPlanner(this.deps.llm, {
      enabled: true,
      model: input.model ?? this.deps.config.brain.cortex.model,
      temperature: 0.08,
      maxTokens: 1_900,
    });
    const orchestrator = new ToolOrchestrator(definitions, registry, {
      maxConcurrency: input.requestedActions?.some((action) =>
        ['image_gen', 'video_gen', 'document_create', 'music'].includes(action.tool),
      )
        ? 1
        : 3,
      allowExternalWrites: Boolean(input.allowAnimeArchiveWrite),
    });
    const composer = new FinalAnswerComposer(this.deps.llm, {
      model: input.model ?? this.deps.config.brain.replyModel,
      temperature: 0.28,
      maxTokens: 1_800,
    });
    const coordinator = new AgentCoordinator(
      planner,
      orchestrator,
      composer,
      (context, report, strategies, signal) =>
        reviseFailedReads(this.deps.llm, context, report, strategies, signal),
    );
    const result = await coordinator.run(
      {
        request: input.request,
        language: input.language,
        currentHandle: input.person.userHandle,
        chatSummary: compactContext(
          input.socialContext,
          [input.groupContext, input.ambientContext].filter(Boolean).join('\n\n') || undefined,
        ),
        recentMessages: input.recentMessages.slice(-10),
        relevantPeople: socialPeople(input.socialContext),
        availableTools: definitions,
        ...(input.requestedActions ? { requestedActions: input.requestedActions } : {}),
        finalTone: socialContract(input.socialSignal),
        ...(input.model ? { model: input.model } : {}),
      },
      {
        signal: input.signal,
        continuation: input.continuation,
        refreshTone: async () => {
          const current = await input.readPresentation?.();
          if (current) input.socialSignal = current;
          return socialContract(input.socialSignal);
        },
      },
    );
    if (result.plan.actions.length === 0 && !result.plan.unmetOperations?.length) return null;
    // Transport-owned actions stay silent when they are the whole plan. The message handler must
    // report actual Telegram delivery/queue/confirmation state rather than a composer paraphrase.
    const transportKinds = new Set<RuntimeData['kind']>(['link_media', 'anime_archive']);
    const hasTransportResult = result.execution.results.some((run) => {
      if (run.status !== 'succeeded') return false;
      const data = asRuntimeData(run.output?.data);
      return Boolean(data && transportKinds.has(data.kind));
    });
    const hasMediaResult = result.execution.results.some((run) => {
      if (run.status !== 'succeeded') return false;
      const data = asRuntimeData(run.output?.data);
      return Boolean(
        data && (data.kind === 'image' || data.kind === 'video' || data.kind === 'music'),
      );
    });
    const pureMediaOrTransportPlan =
      (hasTransportResult || hasMediaResult) &&
      !result.plan.unmetOperations?.length &&
      result.plan.actions.every((action) =>
        ['media_prompt', 'image_gen', 'video_gen', 'music', 'link_media', 'anime_archive'].includes(
          action.tool,
        ),
      );
    const guardedText = pureMediaOrTransportPlan
      ? ''
      : await this.guardFinalAnswer(result.answer.message, result, input);

    const output: AgentRuntimeResult = {
      text: guardedText,
      sources: [...new Set(result.answer.evidence.map((item) => item.source))],
      styleVariant: `agent:${result.plan.actions.map((action) => action.tool).join('+')}`,
      imageCalls: 0,
      visionCalls: 0,
      status: result.answer.status,
      actionCount: result.plan.actions.length,
      observations: executionObservations(result.execution),
      runtimeArtifacts: [],
    };
    for (const run of result.execution.results) {
      if (run.status !== 'succeeded') continue;
      const data = asRuntimeData(run.output?.data);
      if (!data) continue;
      if (data.kind === 'documents') {
        for (const [index, document] of data.documents.entries()) {
          output.runtimeArtifacts!.push({
            actionId: `${run.action.requestId ?? run.action.id}:${index}`,
            data: { kind: 'document', ...document },
          });
        }
      }
      if (
        data.kind === 'image' ||
        data.kind === 'video' ||
        data.kind === 'voice' ||
        data.kind === 'document' ||
        data.kind === 'music' ||
        data.kind === 'link_media' ||
        data.kind === 'anime_archive'
      ) {
        output.runtimeArtifacts!.push({ actionId: run.action.requestId ?? run.action.id, data });
      }
      if (data.kind === 'image') {
        output.imageCalls += data.generationAttempts;
        output.visionCalls += data.qaVisionCalls;
      }
      if (data.kind === 'image' && !output.imageBuffer) {
        output.imageBuffer = data.buffer;
        output.imageSpoiler = data.spoiler;
        output.imagePrompt = data.prompt;
        output.imageProfile = data.profile;
        output.imageAspectRatio = data.aspectRatio;
      } else if (data.kind === 'video' && !output.videoBuffer) {
        output.videoBuffer = data.buffer;
        output.videoSpoiler = data.spoiler;
        output.videoMeta = data.meta;
      } else if (data.kind === 'voice' && !output.audioBuffer) {
        output.audioBuffer = data.buffer;
      } else if (data.kind === 'music' && !output.music) {
        output.music = data.result;
      } else if (data.kind === 'link_media' && !output.linkMediaUrl) {
        output.linkMediaUrl = data.url;
      } else if (data.kind === 'anime_archive' && !output.animeArchiveResult) {
        output.animeArchiveResult = data.result;
      }
    }
    const hasMediaArtifacts = Boolean(
      output.runtimeArtifacts?.length ||
      output.imageBuffer ||
      output.videoBuffer ||
      output.audioBuffer ||
      output.music ||
      output.linkMediaUrl ||
      output.animeArchiveResult,
    );
    if (hasMediaArtifacts && isRefusal(output.text)) {
      output.text = '';
    }
    log.info(
      {
        chatId: input.context.chatId,
        actions: result.plan.actions.map((action) => action.tool),
        status: output.status,
        artifacts: result.answer.artifacts.map((artifact) => artifact.kind),
      },
      'multi-action turn executed',
    );
    return output;
  }

  /**
   * Multi-tool answers still pass through the same social and novelty floors as ordinary replies.
   * One constrained rewrite is allowed; if that also fails, verified tool summaries win over a
   * clever but hostile or stale sentence.
   */
  private async guardFinalAnswer(
    candidate: string,
    coordinated: CoordinatedAgentResult,
    input: AgentRuntimeInput,
  ): Promise<string> {
    const original = candidate.trim();
    const check = input.replyPlan
      ? this.repetitionGuard.check(original, input.recentBotReplies ?? [], input.replyPlan, [])
      : null;
    const sociallyUnsafe = violatesSocialFloor(original, input.socialSignal);
    const attributionBase = {
      currentHandle: input.person.userHandle,
      currentMessage: input.request,
      replyToHandle: input.context.repliedToUserHandle ?? null,
      replyToText: input.context.repliedToText ?? null,
      recentMessages: input.recentMessages.slice(-10).map((message) => ({
        ...message,
        isBot: message.handle === BOT_LABEL,
      })),
      socialContext: input.socialContext,
      groupContext: input.groupContext,
      language: input.language,
      model: input.model,
    };
    const needsAttributionCheck = shouldVerifyAttribution({
      candidate: original,
      currentHandle: input.person.userHandle,
      socialContext: input.socialContext,
      currentMessage: input.request,
      replyToHandle: input.context.repliedToUserHandle ?? null,
    });
    const attribution = needsAttributionCheck
      ? await this.attributionVerifier.verify({ ...attributionBase, candidate: original })
      : null;
    const attributionSafe = !needsAttributionCheck || attribution?.safe === true;
    if (attributionSafe && !sociallyUnsafe && (check?.allowed ?? true)) return original;

    // Prefer the attribution verifier's narrow rewrite before asking the generic composer to rewrite
    // the whole answer. Verify it again: a repair is not trusted merely because it was suggested.
    if (!attributionSafe && attribution?.rewrite?.trim()) {
      const text = attribution.rewrite.trim();
      const rewriteCheck = input.replyPlan
        ? this.repetitionGuard.check(text, input.recentBotReplies ?? [], input.replyPlan, [])
        : null;
      const attributionRewrite = await this.attributionVerifier.verify({
        ...attributionBase,
        candidate: text,
      });
      if (
        attributionRewrite?.safe === true &&
        !violatesSocialFloor(text, input.socialSignal) &&
        (rewriteCheck?.allowed ?? true)
      ) {
        return text;
      }
    }

    const verifiedSummaries = [
      // Recalled facts were verified before the plan even ran; they survive a tool that failed.
      // Stripped first: this block opens with directives aimed at the model, not the reader.
      ...(input.ambientContext ? [stripPromptScaffolding(input.ambientContext)] : []),
      ...coordinated.execution.results
        .filter((run) => run.status === 'succeeded' && run.output?.verified !== false)
        .map((run) => run.output?.summary.trim())
        .filter((summary): summary is string => Boolean(summary)),
    ];
    const deterministic =
      stripPromptScaffolding(verifiedSummaries.join('\n\n')).trim() ||
      deterministicAgentFailure(input);
    try {
      const rewrite = await this.deps.llm.chatCompletion({
        system: [
          'Rewrite a completed multi-tool answer for a Telegram community assistant.',
          'Preserve every supplied verified result and every material limitation exactly.',
          'Never invent tool success, links or artifacts.',
          'IDENTITY CONTRACT: every personal fact belongs only to its evidenced human. Previous BOT',
          'messages are not evidence. Never convert jokes, reputation or content-sharing style into',
          'occupation, nationality, residence, appearance or other biography. Omit uncertain facts.',
          `SOCIAL CONTRACT: ${socialContract(input.socialSignal)}`,
          'Use a fresh structure and wording. Do not reuse the rejected opening, joke premise,',
          'callback or insult. Use only simple CommonMark when formatting helps; never emit HTML.',
          'Return only the final user-facing answer.',
        ].join('\n'),
        messages: [
          {
            role: 'user',
            content: [
              `REQUEST:\n${input.request.slice(0, 4_000)}`,
              `REJECTED ANSWER:\n${original.slice(0, 6_000)}`,
              `VERIFIED RESULTS:\n${deterministic.slice(0, 12_000)}`,
              check?.reason ? `REPETITION FAILURE: ${check.reason}` : '',
              !attributionSafe
                ? `ATTRIBUTION FAILURE: ${JSON.stringify(attribution?.issues ?? [{ reason: 'verification_unavailable' }])}`
                : '',
            ]
              .filter(Boolean)
              .join('\n\n'),
          },
        ],
        ...(input.model ? { model: input.model } : {}),
        temperature: 0.24,
        maxTokens: 1_800,
        signal: input.signal,
      });
      const text = rewrite.text.trim();
      const rewriteCheck =
        text && input.replyPlan
          ? this.repetitionGuard.check(text, input.recentBotReplies ?? [], input.replyPlan, [])
          : null;
      const rewrittenAttributionNeeded = shouldVerifyAttribution({
        candidate: text,
        currentHandle: input.person.userHandle,
        socialContext: input.socialContext,
        currentMessage: input.request,
        replyToHandle: input.context.repliedToUserHandle ?? null,
      });
      const rewrittenAttribution = rewrittenAttributionNeeded
        ? await this.attributionVerifier.verify({ ...attributionBase, candidate: text })
        : null;
      if (
        text &&
        (!rewrittenAttributionNeeded || rewrittenAttribution?.safe === true) &&
        !violatesSocialFloor(text, input.socialSignal) &&
        (rewriteCheck?.allowed ?? true)
      ) {
        return text;
      }
    } catch (error) {
      log.warn({ error }, 'agent answer social/novelty rewrite failed');
    }
    return deterministic;
  }

  private definitions(input: AgentRuntimeInput): AgentToolDefinition[] {
    return runtimeDefinitions(this.deps, input);
  }

  private registry(input: AgentRuntimeInput) {
    const handlers = defineAgentTools({
      ...accountTools(this.deps, input),
      ...operationTools(this.deps, input),
      ...knowledgeTools(this.deps, input),
      ...researchTools(this.deps, input),
      ...documentTools(this.deps, input),
      ...generationTools(this.deps, input),
      ...mediaTools(this.deps, input),
      ...capabilityTools(this.deps, input),
    });
    assertCapabilityHandlerCoverage(BUILTIN_CAPABILITY_IDS, handlers);
    if (input.executeAction) {
      const executeAction = input.executeAction;
      for (const name of BUILTIN_CAPABILITY_IDS) {
        const handler = handlers[name];
        if (handler)
          handlers[name] = (toolCtx) =>
            executeAction(toolCtx.action, () => handler(toolCtx), toolCtx.signal);
      }
    }
    return handlers;
  }
}

/**
 * Header of a provider context block: an ALL-CAPS label followed by parenthesised directives.
 *
 * These blocks are written for the model ("use these facts to be accurate", "never say you
 * searched the web") and are catastrophic when echoed: the group sees the bot's own instructions.
 */
const PROMPT_BLOCK_HEADER = /^[A-Z][A-Z0-9 /_-]{3,40}\s*\([^)]*\):?\s*$/;

/**
 * Remove prompt scaffolding from text that is about to be shown to a user.
 *
 * This is the invariant, not a patch for one tool: any block whose header addresses the model is
 * dropped along with the directive line, wherever it came from. A tool that forgets the rule
 * cannot leak through here.
 */
export function stripPromptScaffolding(text: string): string {
  if (!text.includes('(')) return text.trim();
  const kept: string[] = [];
  for (const rawLine of text.split('\n')) {
    const line = rawLine.trimEnd();
    // A header can wrap over several lines; drop until the parenthetical actually closes.
    if (PROMPT_BLOCK_HEADER.test(line.trim())) continue;
    kept.push(line);
  }
  return collapseWrappedHeaders(kept.join('\n')).trim();
}

/** Drop a multi-line header whose directives wrapped past the first line. */
function collapseWrappedHeaders(text: string): string {
  return text.replace(/^[A-Z][A-Z0-9 /_-]{3,40}\s*\([^)]*\):?/gm, '').replace(/\n{3,}/g, '\n\n');
}

function compactContext(...blocks: Array<string | undefined>): string | undefined {
  const text = blocks.filter(Boolean).join('\n\n').trim().slice(0, 3_000);
  return text || undefined;
}

function socialPeople(
  socialContext: string | undefined,
): Array<{ handle: string; context: string }> {
  if (!socialContext) return [];
  return socialContext
    .split('\n')
    .filter((line) => line.startsWith('- MEMBER @'))
    .slice(0, 12)
    .map((line) => ({
      handle: line.match(/- MEMBER (@[^\s[]+)/)?.[1] ?? '@member',
      context: line.slice(0, 500),
    }));
}

function socialContract(signal?: SocialSignal): string {
  if (!signal) {
    return (
      'Be a sharp, loyal, foul-mouthed long-time friend. Complete the useful work first; ' +
      'fresh affectionate banter is optional and only belongs after the deliverable.'
    );
  }
  if (signal.situation === 'gratitude') {
    return (
      'Acknowledge the gratitude warmly and briefly. No insult, backhanded compliment, callback, ' +
      'lecture or demand; sound like a dependable friend who is genuinely glad to have helped.'
    );
  }
  if (signal.supportNeed === 'urgent' || signal.supportNeed === 'high') {
    return (
      'This is a serious support turn. Be steady, humane and immediately useful. No roast, joke, ' +
      'vulgar jab, callback or performative persona. Stabilize first, then give concrete next steps.'
    );
  }
  if (!signal.humorAllowed) {
    return (
      'Be warm, direct and useful. Humor, insults, vulgar jabs, lore callbacks and backhanded ' +
      'compliments are forbidden for this turn.'
    );
  }
  if (signal.situation === 'practical_help' || signal.situation === 'factual_help') {
    return (
      'Deliver the complete, precise result first. Afterward, at most one fresh affectionate jab ' +
      'may be used if natural; never recycle a stereotype or let banter obscure the answer.'
    );
  }
  return (
    'Act like a sharp, loyal long-time friend who knows the room. Finish the useful work first. ' +
    `Humor is optional with a ${signal.roastCeiling} roast ceiling; use fresh situational wit, ` +
    'never a stale personal stereotype.'
  );
}

function deterministicAgentFailure(input: AgentRuntimeInput): string {
  const italian = /^it(?:alian)?$/i.test(input.language);
  if (input.socialSignal?.situation === 'gratitude') {
    return italian ? 'Figurati. Quando serve, ci sono.' : "Anytime. I'm here when you need me.";
  }
  if (input.socialSignal?.supportNeed === 'high' || input.socialSignal?.supportNeed === 'urgent') {
    return italian
      ? 'Ci sono. Non sono riuscito a completare questa azione, ma affrontiamo subito il passo più urgente.'
      : "I'm here. I couldn't complete this action, but let's tackle the most urgent next step now.";
  }
  return italian
    ? 'Non sono riuscito a completare questa azione in modo verificabile.'
    : 'I could not complete this action with a verifiable result.';
}
