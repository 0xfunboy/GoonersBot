import { z } from 'zod';
import { preserveVoiceQuery } from '../companion/context/voiceSource.js';
import { BUILTIN_CAPABILITY_IDS } from '../companion/capabilities/catalog.js';

/** Zod schemas for LLM-produced brain JSON (scene, plan, ranker). */

export const socialSignalSchema = z.object({
  situation: z
    .enum([
      'urgent_distress',
      'vulnerability',
      'practical_help',
      'factual_help',
      'gratitude',
      'celebration',
      'banter',
      'conflict',
      'creative_play',
      'casual',
    ])
    .default('casual'),
  supportNeed: z.enum(['none', 'low', 'high', 'urgent']).default('none'),
  posture: z
    .enum([
      'protective',
      'steady',
      'practical',
      'curious',
      'celebratory',
      'sparring',
      'deescalating',
      'playful',
    ])
    .default('playful'),
  humorAllowed: z.boolean().default(true),
  roastCeiling: z.enum(['none', 'light', 'medium', 'heavy']).default('medium'),
  memoryPolicy: z.enum(['avoid_callbacks', 'implicit_only', 'eligible']).default('implicit_only'),
  responseOrder: z
    .enum(['stabilize_then_help', 'answer_then_color', 'play_first'])
    .default('play_first'),
  confidence: z.number().min(0).max(1).default(0.5),
  cues: z.array(z.string()).default([]),
});

export const sceneSchema = z.object({
  currentTopic: z.string().default(''),
  energy: z.enum(['dead', 'low', 'medium', 'high', 'chaotic']).default('medium'),
  humorStyle: z
    .array(
      z.enum([
        'roast',
        'self_deprecation',
        'nsfw',
        'absurd',
        'dry',
        'degen',
        'lore_callback',
        'argument',
      ]),
    )
    .default([]),
  activeUsers: z.array(z.string()).default([]),
  mentionedUsers: z.array(z.string()).default([]),
  openThreads: z.array(z.string()).default([]),
  botIsBeingAddressed: z.boolean().default(false),
  botIsBeingCriticized: z.boolean().default(false),
  userIntent: z
    .enum([
      'ask_bot',
      'insult_bot',
      'continue_banter',
      'request_summary',
      'request_memory',
      'command_like',
      'random_chatter',
      'dangerous_request',
      'unknown',
    ])
    .default('unknown'),
  shouldUseMemory: z.boolean().default(false),
  shouldBeDefensive: z.boolean().default(false),
  bestAngle: z.string().default(''),
  risk: z.enum(['low', 'medium', 'high']).default('low'),
  socialSignal: socialSignalSchema.optional(),
});

export const planSchema = z.object({
  replyIntent: z
    .enum([
      'answer_question',
      'acknowledge_gratitude',
      'acknowledge',
      'react_short',
      'disagree_briefly',
      'roast_user',
      'roast_self',
      'summarize',
      'hype',
      'lore_callback',
      'ignore_memory_and_answer_directly',
      'deadpan',
      'chaos_reply',
    ])
    .default('ignore_memory_and_answer_directly'),
  action: z
    .enum([
      'answer',
      'acknowledge',
      'react_short',
      'disagree_briefly',
      'challenge_claim',
      'ground_search',
      'bring_news_context',
      'download_music',
      'download_media',
      'generate_image',
      'draw_image',
      'generate_video',
      'translate_text',
      'make_voice',
      'post_news',
      'acquire_capability',
      'summarize_thread',
      'use_group_lore',
      'banter_only',
      'stay_quiet',
    ])
    .default('answer'),
  valueTarget: z
    .enum(['truth', 'context', 'joke', 'support', 'technical_help', 'social_glue'])
    .default('truth'),
  roastBudget: z.enum(['none', 'light', 'medium', 'heavy']).default('light'),
  socialRole: z
    .enum(['friend', 'truth_checker', 'banter', 'lorekeeper', 'quiet_listener', 'technical_peer'])
    .default('friend'),
  mustBringValue: z.boolean().default(true),
  targetHandles: z.array(z.string()).default([]),
  tone: z.string().default('group-native'),
  maxLines: z.number().int().min(1).max(30).default(2),
  memoryUseMode: z.enum(['none', 'implicit_style', 'explicit_callback']).default('none'),
  memoryIdsToUse: z.array(z.string()).default([]),
  noveltyInstruction: z.string().default(''),
  mustAnswer: z.boolean().default(true),
  socialSignal: socialSignalSchema.optional(),
  comedyStrategy: z
    .enum([
      'none',
      'surgical_observation',
      'absurd_analogy',
      'mock_authority',
      'status_reversal',
      'literal_misread',
      'escalating_specificity',
      'understatement',
      'self_own',
      'callback_remix',
      'shared_enemy',
      'warm_deadpan',
    ])
    .optional(),
});

