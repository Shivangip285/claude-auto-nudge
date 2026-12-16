'use strict';
// End-to-end against REAL interactive Claude Code (the terminal UI) through claude-auto-nudge, inside a pty.
// A fake local API withholds response headers for two attempts. API_TIMEOUT_MS triggers retries even on older Claude
// Code versions; keeping the second attempt stalled gives the wrapper time to detect the retry status and recover.
//   CONTRACT_CLAUDE=/path/to/claude npm run test:contract
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');
const { startFakeApi } = require('./fake-api');
const { stripAnsi } = require('../../src/detect');

const CLAUDE = process.env.CONTRACT_CLAUDE;
const skip = CLAUDE ? false : 'set CONTRACT_CLAUDE to the path of the real claude binary';
const BIN = path.join(__dirname, '..', '..', 'bin', 'claude-nudge.js');

function getVersion(bin) {
  const output = execFileSync(bin, ['--version'], { encoding: 'utf8' });
  const match = output.match(/\b(\d+)\.(\d+)\.(\d+)\b/);
  assert.ok(match, `could not parse Claude Code version from: ${output.trim()}`);
  return match.slice(1).map(Number);
}

function hasPersistentStallHint([major, minor, patch]) {
  return major > 2 || (major === 2 && (minor > 1 || (minor === 1 && patch >= 185)));
}

const persistentHint = CLAUDE ? hasPersistentStallHint(getVersion(CLAUDE)) : false;

async function interactive(mode) {
  const pty = require('@lydell/node-pty');
  const api = await startFakeApi({
    hangStreams: 1,
    replyText: 'CONTRACT_OK',
    hangMode: persistentHint ? 'after-headers' : 'silent',
  });
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'nudge-int-'));
  const work = path.join(home, 'work');
  const cfgDir = path.join(home, '.claude');
  fs.mkdirSync(work);
  fs.mkdirSync(cfgDir);
  const key = 'sk-ant-api03-dummydummydummydummydummy';
  const projectPath = fs.realpathSync(work);
  const seed = JSON.stringify({ hasCompletedOnboarding: true, theme: 'dark', customApiKeyResponses: { approved: [key.slice(-20)], rejected: [] }, projects: { [projectPath]: { hasTrustDialogAccepted: true, allowedTools: [] } } });
  fs.writeFileSync(path.join(cfgDir, '.claude.json'), seed);
  fs.writeFileSync(path.join(home, '.claude.json'), seed);
  const logFile = path.join(home, 'nudge.log');
  const cfgFile = path.join(home, 'nudge.json');
  fs.writeFileSync(cfgFile, JSON.stringify({ graceMs: 8000, idleMs: 2000, cooldownMs: 20000, mode, logFile, notify: false, debug: true }));
  const env = { ...process.env, HOME: home, USERPROFILE: home, CLAUDE_CONFIG_DIR: cfgDir, ANTHROPIC_BASE_URL: api.url, ANTHROPIC_API_KEY: key, API_TIMEOUT_MS: '15000', DISABLE_TELEMETRY: '1', CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1', DISABLE_AUTOUPDATER: '1', TERM: 'xterm-256color' };
  const term = pty.spawn(process.execPath, [BIN, '--nudge-config', cfgFile, '--nudge-claude', CLAUDE], { name: 'xterm-256color', cols: 120, rows: 40, cwd: projectPath, env });
  let raw = '';
  term.onData((d) => (raw += d));
  setTimeout(() => term.write('say hi'), 8000);
  setTimeout(() => term.write('\r'), 9000);
  const started = Date.now();
  await new Promise((resolve) => {
    const iv = setInterval(() => {
      if (/CONTRACT_OK/.test(stripAnsi(raw)) || Date.now() - started > 150000) { clearInterval(iv); resolve(); }
    }, 1000);
  });
  term.kill();
  api.close();
  const log = fs.existsSync(logFile) ? fs.readFileSync(logFile, 'utf8') : '';
  return { screen: stripAnsi(raw), log, streams: api.requests.filter((r) => r.stream).length };
}

test('real interactive Claude Code: adapts to the retry status available in this CLI version', { skip, timeout: 200000 }, async () => {
  const r = await interactive('cancel');
  if (!persistentHint) {
    assert.match(r.log, /debug candidate chunk:.*Retrying in \d+s/, `older CLI should expose only its brief retry countdown:\n${r.log}`);
    assert.doesNotMatch(r.log, /nudge \(cancel\)/, 'a one-second retry should not be interrupted');
    assert.match(r.screen, /CONTRACT_OK/, 'the automatic retry should recover without a nudge');
    assert.ok(r.streams >= 2, `a retry request should follow the timeout; saw ${r.streams}`);
    return;
  }
  assert.match(r.log, /banner episode started/, `the wrapper should detect the real retry status; terminal output:\n${r.screen.slice(-4000)}\nlog:\n${r.log}`);
  assert.match(r.log, /nudge \(cancel\)/, `the retry status should persist through the grace period; terminal output:\n${r.screen.slice(-4000)}\nlog:\n${r.log}`);
  assert.match(r.screen, /CONTRACT_OK/, 'the session should recover after the nudge');
  assert.ok(r.streams >= 3, `a fresh API request should follow the nudge; saw ${r.streams}`);
  // Esc restores the interrupted prompt into the input box; Ctrl+U must have cleared it so we do not send "say hicontinue".
  assert.doesNotMatch(r.screen, /say hicontinue/);
});
