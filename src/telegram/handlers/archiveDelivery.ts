import type { Context as GrammyContext } from 'grammy';
import type { ChatContext, CommandResponse, Person } from '../../domain/types.js';
import type { Services } from '../../services/index.js';
import { localizeResponse, sendResponse } from '../render.js';
import { childLogger } from '../../utils/logger.js';
import {
  parseAnimeArchiveConfirmationDecision,
  type AnimeArchiveAvailabilityCandidate,
  type AnimeArchiveConfirmationResult,
  type AnimeArchivePreparationResult,
  type AnimeArchiveServiceRejectReason,
} from '../../anime/archive/service.js';
import { animeArchiveSourceLabel } from '../../anime/archive/types.js';

const log = childLogger('archive-delivery');

export async function handleAnimeArchiveInteraction(
  ctx: GrammyContext,
  person: Person,
  context: ChatContext,
  text: string,
  input: {
    services: Services;
    archiveMatches: ReturnType<Services['animeArchive']['classifyText']>;
    quotaBypass: boolean;
  },
): Promise<boolean> {
  const { services } = input;
  const decision = parseAnimeArchiveConfirmationDecision(text);
  if (decision) {
    const result = await services.animeArchive.confirmText({
      text,
      actorTelegramId: person.telegramId,
      chatId: context.chatId,
      threadId: context.threadId,
      replyToMessageId: context.repliedToMessageId,
      isAdmin: services.isAnimeArchiveAdmin(person, context),
      quotaBypass: input.quotaBypass,
      deferKick: true,
      signal: AbortSignal.timeout(20_000),
    });
    // A casual "sì" with no pending prompt remains ordinary conversation.
    if (result.status === 'rejected' && result.reason === 'not_found') return false;
    try {
      const consumedOffer =
        result.status === 'cancelled'
          ? result.offer
          : result.status === 'queued'
            ? result.offer
            : undefined;
      const confirmationMessageId = consumedOffer?.confirmationMessageId;
      if (confirmationMessageId) {
        // Keep the consumed prompt as a visible audit trail, exactly like a button confirmation.
        // Only retire its keyboard so the same action cannot be clicked again.
        await ctx.api
          .editMessageReplyMarkup(context.chatId, confirmationMessageId, {
            reply_markup: { inline_keyboard: [] },
          })
          .catch(() => undefined);
      }
      await sendArchiveResult(ctx, services, result);
    } finally {
      if (result.status === 'queued') {
        services.animeArchive.kickWorker();
      }
    }
    return true;
  }

  if (input.archiveMatches.length > 0) {
    for (const match of input.archiveMatches) {
      const result = await services.animeArchive.prepareUrl({
        url: match.url,
        chatId: context.chatId,
        threadId: context.threadId,
        replyToMessageId: context.messageId,
        requesterTelegramId: person.telegramId,
        isAdmin: services.isAnimeArchiveAdmin(person, context),
        quotaBypass: input.quotaBypass,
        signal: AbortSignal.timeout(20_000),
      });
      await sendArchiveResult(ctx, services, result);
    }
    return true;
  }

  return false;
}

