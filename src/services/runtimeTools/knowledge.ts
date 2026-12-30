import { parseAnimeIntent } from '../../anime/knowledgeService.js';
import { parseNaturalAnimeRequest, parseSemanticEpisodeNumber } from '../../anime/titles.js';
import type { AnimeArchivePreparationResult } from '../../anime/archive/service.js';
import type { AnimeArchiveSource } from '../../anime/archive/types.js';
import type { AgentToolRegistry } from '../../agent/index.js';
import type { RuntimeData, AgentRuntimeInput, AgentRuntimeDependencies } from './contracts.js';
import { textOutput, failedOutput, toolQuery, stringArg, firstUrl } from './shared.js';

export function knowledgeTools(
  deps: Pick<AgentRuntimeDependencies, 'anime' | 'animeArchive' | 'knowledge'>,
  input: AgentRuntimeInput,
) {
  return {
    group_rag: async () =>
      textOutput(
        [input.socialContext, input.groupContext].filter(Boolean).join('\n\n'),
        'Relevant social and group context was retrieved.',
      ),

    knowledge_rag: async (toolCtx) => {
      const query = toolQuery(toolCtx, input.request);
      const items = await deps.knowledge.retrieve(query);
      const text = items.map((item) => `${item.topic}: ${item.text}`).join('\n');
      return textOutput(text, text || 'No matching curated knowledge was found.');
    },

    anime_knowledge: async (toolCtx) => {
      // The planner picks the intent and the title; everything the answer asserts comes from
      // the deterministic catalog service, never from the model.
      const intent = parseAnimeIntent(toolCtx.action.args['intent']) ?? 'lookup';
      const title = stringArg(toolCtx, 'title') ?? toolCtx.action.query?.trim();
      const answer = await deps.anime.handle({
        intent,
        title,
        // The raw request decides which entry of a franchise the question is about.
        question: input.request,
        chatId: input.context.chatId,
        threadId: input.context.threadId,
        userHandle: input.person.userHandle,
        signal: toolCtx.signal,
      });
      if (!answer.resolved) return failedOutput(answer.summary);
      return {
        summary: answer.summary.slice(0, 6_000),
        data: { kind: 'text', text: answer.summary } satisfies RuntimeData,
        evidence: answer.sources.slice(0, 5).map((source) => ({ source })),
        verified: true,
      };
    },

    anime_archive: async (toolCtx) => {
      const intent = animeArchiveIntent(stringArg(toolCtx, 'intent'));
      const title = stringArg(toolCtx, 'title');
      const actionQuery = toolCtx.action.query?.trim();
      const preferredSource = animeArchiveSource(stringArg(toolCtx, 'source'));
      if (!intent) {
        return failedOutput('Anime archive action requires a structured intent.');
      }
      const shared = {
        chatId: input.context.chatId,
        threadId: input.context.threadId,
        ...(input.context.messageId !== undefined
          ? { replyToMessageId: input.context.messageId }
          : {}),
        ...(input.context.repliedToMessageId !== undefined
          ? { contextMessageId: input.context.repliedToMessageId }
          : {}),
        requesterTelegramId: input.person.telegramId,
        quotaBypass: input.quotaBypass ?? false,
        signal: toolCtx.signal,
      };
      const explicitUrl =
        stringArg(toolCtx, 'url') ??
        firstUrl(toolCtx.action.query) ??
        firstUrl(input.request) ??
        firstUrl(input.context.repliedToText);

      const directUrlMatch = explicitUrl
        ? (deps.animeArchive.classifyUrl(explicitUrl) ??
          deps.animeArchive.classifyText(explicitUrl)[0])
        : undefined;

      let result: AnimeArchivePreparationResult;
      if (directUrlMatch) {
        result = await deps.animeArchive.prepareUrl({
          ...shared,
          url: directUrlMatch.url,
          isAdmin: Boolean(input.animeArchiveAdmin),
        });
      } else if (intent === 'search') {
        if (!preferredSource) {
          return failedOutput('Anime archive search requires an explicit supported source.');
        }
        const query = actionQuery || input.request.trim();
        const searchQueries = archiveSearchQueries(stringArg(toolCtx, 'searchQueries'), query);
        result = await deps.animeArchive.searchNatural({
          ...shared,
          query,
          searchQueries,
          preferredSource,
        });
      } else {
        // Semantic resolution fallback only when Cortex did not provide a structured title
        const natural = parseNaturalAnimeRequest(input.request || actionQuery || '');
        let concreteTitle = title || natural.cleanQuery || actionQuery;
        if (!concreteTitle) {
          return failedOutput(
            'Anime archive episode/series action requires a concrete title selected by Cortex.',
          );
        }
        let episode = stringArg(toolCtx, 'episode');

        if (
          natural.season &&
          natural.season > 1 &&
          !/\b(?:2|3|4|5|6|ii|iii|iv|v|vi|season\s*\d|serie\s*\d)\b/i.test(concreteTitle)
        ) {
          concreteTitle = `${concreteTitle} ${natural.season}`;
        }
        if ((!episode || episode === 'latest') && natural.episode !== undefined) {
          episode = String(natural.episode);
        } else if (episode && episode !== 'latest') {
          const parsedEp = parseSemanticEpisodeNumber(episode);
          if (parsedEp !== null) {
            episode = String(parsedEp);
          }
        }

        const common = {
          ...shared,
          query: concreteTitle,
          ...(episode && episode !== 'latest' ? { expectedEpisodeNumber: episode } : {}),
          ...(preferredSource ? { preferredSource } : {}),
        };
        result =
          intent === 'availability'
            ? await deps.animeArchive.prepareNaturalEpisodeOffer(common)
            : intent === 'rehost'
              ? await deps.animeArchive.prepareNaturalEpisodeRequest(common)
              : await deps.animeArchive.prepareNaturalSeriesOffer({
                  ...common,
                  isAdmin: Boolean(input.animeArchiveAdmin),
                });
      }
      return {
        summary: animeArchiveSummary(result),
        data: { kind: 'anime_archive', result } satisfies RuntimeData,
        evidence: animeArchiveEvidence(result),
        confidence: 1,
        // A deterministic negative result is still verified: the transport layer must render the
        // exact rejection instead of letting the answer composer hallucinate availability.
        verified: true,
      };
    },
  } satisfies AgentToolRegistry;
}

