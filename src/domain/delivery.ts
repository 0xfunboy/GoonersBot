/** Shared evidence of the outcome of an individual deliverable. */
export interface DeliveryReceipt {
  key: string;
  kind: string;
  status: 'delivered' | 'rejected' | 'unknown';
  messageIds: number[];
}
