/**
 * Client and formatters for GemRouter's `GET /models?view=full` catalog endpoint.
 * Never logs Authorization headers, API keys, or endpoint URLs.
 */

export interface GemRouterModelQuota {
  unit: string;
  remaining?: number | null;
  limit?: number | null;
  remaining_5h?: number | null;
  remaining_weekly?: number | null;
  partial_5h?: boolean;
  partial_weekly?: boolean;
}

export interface GemRouterCatalogEntry {
  id: string;
  provider?: string;
  alias?: boolean;
  allowed: boolean;
  available: boolean;
  usable: boolean;
  permissions: Record<string, boolean>;
  quota: GemRouterModelQuota;
}

export interface GemRouterCatalogSummary {
  total: number;
  allowed: number;
  usable: number;
}

export interface GemRouterModelCatalog {
  view: 'full';
  generated_at?: string;
  gemini_reset_at?: string;
  summary: GemRouterCatalogSummary;
  data: GemRouterCatalogEntry[];
}

export interface GemRouterCatalogClientOptions {
  baseUrl?: string | undefined;
  apiKey?: string | undefined;
  fetchImpl?: typeof fetch;
  cacheTtlMs?: number;
  timeoutMs?: number;
}

export interface GemRouterCatalogFormatOptions {
  capability?: string | undefined;
  filter?: string | undefined;
}

const DEFAULT_CACHE_TTL_MS = 15_000;
const DEFAULT_TIMEOUT_MS = 8_000;

export class GemRouterCatalogClient {
  private readonly baseUrl: string;
  private readonly apiKey: string;
  private readonly fetchImpl: typeof fetch;
  private readonly cacheTtlMs: number;
  private readonly timeoutMs: number;
  private cache?: { at: number; catalog: GemRouterModelCatalog };

  constructor(options: GemRouterCatalogClientOptions) {
    this.baseUrl = (options.baseUrl ?? '').trim().replace(/\/+$/, '');
    this.apiKey = (options.apiKey ?? '').trim();
    this.fetchImpl = options.fetchImpl ?? fetch;
    this.cacheTtlMs = options.cacheTtlMs ?? DEFAULT_CACHE_TTL_MS;
    this.timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  }

  get ageSeconds(): number | undefined {
    return this.cache ? Math.max(0, Math.floor((Date.now() - this.cache.at) / 1000)) : undefined;
  }

  get enabled(): boolean {
    return Boolean(this.baseUrl && this.apiKey);
  }

  async fetchCatalog(options?: { forceRefresh?: boolean }): Promise<GemRouterModelCatalog> {
    if (!this.apiKey) throw new Error('Chiave GemRouter assente');
    if (!this.baseUrl) throw new Error('Endpoint GemRouter assente');

    const now = Date.now();
    if (!options?.forceRefresh && this.cache && now - this.cache.at < this.cacheTtlMs) {
      return this.cache.catalog;
    }

    const url = `${this.baseUrl}/models?view=full`;
    const response = await this.fetchImpl(url, {
      headers: { Authorization: `Bearer ${this.apiKey}` },
      signal: AbortSignal.timeout(this.timeoutMs),
      redirect: 'error',
    });

    if (!response.ok) {
      throw new Error(`GemRouter HTTP ${response.status}`);
    }

    const raw = (await response.json()) as Record<string, unknown>;
    if (!raw || raw['view'] !== 'full' || !Array.isArray(raw['data'])) {
      throw new Error('Catalogo GemRouter inatteso');
    }

    const data: GemRouterCatalogEntry[] = [];
    for (const item of raw['data']) {
      const normalized = normalizeEntry(item);
      if (normalized) data.push(normalized);
    }

    const rawSummary = raw['summary'] as Record<string, unknown> | undefined;
    const summary: GemRouterCatalogSummary = {
      total: validNonNegativeInt(rawSummary?.['total']) ?? data.length,
      allowed: validNonNegativeInt(rawSummary?.['allowed']) ?? data.filter((m) => m.allowed).length,
      usable: validNonNegativeInt(rawSummary?.['usable']) ?? data.filter((m) => m.usable).length,
    };

    const catalog: GemRouterModelCatalog = {
      view: 'full',
      ...(typeof raw['generated_at'] === 'string' ? { generated_at: raw['generated_at'] } : {}),
      ...(typeof raw['gemini_reset_at'] === 'string'
        ? { gemini_reset_at: raw['gemini_reset_at'] }
        : {}),
      summary,
      data,
    };

    this.cache = { at: Date.now(), catalog };
    return catalog;
  }
}

