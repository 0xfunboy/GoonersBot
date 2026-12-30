import { describe, expect, it } from 'vitest';
import { speakableText, speechChunks } from '../src/providers/voice/speechText.js';

describe('complete Telegram readings', () => {
  it('keeps the first and last words of a long comment and preserves every word in order', () => {
    const base = Array.from({ length: 620 }, (_, i) => 'parola' + i).join(' ');
    const text = base.slice(0, 4080) + ' chiusura esatta';
    expect(text).toHaveLength(4096);
    const parts = speechChunks(text, 600);
    expect(parts.length).toBeGreaterThan(6);
    expect(parts.every((part) => part.length <= 600)).toBe(true);
    expect(parts.join(' ')).toBe(text);
  });
  it('uses a sentence boundary when one is available', () => {
    const a = 'Una frase abbastanza lunga.';
    const b = 'Ecco la seconda frase.';
    expect(speechChunks(a + ' ' + b, 40)).toEqual([a, b]);
    expect(speechChunks('a'.repeat(600), 600)).toEqual(['a'.repeat(600)]);
    expect(speechChunks('a'.repeat(601), 600)).toEqual(['a'.repeat(600), 'a']);
  });
  it('keeps Unicode graphemes intact on hard breaks in an uninterrupted token', () => {
    const cluster = '👩🏽‍🚀';
    const text = cluster.repeat(87) + 'e\u0301'.repeat(60);
    const parts = speechChunks(text, 19);
    expect(
      parts.every(
        (part) => part.length <= 19 && new RegExp('^(?:' + cluster + '|e\u0301)+$', 'u').test(part),
      ),
    ).toBe(true);
    expect(parts.join('')).toBe(text);
  });
  it('removes only formatting, never the text inside comparisons', () => {
    expect(speakableText('<b>Nota</b> 2 < 3 e 5 > 4.\n\n@lettore https://example.com/fine')).toBe(
      'Nota 2 < 3 e 5 > 4. lettore',
    );
    expect(speakableText('https://example.com')).toBe('');
    expect(speechChunks('', 20)).toEqual([]);
    expect(() => speechChunks('hello', 0)).toThrow();
  });
});
