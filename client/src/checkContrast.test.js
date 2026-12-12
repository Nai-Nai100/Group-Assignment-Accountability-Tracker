import { describe, expect, test } from 'vitest';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

// Issue #32 (RC-09): scripts/check-contrast.js passes on the real theme tokens and fails when a token is too light.
const repoRoot = resolve(__dirname, '../..');
const runCheck = (...args) => spawnSync(process.execPath, ['scripts/check-contrast.js', ...args], { cwd: repoRoot, encoding: 'utf8' });

describe('check-contrast.js', () => {
  test('both themes meet WCAG 2.1 AA contrast', () => {
    const result = runCheck();
    expect(result.stdout).toContain('All pairs meet WCAG 2.1 AA in both themes.');
    expect(result.status).toBe(0);
  });

  test('a light muted text colour fails the check', () => {
    const css = readFileSync(join(repoRoot, 'client/src/index.css'), 'utf8');
    const changed = css.replace(/--muted:\s*[^;]+;/, '--muted: #8a9097;'); // first --muted is the light theme
    expect(changed).not.toBe(css);
    const file = join(mkdtempSync(join(tmpdir(), 'contrast-')), 'index.css');
    writeFileSync(file, changed);
    const result = runCheck(file);
    expect(result.stdout).toMatch(/FAIL .*--muted on --bg/);
    expect(result.status).toBe(1);
  });
});
