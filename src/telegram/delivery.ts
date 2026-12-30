import { mediaUrlKey } from '../providers/media/linkMedia/url.js';
import type { ReplyOutcome } from '../services/reply.js';

import type { DeliveryReceipt } from '../domain/delivery.js';
export type { DeliveryReceipt } from '../domain/delivery.js';

export function isDefinitiveRejection(error: unknown): boolean {
  if (!error || typeof error !== 'object' || !('error_code' in error)) return false;
  return error.error_code === 400 || error.error_code === 413;
}

export function requestedLinks(
  outcome: Pick<ReplyOutcome, 'linkMediaUrl' | 'generatedArtifacts'>,
): string[] {
  const links = new Map<string, string>();
  const add = (url: string) => {
    const key = mediaUrlKey(url) || url;
    if (!links.has(key)) links.set(key, url);
  };
  if (outcome.linkMediaUrl) add(outcome.linkMediaUrl);
  for (const artifact of outcome.generatedArtifacts ?? [])
    if (artifact.kind === 'link_media') add(artifact.url);
  return [...links.values()];
}

export class DeliveryJournal {
  readonly receipts: DeliveryReceipt[] = [];
  record(kind: string, ids: number[], status: DeliveryReceipt['status'] = 'delivered') {
    const key = kind + '-' + this.receipts.filter((r) => r.kind === kind).length;
    this.receipts.push({ key, kind, status, messageIds: ids });
  }
  async attempt<T extends { message_id: number }>(
    kind: string,
    send: () => Promise<T>,
  ): Promise<T | null> {
    try {
      const sent = await send();
      this.record(kind, [sent.message_id]);
      return sent;
    } catch (error) {
      this.record(kind, [], isDefinitiveRejection(error) ? 'rejected' : 'unknown');
      return null;
    }
  }
  has(kind: string) {
    return this.receipts.some(
      (r) => r.kind === kind && r.status === 'delivered' && r.messageIds.length,
    );
  }
  get partial() {
    return this.receipts.some((r) => r.status !== 'delivered');
  }
}
