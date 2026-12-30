import { expect, it, vi } from 'vitest';
import { mayPersistTaskResult } from '../src/services/backgroundWork.js';

it('rechecks consent and private-session scope after background work before writing any conversation or task memories', async () => {
  const hasAccepted = vi.fn().mockResolvedValue(true);
  const withoutHistory = vi.fn().mockResolvedValue(false);
  const terms = { hasAccepted, withoutHistory };
  const context = { chatId: -230, threadId: 99 };
  expect(await mayPersistTaskResult(terms, 12, context)).toBe(true);
  withoutHistory.mockResolvedValue(true);
  expect(await mayPersistTaskResult(terms, 12, context)).toBe(false);
  expect(withoutHistory).toHaveBeenLastCalledWith(12, -230, 99);
  hasAccepted.mockResolvedValue(false);
  withoutHistory.mockResolvedValue(false);
  expect(await mayPersistTaskResult(terms, 12, context)).toBe(false);
  expect(withoutHistory).toHaveBeenCalledTimes(2);
  hasAccepted.mockResolvedValue(true);
  expect(await mayPersistTaskResult(terms, 12, { ...context, withoutHistory: true })).toBe(false);
  expect(hasAccepted).toHaveBeenCalledTimes(3);
  expect(await mayPersistTaskResult(terms, 12, { chatId: -230 })).toBe(true);
  expect(withoutHistory).toHaveBeenLastCalledWith(12, -230, null);
});