export async function sendArchiveResult(
  ctx: GrammyContext,
  services: Services,
  result: AnimeArchivePreparationResult | AnimeArchiveConfirmationResult,
): Promise<number[]> {
  const response = archiveResultResponse(result);
  if (result.status !== 'confirmation_required') {
    const sent = await sendResponse(
      ctx,
      await localizeResponse(services, ctx.chat?.id ?? 0, response),
    );
    if (sent && result.status === 'search_results') {
      await services.animeArchive
        .attachSearchResultMessage(result.session.id, sent.message_id)
        .catch((err) => log.warn({ err }, 'anime archive search result attach failed'));
    }
    const pendingCount =
      result.status === 'queued'
        ? result.job.episodes.filter((ep) => ep.status !== 'done').length
        : 0;
    const allCached =
      result.status === 'queued' && (result.reusableCount ?? 0) >= pendingCount && pendingCount > 0;
    if (ctx.chat?.id && result.status === 'queued' && !allCached) {
      void services.quota
        ?.getMediaQuotaStatus?.(ctx.chat.id)
        ?.then((mediaQuota) => {
          if (mediaQuota?.nearLimit) {
            const quotaAlert = `⚠️ *Attenzione quota rehost:* Posso rehostare al massimo altri ${mediaQuota.remainingCount} video o ${mediaQuota.remainingMb}MB oggi, poi dovrai attendere domani per il reset della quota Telegram API.`;
            void ctx.reply(quotaAlert, { parse_mode: 'Markdown' }).catch(() => undefined);
          }
        })
        ?.catch(() => undefined);
    }
    return sent ? [sent.message_id] : [];
  }

  const previousMessageId = result.offer.confirmationMessageId;
  let sent: Awaited<ReturnType<typeof sendResponse>>;
  try {
    sent = await sendResponse(ctx, await localizeResponse(services, ctx.chat?.id ?? 0, response));
  } catch (error) {
    if (previousMessageId === null) {
      await services.animeArchive.invalidateOffer(result.offer.id).catch(() => undefined);
    }
    throw error;
  }
  if (!sent) {
    if (previousMessageId === null) {
      await services.animeArchive.invalidateOffer(result.offer.id).catch(() => undefined);
    }
    throw new Error('Anime archive confirmation prompt was not delivered');
  }
  const attachment = await services.animeArchive
    .replaceConfirmationMessage(result.offer.id, sent.message_id)
    .catch((err) => {
      log.warn({ err }, 'anime archive confirmation message attach failed');
      return null;
    });
  if (!attachment) {
    await ctx.api.deleteMessage(ctx.chat?.id ?? 0, sent.message_id).catch(() => undefined);
    if (previousMessageId === null) {
      await services.animeArchive.invalidateOffer(result.offer.id).catch(() => undefined);
    }
    throw new Error('Anime archive confirmation prompt could not be attached');
  }
  if (attachment.replacedMessageId !== null && attachment.replacedMessageId !== sent.message_id) {
    await ctx.api
      .deleteMessage(ctx.chat?.id ?? 0, attachment.replacedMessageId)
      .catch(() => undefined);
  }
  return [sent.message_id];
}

