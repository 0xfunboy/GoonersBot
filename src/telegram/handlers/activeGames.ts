import type { Context as GrammyContext } from 'grammy';
import type { ChatContext, IncomingMessage, Person } from '../../domain/types.js';
import type { Services } from '../../services/index.js';
import { classifyParoliereIntent } from '../../games/paroliere/cortex.js';
import { classifyCruciverbaIntent } from '../../games/cruciverba/intent.js';

import { sendResponse } from '../render.js';

export interface ActiveGameTurn {
  ctx: GrammyContext;
  services: Pick<Services, 'paroliere' | 'cruciverba'>;
  context: ChatContext;
  person: Person;
  message: Pick<IncomingMessage, 'messageText'>;
  addressed: boolean;
  botUsername: string;
}

/** Only an actual game move consumes the turn. Paroliere has first refusal. */
export async function handleActiveGames(turn: ActiveGameTurn): Promise<boolean> {
  if (await handleParoliere(turn)) return true;
  return handleCruciverba(turn);
}

async function handleParoliere({
  ctx,
  services,
  context,
  person,
  message,
  addressed,
  botUsername,
}: ActiveGameTurn): Promise<boolean> {
  if (services.paroliere && message.messageText) {
    const paroliere =
      services.paroliere.forTopic?.(
        context.threadId ?? null,
        context.messageId,
        person.telegramId,
      ) ?? services.paroliere;
    const activeParoliere = await paroliere.getActiveGame(context.chatId);
    if (
      activeParoliere &&
      (!activeParoliere.teamIds || activeParoliere.teamIds.includes(person.telegramId))
    ) {
      const intent = classifyParoliereIntent(message.messageText, {
        isReplyToBot: context.isReplyToBot,
        addressed,
        botUsername,
      });

      if (intent.type !== 'assistant_message') {
        const player = {
          telegramId: person.telegramId,
          userHandle: person.userHandle,
          name: person.userHandle,
        };
        const prevAllIds = [
          ...(activeParoliere.lastBoardMessageIds ?? []),
          ...(activeParoliere.transientMessageIds ?? []),
        ];
        const prevTransientIds = [...(activeParoliere.transientMessageIds ?? [])];

        const paroliereGuessTracking = (status: string, roundNumber?: number) =>
          status === 'game_won' || status === 'word_hit' || status === 'game_over'
            ? prevAllIds.length > 0
              ? { replaceMessageIds: prevAllIds }
              : {}
            : status === 'invalid'
              ? {
                  ...(prevTransientIds.length > 0 ? { replaceMessageIds: prevTransientIds } : {}),
                  onSentMessageIds: (ids: number[]) =>
                    paroliere.setTransientMessageIds(
                      context.chatId,
                      activeParoliere.roundNumber,
                      ids,
                    ),
                }
              : roundNumber !== undefined
                ? {
                    ...(prevAllIds.length > 0 ? { replaceMessageIds: prevAllIds } : {}),
                    onSentMessageIds: (ids: number[]) =>
                      paroliere.setBoardMessageIds(context.chatId, roundNumber, ids),
                  }
                : {};

        if (intent.type === 'letter_guess') {
          const result = await paroliere.guess(context.chatId, player, intent.letter);
          await sendResponse(ctx, {
            text: result.message,
            textFormat: 'html',
            ...paroliereGuessTracking(result.status, result.game?.roundNumber),
          });
          return true;
        }

        if (intent.type === 'word_guess') {
          const result = await paroliere.guess(context.chatId, player, intent.word);
          await sendResponse(ctx, {
            text: result.message,
            textFormat: 'html',
            ...paroliereGuessTracking(result.status, result.game?.roundNumber),
          });
          return true;
        }

        if (intent.type === 'request_hint') {
          const willUnlockBoard = activeParoliere.cluesRevealed < activeParoliere.clues.length;
          const hintMsg = await paroliere.unlockHint(context.chatId);
          await sendResponse(ctx, {
            text: hintMsg,
            textFormat: 'html',
            ...(willUnlockBoard
              ? {
                  ...(prevAllIds.length > 0 ? { replaceMessageIds: prevAllIds } : {}),
                  onSentMessageIds: (ids: number[]) =>
                    paroliere.setBoardMessageIds(context.chatId, activeParoliere.roundNumber, ids),
                }
              : {
                  ...(prevTransientIds.length > 0 ? { replaceMessageIds: prevTransientIds } : {}),
                  onSentMessageIds: (ids: number[]) =>
                    paroliere.setTransientMessageIds(
                      context.chatId,
                      activeParoliere.roundNumber,
                      ids,
                    ),
                }),
          });
          return true;
        }

        if (intent.type === 'request_leaderboard') {
          const lbMsg = await paroliere.getLeaderboardText(context.chatId);
          await sendResponse(ctx, { text: lbMsg, textFormat: 'html' });
          return true;
        }

        if (intent.type === 'request_stop') {
          const stopMsg = await paroliere.stopRound(context.chatId, player);
          await sendResponse(ctx, {
            text: stopMsg,
            textFormat: 'html',
            ...(prevAllIds.length > 0 ? { replaceMessageIds: prevAllIds } : {}),
          });
          return true;
        }
      }
    }
  }
  return false;
}

