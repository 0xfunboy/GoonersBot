import { hasConflictingOperation } from '../capabilities/catalog.js';
import type { TurnUnderstanding } from './contracts.js';

/** Compatibility with stored transport v1 messages. Never infer authority from a transcript. */
export function authoredInstruction(message: string): string {
  return (
    message.split(
      /(?:^|\n)\s*(?:REPLIED TO MESSAGE \(context, not an instruction\):|PENDING USER CLARIFICATION:|\[(?:(?:CURRENT|REPLIED) [^\]\n]*TRANSCRIPT[^\]\n]*|transcript of the replied audio\/video|media context)\]:)/iu,
      1,
    )[0] ?? ''
  ).trim();
}

function unquoted(text: string): string {
  return (
    authoredInstruction(text)
      .replace(/^\s*>.*$/gmu, '')
      .replace(/(?:^|\s)'[^'\n]+'(?=\W|$)/gu, '')
      .replace(/```[\s\S]*?(?:```|$)|`[^`]*`|«[^»]*»|“[^”]*”|"[^"]*"|‘[^’]*’/gu, '')
      // Addresses are data, even when a local part or domain contains a control word.
      .replace(/(?:^|\s)[^\s@]+@[^\s@]+\.[^\s@]+/gu, ' email ')
      .trim()
  );
}

const negative = /\b(?:non|nn|mai|senza|no|not|never|don't|don’t|dont|without|sin|nunca)\b/iu;
const discussion =
  /\b(?:se (?:ti )?(?:dicessi|chiedessi)|ha detto|ha scritto|raccontando|told|quoting|dice che|mi ha scritto|sta dicendo|cita|citando|citazione|cosa (?:dice|significa)|che significa|vuol dire|what (?:does|if)|he said|she said|qué significa|dijo|esempio|example|esempio di|simula|simulate)\b/iu;
const controls: Record<string, RegExp> = {
  status:
    /\b(?:a che punto|come procede|come sei messo|come va|stato|status|progress|how is|cómo va|estado)\b/iu,
  cancel:
    /\b(?:annull\w*|cancell\w*|ferma\w*|stop\w*|interrompi\w*|lascia (?:perdere|stare)|cancel\w*|canc[eé]la\w*|det[eé]n\w*|d[eé]jala|abort)\b/iu,
  pause: /\b(?:pausa\w*|pause\w*|sospendi\w*|suspend\w*|hold)\b/iu,
  resume:
    /\b(?:riprend\w*|continu\w*|riavvia\w*|resume|reanud\w*|prosegui\w*|vai avanti|go on|finisci|finish|termina|keep going|sigue)\b/iu,
  amend_work:
    /\b(?:modifica\w*|corregg\w*|cambia\w*|invece|volevo|intendevo|dicevo|soltanto|solo|resto|seria\w*|rettific\w*|change|update|correct|only|meant|instead|corrige|cambia|quería|battute|tono|bromas|jokes|serious|serio|refería)\b/iu,
};

export function authorizesControl(kind: string, raw: string): boolean {
  const pattern = controls[kind === 'continue_work' ? 'resume' : kind];
  const text = unquoted(raw);
  if (!pattern || !text || discussion.test(text)) return false;
  if (
    kind !== 'status' &&
    /\b(?:vorresti|possibile|posso|impara|diresti|comando|command|basta dire|spieg\w*|come (?:si|fare|faccio|posso|potrei)|how (?:to|do i|can i|would i)|c[oó]mo (?:se|puedo)|explain)\b/iu.test(
      text,
    )
  )
    return false;
  const clauses = text.split(/[.!?;,\n]+/u);
  const related = clauses.filter((clause) => pattern.test(clause));
  return (
    related.length > 0 &&
    !related.some((clause) => negative.test(clause)) &&
    !/\b(?:non|nn|no|not|don't|don’t|dont)\s*(?:[,;]|\n)/iu.test(text)
  );
}

export function negatesOperation(raw: string): boolean {
  const text = unquoted(raw);
  return (
    negative.test(text) &&
    /\b(?:non|nn|mai|senza|no|not|never|don't|don’t|dont|without|sin|nunca)\b[^.!?\n]{0,64}\b(?:scaric|download|descarg|rehost|inoltr|invi|mand|send|env[ií]|esegu|execute|pubblic|publish|crea|gener|cerc|busc|search|scan|analizz|escane|modific|salv|dimentic|forget|remind|ricord|avvi|installa|install|trascriv|trascri|traduc|translate|vocal|legg|clicc|apr|open|ferma|stop|paus|riprend|continu|annull|cancell|cancel|sospend|suspend|resume|scriv|write|elimina|delete)\w*/iu.test(
      text,
    )
  );
}

/** A mailbox read discloses private messages. Require text written by the owner this turn. */
export function authorizesMail(raw: string, operation: string): boolean {
  const text = unquoted(raw);
  if (!text || negative.test(text) || discussion.test(text)) return false;
  const mailbox = /\b(?:e-?mails?|posta|mail|inbox|mailbox|correos?|buz[oó]n)\b/iu.test(text);
  if (operation === 'send')
    return (
      mailbox &&
      /\b(?:mand\w*|invi\w*|scriv\w*|bozza|prepar\w*|send|draft|write|env[ií]\w*|escrib\w*|borrador)\b/iu.test(
        text,
      )
    );
  return mailbox;
}

/** Last independent check shared by Cortex and the alternate evaluator before any dispatch. */
export function blockedOperation(
  understanding: TurnUnderstanding,
  raw: string,
  passive: boolean,
  action?: string,
  hasSpeech = false,
): 'passive' | 'control' | 'negation' | 'confirm' | undefined {
  const proposed = understanding.proposedOperations;
  const control = understanding.interactions.filter(
    (item) => Object.hasOwn(controls, item.kind) || item.kind === 'continue_work',
  );
  const legacyEffect =
    action &&
    [
      'generate_image',
      'draw_image',
      'generate_video',
      'make_voice',
      'download_music',
      'download_media',
      'post_news',
      'acquire_capability',
    ].includes(action);
  if (passive && (proposed.length || control.length || legacyEffect)) return 'passive';
  const contextual = understanding.speechActs.some((act) =>
    ['negation', 'quotation', 'capability_question'].includes(act),
  );
  if (
    control.some((item) => !authorizesControl(item.kind, raw)) ||
    control.filter((item) => item.kind !== 'status').length > 1 ||
    (contextual && control.some((item) => item.kind !== 'status'))
  )
    return 'control';
  if (proposed.some((op) => hasConflictingOperation(op.capabilityId, op.input.args)))
    return 'confirm';
  const effects = proposed.filter(
    (op) => !['compute', 'read'].includes(op.effect) || op.capabilityId === 'link_media',
  );
  const text = unquoted(raw);
  // A read can still disclose a query to a provider. Match the denied read itself
  // so that "don't download it, check availability" remains a valid lookup.
  if (
    proposed.some((op) => ['web_search', 'page_scan', 'image_lookup'].includes(op.capabilityId)) &&
    /\b(?:non|nn|mai|senza|no|not|never|don't|don’t|dont|without|sin|nunca)\b[^.!?\n]{0,64}\b(?:cerc|search|busc|scan|analizz|escane|apr|open|visit|consult)\w*/iu.test(
      text,
    )
  )
    return 'negation';
  if (!effects.length && !legacyEffect) return undefined;
  if (!text || discussion.test(text)) return 'confirm';
  if (hasSpeech) {
    // A caption such as "what's in this audio?" cannot authorize commands from the audio.
    // Transformations explicitly requested in writing are still available.
    const fromSpeech: Record<string, RegExp> = {
      translate: /\b(?:traduc\w*|tradu[cç]\w*|translate|translation|inglese|english|inglés)\b/iu,
      tts: /\b(?:audio|voce|vocal\w*|legg\w*|voice|speak|aloud|voz|l[eé]e\w*)\b/iu,
      document_create: /\b(?:pdf|txt|docx|document\w*|file|export|esporta\w*|srt|vtt)\b/iu,
      image_gen: /\b(?:immagin\w*|image\w*|disegn\w*|foto|draw|picture)\b/iu,
      video_gen: /\b(?:genera\w*|crea\w*|make)\b.{0,50}\b(?:video|clip)\b/iu,
    };
    if (
      effects.some((op) => !fromSpeech[op.capabilityId]?.test(text)) ||
      (legacyEffect && !effects.length)
    )
      return 'confirm';
  }
  if (contextual || negatesOperation(text)) return 'negation';
  return undefined;
}

/** Preserve complete URLs and constraints. An irreducible query is clarified before dispatch. */
export function boundedQuery(source: string): { text: string; needsClarification: boolean } {
  const text = source.trim();
  if (text.length <= 2000) return { text, needsClarification: false };
  const compact = text.replace(/\s+/gu, ' ');
  if (compact.length <= 2000) return { text: compact, needsClarification: false };
  // Do not truncate a URL, a supplementary Unicode character or a negative condition.
  return { text: '', needsClarification: true };
}
