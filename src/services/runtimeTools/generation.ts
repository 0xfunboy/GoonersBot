import type { VideoSendMeta } from '../../domain/types.js';
import type {
  ToolExecutionContext,
  ToolExecutionOutput,
  AgentToolRegistry,
} from '../../agent/index.js';
import { VideoRateLimitError } from '../../providers/video/agnes.js';
import { prepareVideoForTelegram } from '../../providers/video/prepare.js';
import { selectImageProfile, type ImageProfile } from '../../providers/image/stableDiffusion.js';
import type { PreparedImagePrompt } from '../imagePrompt.js';
import type { PreparedVideoPrompt } from '../videoPrompt.js';
import type { MediaPromptContext } from '../mediaPromptContext.js';
import {
  assertMediaGenerationSafe,
  containsMinorMediaReference,
  MediaSafetyError,
} from '../../safety/mediaSafety.js';
import type { RuntimeData, AgentRuntimeInput, AgentRuntimeDependencies } from './contracts.js';
import { failedOutput, toolQuery, stringArg, dependencyOutputs, asRuntimeData } from './shared.js';

export function generationTools(
  deps: Pick<
    AgentRuntimeDependencies,
    'config' | 'imageFinder' | 'imagePrompts' | 'media' | 'quota' | 'video' | 'videoPrompts'
  >,
  input: AgentRuntimeInput,
) {
  return {
    media_prompt: async (toolCtx) => {
      const request = enrichedMediaRequest(toolCtx, input.request);
      if (containsMinorMediaReference(request)) return mediaSafetyFailure(input.language);
      const kind = stringArg(toolCtx, 'kind');
      const wantsVideo =
        kind === 'video' ||
        /\b(video|clip|animation|animazione|filmato)\b/i.test(
          `${toolCtx.action.purpose} ${request}`,
        );
      try {
        if (wantsVideo) {
          const prepared = await deps.videoPrompts.prepare(request, {
            context: mediaContext(input),
            ...(durationArg(toolCtx) ? { durationSeconds: durationArg(toolCtx) } : {}),
            ...(aspectRatioArg(toolCtx) ? { aspectRatio: aspectRatioArg(toolCtx) } : {}),
            ...(input.model ? { model: input.model } : {}),
            signal: toolCtx.signal,
          });
          return {
            summary: `Video brief ready: ${prepared.coreIntent}`,
            data: {
              kind: 'video_prompt',
              prepared,
              sourceRequest: request,
            } satisfies RuntimeData,
            verified: Boolean(prepared.prompt),
          };
        }
        const prepared = await deps.imagePrompts.prepare(request, {
          context: mediaContext(input),
          ...(aspectRatioArg(toolCtx) ? { aspectRatio: aspectRatioArg(toolCtx) } : {}),
          ...(input.model ? { model: input.model } : {}),
          signal: toolCtx.signal,
        });
        return {
          summary: `Image brief ready: ${prepared.creativeBrief}`,
          data: { kind: 'image_prompt', prepared, sourceRequest: request } satisfies RuntimeData,
          verified: Boolean(prepared.prompt),
        };
      } catch (error) {
        if (error instanceof MediaSafetyError) return mediaSafetyFailure(input.language);
        throw error;
      }
    },

    image_gen: async (toolCtx) => {
      const request = enrichedMediaRequest(toolCtx, input.request, ['image_prompt']);
      if (containsMinorMediaReference(request)) return mediaSafetyFailure(input.language);
      if (!(await reserveImage(deps, input))) return failedOutput('Image quota exhausted.');
      await input.onImageProgress?.({ prompt: request, percent: 5, stage: 'Pianificazione...' });
      const dependency = dependencyData(toolCtx, 'image_prompt');
      const dependencyPrompt = dependency?.prepared;
      const requestedProfile = imageProfile(stringArg(toolCtx, 'profile'));
      const requestedAspectRatio = aspectRatioArg(toolCtx);
      const dependencyCompatible =
        dependencyPrompt &&
        sameMediaRequest(dependency.sourceRequest, request) &&
        (!requestedProfile || dependencyPrompt.profile === requestedProfile) &&
        (!requestedAspectRatio || dependencyPrompt.aspectRatio === requestedAspectRatio) &&
        (!input.model || dependencyPrompt.model === input.model);
      let prepared: PreparedImagePrompt;
      try {
        prepared =
          (dependencyCompatible ? dependencyPrompt : undefined) ??
          (await deps.imagePrompts.prepare(request, {
            context: mediaContext(input),
            ...(requestedProfile ? { profile: requestedProfile } : {}),
            ...(requestedAspectRatio ? { aspectRatio: requestedAspectRatio } : {}),
            ...(input.model ? { model: input.model } : {}),
            signal: toolCtx.signal,
          }));
        assertMediaGenerationSafe(prepared.prompt);
        await input.onImageProgress?.({
          prompt: prepared.prompt,
          percent: 15,
          stage: 'Avvio generazione...',
        });
      } catch (error) {
        if (error instanceof MediaSafetyError) return mediaSafetyFailure(input.language);
        throw error;
      }
      const profile = requestedProfile ?? prepared.profile ?? selectImageProfile(request);
      const poseLookup = prepared.poseReferenceQuery
        ? await deps.imageFinder.findPoseReferenceWithUsage(
            prepared.poseReferenceQuery,
            toolCtx.signal,
          )
        : { image: null, visionCalls: 0 };
      const poseReference = poseLookup.image;
      const image = await deps.media.generateImage(prepared.prompt, {
        profile,
        model: input.model ?? prepared.model,
        medium: prepared.medium,
        rating: prepared.rating,
        negativePrompt: prepared.negativePrompt,
        providerPrompts: prepared.providerPrompts,
        qualityBrief: prepared.qualityBrief,
        expectsPeople: prepared.expectsPeople,
        preferredProvider: 'pony',
        aspectRatio: prepared.aspectRatio,
        nsfwEnabled: input.nsfwEnabled,
        ...(poseReference ? { poseReference: poseReference.buffer } : {}),
        signal: toolCtx.signal,
        onProgress: async (percent, stage) => {
          await input.onImageProgress?.({ prompt: prepared.prompt, percent, stage });
        },
      });
      if (!image?.buffer) return failedOutput('Image generation returned no artifact.');
      await input.onImageProgress?.({
        prompt: prepared.prompt,
        percent: 100,
        stage: 'Immagine completata',
      });
      return {
        summary: `Generated the requested image: ${prepared.creativeBrief}`,
        data: {
          kind: 'image',
          buffer: image.buffer,
          spoiler: prepared.rating !== 'safe',
          generationAttempts: image.generationAttempts ?? 1,
          qaVisionCalls: poseLookup.visionCalls + (image.qaVisionCalls ?? 0),
          prompt: prepared.prompt,
          profile,
          aspectRatio: prepared.aspectRatio,
        } satisfies RuntimeData,
        artifacts: [{ kind: 'image', id: `generated:image:${toolCtx.action.id}` }],
        confidence: 1,
        verified: true,
      };
    },

    video_gen: async (toolCtx) => {
      const request = enrichedMediaRequest(toolCtx, input.request, ['video_prompt']);
      if (containsMinorMediaReference(request)) return mediaSafetyFailure(input.language);
      if (!(await reserveImage(deps, input))) return failedOutput('Video quota exhausted.');
      const dependency = dependencyData(toolCtx, 'video_prompt');
      const dependencyPrompt = dependency?.prepared;
      let prepared: PreparedVideoPrompt;
      try {
        prepared =
          (dependencyPrompt && sameMediaRequest(dependency.sourceRequest, request)
            ? dependencyPrompt
            : undefined) ??
          (await deps.videoPrompts.prepare(request, {
            context: mediaContext(input),
            ...(durationArg(toolCtx) ? { durationSeconds: durationArg(toolCtx) } : {}),
            ...(aspectRatioArg(toolCtx) ? { aspectRatio: aspectRatioArg(toolCtx) } : {}),
            ...(input.model ? { model: input.model } : {}),
            signal: toolCtx.signal,
          }));
        assertMediaGenerationSafe(prepared.prompt);
      } catch (error) {
        if (error instanceof MediaSafetyError) return mediaSafetyFailure(input.language);
        throw error;
      }
      try {
        const clip = await deps.video.generate(prepared.prompt, {
          signal: toolCtx.signal,
          durationSeconds: prepared.durationSeconds,
          aspectRatio: prepared.aspectRatio,
        });
        const ready = await prepareVideoForTelegram(
          clip.buffer,
          deps.config.linkMedia.ffmpegBin,
          60_000,
          toolCtx.signal,
        );
        const meta: VideoSendMeta = {
          ...(ready.width !== undefined ? { width: ready.width } : {}),
          ...(ready.height !== undefined ? { height: ready.height } : {}),
          duration: ready.duration ?? clip.seconds,
          ...(ready.thumbnail ? { thumbnail: ready.thumbnail } : {}),
        };
        return {
          summary: `Generated the requested video: ${prepared.coreIntent}`,
          data: {
            kind: 'video',
            buffer: ready.buffer,
            spoiler: prepared.profile === 'nsfw',
            meta,
          } satisfies RuntimeData,
          artifacts: [{ kind: 'video', id: `generated:video:${toolCtx.action.id}` }],
          confidence: 1,
          verified: true,
        };
      } catch (error) {
        if (error instanceof VideoRateLimitError) {
          return failedOutput(
            `Video generation is rate limited for ${Math.ceil(error.retryAfterMs / 1000)} seconds.`,
          );
        }
        throw error;
      }
    },
  } satisfies AgentToolRegistry;
}