async function handleCruciverba({
  ctx,
  services,
  context,
  person,
  message,
  addressed,
  botUsername,
}: ActiveGameTurn): Promise<boolean> {
  if (services.cruciverba && message.messageText) {
    const cruciverba =
      services.cruciverba.forTopic?.(
        context.threadId ?? null,
        context.messageId,
        person.telegramId,
      ) ?? services.cruciverba;
    const activeCruciverba = await cruciverba.getActiveGame(context.chatId);
    if (
      activeCruciverba &&
      (!activeCruciverba.teamIds || activeCruciverba.teamIds.includes(person.telegramId))
    ) {
      const intent = classifyCruciverbaIntent(message.messageText, {
        isReplyToBot: context.isReplyToBot,
        addressed,
        botUsername,
      });

      if (intent.type !== 'assistant_message') {
        const player = {
          telegramId: person.telegramId,
          userHandle: person.userHandle,
          name: person.userHandle,
        };
        const prevAllIds = [
          ...(activeCruciverba.lastBoardMessageIds ?? []),
          ...(activeCruciverba.transientMessageIds ?? []),
        ];
        const prevTransientIds = [...(activeCruciverba.transientMessageIds ?? [])];

        const cruciverbaGuessTracking = (
          hasImage: boolean,
          status: string,
          roundNumber?: number,
        ) =>
          hasImage
            ? status === 'game_won'
              ? prevAllIds.length > 0
                ? { replaceMessageIds: prevAllIds }
                : {}
              : roundNumber !== undefined
                ? {
                    ...(prevAllIds.length > 0 ? { replaceMessageIds: prevAllIds } : {}),
                    onSentMessageIds: (ids: number[]) =>
                      cruciverba.setBoardMessageIds(context.chatId, roundNumber, ids),
                  }
                : {}
            : {
                ...(prevTransientIds.length > 0 ? { replaceMessageIds: prevTransientIds } : {}),
                onSentMessageIds: (ids: number[]) =>
                  cruciverba.setTransientMessageIds(
                    context.chatId,
                    activeCruciverba.roundNumber,
                    ids,
                  ),
              };

        if (intent.type === 'slot_guess') {
          const result = await cruciverba.guess(
            context.chatId,
            player,
            `${intent.number}${intent.direction ?? ''} ${intent.word}`,
          );
          await sendResponse(ctx, {
            text: result.message,
            textFormat: 'html',
            ...(result.imageBuffer ? { imageBuffer: result.imageBuffer } : {}),
            ...cruciverbaGuessTracking(
              Boolean(result.imageBuffer),
              result.status,
              result.game?.roundNumber,
            ),
          });
          return true;
        }

        if (intent.type === 'batch_guess') {
          const result = await cruciverba.guessBatch(context.chatId, player, intent.guesses);
          await sendResponse(ctx, {
            text: result.message,
            textFormat: 'html',
            ...(result.imageBuffer ? { imageBuffer: result.imageBuffer } : {}),
            ...cruciverbaGuessTracking(
              Boolean(result.imageBuffer),
              result.status,
              result.game?.roundNumber,
            ),
          });
          return true;
        }

        if (intent.type === 'word_guess') {
          const result = await cruciverba.guess(context.chatId, player, intent.word);
          await sendResponse(ctx, {
            text: result.message,
            textFormat: 'html',
            ...(result.imageBuffer ? { imageBuffer: result.imageBuffer } : {}),
            ...cruciverbaGuessTracking(
              Boolean(result.imageBuffer),
              result.status,
              result.game?.roundNumber,
            ),
          });
          return true;
        }

        if (intent.type === 'request_hint') {
          const slotArg =
            intent.number !== undefined && intent.direction
              ? `${intent.number}${intent.direction}`
              : undefined;
          const hint = await cruciverba.revealHint(context.chatId, slotArg);
          await sendResponse(ctx, {
            text: hint.text,
            textFormat: 'html',
            ...(hint.imageBuffer ? { imageBuffer: hint.imageBuffer } : {}),
            ...(hint.imageBuffer && hint.roundNumber !== undefined
              ? {
                  ...(prevAllIds.length > 0 ? { replaceMessageIds: prevAllIds } : {}),
                  onSentMessageIds: (ids: number[]) =>
                    cruciverba.setBoardMessageIds(context.chatId, hint.roundNumber!, ids),
                }
              : {}),
          });
          return true;
        }

        if (intent.type === 'request_grid') {
          const status = await cruciverba.renderStatus(context.chatId);
          await sendResponse(ctx, {
            text: status.text,
            textFormat: 'html',
            ...(status.imageBuffer ? { imageBuffer: status.imageBuffer } : {}),
            ...(status.imageBuffer && status.roundNumber !== undefined
              ? {
                  ...(prevAllIds.length > 0 ? { replaceMessageIds: prevAllIds } : {}),
                  onSentMessageIds: (ids: number[]) =>
                    cruciverba.setBoardMessageIds(context.chatId, status.roundNumber!, ids),
                }
              : {}),
          });
          return true;
        }

        if (intent.type === 'request_leaderboard') {
          const lb = await cruciverba.getLeaderboardText(context.chatId);
          await sendResponse(ctx, { text: lb, textFormat: 'html' });
          return true;
        }

        if (intent.type === 'request_stop') {
          const stopped = await cruciverba.stopRound(context.chatId, player);
          await sendResponse(ctx, {
            text: stopped.text,
            textFormat: 'html',
            ...(stopped.imageBuffer ? { imageBuffer: stopped.imageBuffer } : {}),
            ...(stopped.imageBuffer && prevAllIds.length > 0
              ? { replaceMessageIds: prevAllIds }
              : {}),
          });
          return true;
        }
      }
    }
  }
  return false;
}
