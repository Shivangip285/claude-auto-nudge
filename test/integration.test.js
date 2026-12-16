'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');

const skip = false;
const BIN = path.join(__dirname, '..', 'bin', 'claude-nudge.js');
const FAKE_JS = path.join(__dirname, 'fake-claude.js');
// On Windows, point at a .cmd shim so the cmd.exe resolution path is exercised too (like npm's claude.cmd).
function fakeClaude(dir) {
  if (process.platform !== 'win32') return FAKE_JS;
  const shim = path.join(dir, 'fake-claude.cmd');
  fs.writeFileSync(shim, `@echo off\r\n"${process.execPath}" "${FAKE_JS}" %*\r\n`);
  return shim;
}

function runWrapper(extraArgs, cfgOverrides = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nudge-'));
  const logFile = path.join(dir, 'log');
  const cfgFile = path.join(dir, 'cfg.json');
  fs.writeFileSync(cfgFile, JSON.stringify({ idleMs: 0, cooldownMs: 3000, minSightings: 2, logFile, ...cfgOverrides }));
  return new Promise((resolve) => {
    let out = '';
    const p = spawn(process.execPath, [BIN, '--nudge-config', cfgFile, '--nudge-claude', fakeClaude(dir), '--nudge-no-notify', ...extraArgs], { stdio: ['pipe', 'pipe', 'pipe'] });
    p.stdout.on('data', (d) => (out += d));
    p.stderr.on('data', (d) => (out += d));
    p.on('exit', (code) => resolve({ code, out, log: fs.existsSync(logFile) ? fs.readFileSync(logFile, 'utf8') : '' }));
  });
}

test('queue mode: stalled session is nudged and resumes', { skip, timeout: 60000 }, async () => {
  const r = await runWrapper(['--nudge-grace', '3', '--nudge-mode', 'queue']);
  assert.match(r.out, /RESUMED/);
  assert.strictEqual(r.code, 0);
  assert.match(r.log, /nudge \(queue\)/);
});

test('cancel mode: sends Esc before the message', { skip, timeout: 60000 }, async () => {
  const r = await runWrapper(['--nudge-grace', '3', '--nudge-mode', 'cancel']);
  assert.match(r.out, /GOT_ESC/);
  assert.match(r.out, /RESUMED/);
});

test('dry run: logs but sends nothing', { skip, timeout: 80000 }, async () => {
  const r = await runWrapper(['--nudge-grace', '3', '--nudge-dry-run']);
  assert.doesNotMatch(r.out, /RESUMED/);
  assert.match(r.out, /GAVE_UP/);
  assert.match(r.log, /DRY RUN: would nudge/);
});
