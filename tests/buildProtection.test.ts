import { spawnSync } from 'node:child_process';
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

describe('isolated build protection', () => {
  it('refuses both a deployed dist and an indirect target without writing either', () => {
    const root = mkdtempSync(join(tmpdir(), 'release-'));
    try {
      mkdirSync(join(root, 'scripts'));
      const script = join(root, 'scripts/build.mjs');
      copyFileSync(resolve('scripts/build.mjs'), script);
      for (const indirect of [true, false]) {
        const runtime = join(root, indirect ? 'prod' : 'dist');
        mkdirSync(runtime);
        writeFileSync(join(runtime, 'main.js'), 'active');
        if (indirect) symlinkSync(runtime, join(root, 'dist'));
        const check = spawnSync(process.execPath, [script], { encoding: 'utf8' });
        expect(check.status).toBe(2);
        expect(check.stderr).toContain('Protected dist');
        expect(readFileSync(join(runtime, 'main.js'), 'utf8')).toBe('active');
        if (indirect) rmSync(join(root, 'dist'));
      }
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