export function archiveResultResponse(
  result: AnimeArchivePreparationResult | AnimeArchiveConfirmationResult,
): CommandResponse {
  if (result.status === 'search_results') {
    const source = animeArchiveSourceLabel(result.session.source);
    const exactEnough = result.results.some((item) => item.matchScore >= 0.88);
    const intro = exactEnough
      ? `Ho trovato questi titoli su ${source}:`
      : `Non vedo un titolo che copra tutti i criteri alla lettera su ${source}; questi sono i più vicini trovati:`;
    const rows = result.results.map((item, index) => {
      const episodeCount = item.episodeCount ? ` · ${item.episodeCount} ep.` : '';
      const status = item.status === 'unknown' ? '' : ` · ${item.status}`;
      const genres = item.genres.length ? ` · ${item.genres.slice(0, 4).join(', ')}` : '';
      return `${index + 1}. ${item.title}${episodeCount}${status}${genres}`;
    });
    return {
      rawText: [
        intro,
        ...rows,
        '',
        'Ho tenuto i riferimenti canonici di questa ricerca: puoi dirmi direttamente “passami <titolo> ep 2” e userò questa shortlist invece di rifare una ricerca ambigua.',
      ].join('\n'),
      textFormat: 'plain',
    };
  }
  if (result.status === 'queued') {
    const source = animeArchiveSourceLabel(result.job.source);
    const episode = result.job.episodes[0]?.number;
    const target =
      result.job.episodes.length === 1 && episode !== undefined
        ? `${result.job.series.title} — episodio ${episode}`
        : `${result.job.series.title} — ${result.job.episodes.length} episodi`;
    const reusable = result.reusableCount ?? 0;
    const pendingCount = result.job.episodes.filter((ep) => ep.status !== 'done').length;
    const reuseNote =
      reusable > 0 && pendingCount > 0
        ? reusable >= pendingCount
          ? '\n♻️ Già pronto su Telegram: lo invio subito senza riscaricare né consumare quota.'
          : `\n♻️ ${reusable}/${pendingCount} episodi già pronti su Telegram senza riscaricare né consumare quota.`
        : '';
    return {
      rawText:
        result.created || result.changed
          ? `Trovato su ${source}: ${target}.\n${
              result.job.episodes.length === 1
                ? 'Episodio in coda. Te lo mando qui appena è pronto.'
                : 'Serie in coda, rigorosamente un episodio alla volta.'
            }${reuseNote}`
          : `Trovato su ${source}: ${target}.\nQuesta richiesta è già stata presa in carico.`,
      textFormat: 'plain',
    };
  }
  if (result.status === 'confirmation_required') {
    const source = animeArchiveSourceLabel(result.series.source);
    const availableCount = result.series.episodes.length;
    const found = result.episode
      ? `${result.series.title} — episodio ${result.episode.number}`
      : `${result.series.title} — ${availableCount} ${availableCount === 1 ? 'episodio attualmente disponibile' : 'episodi attualmente disponibili'}`;
    const reusable = result.reusableCount ?? 0;
    const totalTarget = result.episode ? 1 : availableCount;
    const reuseNote =
      reusable > 0 && totalTarget > 0
        ? totalTarget === 1
          ? '\n♻️ Già presente su Telegram: se confermi lo condivido subito senza riscaricare né consumare quota.'
          : reusable >= totalTarget
            ? `\n♻️ Tutti i ${totalTarget} episodi sono già pronti su Telegram: verranno condivisi senza riscaricare né consumare quota.`
            : `\n♻️ ${reusable}/${totalTarget} episodi sono già pronti su Telegram (senza riscaricare né consumare quota).`
        : '';
    return {
      rawText: `Trovato su ${source}: ${found}.\n${
        result.episode
          ? 'Vuoi che te lo scarichi e rehosti qui?'
          : `Vuoi accodare ${availableCount === 1 ? 'questo episodio' : `questi ${availableCount} episodi`} su Telegram?`
      }${reuseNote}`,
      textFormat: 'plain',
      keyboard: result.keyboard,
    };
  }
  if (result.status === 'cancelled') {
    return { rawText: 'Va bene, richiesta annullata.', textFormat: 'plain' };
  }
  return {
    rawText: archiveRejectText(
      result.reason,
      'candidates' in result ? result.candidates : undefined,
    ),
    textFormat: 'plain',
  };
}

function archiveRejectText(
  reason: AnimeArchiveServiceRejectReason,
  candidates?: readonly AnimeArchiveAvailabilityCandidate[],
): string {
  switch (reason) {
    case 'admin_required':
      return 'L’archivio multiplo degli episodi disponibili può essere avviato solo da un vero amministratore.';
    case 'bulk_disabled':
      return 'L’archivio delle serie complete è disabilitato.';
    case 'nsfw_disabled':
      return 'Questa sorgente è bloccata dalla policy NSFW del media layer.';
    case 'quota_denied':
      return 'La quota media della chat è esaurita; riprova più tardi.';
    case 'source_unavailable':
    case 'no_episodes':
      return 'La sorgente non espone episodi utilizzabili in questo momento.';
    case 'not_found':
      return 'Quell’episodio non è ancora disponibile su AnimeUnity o HentaiSaturn.';
    case 'ambiguous': {
      if (candidates && candidates.length > 0) {
        const uniqueTitles = [...new Set(candidates.map((c) => c.result.title))].slice(0, 6);
        return [
          'Ho trovato più edizioni compatibili:',
          ...uniqueTitles.map((title) => `• ${title}`),
          '',
          'Indica quale preferisci (es. "doppiata" o "sub") oppure specifica il titolo con più precisione.',
        ].join('\n');
      }
      return 'Ho trovato più edizioni compatibili: indica il titolo o l’episodio con più precisione.';
    }
    case 'ambiguous_confirmation':
      return 'Ci sono più conferme aperte: rispondi direttamente al messaggio giusto.';
    case 'expired':
      return 'Questa conferma è scaduta.';
    case 'already_consumed':
      return 'Questa conferma è già stata usata.';
    case 'disabled':
      return 'L’archivio anime non è disponibile in questo momento.';
    default:
      return 'Richiesta di archivio non valida per questo utente, chat o argomento.';
  }
}
