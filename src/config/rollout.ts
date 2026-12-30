import { createHash } from 'node:crypto';
import type { Env } from './env.js';
type RolloutFeature = 'speech' | 'cortex' | 'mining' | 'background';

/** Nested cohorts. Increasing the percentage retains everyone in the previous wave.
 * A cohort is only an extra restriction, it never confers approval, consent or permissions.
 */
export function inRollout(env: Partial<Env> | undefined, chatId: number, feature: RolloutFeature) {
  const pct =
    {
      speech: env?.ROLLOUT_SPEECH_PERCENT,
      cortex: env?.ROLLOUT_CORTEX_PERCENT,
      mining: env?.ROLLOUT_MINING_PERCENT,
      background: env?.ROLLOUT_BACKGROUND_PERCENT,
    }[feature] ?? 100;
  if (pct <= 0) return false;
  const eligible = env?.ROLLOUT_CHAT_IDS ?? [];
  if (eligible.length && !eligible.includes(chatId)) return false;
  if (pct >= 100) return true;
  const bucket = createHash('sha256')
    .update('gooneuro-release-v1/' + chatId)
    .digest()
    .readUInt32BE(0);
  return (bucket / 4294967296) * 100 < pct;
}
