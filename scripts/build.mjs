// Treat only explicitly marked local builds as a cache. Deployments remain immutable.
import { lstatSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';

const root = fileURLToPath(new URL('../', import.meta.url));
const dir = join(root, 'dist');
const marker = join(dir, '.development-build');
const info = lstatSync(dir, { throwIfNoEntry: false });
if (
  info &&
  (!info.isDirectory() ||
    (readdirSync(dir).length &&
      !(
        lstatSync(marker, { throwIfNoEntry: false })?.isFile() &&
        readFileSync(marker, 'utf8') === 'development\n'
      )))
) {
  console.error(
    'Protected dist. Use pnpm verify:release for an isolated build. Preserve the deployed directory.',
  );
  process.exit(2);
}
if (!info) mkdirSync(dir);
if (!lstatSync(marker, { throwIfNoEntry: false })) {
  writeFileSync(marker, 'development\n', { flag: 'wx', mode: 0o600 });
}
const compiler = fileURLToPath(import.meta.resolve('typescript/bin/tsc'));
const build = spawnSync(process.execPath, [compiler, '-p', 'tsconfig.json'], {
  cwd: root,
  stdio: 'inherit',
});
if (build.error) throw build.error;
process.exitCode = build.status ?? 1;
