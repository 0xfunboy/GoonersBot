import { describe, expect, it, vi } from 'vitest';
import {
  formatGemRouterCatalogForCortex,
  formatGemRouterCatalogForTelegram,
  formatGemRouterQuota,
  GemRouterCatalogClient,
  type GemRouterModelCatalog,
} from '../src/services/gemRouterCatalog.js';
import { SystemInfoService, type SystemInfoReader } from '../src/services/systemInfo.js';
import type { AppConfig } from '../src/config/index.js';
import { QUOTA_PLANS } from '../src/quota/plans.js';
import type { GroupQuotaReport } from '../src/services/groupQuota.js';
import { availableToolsFor, normalizeDecision } from '../src/brain/cortex/evaluator.js';
import { cortexToolEnum } from '../src/brain/cortex/schema.js';
import { isTerminalCapability } from '../src/companion/capabilities/catalog.js';

function sampleCatalog(): GemRouterModelCatalog {
  return {
    view: 'full',
    generated_at: '2026-12-22T05:00:00.000Z',
    gemini_reset_at: '2026-12-22T08:00:00.000Z',
    summary: { total: 6, allowed: 4, usable: 2 },
    data: [
      {
        id: 'gemini-4-helium',
        provider: 'gemini-api',
        allowed: true,
        available: false,
        usable: false,
        permissions: { chat: true, vision: true },
        quota: { unit: 'calls', remaining: 0, limit: 220 },
      },
      {
        id: 'gemini-4-hydrogen',
        provider: 'gemini-api',
        allowed: true,
        available: true,
        usable: true,
        permissions: { chat: true, vision: true },
        quota: { unit: 'calls', remaining: 131, limit: 220 },
      },
      {
        id: 'gemini-embedding-2',
        provider: 'gemini-api',
        allowed: true,
        available: true,
        usable: true,
        permissions: { embedding: true },
        quota: { unit: 'calls', remaining: 10978, limit: 11000 },
      },
      {
        id: 'gemini-4-live',
        provider: 'gemini-api',
        allowed: false,
        available: true,
        usable: false,
        permissions: { live: true },
        quota: { unit: 'calls', remaining: null, limit: null },
      },
      {
        id: 'gpt-6.3-astra',
        provider: 'codex',
        allowed: false,
        available: true,
        usable: false,
        permissions: { chat: true },
        quota: {
          unit: 'percent',
          remaining_5h: 97.5,
          remaining_weekly: 59.33,
          partial_5h: true,
          partial_weekly: false,
        },
      },
      {
        id: 'nvidia-auto',
        provider: 'nvidia',
        alias: true,
        allowed: true,
        available: false,
        usable: false,
        permissions: { chat: true },
        quota: { unit: 'free' },
      },
    ],
  };
}

function fakeConfig(): AppConfig {
  return {
    env: { FREE_LLM_MODEL: 'economy-model' },
    llm: {
      baseUrl: 'https://gemr.example.test',
      apiKey: 'secret-bearer-token-123',
      model: 'gemini-4-hydrogen',
      visionModel: 'gemini-4-helium',
    },
    brain: { cortex: { model: 'gemini-4-hydrogen' } },
  } as unknown as AppConfig;
}

function fakeQuotaReport(): GroupQuotaReport {
  return {
    plan: QUOTA_PLANS.pro,
    daily: {
      conversations: 1,
      llmTokens: 100,
      webSearches: 0,
      pageScans: 0,
      news: 0,
      images: 0,
      media: 0,
      mediaBytes: 0,
    },
    hourly: { conversations: 1, passiveReplies: 0 },
    dayKey: '2026-12-22',
    hourKey: '2026-12-22T05',
  };
}

const emptyReader: SystemInfoReader = {
  readHardware: async () => ({ components: [] }),
  readSensors: async () => ({ temperatures: [], fans: [] }),
  readStorage: async () => ({ disks: [] }),
};

