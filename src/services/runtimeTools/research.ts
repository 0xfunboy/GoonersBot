import type { ToolExecutionContext, AgentToolRegistry } from '../../agent/index.js';
import { extractUrls } from '../../providers/media/linkMedia/url.js';
import { extractPageAuditUrl, summarizePageAudit } from '../../search/pageScanner.js';
import { renderPublicPage } from '../../search/renderedPage.js';
import type { RuntimeData, AgentRuntimeInput, AgentRuntimeDependencies } from './contracts.js';
import { failedOutput, toolQuery, stringArg } from './shared.js';

export function researchTools(
  deps: Pick<AgentRuntimeDependencies, 'config' | 'grounding' | 'news'>,
  input: AgentRuntimeInput,
) {
  return {
    web_search: async (toolCtx) => {
      const query = toolQuery(toolCtx, input.request);
      const search =
        stringArg(toolCtx, 'mode') === 'research'
          ? deps.grounding.research.bind(deps.grounding)
          : deps.grounding.groundWeb.bind(deps.grounding);
      const result = await search(
        query,
        input.language,
        input.quotaBypass ? undefined : input.context.chatId,
        toolCtx.signal,
      );
      if (!result)
        return failedOutput(
          'No verified web result was available. The cause is not established; do not infer a timeout, exhausted quota or unavailable local service.',
        );
      return {
        // `summary` can end up in front of a user verbatim; `data` is only ever read by the
        // composer. The formatted block belongs in the second, because it opens with
        // instructions addressed to the model.
        summary: digestOf(result.block, result.sources),
        data: { kind: 'text', text: result.block } satisfies RuntimeData,
        evidence: result.sources.map((source) => ({ source })),
        confidence: result.sources.length ? 0.82 : 0.55,
        verified: result.sources.length > 0,
      };
    },

    page_scan: async (toolCtx) => {
      const requested =
        stringArg(toolCtx, 'url') ??
        dependencyEvidenceUrl(toolCtx) ??
        toolCtx.action.query?.trim() ??
        input.request;
      const url = extractPageAuditUrl(requested) ?? extractUrls(requested, 1)[0];
      if (!url) return failedOutput('La scansione richiede un singolo URL pubblico http(s).');
      if (stringArg(toolCtx, 'mode') === 'rendered') {
        const rendered = await renderPublicPage(
          url.toString(),
          {
            enabled: deps.config.env.COMPANION_RENDER_ENABLED,
            chromiumCommand: deps.config.env.COMPANION_CHROMIUM_COMMAND,
            sandboxCommand: deps.config.env.COMPANION_SANDBOX_COMMAND,
          },
          toolCtx.signal,
        );
        return {
          summary:
            `${rendered.page.title}\n${rendered.page.text}\nOsservato: ${rendered.inspectedAt}\nHTML SHA256: ${rendered.sourceSha256}\n${rendered.limitations.join('\n')}`.slice(
              0,
              12000,
            ),
          verified: true,
          data: {
            kind: 'image',
            buffer: rendered.screenshot,
            spoiler: false,
            generationAttempts: 0,
            qaVisionCalls: 0,
          },
          artifacts: [
            { kind: 'image', id: `rendered:${rendered.sourceSha256}`, mime: 'image/png' },
          ],
          evidence: [{ source: rendered.page.url, title: rendered.page.title }],
        };
      }
      const result = await deps.grounding.auditPage(
        url.toString(),
        input.quotaBypass ? undefined : input.context.chatId,
        toolCtx.signal,
      );
      if (!result) {
        return failedOutput(
          'La pagina non è stata analizzata: URL non raggiungibile, contenuto non HTML, limite o policy di rete.',
        );
      }
      return {
        summary: summarizePageAudit(result.audit),
        data: { kind: 'text', text: result.block } satisfies RuntimeData,
        evidence: [{ source: result.source, title: result.audit.title || undefined }],
        confidence: 1,
        verified: true,
      };
    },

    news: async (toolCtx) => {
      if (!deps.news) return failedOutput('News provider is not configured.');
      const query = toolQuery(toolCtx, input.request);
      const dynamicTerms = query
        .split(/[^\p{L}\p{N}]+/u)
        .map((term) => term.trim())
        .filter((term) => term.length >= 3)
        .slice(0, 12);
      const items = (await deps.news.ranked({ dynamicTerms })).slice(0, 5);
      if (items.length === 0) return failedOutput('No sufficiently recent news was available.');
      const summary = items
        .map((item) => `${item.title} — ${item.summary}`.slice(0, 1_500))
        .join('\n');
      return {
        summary,
        data: { kind: 'text', text: summary } satisfies RuntimeData,
        evidence: items.map((item) => ({ source: item.link, title: item.title })),
        confidence: 0.85,
        verified: true,
      };
    },

    image_lookup: async (toolCtx) => {
      if (!input.visual) return failedOutput('There is no visual input to identify.');
      const result = await deps.grounding.groundImage(
        {
          imageBuffer: input.visual.buffer,
          imageMime: input.visual.mime,
          question: input.request,
          language: input.language,
        },
        input.quotaBypass ? undefined : input.context.chatId,
        toolCtx.signal,
      );
      if (!result) return failedOutput('The visual could not be identified reliably.');
      return {
        summary: digestOf(result.block, result.sources),
        data: { kind: 'text', text: result.block } satisfies RuntimeData,
        evidence: result.sources.map((source) => ({ source })),
        confidence: 0.72,
        verified: true,
      };
    },
  } satisfies AgentToolRegistry;
}

/**
 * A short, instruction-free digest of a grounding block.
 *
 * Keeps what a reader could use - the findings and their links - and none of the framing the
 * model was given.
 */
function digestOf(block: string, sources: readonly string[]): string {
  const findings = block
    .split('\n')
    .filter((line) => line.trimStart().startsWith('- '))
    .slice(0, 4)
    .map((line) => line.trim());
  if (findings.length > 0) return findings.join('\n').slice(0, 1_200);
  return sources.length > 0
    ? sources.slice(0, 4).join('\n')
    : 'Verified results were retrieved for this question.';
}

/** Resolve a planner binding from verified upstream evidence, never from generated prose. */
function dependencyEvidenceUrl(toolCtx: ToolExecutionContext): string | undefined {
  for (const output of toolCtx.dependencies.values()) {
    for (const evidence of output.evidence ?? []) {
      const candidate = extractUrls(evidence.source, 1)[0];
      if (candidate) return candidate.toString();
    }
  }
  return undefined;
}
