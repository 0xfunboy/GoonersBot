import { describe, expect, it, vi } from 'vitest';
import { GifService } from '../src/services/gif/service.js';
import { gifCommand } from '../src/telegram/handlers/commands/gif.js';
import type { HandlerInput } from '../src/telegram/handlers/types.js';
import type { Services } from '../src/services/index.js';
import type { ChatContext, IncomingMessage, Person } from '../src/domain/types.js';
import type { LLMProvider } from '../src/providers/llm/types.js';
import { runProcess } from '../src/utils/process.js';

describe('GIF Service & Command Suite', () => {
  const gifService = new GifService();

  it('searches GIFs and falls back reliably', async () => {
    const results = await gifService.searchGifs('theoden');
    expect(results).toBeInstanceOf(Array);
    expect(results.length).toBeGreaterThan(0);
    expect(results[0]?.url).toBeDefined();

    // Fallback on empty or weird queries
    const fallbackResults = await gifService.searchGifs('');
    expect(fallbackResults.length).toBeGreaterThan(0);
  });

  it('infers contextual reaction queries with LLM and falls back cleanly', async () => {
    const fakeLlm = {
      capabilities: { chat: true },
      chatCompletion: async () => ({
        text: 'facepalm',
        usage: { estimated: false },
        model: 'cortex-mock',
      }),
    } as unknown as LLMProvider;

    const query = await gifService.inferReactionQuery('ho cancellato per sbaglio tutto', fakeLlm);
    expect(query).toBe('facepalm');

    const fallbackQuery = await gifService.inferReactionQuery('');
    expect(typeof fallbackQuery).toBe('string');
    expect(fallbackQuery.length).toBeGreaterThan(2);
  });

  it('creates spinning animated GIFs from input image buffer using ffmpeg', async () => {
    // Generate 100x100 blue test image via ffmpeg
    const gen = await runProcess(
      'ffmpeg',
      ['-f', 'lavfi', '-i', 'color=c=blue:s=100x100', '-vframes', '1', '-f', 'image2', '-'],
      { timeoutMs: 5000, collectStdout: true },
    );

    expect(gen.code).toBe(0);
    expect(gen.stdout.length).toBeGreaterThan(0);

    const spinBuffer = await gifService.createSpinningGif(gen.stdout);
    expect(spinBuffer).toBeInstanceOf(Buffer);
    expect(spinBuffer.length).toBeGreaterThan(100);
  });

  it('converts video to looping animated GIF with reverse and speed options', async () => {
    // Generate 1-second test video
    const genVid = await runProcess(
      'ffmpeg',
      [
        '-f',
        'lavfi',
        '-i',
        'testsrc=duration=1:size=160x120:rate=15',
        '-c:v',
        'libx264',
        '-pix_fmt',
        'yuv420p',
        '-f',
        'mp4',
        '-movflags',
        '+frag_keyframe+empty_moov',
        '-',
      ],
      { timeoutMs: 5000, collectStdout: true },
    );

    expect(genVid.code).toBe(0);
    expect(genVid.stdout.length).toBeGreaterThan(0);

    // Standard conversion
    const animBuf = await gifService.convertVideoToGif(genVid.stdout);
    expect(animBuf).toBeInstanceOf(Buffer);
    expect(animBuf.length).toBeGreaterThan(100);

    // Reverse conversion
    const revBuf = await gifService.convertVideoToGif(genVid.stdout, 'ffmpeg', { reverse: true });
    expect(revBuf).toBeInstanceOf(Buffer);
    expect(revBuf.length).toBeGreaterThan(100);

    // 2x speed conversion
    const fastBuf = await gifService.convertVideoToGif(genVid.stdout, 'ffmpeg', { speed: 2 });
    expect(fastBuf).toBeInstanceOf(Buffer);
    expect(fastBuf.length).toBeGreaterThan(100);
  });

  it('handles /gif command routing: query search, spin, reply to video, reply to text', async () => {
    const mockGifService = {
      searchGifs: vi
        .fn()
        .mockResolvedValue([{ url: 'https://media.tenor.com/test.gif', title: 'Test Gif' }]),
      fetchGifBuffer: vi.fn().mockResolvedValue(Buffer.from('fake-gif-bytes')),
      createSpinningGif: (buf: Buffer) => gifService.createSpinningGif(buf),
      convertVideoToGif: (buf: Buffer, bin?: string, opts?: any) =>
        gifService.convertVideoToGif(buf, bin, opts),
      inferReactionQuery: vi.fn().mockResolvedValue('popcorn'),
    } as unknown as GifService;

    const fakeServices = {
      gif: mockGifService,
      config: { linkMedia: { ffmpegBin: 'ffmpeg' } },
      llm: {
        capabilities: { chat: true },
        chatCompletion: async () => ({
          text: 'popcorn',
          usage: { estimated: false },
          model: 'mock',
        }),
      },
    } as unknown as Services;

    const fakePerson: Person = { telegramId: 101, userHandle: '@tester' };
    const fakeContext: ChatContext = {
      chatId: 999,
      isGroup: true,
      isBotMentioned: false,
      isGroupAdmin: false,
      isReplyToBot: false,
    };

    const makeInput = (
      args: string[],
      msgPartial: Partial<IncomingMessage> = {},
      ctxPartial: Partial<ChatContext> = {},
    ): HandlerInput => ({
      services: fakeServices,
      person: fakePerson,
      context: { ...fakeContext, ...ctxPartial },
      message: { messageText: '', timestamp: new Date(), ...msgPartial },
      args,
      botUsername: 'GooNeuroBot',
      addressed: true,
    });

    // 1. /gif <search>
    const searchRes = await gifCommand.handle(makeInput(['popcorn']));
    expect(searchRes).not.toBeNull();
    expect(searchRes?.rawText).toContain('popcorn');
    expect(searchRes?.animationBuffer || searchRes?.animationUrl).toBeDefined();

    // 2. /gif in reply to text
    const replyTextRes = await gifCommand.handle(
      makeInput([], {}, { repliedToText: 'Guarda che casino!' }),
    );
    expect(replyTextRes).not.toBeNull();
    expect(replyTextRes?.rawText).toContain('Reazione a:');

    // 3. /gif rotante with replied image
    const genImg = await runProcess(
      'ffmpeg',
      ['-f', 'lavfi', '-i', 'color=c=red:s=80x80', '-vframes', '1', '-f', 'image2', '-'],
      { timeoutMs: 5000, collectStdout: true },
    );

    const spinRes = await gifCommand.handle(
      makeInput(['rotante'], { repliedImageBuffer: genImg.stdout }),
    );
    expect(spinRes?.animationBuffer).toBeDefined();
    expect(spinRes?.rawText).toContain('GIF rotante');

    // 4. /gif in reply to video
    const genVid = await runProcess(
      'ffmpeg',
      [
        '-f',
        'lavfi',
        '-i',
        'testsrc=duration=1:size=160x120:rate=15',
        '-c:v',
        'libx264',
        '-pix_fmt',
        'yuv420p',
        '-f',
        'mp4',
        '-movflags',
        '+frag_keyframe+empty_moov',
        '-',
      ],
      { timeoutMs: 5000, collectStdout: true },
    );

    const vidRes = await gifCommand.handle(makeInput([], { repliedVideoBuffer: genVid.stdout }));
    expect(vidRes?.animationBuffer).toBeDefined();
    expect(vidRes?.rawText).toContain('Video convertito in GIF');
  });
});
