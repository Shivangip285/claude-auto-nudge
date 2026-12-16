'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');
const { buildLines } = require('../src/stdio');
const { DEFAULTS } = require('../src/config');

const BIN = path.join(__dirname, '..', 'bin', 'claude-nudge.js');
const FAKE_JS = path.join(__dirname, 'fake-claude-stream.js');

function fakeClaude(dir) {
  if (process.platform !== 'win32') return FAKE_JS;
  const shim = path.join(dir, 'fake-claude-stream.cmd');
  fs.writeFileSync(shim, `@echo off\r\n"${process.execPath}" "${FAKE_JS}" %*\r\n`);
  return shim;
}

// Mimics VS Code: <wrapper> <claudePath> --output-format stream-json --input-format stream-json
function runPanel({ cfg = {}, flags = [], send = ['start'], waitMs = 25000 } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nudge-stdio-'));
  const logFile = path.join(dir, 'log');
  const cfgFile = path.join(dir, 'cfg.json');
  fs.writeFileSync(cfgFile, JSON.stringify({ graceMs: 1500, idleMs: 0, cooldownMs: 3000, retryMinDelayMs: 1000, logFile, notify: false, ...cfg }));
  return new Promise((resolve) => {
    const p = spawn(process.execPath, [BIN, '--nudge-config', cfgFile, ...flags, fakeClaude(dir), '--output-format', 'stream-json', '--input-format', 'stream-json', '--verbose'], { stdio: ['pipe', 'pipe', 'pipe'] });
    let out = '';
    let err = '';
    p.stdout.on('data', (d) => (out += d));
    p.stderr.on('data', (d) => (err += d));
    for (const text of send) p.stdin.write(JSON.stringify({ type: 'user', message: { role: 'user', content: text } }) + '\n');
    const killer = setTimeout(() => p.kill(), waitMs);
    p.on('close', (code) => {
      clearTimeout(killer);
      resolve({ code, out, err, log: fs.existsSync(logFile) ? fs.readFileSync(logFile, 'utf8') : '' });
    });
  });
}

test('buildLines: cancel mode interrupts first, queue mode only sends the message', () => {
  const cancel = buildLines({ ...DEFAULTS, stdioMode: 'cancel' }, 1).map((l) => JSON.parse(l.line));
  assert.strictEqual(cancel[0].type, 'control_request');
  assert.strictEqual(cancel[0].request.subtype, 'interrupt');
  assert.match(cancel[0].request_id, /^claude-nudge-/);
  assert.strictEqual(cancel[1].type, 'user');
  assert.strictEqual(cancel[1].message.content[0].text, 'continue');
  const queue = buildLines({ ...DEFAULTS, stdioMode: 'queue' }, 1).map((l) => JSON.parse(l.line));
  assert.strictEqual(queue.length, 1);
  assert.strictEqual(queue[0].type, 'user');
});

test('panel stall: api_retry with a long wait is interrupted and nudged; output stays clean', { timeout: 40000 }, async () => {
  const r = await runPanel();
  assert.match(r.out, /RESUMED interrupted=true got=continue/);
  assert.strictEqual(r.code, 0);
  assert.match(r.log, /api_retry attempt=1\/1/);
  assert.match(r.log, /nudge \(stdio cancel\)/);
  // protocol hygiene: the editor never sees our request id, and every stdout line is valid JSON
  assert.doesNotMatch(r.out, /claude-nudge-/);
  for (const line of r.out.split('\n').filter(Boolean)) JSON.parse(line);
  assert.match(r.out, /"subtype":"init"/); // pass-through of claude's own output
});

test('panel stall, queue mode: no interrupt is sent', { timeout: 40000 }, async () => {
  const r = await runPanel({ flags: ['--nudge-mode', 'queue'] });
  assert.match(r.out, /RESUMED interrupted=false got=continue/);
});

test('dry run in the panel: logs but sends nothing', { timeout: 40000 }, async () => {
  const r = await runPanel({ flags: ['--nudge-dry-run'], waitMs: 9000 });
  assert.doesNotMatch(r.out, /RESUMED/);
  assert.match(r.log, /DRY RUN: would nudge \(stdio/);
});

test('short retries (below retryMinDelayMs) are left alone', { timeout: 40000 }, async () => {
  const r = await runPanel({ cfg: { retryMinDelayMs: 900000 }, waitMs: 9000 });
  assert.doesNotMatch(r.out, /RESUMED/);
  assert.doesNotMatch(r.log, /nudge \(stdio/);
});

test('a user message sent by the editor during a stall is passed through and counts as the user acting', { timeout: 40000 }, async () => {
  const r = await runPanel({ send: ['start', 'manual nudge'] });
  assert.match(r.out, /RESUMED interrupted=false got=manual nudge/);
  assert.doesNotMatch(r.log, /nudge \(stdio/);
});
