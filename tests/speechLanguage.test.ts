import { writeFile } from 'node:fs/promises';
import { expect, it, vi } from 'vitest';
import type { VoiceConfig } from '../src/config/index.js';
import { SttProvider } from '../src/providers/voice/stt.js';

const calls = vi.hoisted(() => [] as string[]);
vi.mock('../src/providers/voice/ffmpeg.js', () => ({
  speechPcmWindow: async () => {
    const pcm = Buffer.alloc(64_000);
    for (let i = 0; i < pcm.length; i += 4) pcm.writeInt16LE(1024, i);
    return pcm;
  },
}));
vi.mock('../src/utils/process.js', () => ({
  runProcessChecked: async (_bin: string, args: string[]) => {
    const language = args[args.indexOf('-l') + 1]!;
    calls.push(language);
    const file = args[args.indexOf('-of') + 1] + '.json';
    await writeFile(
      file,
      JSON.stringify({
        result: { language: language === 'auto' ? 'es' : language },
        transcription: [{ text: 'Buenos días', offsets: { from: 0, to: 1900 } }],
      }),
    );
  },
}));

it('uses the per-request Whisper flag, including auto, without changing the configured default', async () => {
  const provider = new SttProvider({
    enabled: true,
    language: 'en',
    timeoutMs: 1000,
    whisperBin: '/mock/whisper',
    whisperModel: 'mock',
    threads: 1,
  } as VoiceConfig['stt']);
  const audio = Buffer.from('mock');
  await provider.transcribeDetailed(audio, { source: 'current', language: 'it' });
  const auto = await provider.transcribeDetailed(audio, { source: 'current', language: 'auto' });
  expect(auto.language).toBe('es');
  await provider.transcribeDetailed(audio, { source: 'current' });
  expect(calls).toEqual(['it', 'auto', 'en']);
  const remote = vi.fn();
  expect(
    await provider.transcribeDetailed(audio, { source: 'current', remote, language: 'es' }),
  ).toMatchObject({ status: 'unsupported', attempts: 0 });
  expect(remote).not.toHaveBeenCalled();
});