describe('GemRouterCatalogClient', () => {
  it('fetches /models?view=full with Bearer auth, caches within TTL, and respects forceRefresh', async () => {
    const fetchMock = vi.fn(async () => ({
      ok: true,
      status: 200,
      json: async () => sampleCatalog(),
    })) as unknown as typeof fetch;

    const client = new GemRouterCatalogClient({
      baseUrl: 'https://gemr.example.test/',
      apiKey: 'secret-bearer-token-123',
      fetchImpl: fetchMock,
      cacheTtlMs: 60_000,
    });

    expect(client.enabled).toBe(true);
    const first = await client.fetchCatalog();
    const second = await client.fetchCatalog();
    expect(first.summary).toEqual({ total: 6, allowed: 4, usable: 2 });
    expect(second).toBe(first);
    expect(fetchMock).toHaveBeenCalledTimes(1);

    const [calledUrl, calledInit] = (fetchMock as ReturnType<typeof vi.fn>).mock.calls[0]!;
    expect(calledUrl).toBe('https://gemr.example.test/models?view=full');
    expect(calledInit).toMatchObject({
      headers: { Authorization: 'Bearer secret-bearer-token-123' },
      redirect: 'error',
    });

    await client.fetchCatalog({ forceRefresh: true });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('rejects HTTP errors and malformed payloads without leaking keys or URLs', async () => {
    const httpErrClient = new GemRouterCatalogClient({
      baseUrl: 'https://gemr.example.test',
      apiKey: 'secret-bearer-token-123',
      fetchImpl: vi.fn(async () => ({ ok: false, status: 503 })) as unknown as typeof fetch,
    });
    await expect(httpErrClient.fetchCatalog()).rejects.toThrow('GemRouter HTTP 503');

    const badPayloadClient = new GemRouterCatalogClient({
      baseUrl: 'https://gemr.example.test',
      apiKey: 'secret-bearer-token-123',
      fetchImpl: vi.fn(async () => ({
        ok: true,
        status: 200,
        json: async () => ({ view: 'standard', data: [] }),
      })) as unknown as typeof fetch,
    });
    await expect(badPayloadClient.fetchCatalog()).rejects.toThrow('Catalogo GemRouter inatteso');
  });
});

describe('GemRouter catalog formatters', () => {
  it('formats all quota units and Telegram/Cortex views cleanly', () => {
    expect(formatGemRouterQuota({ unit: 'free' })).toBe('free');
    expect(formatGemRouterQuota({ unit: 'calls', remaining: 10978, limit: 11000 })).toBe(
      '10.978/11.000',
    );
    expect(formatGemRouterQuota({ unit: 'calls', remaining: null, limit: null })).toBe(
      'senza tetto giornaliero',
    );
    expect(
      formatGemRouterQuota({
        unit: 'percent',
        remaining_5h: 97.5,
        remaining_weekly: 59.33,
        partial_5h: true,
        partial_weekly: false,
      }),
    ).toBe('5h 97,5%* · 7g 59,33%');
    expect(formatGemRouterQuota({ unit: 'unknown' })).toBe('—');

    const catalog = sampleCatalog();
    const tg = formatGemRouterCatalogForTelegram(catalog);
    expect(tg).toContain('GemRouter · 4/6 autorizzati (2 utilizzabili ora)');
    expect(tg).toContain('Reset quote Gemini: 08:00 UTC');
    expect(tg).toContain('⏳ gemini-4-helium [chat, vision] · 0/220');
    expect(tg).toContain('✅ gemini-4-hydrogen [chat, vision] · 131/220');
    expect(tg).toContain('✅ gemini-embedding-2 · 10.978/11.000');
    expect(tg).toContain('❌ gemini-4-live · senza tetto giornaliero');
    expect(tg).toContain('❌ gpt-6.3-astra · 5h 97,5%* · 7g 59,33%');
    expect(tg).toContain('⏳ nvidia-auto · free');
    expect(tg).toContain('* Media sugli account che comunicano questa finestra.');

    const visionOnly = formatGemRouterCatalogForCortex(catalog, {
      capability: 'vision',
      filter: 'allowed',
    });
    expect(visionOnly).toContain('gemini-4-helium');
    expect(visionOnly).toContain('gemini-4-hydrogen');
    expect(visionOnly).not.toContain('gemini-embedding-2');
    expect(visionOnly).not.toContain('gpt-6.3-astra');
  });
});

describe('SystemInfoService + Cortex model_catalog integration', () => {
  it('renders live GemRouter catalog on /models and falls back cleanly on error', async () => {
    const okClient = new GemRouterCatalogClient({
      baseUrl: 'https://gemr.example.test',
      apiKey: 'secret-bearer-token-123',
      fetchImpl: vi.fn(async () => ({
        ok: true,
        status: 200,
        json: async () => sampleCatalog(),
      })) as unknown as typeof fetch,
    });
    const quota = { getReport: vi.fn(async () => fakeQuotaReport()) };
    const svc = new SystemInfoService(fakeConfig(), quota, emptyReader, okClient);

    const liveReport = await svc.report({ chatId: -100, scopes: ['models'] });
    expect(liveReport).toContain('GemRouter · 4/6 autorizzati (2 utilizzabili ora)');
    expect(liveReport).toContain('Modelli configurati');
    expect(liveReport).not.toContain('secret-bearer-token-123');
    expect(liveReport).not.toContain('gemr.example.test');

    const failClient = new GemRouterCatalogClient({
      baseUrl: 'https://gemr.example.test',
      apiKey: 'secret-bearer-token-123',
      fetchImpl: vi.fn(async () => {
        throw new Error('network down for secret-bearer-token-123 at https://gemr.example.test');
      }) as unknown as typeof fetch,
    });
    const failSvc = new SystemInfoService(fakeConfig(), quota, emptyReader, failClient);
    const fallbackReport = await failSvc.report({ chatId: -100, scopes: ['models'] });
    expect(fallbackReport).toContain('Modelli configurati');
    expect(fallbackReport).toContain('Catalogo live GemRouter non disponibile');
    expect(fallbackReport).not.toContain('secret-bearer-token-123');
    expect(fallbackReport).not.toContain('gemr.example.test');
  });

  it('registers model_catalog as a non-terminal grounding Cortex tool', () => {
    expect(cortexToolEnum.options).toContain('model_catalog');
    expect(isTerminalCapability('model_catalog')).toBe(false);

    const tools = availableToolsFor({
      webSearch: true,
      imageLookup: false,
      news: false,
      knowledge: false,
      anime: false,
      music: false,
      linkMedia: false,
      imageGeneration: false,
      videoGeneration: false,
      translation: false,
      tts: false,
      modelCatalog: true,
    });
    expect(tools).toContain('model_catalog');

    const normalized = normalizeDecision(
      {
        intents: ['answer'],
        toolCalls: [
          {
            tool: 'model_catalog',
            query: 'vision models',
            args: { capability: 'vision', filter: 'allowed' },
            reason: 'check live catalog',
          },
        ],
        valueTarget: 'truth',
        roastBudget: 'none',
        socialRole: 'technical_peer',
        needsGrounding: true,
        confidence: 0.95,
        reason: 'live model availability question',
      },
      tools,
      'quali modelli vision hai disponibili?',
    );
    expect(normalized.toolCalls.map((c) => c.tool)).toEqual(['model_catalog']);
  });
});
