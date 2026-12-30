/** Legacy turns appended quoted material to authored text. Never use it to infer a speaker's traits. */
export function authoredText(raw?: string | null): string {
  return (
    (raw ?? '')
      .split(
        /\[(?:transcript of the replied audio\/video|media context|replied media transcript(?:\s*[—–-]\s*secondary context)?)\]\s*:/i,
        1,
      )[0]
      ?.trim() ?? ''
  );
}
