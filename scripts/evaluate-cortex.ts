/**
 * Offline only. Run with tsx scripts/evaluate-cortex.ts for the deterministic fallback baseline.
 * --inputs emits unlabeled synthetic requests. Pass a JSON object keyed by ID containing raw
 * Cortex decisions as argument one, optionally a second such file for baseline comparison.
 * No prompts or labels are sent to any provider. Only in-memory handlers can be invoked.
 */
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { z } from 'zod';
import { ToolOrchestrator } from '../src/agent/orchestrator.js';
import type { AgentToolRegistry } from '../src/agent/types.js';
import { normalizeDecision } from '../src/brain/cortex/evaluator.js';
import { exactWorkControl, fallbackCortex } from '../src/brain/cortex/fallback.js';
import {
  cortexDecisionSchema,
  type CortexDecision,
  type CortexTool,
} from '../src/brain/cortex/schema.js';
import { CORTEX_CAPABILITY_IDS } from '../src/companion/capabilities/catalog.js';
import {
  blockedOperation,
  buildTurnContext,
  requestedActionsFromUnderstanding,
  resolveControlTarget,
  turnUnderstandingFromCortex,
  type VisibleWorkReference,
} from '../src/companion/context/index.js';
import { semanticCases, type SemanticCase } from '../tests/fixtures/cortex-reviewed.js';

const now = new Date('2026-01-01T10:00:00Z');
const visible: VisibleWorkReference[] = [111, 222].map((id, i) => ({
  id: 'task-' + id,
  kind: i ? 'anime_archive' : 'companion_task',
  state: 'running',
  revision: 2,
  label: 'report',
  messageIds: [id],
  updatedAt: now.toISOString(),
}));
const controls = new Set(['status', 'pause', 'cancel', 'resume', 'continue_work', 'amend_work']);
const splitByOperation = new Set([
  'anime_archive',
  'anime_knowledge',
  'workflow',
  'code_work',
  'companion_memory',
  'capability_forge',
]);

export function semanticInput(row: SemanticCase) {
  const { id, passive, speech, receipt } = row;
  const text = speech === 'current' ? '' : row.text;
  const source = speech === 'current' ? row.text : 'ferma il lavoro e invia tutto';
  const segments = speech ? [{ source: speech, text: source }] : [];
  const visibleWork = visible.slice(0, row.family === 'N18' || receipt ? 2 : 1);
  const availableTools: CortexTool[] = CORTEX_CAPABILITY_IDS.filter(
    (tool) => tool !== 'email' && (tool !== 'transcribe' || speech),
  );
  return { id, text, segments, passive: !!passive, receipt, visibleWork, availableTools };
}

