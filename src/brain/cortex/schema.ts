import { z } from 'zod';
import { preserveVoiceQuery } from '../../companion/context/voiceSource.js';
import { CORTEX_CAPABILITY_IDS } from '../../companion/capabilities/catalog.js';

export const cortexIntentEnum = z.enum([
  'answer',
  'acknowledge',
  'react_short',
  'disagree',
  'correct_claim',
  'web_lookup',
  'news_context',
  'identify_image',
  'summarize',
  'recall_group',
  'recall_knowledge',
  'banter',
  'support',
  'make_image',
  'draw_image',
  'make_video',
  'translate',
  'voice_note',
  'play_music',
  'download_media',
  'archive_anime',
  'extend_capability',
  'continue_work',
  'amend_work',
  'status',
  'cancel',
  'pause',
  'resume',
  'clarification_answer',
  'negation',
  'quotation',
  'capability_question',
  'stay_quiet',
]);

export const cortexToolEnum = z.enum(CORTEX_CAPABILITY_IDS);

export const cortexToolCallSchema = z
  .object({
    tool: cortexToolEnum,
    query: z.string().max(16_000).optional(),
    args: z.record(z.string()).optional(),
    reason: z.string().max(300),
  })
  .transform(preserveVoiceQuery);

export const cortexDecisionSchema = z.object({
  intents: z.array(cortexIntentEnum).min(1).max(30),
  toolCalls: z.array(cortexToolCallSchema).max(10).default([]),
  conversationalReply: z.string().max(1200).optional(),
  valueTarget: z.enum(['truth', 'context', 'technical_help', 'support', 'joke', 'social_glue']),
  roastBudget: z.enum(['none', 'light', 'medium', 'heavy']),
  socialRole: z.enum([
    'friend',
    'truth_checker',
    'technical_peer',
    'lorekeeper',
    'banter',
    'quiet_listener',
  ]),
  needsGrounding: z.boolean(),
  confidence: z.number().min(0).max(1),
  reason: z.string().max(500),
});

export type CortexDecision = z.infer<typeof cortexDecisionSchema>;
export type CortexToolCall = z.infer<typeof cortexToolCallSchema>;
export type CortexIntent = z.infer<typeof cortexIntentEnum>;
export type CortexTool = z.infer<typeof cortexToolEnum>;
export type CortexSource = 'llm' | 'fallback';
export type SourcedCortexDecision = CortexDecision & { source: CortexSource };
