import { accessSync, constants, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';

export interface TinyAsrInstallation {
  bin: string;
  directory: string;
  version: string;
}

export function usableVoiceFile(path: string, executable = false): boolean {
  try {
    const stat = statSync(path);
    if (!stat.isFile() || !stat.size) return false;
    accessSync(path, executable ? constants.X_OK : constants.R_OK);
    return true;
  } catch {
    return false;
  }
}

/** Only an installation that the installer finished publishing can become active. */
export function findTinyAsr(directory: string): TinyAsrInstallation | undefined {
  const bin = join(directory, 'tinyasr-cli');
  const required = ['en-es-it-pt.tzf', 'silero_vad.onnx', 'tinylid.bin'];
  if (
    !usableVoiceFile(bin, true) ||
    !required.every((name) => usableVoiceFile(join(directory, name)))
  )
    return;
  try {
    const stamp = join(directory, 'VERSION');
    if (!usableVoiceFile(stamp) || statSync(stamp).size > 65) return;
    const version = readFileSync(stamp, 'ascii').trim();
    if (/^[a-f0-9]{64}$/.test(version)) return { bin, directory, version };
  } catch {
    return;
  }
}
