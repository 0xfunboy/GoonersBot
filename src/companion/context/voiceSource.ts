interface VoiceSource {
  replyExcluded?: boolean;
  request: string;
  reply?: string;
  latest?: string;
  source?: string;
  proposed?: string;
  dependency?: string;
}

// These cues only resolve a source AFTER a TTS operation was authorized. They never dispatch it.
const readAloud =
  /\b(?:leggi(?:mi|lo|la|melo|mela)?|legger(?:e|mi|lo|la|melo|mela)|vocalizza(?:mi|lo|la)?|(?:manda|invia)(?:mi|lo|la|melo|mela)?\b.{0,60}\bvocale|read|speak|say|l[eé]e(?:me|lo|la|melo|mela)?)\b/iu;
const transform =
  /\b(?:riassum\w*|sintetizz\w*|rispondi\w*|traduc\w*|spieg\w*|summari[sz]\w*|translate|explain|resume|responde|traduce)\b/iu;
const previous = /\b(?:precedente|previous|last|latest|anterior|[uú]ltim[oa])\b/iu;

/** Resolve verbatim Telegram data separately from the model's bounded intent preview. */
export function resolveVoiceSource(input: VoiceSource): string | undefined {
  if (input.replyExcluded) return;
  const dependency = input.dependency?.trim();
  if (dependency) return dependency;

  const request = input.request.trim();
  const reply = input.reply?.trim();
  const latest = input.latest?.trim();
  const proposed = input.proposed?.trim();
  const comparable = (text: string) =>
    text
      .replace(/^@\w+[,\s]*/u, '')
      .replace(/[.!?\s]+$/u, '')
      .toLowerCase();
  const instruction = comparable(request);
  const candidate = proposed && comparable(proposed) !== instruction ? proposed : undefined;
  const priorText = latest && comparable(latest) !== instruction ? latest : undefined;

  if (input.source === 'reply') return reply || undefined;
  if (input.source === 'latest') return priorText;

  // Preserve paragraphs and punctuation. Never treat a colon in the passage as a new command.
  // Do not split timestamps, ratios or URLs (including their ports).
  let separator = -1;
  for (const token of request.matchAll(/https?:\/\/\S+|\d{1,4}(?:[:：]\d+)+|[\n«“"：:]/giu)) {
    if (token[0].length === 1) {
      separator = token.index;
      break;
    }
  }
  const lead = separator < 0 ? request : request.slice(0, separator);
  if (transform.test(lead)) return candidate;
  if (readAloud.test(lead) || input.source === 'current') {
    if (separator >= 0) {
      const passage = request
        .slice(separator)
        .replace(/^[:：\n]\s*/u, '')
        .trim();
      const quote = passage.match(/^(?:«([\s\S]+)»|“([\s\S]+)”|"([\s\S]+)")[.!?]?$/u);
      const text = quote ? (quote[1] ?? quote[2] ?? quote[3]) : passage;
      if (text?.trim()) return text.trim();
    }
    if (input.source !== 'current') {
      if (reply) return reply;
      if (previous.test(lead)) return priorText;
    }
  }
  // With no usable source, ask for one instead of synthesizing the request itself.
  return candidate || (input.source === 'current' ? undefined : reply || undefined);
}

/** Recover a long TTS passage returned as a query without relaxing any tool's query limit. */
export function preserveVoiceQuery<
  T extends { tool: string; query?: string; args?: Record<string, unknown> },
>(call: T, ctx: import('zod').RefinementCtx): T {
  if (!call.query || call.query.length <= 2_000) return call;
  if (call.tool !== 'tts') {
    ctx.addIssue({ code: 'custom', path: ['query'], message: 'Query exceeds 2000 characters' });
    return call;
  }
  const normalized = { ...call };
  delete normalized.query;
  if (!call.args?.voiceText && !call.args?.sourceText && !call.args?.source) {
    normalized.args = { ...call.args, voiceText: call.query };
  }
  return normalized;
}