function mediaContext(input: AgentRuntimeInput): MediaPromptContext {
  return {
    creatorHandle: input.person.userHandle,
    intent: input.request,
    relevantLore: [input.socialContext, input.groupContext]
      .filter((value): value is string => Boolean(value))
      .map((value) => value.slice(0, 1_000)),
    recentMessages: input.recentMessages.slice(-8),
  };
}

async function reserveImage(
  deps: Pick<AgentRuntimeDependencies, 'quota'>,
  input: AgentRuntimeInput,
): Promise<boolean> {
  if (input.quotaBypass) return true;
  return (await deps.quota.reserve(input.context.chatId, 'image')).allowed;
}

function dependencyData<K extends RuntimeData['kind']>(
  ctx: ToolExecutionContext,
  kind: K,
): Extract<RuntimeData, { kind: K }> | undefined {
  for (const output of dependencyOutputs(ctx)) {
    const data = asRuntimeData(output.data);
    if (data?.kind === kind) return data as Extract<RuntimeData, { kind: K }>;
  }
  return undefined;
}

function enrichedMediaRequest(
  ctx: ToolExecutionContext,
  fallback: string,
  ignoredKinds: RuntimeData['kind'][] = [],
): string {
  const base = toolQuery(ctx, fallback);
  const evidence = dependencyOutputs(ctx)
    .filter((output) => {
      const data = asRuntimeData(output.data);
      return !data || !ignoredKinds.includes(data.kind);
    })
    .map((output) => output.summary.trim())
    .filter(Boolean)
    .join('\n')
    .slice(0, 3_000);
  return evidence ? `${base}\n\nVerified/reference context:\n${evidence}` : base;
}

