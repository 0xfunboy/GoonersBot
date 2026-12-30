import { existsSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { it, expect } from 'vitest';
import { speechPcmWindow } from '../src/providers/voice/ffmpeg.js';
import { runProcessChecked } from '../src/utils/process.js';

const ffmpeg = '/usr/bin/ffmpeg';
it.skipIf(!existsSync(ffmpeg))(
  'keeps processing an Opus recording across packet timestamp gaps',
  async () => {
    const dir = await mkdtemp(join(tmpdir(), 'gb-window-'));
    const input = join(dir, 'gap.ogg');
    try {
      // A 20 ms timestamp gap after the first second used to trigger premature EOF.
      await runProcessChecked(
        ffmpeg,
        [
          '-nostdin',
          '-loglevel',
          'error',
          '-f',
          'lavfi',
          '-i',
          'anullsrc=r=48000:cl=mono',
          '-t',
          '3',
          '-af',
          'asetpts=PTS+gte(T\\,1)*0.02/TB',
          '-c:a',
          'libopus',
          input,
        ],
        { timeoutMs: 5000 },
        'ffmpeg',
      );
      const signal = new AbortController().signal;
      const first = await speechPcmWindow(ffmpeg, input, 0, 2000, 5000, signal, true);
      expect(first.length).toBe(2000 * 32 + 2);
      const last = await speechPcmWindow(ffmpeg, input, 2000, 2000, 5000, signal, true);
      expect(last.length).toBeGreaterThan(900 * 32);
      expect(last.length).toBeLessThan(1100 * 32);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  },
  20000,
);
