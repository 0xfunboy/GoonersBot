import { describe, it, expect } from 'vitest';
import { resolveVoiceSource } from '../src/companion/context/voiceSource.js';
describe('voice source boundaries', () => {
  const reply = 'a'.repeat(4090) + ' FINE.';
  it.each([
    'Leggimi il messaggio delle 16:35',
    'Leggi quello delle 10：40',
    'Leggimi la risposta a https://example.org/storia',
    'Leggimi il commento su https://example.org:8080/a:b',
  ])('preserves the reply for %s', (request) => {
    expect(resolveVoiceSource({ request, reply, proposed: 'preview' })).toBe(reply);
  });
  it('allows real passage delimiters after a timestamp', () => {
    expect(resolveVoiceSource({ request: 'Leggimi alle 16:35: ciao\nseconda riga', reply })).toBe(
      'ciao\nseconda riga',
    );
    expect(resolveVoiceSource({ request: 'Leggi:frase con i due punti: qui', reply })).toBe(
      'frase con i due punti: qui',
    );
  });
  it.each(['latest', 'reply', 'current', undefined])(
    'does not replace a blocked reply with %s or another result',
    (source) => {
      expect(
        resolveVoiceSource({
          request: 'Leggimi il messaggio',
          replyExcluded: true,
          source,
          latest: 'wrong',
          proposed: 'wrong',
          dependency: 'wrong',
        }),
      ).toBeUndefined();
    },
  );
});
