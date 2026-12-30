import { authoredInstruction } from '../../companion/context/instruction.js';
import { resolveVoiceSource } from '../../companion/context/voiceSource.js';
import type { ToolExecutionContext, AgentToolRegistry } from '../../agent/index.js';
import type { RuntimeData, AgentRuntimeInput, AgentRuntimeDependencies } from './contracts.js';
import {
  textOutput,
  failedOutput,
  toolQuery,
  stringArg,
  dependencyOutputs,
  asRuntimeData,
  firstUrl,
} from './shared.js';

export function mediaTools(
  deps: Pick<AgentRuntimeDependencies, 'config' | 'grounding' | 'llm' | 'music' | 'tts'>,
  input: AgentRuntimeInput,
) {
  return {
    translate: async (toolCtx) => {
      const target =
        stringArg(toolCtx, 'targetLanguage') || stringArg(toolCtx, 'target') || 'English';
      const source = sourceText(toolCtx, input.request);
      const result = await deps.llm.chatCompletion({
        system:
          `Translate precisely into ${target}. Preserve meaning, formatting, slang and vulgarity. ` +
          'Output only the translation, without labels or commentary.',
        messages: [{ role: 'user', content: source.slice(0, 16_000) }],
        ...(input.model ? { model: input.model } : {}),
        temperature: 0.15,
        maxTokens: 2_500,
        signal: toolCtx.signal,
      });
      const text = result.text.trim();
      return text
        ? textOutput(text, text)
        : failedOutput(`Translation into ${target} returned no text.`);
    },

    transcribe: async (toolCtx) => {
      const requested = stringArg(toolCtx, 'source');
      const sources = input.speechResults ?? [];
      const selected =
        requested === 'reply' || requested === 'current'
          ? requested
          : sources.some((result) => result.source === 'current')
            ? 'current'
            : 'reply';
      const result = sources.find((item) => item.source === selected);
      if (!result || result.status !== 'ok' || !result.text.trim())
        return failedOutput('No verified speech for the selected source.');
      return textOutput(result.text, result.text.slice(0, 2000));
    },
    tts: async (toolCtx) => {
      const dependency = dependencyOutputs(toolCtx)
        .reverse()
        .filter((output) => output.verified !== false)
        .map((output) => asRuntimeData(output.data))
        .find((data) => data?.kind === 'text' && data.text.trim());
      const source = resolveVoiceSource({
        replyExcluded: input.context.replyExcluded,
        request: authoredInstruction(input.request),
        reply: input.context.repliedToText,
        latest: input.context.withoutHistory ? undefined : input.recentMessages.at(-1)?.text,
        source: stringArg(toolCtx, 'source'),
        proposed:
          stringArg(toolCtx, 'sourceText') ||
          stringArg(toolCtx, 'voiceText') ||
          toolCtx.action.query,
        dependency: dependency?.kind === 'text' ? dependency.text : undefined,
      });
      if (!source) return failedOutput('No source text was provided for the voice note.');
      if (deps.tts.requiresAssembly?.(source))
        return failedOutput('Reading the full text requires FFmpeg on the server.');
      const audio = await deps.tts.synth(source, input.language, toolCtx.signal);
      if (!audio) return failedOutput('Voice synthesis returned no audio.');
      return {
        summary: 'Created the requested voice note.',
        data: { kind: 'voice', buffer: audio } satisfies RuntimeData,
        artifacts: [{ kind: 'audio', id: `generated:voice:${toolCtx.action.id}` }],
        confidence: 1,
        verified: true,
      };
    },

    music: async (toolCtx) => {
      const query = toolQuery(toolCtx, input.request);
      const result = await deps.music.fetch(query, toolCtx.signal);
      if (!result) return failedOutput(`No playable track was found for "${query}".`);
      return {
        summary: `Prepared "${result.title}" as a Telegram voice note.`,
        data: { kind: 'music', result } satisfies RuntimeData,
        evidence: result.url ? [{ source: result.url, title: result.title }] : [],
        artifacts: [{ kind: 'audio', id: `generated:music:${toolCtx.action.id}` }],
        confidence: 0.95,
        verified: true,
      };
    },

    link_media: async (toolCtx) => {
      const direct =
        stringArg(toolCtx, 'url') ||
        firstUrl(toolCtx.action.query) ||
        firstUrl(input.request) ||
        firstUrl(input.context.repliedToText) ||
        dependencyEvidence(toolCtx);
      const query = toolQuery(toolCtx, input.request);
      const url =
        direct ??
        (await deps.grounding.findMediaUrl(
          query,
          input.language,
          input.quotaBypass ? undefined : input.context.chatId,
          toolCtx.signal,
        ));
      if (!url) return failedOutput('No downloadable media URL was found.');
      return {
        summary: `Resolved a media source candidate; Telegram rehost is still pending: ${url}`,
        data: { kind: 'link_media', url } satisfies RuntimeData,
        evidence: [{ source: url }],
        artifacts: [{ kind: 'link', id: url }],
        confidence: 0.8,
        verified: true,
      };
    },
  } satisfies AgentToolRegistry;
}

function dependencyEvidence(ctx: ToolExecutionContext): string | undefined {
  return dependencyOutputs(ctx)
    .flatMap((output) => output.evidence ?? [])
    .map((item) => item.source)
    .find((source) => /^https?:\/\//i.test(source));
}

function sourceText(ctx: ToolExecutionContext, fallback: string): string {
  const explicit = stringArg(ctx, 'sourceText') || stringArg(ctx, 'voiceText');
  if (explicit) return explicit;
  for (const output of dependencyOutputs(ctx).reverse()) {
    const data = asRuntimeData(output.data);
    if (data?.kind === 'text' && data.text.trim()) return data.text;
    if (output.summary.trim()) return output.summary;
  }
  if (ctx.action.query?.trim()) return ctx.action.query.trim();
  return fallback;
}
