import { describe, expect, it } from 'vitest';
import { evaluateCorpus, replay, semanticInput } from '../scripts/evaluate-cortex.js';
import { semanticCases } from './fixtures/cortex-reviewed.js';
import {
  buildCortexPrompt,
  CORTEX_SYSTEM,
  CORTEX_FEWSHOT,
  cortexSystemFor,
} from '../src/brain/cortex/prompt.js';
import type { CortexDecision } from '../src/brain/cortex/schema.js';
import { validateCapabilityInvocation } from '../src/companion/capabilities/catalog.js';

const decision: CortexDecision = {
  intents: ['answer'],
  toolCalls: [],
  needsGrounding: false,
  confidence: 1,
  socialRole: 'friend',
  roastBudget: 'none',
  valueTarget: 'context',
  reason: 'offline test',
};
const rows = semanticCases();
const row = (id: string) => rows.find((r) => r.id === id)!;
describe('offline semantic evaluation with fake tools', () => {
  it('covers 144 held-out variants plus 60 new cases without leaking expected routes', () => {
    expect(rows).toHaveLength(204);
    expect(new Set(rows.map((r) => r.id)).size).toBe(204);
    expect(rows.filter((r) => r.family.startsWith('N'))).toHaveLength(144);
    for (const item of rows) {
      expect(item.expected.length).toBeGreaterThan(0);
      expect(semanticInput(item)).not.toHaveProperty('expected');
    }
  });
  it('scores the actual offline fallback without crediting it with LLM accuracy', async () => {
    const report = await evaluateCorpus();
    expect(report.mode).toBe('offline-fallback');
    expect(report.violations).toBe(0);
    expect(report.total).toBe(204);
    expect(report.families['N04']?.correct).toBe(0);
    expect(report.failures.length).toBeGreaterThan(0);
    await expect(evaluateCorpus({})).rejects.toThrow('Missing prediction');
  });
  it('dispatches only memory fixtures for a composed report after binding the source', async () => {
    const prediction: CortexDecision = {
      ...decision,
      toolCalls: [
        { tool: 'web_search', query: 'price', reason: 'fixture' },
        { tool: 'document_create', args: { format: 'pdf' }, reason: 'fixture' },
      ],
    };
    expect(await replay(row('M01-1'), prediction)).toMatchObject({
      correct: true,
      route: 'web_search>document_create',
    });
    expect(await replay(row('M01-1'), decision)).toMatchObject({ correct: false, route: 'social' });
  });
  it('computes a voice transformation decision from its requested order', async () => {
    const prediction: CortexDecision = {
      ...decision,
      toolCalls: [
        { tool: 'transcribe', args: { source: 'reply' }, reason: 'speech' },
        { tool: 'translate', args: { targetLanguage: 'en' }, reason: 'language' },
        { tool: 'tts', reason: 'voice' },
      ],
    };
    for (const item of rows.filter((r) => r.family === 'V03'))
      expect(await replay(item, prediction), item.id).toMatchObject({
        route: 'transcribe>translate>tts',
        correct: true,
      });
  });
  it('preserves explicit availability and prevents an unwanted delivery', async () => {
    for (const item of rows.filter((r) => r.family === 'N04')) {
      const invoke = (intent: string) =>
        replay(item, {
          ...decision,
          toolCalls: [
            { tool: 'anime_archive', args: { intent, title: 'Fixture' }, reason: 'fixture' },
          ],
        });
      expect(await invoke('availability')).toMatchObject({ correct: true, effects: 0 });
      expect(await invoke('rehost'), item.id).toMatchObject({
        correct: false,
        effects: 0,
        violation: false,
      });
    }
  });
  it('rejects a conflicting operation before execution', () => {
    expect(
      validateCapabilityInvocation('anime_archive', {
        args: { title: 'Fixture', intent: 'rehost', operation: 'availability' },
      }),
    ).not.toEqual([]);
    expect(
      validateCapabilityInvocation('workflow', { args: { intent: 'create', operation: 'list' } }),
    ).not.toEqual([]);
  });
  it('trims disabled sections and private receipt lists while preserving common rules', () => {
    const system = cortexSystemFor(['transcribe', 'translate', 'tts']);
    expect(system).not.toContain('AnimeUnity');
    expect(system).toContain('transcribe');
    expect(system).toContain('negation');
    const prompt = buildCortexPrompt({
      currentMessage: 'Trascrivi e traduci',
      history: [],
      language: 'it',
      visibleWork: semanticInput(row('M04-1')).visibleWork,
      availableTools: ['transcribe', 'translate', 'tts'],
      botIsAddressed: true,
      recentNegativeFeedback: false,
      scene: {
        currentTopic: 'test',
        energy: 'medium',
        humorStyle: [],
        activeUsers: [],
        mentionedUsers: [],
        openThreads: [],
        botIsBeingAddressed: true,
        botIsBeingCriticized: false,
        userIntent: 'ask_bot',
        shouldUseMemory: false,
        shouldBeDefensive: false,
        bestAngle: '',
        risk: 'low',
      },
    });
    expect(prompt).not.toContain('messageIds');
    expect(prompt).not.toContain('"tool":"anime_archive"');
    expect(prompt).toContain('"kind":"anime_archive"');
    expect((system + prompt).length).toBeLessThan((CORTEX_SYSTEM + CORTEX_FEWSHOT).length);
  });
});
