/** Detect permanent Telegram rejections indicating a cached file_id can no longer be reused. */
export function isInvalidTelegramFileReference(err: unknown): boolean {
  const record = err && typeof err === 'object' ? (err as Record<string, unknown>) : undefined;
  const message = [
    err instanceof Error ? err.message : '',
    typeof record?.['description'] === 'string' ? record['description'] : '',
  ]
    .join(' ')
    .toLowerCase();
  return /wrong file identifier|invalid file(?:_| )id|file(?:_| )reference|failed to get http url content/.test(
    message,
  );
}