function normalizeEntry(raw: unknown): GemRouterCatalogEntry | null {
  if (!raw || typeof raw !== 'object') return null;
  const obj = raw as Record<string, unknown>;
  const id = sanitizeModelId(obj['id']);
  if (!id) return null;

  const permissions: Record<string, boolean> = {};
  if (obj['permissions'] && typeof obj['permissions'] === 'object') {
    for (const [k, v] of Object.entries(obj['permissions'] as Record<string, unknown>)) {
      const key = k.trim().toLowerCase();
      if (/^[a-z0-9_]{1,24}$/.test(key) && typeof v === 'boolean') {
        permissions[key] = v;
      }
    }
  }

  const rawQuota = (obj['quota'] ?? {}) as Record<string, unknown>;
  const unit = typeof rawQuota['unit'] === 'string' ? rawQuota['unit'] : 'unknown';
  const quota: GemRouterModelQuota = {
    unit,
    ...(rawQuota['remaining'] !== undefined
      ? { remaining: validFiniteNumberOrNull(rawQuota['remaining']) }
      : {}),
    ...(rawQuota['limit'] !== undefined
      ? { limit: validFiniteNumberOrNull(rawQuota['limit']) }
      : {}),
    ...(rawQuota['remaining_5h'] !== undefined
      ? { remaining_5h: validFiniteNumberOrNull(rawQuota['remaining_5h']) }
      : {}),
    ...(rawQuota['remaining_weekly'] !== undefined
      ? { remaining_weekly: validFiniteNumberOrNull(rawQuota['remaining_weekly']) }
      : {}),
    ...(typeof rawQuota['partial_5h'] === 'boolean' ? { partial_5h: rawQuota['partial_5h'] } : {}),
    ...(typeof rawQuota['partial_weekly'] === 'boolean'
      ? { partial_weekly: rawQuota['partial_weekly'] }
      : {}),
  };

  return {
    id,
    ...(typeof obj['provider'] === 'string' ? { provider: obj['provider'].slice(0, 64) } : {}),
    ...(typeof obj['alias'] === 'boolean' ? { alias: obj['alias'] } : {}),
    allowed: obj['allowed'] === true,
    available: obj['available'] === true,
    usable: obj['usable'] === true,
    permissions,
    quota,
  };
}

