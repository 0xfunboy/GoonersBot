import { describe, expect, it, vi } from 'vitest';
import { isTelegramReplyTargetMissingError, sendResponse } from '../src/telegram/render.js';

function context() {
  return {
    message: { message_id: 7 },
    replyWithPhoto: vi.fn().mockResolvedValue({ message_id: 8 }),
  };
}

describe('Telegram render resilience', () => {
  it('recognizes a deleted Telegram reply target', () => {
    expect(
      isTelegramReplyTargetMissingError(
        new Error(
          "Call to 'sendMessage' failed! (400: Bad Request: message to be replied not found)",
        ),
      ),
    ).toBe(true);
    expect(isTelegramReplyTargetMissingError(new Error('network timeout'))).toBe(false);
  });

  it('retries text without reply_parameters when the triggering message disappeared', async () => {
    const reply = vi
      .fn()
      .mockRejectedValueOnce(new Error('400: Bad Request: message to be replied not found'))
      .mockResolvedValueOnce({ message_id: 9 });
    const ctx = { message: { message_id: 7 }, reply };
    const sent = await sendResponse(ctx as never, { text: 'ciao', textFormat: 'plain' });
    expect(sent?.message_id).toBe(9);
    expect(reply).toHaveBeenCalledTimes(2);
    expect(reply.mock.calls[0]?.[1]).toHaveProperty('reply_parameters');
    expect(reply.mock.calls[1]?.[1]).not.toHaveProperty('reply_parameters');
  });
});

describe('Telegram image spoilers', () => {
  it('marks only explicitly flagged images as spoilers', async () => {
    const ctx = context();
    await sendResponse(ctx as never, { imageBuffer: Buffer.from('nsfw'), imageSpoiler: true });
    expect(ctx.replyWithPhoto.mock.calls[0]?.[1]).toMatchObject({ has_spoiler: true });
  });

  it('leaves normal images without a spoiler flag', async () => {
    const ctx = context();
    await sendResponse(ctx as never, { imageBuffer: Buffer.from('safe') });
    expect(ctx.replyWithPhoto.mock.calls[0]?.[1]).not.toHaveProperty('has_spoiler');
  });
});

describe('Telegram message replacement and tracking', () => {
  it('collects photo and overflow text message IDs and deletes replaced IDs', async () => {
    const deleteMessage = vi.fn().mockResolvedValue(true);
    const onSentMessageIds = vi.fn();
    const ctx = {
      chat: { id: 123 },
      message: { message_id: 7 },
      api: { deleteMessage },
      replyWithPhoto: vi.fn().mockResolvedValue({ message_id: 50 }),
      reply: vi.fn().mockResolvedValue({ message_id: 51 }),
    };

    const longText = 'A'.repeat(1_200);
    const sent = await sendResponse(ctx as never, {
      imageBuffer: Buffer.from('grid'),
      text: longText,
      textFormat: 'html',
      replaceMessageIds: [10, 11, 10, 50, -1],
      onSentMessageIds,
    });

    expect(sent?.message_id).toBe(50);
    expect(deleteMessage).toHaveBeenCalledTimes(2);
    expect(deleteMessage).toHaveBeenCalledWith(123, 10);
    expect(deleteMessage).toHaveBeenCalledWith(123, 11);
    expect(onSentMessageIds).toHaveBeenCalledWith([50, 51]);
  });

  it('does not delete replaced messages or record IDs when sending fails', async () => {
    const deleteMessage = vi.fn().mockResolvedValue(true);
    const onSentMessageIds = vi.fn();
    const ctx = {
      chat: { id: 123 },
      message: { message_id: 7 },
      api: { deleteMessage },
      replyWithPhoto: vi.fn().mockRejectedValue(new Error('network down')),
    };

    const sent = await sendResponse(ctx as never, {
      imageBuffer: Buffer.from('grid'),
      replaceMessageIds: [10, 11],
      onSentMessageIds,
    });

    expect(sent).toBeUndefined();
    expect(deleteMessage).not.toHaveBeenCalled();
    expect(onSentMessageIds).not.toHaveBeenCalled();
  });

  it('swallows deleteMessage errors cleanly without failing sendResponse', async () => {
    const deleteMessage = vi.fn().mockRejectedValue(new Error('message to delete not found'));
    const onSentMessageIds = vi.fn();
    const ctx = {
      chat: { id: 123 },
      message: { message_id: 7 },
      api: { deleteMessage },
      reply: vi.fn().mockResolvedValue({ message_id: 99 }),
    };

    const sent = await sendResponse(ctx as never, {
      text: 'ok',
      textFormat: 'plain',
      replaceMessageIds: [42],
      onSentMessageIds,
    });

    expect(sent?.message_id).toBe(99);
    expect(deleteMessage).toHaveBeenCalledWith(123, 42);
    expect(onSentMessageIds).toHaveBeenCalledWith([99]);
  });
});

it('retains the previous board when the receipt write fails', async () => {
  const deleteMessage = vi.fn();
  const reply = vi.fn().mockResolvedValue({ message_id: 8 });
  const ctx = { chat: { id: 123 }, message: { message_id: 7 }, api: { deleteMessage }, reply };
  await sendResponse(ctx as never, {
    text: 'board',
    replaceMessageIds: [1],
    onSentMessageIds: vi.fn().mockRejectedValue(new Error('conflict')),
  });
  expect(reply).toHaveBeenCalledOnce();
  expect(deleteMessage).not.toHaveBeenCalled();
});