function sameMediaRequest(left: string, right: string): boolean {
  const normalize = (value: string): string =>
    value.normalize('NFKC').toLowerCase().replace(/\s+/g, ' ').trim();
  return normalize(left) === normalize(right);
}

function imageProfile(value: string | undefined): ImageProfile | undefined {
  return value === 'manga' || value === 'anime' || value === 'realistic' || value === 'nsfw'
    ? value
    : undefined;
}

function aspectRatioArg(ctx: ToolExecutionContext): '16:9' | '9:16' | '1:1' | undefined {
  const value =
    stringArg(ctx, 'aspectRatio') ?? stringArg(ctx, 'aspect_ratio') ?? stringArg(ctx, 'ratio');
  if (!value) return undefined;
  const normalized = value.replace(/\s+/g, '');
  if (normalized === '16:9' || normalized === '9:16' || normalized === '1:1') {
    return normalized;
  }
  return undefined;
}

function durationArg(ctx: ToolExecutionContext): number | undefined {
  const value =
    ctx.action.args['durationSeconds'] ??
    ctx.action.args['duration_seconds'] ??
    ctx.action.args['duration'];
  const parsed =
    typeof value === 'number'
      ? value
      : typeof value === 'string' && value.trim()
        ? Number.parseFloat(value)
        : Number.NaN;
  return Number.isFinite(parsed) ? Math.max(2, Math.min(20, Math.round(parsed))) : undefined;
}

function mediaSafetyFailure(language: string): ToolExecutionOutput {
  return failedOutput(
    language.toLowerCase().startsWith('it')
      ? 'Generazione media rifiutata: non genero né trasformo contenuti che coinvolgono o implicano minori.'
      : 'Media generation refused: I do not generate or transform content involving or implying minors.',
  );
}
