import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { AccessService, approvalPath } from '../src/services/access.js';

const paths: string[] = [];
const fresh = () => {
  const root = mkdtempSync(join(tmpdir(), 'approval-'));
  paths.push(root);
  return join(root, 'data', 'approved.json');
};
afterEach(() => {
  vi.restoreAllMocks();
  for (const root of paths.splice(0)) rmSync(root, { force: true, recursive: true });
});

describe('durable approvals', () => {
  it('anchors relative paths to the installation and preserves revocations across a cwd change', () => {
    const path = fresh();
    const relativePath = relative(fileURLToPath(new URL('../', import.meta.url)), path);
    const svc = new AccessService(relativePath, [-5], [41]);
    svc.approveUser(42);
    expect(svc.unapproveChat(-5)).toBe(true);
    expect(svc.unapproveUser(41)).toBe(true);
    vi.spyOn(process, 'cwd').mockReturnValue(tmpdir());
    expect(approvalPath(relativePath)).toBe(path);
    expect(new AccessService(relativePath, [-5], [41]).list()).toEqual({ chats: [], users: [42] });
    expect(statSync(path).mode & 0o777).toBe(0o600);
  });

  it('adopts an existing store and refuses to seed it after loss or corruption', () => {
    const path = fresh();
    mkdirSync(dirname(path));
    writeFileSync(path, JSON.stringify({ chats: [], users: [] }));
    const launch = () => new AccessService(path, [-5], [41]);
    expect(launch().list()).toEqual({ chats: [], users: [] });
    unlinkSync(path);
    expect(launch).toThrow(/Missing approval/);
    for (const text of ['{"chats":', 'null', '{}', '{"chats":[],"users":["42"]}']) {
      writeFileSync(path, text);
      expect(launch).toThrow(/approval store/);
      expect(readFileSync(path, 'utf8')).toBe(text);
    }
  });

  it('rejects a failed replacement without mutating memory or leaving partial files', () => {
    const path = fresh();
    const access = new AccessService(path, [-5], [41]);
    renameSync(path, path + '.backup');
    mkdirSync(path);
    const before = readdirSync(dirname(path));
    expect(() => access.approveChat(-7)).toThrow(/persist/);
    expect(() => access.unapproveUser(41)).toThrow(/persist/);
    expect(access.list()).toEqual({ chats: [-5], users: [41] });
    expect(readdirSync(dirname(path))).toEqual(before);
    expect(JSON.parse(readFileSync(path + '.backup', 'utf8'))).toEqual(access.list());
  });
});