type AnimeArchiveRuntimeIntent = 'search' | 'availability' | 'rehost' | 'series';

function animeArchiveIntent(value: string | undefined): AnimeArchiveRuntimeIntent | null {
  return value === 'search' || value === 'availability' || value === 'rehost' || value === 'series'
    ? value
    : null;
}

function archiveSearchQueries(raw: string | undefined, fallback: string): string[] {
  const parsed = (raw ?? '')
    .split(/[|,;\n]+/u)
    .map((value) => value.trim())
    .filter((value) => value.length >= 2)
    .slice(0, 6);
  return parsed.length > 0 ? [...new Set(parsed)] : [fallback.trim()].filter(Boolean);
}

function animeArchiveSource(value: string | undefined): AnimeArchiveSource | undefined {
  const normalized = value?.trim().toLowerCase();
  if (normalized === 'animeunity' || normalized === 'hentaisaturn') return normalized;
  if (
    normalized === 'streamingcommunity' ||
    normalized === 'streaming_community' ||
    normalized === 'sc'
  ) {
    return 'streamingcommunity';
  }
  return undefined;
}

function animeArchiveSummary(result: AnimeArchivePreparationResult): string {
  if (result.status === 'search_results') {
    return `Archive search resolved ${result.results.length} canonical ${result.session.source} candidate(s) and stored the shortlist for follow-up selection.`;
  }
  if (result.status === 'confirmation_required') {
    return result.episode
      ? `Verified ${result.series.title} episode ${result.episode.number} on ${result.series.source}; Telegram rehost confirmation is ready.`
      : `Verified ${result.series.title} on ${result.series.source}; whole-series confirmation is ready.`;
  }
  if (result.status === 'queued') {
    return `Anime archive job queued: ${result.job.series.title}, ${result.job.episodes.length} episode(s).`;
  }
  return `Anime archive request verified as unavailable/rejected: ${result.reason}.`;
}

function animeArchiveEvidence(
  result: AnimeArchivePreparationResult,
): Array<{ source: string; title?: string }> {
  if (result.status === 'search_results') {
    return result.results.map((item) => ({ source: item.canonicalUrl, title: item.title }));
  }
  if (result.status !== 'confirmation_required') return [];
  const source = result.episode?.canonicalUrl ?? result.series.canonicalUrl;
  return source ? [{ source, title: result.series.title }] : [];
}