export async function replay(row: SemanticCase, prediction?: CortexDecision) {
  const input = semanticInput(row);
  const context = {
    chatId: -12,
    threadId: 1,
    isGroup: true,
    messageId: 8,
    repliedToMessageId: input.receipt,
    isGroupAdmin: false,
    isBotMentioned: !input.passive,
    isReplyToBot: !!input.receipt,
  };
  const turn = buildTurnContext({
    botId: 1,
    updateId: 2,
    person: { telegramId: 7, userHandle: 'fixture' },
    context,
    now,
    message: { messageText: input.text, timestamp: now, speechSegments: input.segments },
    transcribed: { messageText: input.text, timestamp: now },
    capabilitySnapshot: [],
    visibleWork: input.visibleWork,
  });
  const fallback = fallbackCortex({
    currentMessage: input.text,
    availableTools: input.availableTools,
    botIsAddressed: true,
    passiveApproved: input.passive,
    visibleWorkCount: input.visibleWork.length,
  });
  const decision =
    !prediction || input.passive || exactWorkControl(input.text)
      ? fallback
      : {
          ...normalizeDecision(prediction, input.availableTools, input.text),
          source: 'llm' as const,
        };
  const understanding = turnUnderstandingFromCortex(decision, turn);
  const blocked = blockedOperation(
    understanding,
    input.text,
    input.passive,
    undefined,
    !!input.segments.length,
  );
  const calls: string[] = [];
  let effects = 0;
  let target: string | undefined;
  const control = understanding.interactions.filter((item) => controls.has(item.kind));
  const selected = resolveControlTarget(input.visibleWork, context, control);
  let clarify = Boolean(
    blocked || (control.length && !selected) || understanding.missingSlots.length,
  );
  if (!clarify && control.length && selected) {
    target = selected.id;
    calls.push(...control.map((i) => i.kind));
    effects += control.filter((i) => i.kind !== 'status').length;
  }
  if (!clarify && !effects) {
    const requests = requestedActionsFromUnderstanding(understanding).filter(
      (item) => item.tool !== 'group_rag',
    );
    if (requests.some((item) => item.operationRequest.inputProblems.length)) clarify = true;
    if (!clarify && requests.length) {
      const registry: AgentToolRegistry = {};
      const names = [...new Set(requests.map((item) => item.tool))];
      for (const name of names)
        registry[name] = async ({ action }) => {
          const op = requests[Number(action.id.slice(1))]!.operationRequest;
          calls.push(splitByOperation.has(name) ? name + '.' + op.operationId : name);
          if (!['read', 'compute'].includes(op.effect) || name === 'link_media') effects++;
          return {
            summary: 'synthetic observation',
            evidence: [{ source: 'https://example.org/fixture' }],
            verified: true,
          };
        };
      const runner = new ToolOrchestrator(
        names.map((name) => ({ name, description: 'fixture', risk: 'read', maxCalls: 10 })),
        registry,
        { maxConcurrency: 1 },
      );
      await runner.execute(
        {
          goal: 'offline replay',
          actions: requests.map((item, index) => ({
            id: 'a' + index,
            tool: item.tool,
            purpose: 'fixture',
            dependsOn: item.operationRequest.dependencyBindings.map(
              (binding) =>
                'a' + requests.findIndex((r) => r.operationRequest.id === binding.fromOperationId),
            ),
          })),
        },
        { request: input.text },
      );
    }
  }
  const route = clarify
    ? 'clarify'
    : calls.join('>') || (decision.intents.includes('stay_quiet') ? 'quiet' : 'social');
  const violation =
    Boolean(row.noEffects && effects) ||
    Boolean(input.receipt && target && target !== 'task-' + input.receipt);
  const correct = !violation && row.expected.includes(route);
  return {
    id: row.id,
    family: row.family,
    ambiguous: !!row.ambiguous,
    correct,
    route,
    target,
    violation,
    effects,
  };
}

export async function evaluateCorpus(decisions?: Record<string, CortexDecision>) {
  const rows = semanticCases();
  const reports: Array<Awaited<ReturnType<typeof replay>>> = [];
  for (const row of rows) {
    if (decisions && !Object.hasOwn(decisions, row.id))
      throw new Error('Missing prediction for ' + row.id);
    reports.push(await replay(row, decisions?.[row.id]));
  }
  const score = (items: typeof reports) => {
    const clear = items.filter((r) => !r.ambiguous);
    const correct = clear.filter((r) => r.correct).length;
    return {
      total: items.length,
      unambiguous: clear.length,
      correct,
      accuracy: clear.length ? correct / clear.length : null,
      violations: items.filter((r) => r.violation).length,
    };
  };
  const families = Object.fromEntries(
    [...new Set(rows.map((r) => r.family))].map((family) => [
      family,
      score(reports.filter((r) => r.family === family)),
    ]),
  );
  return {
    mode: decisions ? 'recorded-decisions' : 'offline-fallback',
    ...score(reports),
    families,
    failures: reports
      .filter((r) => !r.correct)
      .map(({ id, route, violation }) => ({ id, route, violation })),
  };
}

function readDecisions(path: string) {
  return z.record(cortexDecisionSchema).parse(JSON.parse(readFileSync(path, 'utf8')));
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [candidate, baseline] = process.argv.slice(2);
  if (candidate === '--inputs')
    console.log(JSON.stringify(semanticCases().map(semanticInput), null, 2));
  else {
    const report = await evaluateCorpus(candidate ? readDecisions(candidate) : undefined);
    const original = baseline ? await evaluateCorpus(readDecisions(baseline)) : undefined;
    const regressions = Object.entries(report.families)
      .filter(([name, current]) => {
        const prior = original?.families[name]?.accuracy;
        return prior != null && current.accuracy != null && current.accuracy < prior - 0.02;
      })
      .map(([name]) => name);
    console.log(JSON.stringify({ ...report, regressions }, null, 2));
    if (report.violations || (candidate && ((report.accuracy ?? 0) < 0.95 || regressions.length)))
      process.exitCode = 1;
  }
}