function sanitizeModelId(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = [...value]
    .filter((ch) => {
      const code = ch.codePointAt(0) ?? 0;
      return code > 31 && code !== 127;
    })
    .join('')
    .trim();
  if (!trimmed || /https?:\/\//i.test(trimmed)) return null;
  if (!/^[a-zA-Z0-9._:/-]+$/.test(trimmed)) return null;
  return trimmed.slice(0, 128);
}

function validNonNegativeInt(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0
    ? Math.trunc(value)
    : undefined;
}

function validFiniteNumberOrNull(value: unknown): number | null {
  if (value === null) return null;
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

function formatItalianInt(value: number | null | undefined): string {
  if (typeof value !== 'number' || !Number.isFinite(value)) return '—';
  return Math.trunc(value)
    .toString()
    .replace(/\B(?=(\d{3})+(?!\d))/g, '.');
}

function formatItalianPercent(value: number | null | undefined, partial?: boolean): string {
  if (typeof value !== 'number' || !Number.isFinite(value)) return '—';
  const formatted = Number.isInteger(value)
    ? String(value)
    : value
        .toFixed(2)
        .replace(/\.?0+$/, '')
        .replace('.', ',');
  return `${formatted}%${partial ? '*' : ''}`;
}

export function formatGemRouterQuota(quota: GemRouterModelQuota): string {
  if (quota.unit === 'free') return 'free';
  if (quota.unit === 'percent') {
    return `5h ${formatItalianPercent(quota.remaining_5h, quota.partial_5h)} · 7g ${formatItalianPercent(quota.remaining_weekly, quota.partial_weekly)}`;
  }
  if (quota.unit === 'calls') {
    if (quota.limit == null) return 'senza tetto giornaliero';
    return `${formatItalianInt(quota.remaining)}/${formatItalianInt(quota.limit)}`;
  }
  return '—';
}

function formatUtcResetTime(iso: string | undefined): string | null {
  if (!iso) return null;
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return null;
  const hh = String(date.getUTCHours()).padStart(2, '0');
  const mm = String(date.getUTCMinutes()).padStart(2, '0');
  return `${hh}:${mm} UTC`;
}

function entryStatusMark(m: GemRouterCatalogEntry): string {
  return !m.allowed ? '❌' : m.available ? '✅' : '⏳';
}

function entryMultiPermissionDetail(m: GemRouterCatalogEntry): string {
  const keys = Object.keys(m.permissions);
  if (keys.length <= 1) return '';
  const grants = keys.filter((k) => m.permissions[k]);
  return grants.length > 0 ? ` [${grants.join(', ')}]` : '';
}

export function formatGemRouterCatalogForTelegram(catalog: GemRouterModelCatalog): string {
  const lines = [
    `GemRouter · ${catalog.summary.allowed}/${catalog.summary.total} autorizzati (${catalog.summary.usable} utilizzabili ora)`,
  ];
  const reset = formatUtcResetTime(catalog.gemini_reset_at);
  if (reset) {
    lines.push(`Reset quote Gemini: ${reset}`);
  }
  lines.push('✅ consentito   ⏳ in pausa   ❌ non abilitato');

  for (const m of catalog.data) {
    const mark = entryStatusMark(m);
    const detail = entryMultiPermissionDetail(m);
    lines.push(`${mark} ${m.id}${detail} · ${formatGemRouterQuota(m.quota)}`);
  }

  if (catalog.data.some((m) => m.quota.partial_5h || m.quota.partial_weekly)) {
    lines.push('* Media sugli account che comunicano questa finestra.');
  }

  return lines.join('\n');
}

export function formatGemRouterCatalogForCortex(
  catalog: GemRouterModelCatalog,
  options?: GemRouterCatalogFormatOptions,
): string {
  const capability = options?.capability?.trim().toLowerCase();
  const filter = options?.filter?.trim().toLowerCase() ?? 'all';

  let entries = catalog.data;
  if (capability && capability !== 'all') {
    entries = entries.filter((m) => m.permissions[capability] === true);
  }
  if (filter === 'usable') {
    entries = entries.filter((m) => m.usable);
  } else if (filter === 'allowed') {
    entries = entries.filter((m) => m.allowed);
  }

  const lines = [
    'LIVE GEMROUTER MODEL CATALOG (ground truth from /models?view=full; never invent availability/quotas or expose endpoints/keys):',
    `summary: total=${catalog.summary.total}, allowed=${catalog.summary.allowed}, usable=${catalog.summary.usable}${catalog.generated_at ? `, generated_at=${catalog.generated_at}` : ''}${catalog.gemini_reset_at ? `, gemini_reset_at=${catalog.gemini_reset_at}` : ''}`,
    `filter: capability=${capability || 'all'}, status=${filter}, matched=${entries.length}`,
    'notes: chat selection requires permissions.chat===true && available; vision requires permissions.vision===true && available; Codex percentage windows (5h/7g) are shared across Codex models (never sum percentages).',
  ];

  if (entries.length === 0) {
    lines.push('(no models matched this filter)');
  } else {
    for (const m of entries) {
      const grants = Object.keys(m.permissions).filter((k) => m.permissions[k]);
      const perms = grants.length > 0 ? grants.join(',') : 'none';
      const aliasTag = m.alias ? ' alias' : '';
      lines.push(
        `- ${m.id}${aliasTag} | allowed=${m.allowed} available=${m.available} usable=${m.usable} | perms=[${perms}] | quota=${formatGemRouterQuota(m.quota)}`,
      );
    }
  }

  if (entries.some((m) => m.quota.partial_5h || m.quota.partial_weekly)) {
    lines.push('* partial mean across accounts reporting that window.');
  }

  return lines.join('\n');
}
