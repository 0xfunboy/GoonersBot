import { Priority, type CommandSpec, type HandlerInput } from '../types.js';
import type { CommandResponse } from '../../../domain/types.js';
import { childLogger } from '../../../utils/logger.js';
import { escapeHtml } from '../../../utils/text.js';

const log = childLogger('cmd-gif');

export const gifCommand: CommandSpec = {
  command: 'gif',
  priority: Priority.DEFAULT,
  permissions: ['allowed_user', 'not_banned'],
  needsTermsAccepted: false,
  quotaConversation: true,
  handle: async (input: HandlerInput): Promise<CommandResponse | null> => {
    const rawArgs = input.args.join(' ').trim();
    const gifService = input.services.gif;
    const ffmpegBin = input.services.config.linkMedia.ffmpegBin || 'ffmpeg';

    const videoBuffer = input.message.videoBuffer ?? input.message.repliedVideoBuffer;
    const imageBuffer = input.message.imageBuffer ?? input.message.repliedImageBuffer;
    const repliedText = input.context.repliedToText?.trim();

    // 1. Subcommands: rotante / spin / ruota
    const spinMatch = rawArgs.match(/^(?:rotante|spin|ruota)(?:\s+(.*))?$/i);
    if (spinMatch || (!rawArgs && imageBuffer)) {
      if (imageBuffer) {
        try {
          const animBuf = await gifService.createSpinningGif(imageBuffer, ffmpegBin);
          return {
            animationBuffer: animBuf,
            rawText: '🌪️ <b>GIF rotante generata con successo!</b>',
            textFormat: 'html',
          };
        } catch (err) {
          log.warn({ err }, 'failed to generate spinning gif from image');
          return {
            rawText: '⚠️ Impossibile generare la GIF rotante da questa immagine.',
            textFormat: 'html',
          };
        }
      }

      // No image attached/replied: search for a rotating/spinning GIF
      const extraQuery = spinMatch?.[1]?.trim();
      const searchQuery = extraQuery ? `${extraQuery} spinning rotante` : 'spinning gif rotante';
      return await searchAndReplyGif(input, searchQuery);
    }

    // 2. Subcommands on video: reverse, fast, slow
    const reverseMatch = rawArgs.match(/^(?:reverse|rev|alcontrario)(?:\s+(.*))?$/i);
    const fastMatch = rawArgs.match(/^(?:fast|velocizza|veloce|2x)(?:\s+(.*))?$/i);
    const slowMatch = rawArgs.match(/^(?:slow|rallenta|lento|0\.5x)(?:\s+(.*))?$/i);

    if (videoBuffer) {
      try {
        if (reverseMatch) {
          const animBuf = await gifService.convertVideoToGif(videoBuffer, ffmpegBin, {
            reverse: true,
          });
          return {
            animationBuffer: animBuf,
            rawText: '⏪ <b>GIF al contrario!</b>',
            textFormat: 'html',
          };
        }

        if (fastMatch) {
          const animBuf = await gifService.convertVideoToGif(videoBuffer, ffmpegBin, {
            speed: 2,
          });
          return {
            animationBuffer: animBuf,
            rawText: '⏩ <b>GIF velocizzata (2x)!</b>',
            textFormat: 'html',
          };
        }

        if (slowMatch) {
          const animBuf = await gifService.convertVideoToGif(videoBuffer, ffmpegBin, {
            speed: 0.5,
          });
          return {
            animationBuffer: animBuf,
            rawText: '🦥 <b>GIF rallentata (0.5x)!</b>',
            textFormat: 'html',
          };
        }

        // Standard video to GIF conversion
        const animBuf = await gifService.convertVideoToGif(videoBuffer, ffmpegBin);
        return {
          animationBuffer: animBuf,
          rawText: '🎬 <b>Video convertito in GIF!</b>',
          textFormat: 'html',
        };
      } catch (err) {
        log.warn({ err }, 'video to gif conversion failed');
        return {
          rawText: '⚠️ Errore durante la conversione del video in GIF.',
          textFormat: 'html',
        };
      }
    }

    // 3. Contextual reaction to replied message (no arguments given)
    if (!rawArgs && repliedText) {
      const inferredQuery = await gifService.inferReactionQuery(repliedText, input.services.llm);
      const results = await gifService.searchGifs(inferredQuery);
      if (results.length > 0) {
        const pick = results[Math.floor(Math.random() * Math.min(results.length, 4))]!;
        const buf = await gifService.fetchGifBuffer(pick.url);
        const snippet = repliedText.length > 50 ? `${repliedText.slice(0, 50)}...` : repliedText;
        const caption = `🎬 <i>Reazione a:</i> "<b>${escapeHtml(snippet)}</b>"`;

        if (buf) {
          return {
            animationBuffer: buf,
            rawText: caption,
            textFormat: 'html',
          };
        }
        return {
          animationUrl: pick.url,
          rawText: caption,
          textFormat: 'html',
        };
      }
    }

    // 4. Search query (or random trending reaction if empty)
    const query = rawArgs || (await gifService.inferReactionQuery('', input.services.llm));
    return await searchAndReplyGif(input, query);
  },
};

async function searchAndReplyGif(input: HandlerInput, query: string): Promise<CommandResponse> {
  const gifService = input.services.gif;
  const results = await gifService.searchGifs(query);

  if (results.length === 0) {
    return {
      rawText: `🤷‍♂️ Nessuna GIF trovata per "<b>${escapeHtml(query)}</b>". Prova con altri termini!`,
      textFormat: 'html',
    };
  }

  // Pick a random match among top 5 for variety on repeated queries
  const topSlice = results.slice(0, 5);
  const picked = topSlice[Math.floor(Math.random() * topSlice.length)]!;

  const caption = `🎬 <b>GIF:</b> <i>${escapeHtml(query)}</i>`;
  const buf = await gifService.fetchGifBuffer(picked.url);

  if (buf) {
    return {
      animationBuffer: buf,
      rawText: caption,
      textFormat: 'html',
    };
  }

  return {
    animationUrl: picked.url,
    rawText: caption,
    textFormat: 'html',
  };
}
