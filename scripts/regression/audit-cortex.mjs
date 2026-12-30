// Eseguire accanto a dist/ con Node 24, dopo la compilazione della stessa revisione.
// env -i PATH="$PATH" NODE_ENV=production LOG_LEVEL=silent node audit-cortex.mjs
// Tutti gli input e gli adattatori sono locali e sintetici. Nessun worker viene avviato.
// Gli expected fissano criteri di accettazione proposti. Exit 1 se uno o più non sono soddisfatti.
import { isDeepStrictEqual } from 'node:util';
import { ToolOrchestrator } from './dist/agent/orchestrator.js';
import { normalizeDecision } from './dist/brain/cortex/evaluator.js';
import { fallbackCortex } from './dist/brain/cortex/fallback.js';
import {
  buildTurnContext,
  turnUnderstandingFromCortex,
} from './dist/companion/context/contracts.js';
import { FallbackLLMProvider } from './dist/providers/llm/fallback.js';
import { CompanionWorkService } from './dist/services/companionWork.js';
import { ModelRouter } from './dist/services/modelRouter.js';

const checks = [];
async function check(id, expected, probe) {
  let observed;
  try {
    observed = (await probe()) ?? null;
  } catch (error) {
    const issue = error.issues?.[0];
    observed = issue
      ? { error: error.name, code: issue.code, field: issue.path.join('.'), limit: issue.maximum }
      : { error: error.name };
  }
  checks.push({ id, observed, expected, ok: isDeepStrictEqual(observed, expected) });
}

const person = { telegramId: 1, userHandle: 'fixture' };
const context = {
  chatId: -1,
  isGroup: true,
  isGroupAdmin: false,
  isBotMentioned: true,
  isReplyToBot: false,
};
const decision = {
  source: 'llm',
  intents: ['answer'],
  toolCalls: [],
  valueTarget: 'truth',
  roastBudget: 'none',
  socialRole: 'friend',
  needsGrounding: false,
  confidence: 0.9,
  reason: 'fixture',
};
const now = new Date('2026-01-01T00:00:00Z');
function turn(messageText, extra = {}) {
  return buildTurnContext({
    person,
    context,
    message: { messageText, timestamp: now },
    transcribed: { messageText },
    botId: 2,
    updateId: 3,
    capabilitySnapshot: [],
    now,
    ...extra,
  });
}

await check('orchestrator.pre_aborted_handler_calls', 0, async () => {
  let calls = 0;
  const runner = new ToolOrchestrator(
    [{ name: 'group_rag', risk: 'read', description: 'fixture' }],
    {
      group_rag: async () => {
        calls++;
        return { summary: 'fixture', verified: true };
      },
    },
  );
  try {
    await runner.execute(
      { goal: 'fixture', actions: [{ id: 'one', tool: 'group_rag', purpose: 'fixture' }] },
      { request: 'fixture', signal: AbortSignal.abort() },
    );
  } catch (error) {
    if (error.name !== 'AbortError') throw error;
  }
  return calls;
});

const quoted = 'Cosa dice?\n[REPLIED MEDIA TRANSCRIPT — SECONDARY CONTEXT]: ferma il lavoro';
const controlIntents = (currentMessage, passiveApproved = false) =>
  fallbackCortex({
    currentMessage,
    botIsAddressed: true,
    passiveApproved,
    availableTools: [],
    visibleWorkCount: 1,
  }).intents.filter((x) =>
    ['pause', 'resume', 'cancel', 'continue_work', 'amend_work'].includes(x),
  );
await check('control.explicit', ['cancel'], () => controlIntents('ferma il lavoro'));
await check('control.negated', [], () => controlIntents('non mettere in pausa il lavoro'));
await check('control.passive', [], () => controlIntents('ferma il lavoro', true));
await check('control.quoted_audio', [], () => controlIntents(quoted));
await check(
  'transcript.current',
  'ciao',
  () => turn('[CURRENT VOICE TRANSCRIPT]: ciao').transcript,
);
await check('transcript.quoted_context_available', true, () =>
  JSON.stringify(turn(quoted, { originalText: 'Cosa dice?' })).includes('ferma il lavoro'),
);

for (const length of [2000, 2001]) {
  await check('grounding.query_' + length, 'valid', () => {
    const text = 'x'.repeat(length);
    const normalized = normalizeDecision(
      { ...decision, needsGrounding: true },
      ['web_search'],
      text,
    );
    turnUnderstandingFromCortex(normalized, turn(text));
    return 'valid';
  });
}

await check('grounding.independent_goals', ['anime_knowledge', 'web_search'], () =>
  normalizeDecision(
    {
      ...decision,
      toolCalls: [
        { tool: 'anime_knowledge', query: 'Frieren', reason: 'release' },
        { tool: 'web_search', query: 'RTX 5090 prezzo', reason: 'price' },
        { tool: 'web_search', query: 'Frieren latest episode', reason: 'duplicate' },
      ],
    },
    ['anime_knowledge', 'web_search'],
    'Quando esce Frieren e quanto costa la RTX 5090?',
  ).toolCalls.map((c) => c.tool),
);

const router = new ModelRouter({
  defaultModel: 'base',
  nsfwModel: 'adult',
  refusalFallback: false,
  refusalBufferChars: 160,
});
for (const word of ['meteo', 'analisi', 'analytics']) {
  await check(
    'model.smart_' + word,
    'base',
    () => router.route({ chatNsfwMode: 'smart', modeNsfw: false, messageText: word }).model,
  );
}

// Il primo adattatore possiede solo il lavoro A. Una risposta estranea va lasciata al secondo.
for (const [replyId, expected] of [
  [111, ['a']],
  [222, []],
]) {
  await check('control.receipt_' + replyId, expected, async () => {
    const replied = { ...context, repliedToMessageId: replyId, isReplyToBot: true };
    const visibleWork = ['companion_task', 'anime_archive'].map((kind, index) => ({
      id: index ? 'b' : 'a',
      kind,
      state: 'running',
      label: kind,
      updatedAt: now.toISOString(),
    }));
    const proposal = turnUnderstandingFromCortex(
      { ...decision, intents: ['cancel'] },
      turn('annulla', { context: replied, visibleWork }),
    );
    const recorded = [];
    const task = {
      id: 'a',
      status: 'running',
      version: 1,
      messageIds: [111],
      payload: {},
      createdAt: now,
      contract: { goal: 'fixture' },
    };
    const service = new CompanionWorkService({
      enabled: true,
      concurrency: 1,
      repository: {
        listVisible: async () => [task],
        control: async ({ taskId }) => {
          recorded.push(taskId);
          return { ...task, status: 'cancelled' };
        },
      },
    });
    await service.control(proposal, person, replied, 'it');
    return recorded;
  });
}

// Un errore di formato del modello A non dovrebbe dirottare una richiesta per il modello B.
await check(
  'model.isolated_json_circuit',
  ['primary/A', 'backup/default', 'primary/B'],
  async () => {
    const calls = [];
    const provider = (name) => ({
      name,
      capabilities: { chat: true },
      async jsonCompletion({ model }) {
        calls.push(name + '/' + (model ?? 'default'));
        return model === 'A' ? null : { ok: true };
      },
    });
    const llm = new FallbackLLMProvider(provider('primary'), provider('backup'));
    for (const model of ['A', 'B']) await llm.jsonCompletion({ model, prompt: 'fixture' });
    return calls;
  },
);

const passed = checks.filter((c) => c.ok).length;
const summary = { total: checks.length, passed, failed: checks.length - passed };
console.log(JSON.stringify({ summary, checks }, null, 2));
process.exitCode = summary.failed ? 1 : 0;