export type ScenePayload = z.infer<typeof sceneSchema>;
export type PlanPayload = z.infer<typeof planSchema>;

export const rankerSchema = z.object({
  best: z.number().int().min(0),
  reason: z.string().default(''),
});

export const turnEvaluationSchema = z.object({
  toolCalls: z
    .array(
      z
        .object({
          tool: z.enum(BUILTIN_CAPABILITY_IDS),
          query: z.string().max(16_000).optional(),
          args: z.record(z.unknown()).default({}),
          reason: z.string().max(500).optional(),
        })
        .transform(preserveVoiceQuery),
    )
    .max(10)
    .optional(),
  shouldAct: z.boolean().default(true),
  action: z
    .enum([
      'answer',
      'acknowledge',
      'react_short',
      'disagree_briefly',
      'challenge_claim',
      'ground_search',
      'bring_news_context',
      'download_music',
      'download_media',
      'generate_image',
      'draw_image',
      'generate_video',
      'translate_text',
      'make_voice',
      'post_news',
      'acquire_capability',
      'summarize_thread',
      'use_group_lore',
      'banter_only',
      'stay_quiet',
    ])
    .default('answer'),
  providerRequests: z
    .array(
      z.enum([
        'group_rag',
        'knowledge_rag',
        'web_search',
        'page_scan',
        'news',
        'image_lookup',
        'music',
        'link_media',
        'image_generation',
        'video_generation',
        'translation',
        'tts',
        'transcribe',
        'document_create',
        'data_analysis',
        'workflow',
        'companion_memory',
        'connected_service',
        'email',
        'model_catalog',
        'code_work',
        'capability_forge',
      ]),
    )
    .default([]),
  valueTarget: z
    .enum(['truth', 'context', 'joke', 'support', 'technical_help', 'social_glue'])
    .default('truth'),
  roastBudget: z.enum(['none', 'light', 'medium', 'heavy']).default('light'),
  socialRole: z
    .enum(['friend', 'truth_checker', 'banter', 'lorekeeper', 'quiet_listener', 'technical_peer'])
    .default('friend'),
  socialSignal: socialSignalSchema.optional(),
  confidence: z.number().min(0).max(1).default(0.5),
  reason: z.string().default(''),
  interactions: z
    .array(
      z.enum([
        'conversation',
        'new_work',
        'continue_work',
        'amend_work',
        'status',
        'cancel',
        'pause',
        'resume',
        'clarification_answer',
        'stay_quiet',
      ]),
    )
    .max(10)
    .optional(),
  searchQuery: z.string().optional(),
  musicQuery: z.string().optional(),
  mediaQuery: z.string().optional(),
  mediaUrl: z.string().optional(),
  imagePrompt: z.string().optional(),
  targetLanguage: z.string().optional(),
  sourceText: z.string().optional(),
  voiceText: z.string().optional(),
});

export type TurnEvaluationPayload = z.infer<typeof turnEvaluationSchema>;
