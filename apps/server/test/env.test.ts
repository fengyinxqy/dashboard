import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { AI_CONFIG_ENCRYPTION_ENV } from '@dashboard/shared';
import { afterEach, describe, expect, it } from 'vitest';
import {
  aiEncryptionKeyHint,
  checkAiEncryptionKey,
  LOCAL_ENV_FILES,
  loadLocalEnvFiles,
} from '../src/env';

const TEST_KEYS = [
  'ENV_TEST_FILE_ONLY',
  'ENV_TEST_LOCAL_ONLY',
  'ENV_TEST_SHARED',
  'ENV_TEST_PROCESS',
  'ENV_TEST_QUOTED',
] as const;

const tempDirs: string[] = [];

function makeTempDir(): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'dashboard-env-test-'));
  tempDirs.push(dir);
  return dir;
}

function clearTestEnv(): void {
  for (const key of TEST_KEYS) delete process.env[key];
}

afterEach(() => {
  clearTestEnv();
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

describe('loadLocalEnvFiles', () => {
  it('skips missing files and returns no env file names', () => {
    const dir = makeTempDir();
    expect(loadLocalEnvFiles(dir)).toEqual([]);
    expect(process.env.ENV_TEST_FILE_ONLY).toBeUndefined();
  });

  it('loads repo-root .env.local then .env with precedence process > .env.local > .env', () => {
    const dir = makeTempDir();
    writeFileSync(
      path.join(dir, '.env'),
      [
        'ENV_TEST_FILE_ONLY=from-env',
        'ENV_TEST_SHARED=from-env',
        'ENV_TEST_PROCESS=from-env',
        'ENV_TEST_QUOTED="quoted value"',
      ].join('\n'),
    );
    writeFileSync(
      path.join(dir, '.env.local'),
      ['ENV_TEST_LOCAL_ONLY=from-env-local', 'ENV_TEST_SHARED=from-env-local', 'ENV_TEST_PROCESS=from-env-local'].join('\n'),
    );
    process.env.ENV_TEST_PROCESS = 'from-process';

    expect(loadLocalEnvFiles(dir)).toEqual([...LOCAL_ENV_FILES]);
    expect(LOCAL_ENV_FILES).toEqual(['.env.local', '.env']);

    expect(process.env.ENV_TEST_FILE_ONLY).toBe('from-env');
    expect(process.env.ENV_TEST_LOCAL_ONLY).toBe('from-env-local');
    expect(process.env.ENV_TEST_SHARED).toBe('from-env-local');
    expect(process.env.ENV_TEST_PROCESS).toBe('from-process');
    expect(process.env.ENV_TEST_QUOTED).toBe('quoted value');
  });

  it('keeps an existing process env var untouched when files define the same key', () => {
    const dir = makeTempDir();
    writeFileSync(path.join(dir, '.env'), 'ENV_TEST_SHARED=from-env\n');
    process.env.ENV_TEST_SHARED = 'from-process';

    expect(loadLocalEnvFiles(dir)).toEqual(['.env']);
    expect(process.env.ENV_TEST_SHARED).toBe('from-process');
  });
});

describe('checkAiEncryptionKey', () => {
  it('reports missing, too_short and configured statuses', () => {
    expect(checkAiEncryptionKey({})).toEqual({ configured: false, status: 'missing' });
    expect(checkAiEncryptionKey({ [AI_CONFIG_ENCRYPTION_ENV]: '   ' })).toEqual({
      configured: false,
      status: 'missing',
    });
    expect(checkAiEncryptionKey({ [AI_CONFIG_ENCRYPTION_ENV]: 'short' })).toEqual({
      configured: false,
      status: 'too_short',
    });
    expect(checkAiEncryptionKey({ [AI_CONFIG_ENCRYPTION_ENV]: '123456789012345' })).toEqual({
      configured: false,
      status: 'too_short',
    });
    expect(checkAiEncryptionKey({ [AI_CONFIG_ENCRYPTION_ENV]: ' 1234567890123456 ' })).toEqual({
      configured: true,
      status: 'configured',
    });
  });

  it('hints contain only env var name and length requirement, never the secret value', () => {
    for (const status of ['missing', 'too_short'] as const) {
      const hint = aiEncryptionKeyHint(status);
      expect(hint).toContain(AI_CONFIG_ENCRYPTION_ENV);
      expect(hint).toContain('16');
      expect(hint).toContain('.env');
    }
  });
});
