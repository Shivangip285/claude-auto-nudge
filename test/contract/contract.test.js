'use strict';
// Contract tests against the REAL Claude Code binary (not a fake claude), using a fake local Anthropic API.
// Run with:  CONTRACT_CLAUDE=/path/to/claude npm run test:contract
// They pin the parts of Claude Code's stream-json protocol that claude-auto-nudge depends on:
//   - `system/api_retry` events, - control_request "interrupt" + its control_response, - user messages on stdin.
//
// Limit: the fake API is reached via ANTHROPIC_BASE_URL, and Claude Code does not run its first-byte deadline
// (and so does not emit the `no_response` block) on such "gateway" connections. We use API_TIMEOUT_MS to force
// an unanswered request to be retried instead. The `no_response` block itself is NOT covered here.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');
const { startFakeApi } = require('./fake-api');

const CLAUDE = process.env.CONTRACT_CLAUDE;
const skip = CLAUDE ? false : 'set CONTRACT_CLAUDE to the path of the real claude binary to run contract tests';
const BIN = path.join(__dirname, '..', '..', 'bin', 'claude-nudge.js');

function userLine(text) {
  return JSON.stringify({ type: 'user', message: { role: 'user', content: [{ type: 'text', text }] } }) + '\n';
}

async function runSession({ stdioMode = 'cancel', dryRun = false, hangStreams = 2, waitMs = 70000 } = {}) {
  const api = await startFakeApi({ hangStreams, replyText: 'CONTRACT_OK' });
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nudge-contract-'));
  const logFile = path.join(dir, 'log');
  const cfgFile = path.join(dir, 'cfg.json');
  fs.writeFileSync(cfgFile, JSON.stringify({ graceMs: 1000, idleMs: 0, cooldownMs: 3000, retryMinDelayMs: 100, notify: false, stdioMode, logFile }));
  const env = {
    ...process.env,
    HOME: dir,
    USERPROFILE: dir,
    CLAUDE_CONFIG_DIR: path.join(dir, '.claude'),
    ANTHROPIC_BASE_URL: api.url,
    ANTHROPIC_API_KEY: 'sk-ant-api03-dummy',
    API_TIMEOUT_MS: '4000',
    DISABLE_TELEMETRY: '1',
    CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
    DISABLE_AUTOUPDATER: '1',
  };
  const args = [BIN, '--nudge-config', cfgFile, ...(dryRun ? ['--nudge-dry-run'] : []), CLAUDE, '-p', '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose'];
  const child = spawn(process.execPath, args, { env, stdio: ['pipe', 'pipe', 'pipe'] });
  let out = '';
  let err = '';
  child.stdout.on('data', (d) => (out += d));
  child.stderr.on('data', (d) => (err += d));
  child.stdin.write(userLine('start'));
  const started = Date.now();
  await new Promise((resolve) => {
    const iv = setInterval(() => {
      if (out.includes('CONTRACT_OK') || Date.now() - started > waitMs) { clearInterval(iv); resolve(); }
    }, 500);
  });
  child.stdin.end();
  await new Promise((resolve) => { const k = setTimeout(() => { child.kill(); resolve(); }, 8000); child.on('close', () => { clearTimeout(k); resolve(); }); });
  api.close();
  const log = fs.existsSync(logFile) ? fs.readFileSync(logFile, 'utf8') : '';
  return { out, err, log, requests: api.requests.filter((r) => r.stream) };
}

const lines = (out) => out.split('\n').filter(Boolean);

test('real Claude Code: stalled request -> api_retry event -> interrupt + "continue" -> recovers', { skip, timeout: 120000 }, async () => {
  const r = await runSession({ stdioMode: 'cancel' });

  // 1. protocol hygiene: everything the editor would see is valid JSON and never mentions our request ids
  for (const l of lines(r.out)) JSON.parse(l);
  assert.doesNotMatch(r.out, /claude-nudge-/);

  // 2. the api_retry event has the fields we rely on
  const retry = lines(r.out).map((l) => JSON.parse(l)).find((m) => m.type === 'system' && m.subtype === 'api_retry');
  assert.ok(retry, `expected a system/api_retry event; stderr: ${r.err.slice(0, 300)}`);
  assert.strictEqual(typeof retry.attempt, 'number');
  assert.strictEqual(typeof retry.retry_delay_ms, 'number');
  assert.ok('error_status' in retry);

  // 3. our wrapper saw it, nudged, and real Claude answered our interrupt (we swallowed that response)
  assert.match(r.log, /api_retry attempt=/);
  assert.match(r.log, /nudge \(stdio cancel\)/);
  assert.match(r.log, /swallowed control_response for our interrupt/);

  // 4. Claude accepted the injected user message and made a fresh API request containing it
  assert.ok(r.requests.length >= 3, `expected >=3 streaming requests, saw ${r.requests.length}`);
  assert.match(r.requests[r.requests.length - 1].body, /continue/);

  // 5. the session recovered: an assistant message arrived
  assert.match(r.out, /CONTRACT_OK/);
});

test('real Claude Code: queue mode (no interrupt) is accepted too', { skip, timeout: 120000 }, async () => {
  const r = await runSession({ stdioMode: 'queue' });
  assert.match(r.log, /nudge \(stdio queue\)/);
  assert.doesNotMatch(r.log, /swallowed control_response/); // no interrupt was sent
  // Informational: whether a queued message actually unblocks a stalled request is what this test observes.
  // Do not assert recovery here; record the behaviour for the maintainers.
  console.log(`queue mode recovered: ${/CONTRACT_OK/.test(r.out)}; streaming requests seen: ${r.requests.length}`);
});

test('real Claude Code: dry run changes nothing', { skip, timeout: 90000 }, async () => {
  const r = await runSession({ dryRun: true, hangStreams: 99, waitMs: 20000 });
  assert.match(r.log, /DRY RUN: would nudge/);
  assert.doesNotMatch(r.out, /CONTRACT_OK/);
});
