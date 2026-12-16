#!/usr/bin/env node
'use strict';
// Reproduce a Claude Code stall on demand, with the REAL claude binary, and watch claude-auto-nudge recover it.
// Nothing leaves your machine: Claude Code is pointed at a fake local API that answers with response headers and
// then goes silent, exercising the persistent stream-stall hint shown by Claude Code 2.1.185 and later.
// It uses a throw-away config directory and a dummy API key, so your real Claude login and settings are untouched.
//
//   npm run demo                         terminal mode: runs `claude` through the nudger (type "say hi", press Enter)
//   npm run demo -- --serve [--port N]   only start the fake API (to test the VS Code panel, see README)
//   options: --claude <path>  --mode cancel|queue  --grace <seconds>  --hang after-headers|silent
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn, spawnSync } = require('child_process');
const { startFakeApi } = require('../test/contract/fake-api');

const args = process.argv.slice(2);
const opt = (name, def) => { const i = args.indexOf(name); return i >= 0 && args[i + 1] ? args[i + 1] : def; };
const KEY = 'sk-ant-api03-demo-demo-demo-demo-demo';

(async () => {
  const serveOnly = args.includes('--serve');
  const api = await startFakeApi({ hangStreams: 1, hangMode: opt('--hang', 'after-headers'), replyText: 'DEMO_RECOVERED: the nudge worked', port: Number(opt('--port', 0)) });

  if (serveOnly) {
    console.log(`Fake stalling API listening on ${api.url}\n`);
    console.log('To test the VS Code panel, use a throw-away VS Code window/profile and add this to its settings (then remove it):\n');
    console.log(JSON.stringify({ 'claudeCode.environmentVariables': [{ name: 'ANTHROPIC_BASE_URL', value: api.url }, { name: 'ANTHROPIC_API_KEY', value: KEY }, { name: 'API_TIMEOUT_MS', value: '15000' }] }, null, 2));
    console.log('\nSend a message in the panel. The first request stalls; the next one is answered. Press Ctrl+C to stop.');
    return;
  }

  const claudeBin = opt('--claude', 'claude');
  const versionCheck = spawnSync(claudeBin, ['--version'], { encoding: 'utf8' });
  const versionText = `${versionCheck.stdout || ''}\n${versionCheck.stderr || ''}`;
  const version = versionText.match(/\b(\d+)\.(\d+)\.(\d+)\b/);
  if (versionCheck.error || versionCheck.status !== 0 || !version) {
    api.close();
    console.error(`Could not read the Claude Code version from "${claudeBin}".`);
    process.exitCode = 1;
    return;
  }
  const [, major, minor, patch] = version.map(Number);
  const supportsPersistentStallHint = major > 2 || (major === 2 && (minor > 1 || (minor === 1 && patch >= 185)));
  if (!supportsPersistentStallHint) {
    api.close();
    console.error(`The terminal stall demo requires Claude Code 2.1.185 or later; found ${version[0]}.`);
    console.error('This older version only shows a brief retry countdown for this simulated failure, so it is not safe to auto-nudge.');
    process.exitCode = 2;
    return;
  }

  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'nudge-demo-'));
  const work = path.join(home, 'work');
  const cfgDir = path.join(home, '.claude');
  fs.mkdirSync(work);
  fs.mkdirSync(cfgDir);
  const projectPath = fs.realpathSync(work);
  const seed = JSON.stringify({ hasCompletedOnboarding: true, theme: 'dark', customApiKeyResponses: { approved: [KEY.slice(-20)], rejected: [] }, projects: { [projectPath]: { hasTrustDialogAccepted: true, allowedTools: [] } } });
  fs.writeFileSync(path.join(cfgDir, '.claude.json'), seed);
  fs.writeFileSync(path.join(home, '.claude.json'), seed);
  const logFile = path.join(home, 'nudge.log');
  const cfgFile = path.join(home, 'nudge.json');
  const grace = Number(opt('--grace', 8));
  fs.writeFileSync(cfgFile, JSON.stringify({ graceMs: grace * 1000, idleMs: 2000, cooldownMs: 20000, mode: opt('--mode', 'cancel'), logFile, notify: false }));

  console.log('claude-auto-nudge stall demo (real Claude Code, fake local API)\n');
  console.log('  1. Type:  say hi   and press Enter.');
  console.log('  2. The fake API stalls after response headers. Claude Code displays its stream-stall status.');
  console.log('  3. The nudger waits for the configured grace period, then sends Esc, clears the input and types "continue".');
  console.log('  4. You should see "DEMO_RECOVERED: the nudge worked". Then press Ctrl+C twice to quit.\n');
  console.log(`  Nudger log: ${logFile}\n`);
  console.log('Starting in 3 seconds...\n');
  await new Promise((r) => setTimeout(r, 3000));

  const env = { ...process.env, HOME: home, USERPROFILE: home, CLAUDE_CONFIG_DIR: cfgDir, ANTHROPIC_BASE_URL: api.url, ANTHROPIC_API_KEY: KEY, API_TIMEOUT_MS: '15000', DISABLE_TELEMETRY: '1', CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1', DISABLE_AUTOUPDATER: '1' };
  const child = spawn(process.execPath, [path.join(__dirname, '..', 'bin', 'claude-nudge.js'), '--nudge-config', cfgFile, '--nudge-claude', claudeBin], { cwd: projectPath, env, stdio: 'inherit' });
  child.on('exit', (code) => {
    api.close();
    let log = '';
    try { log = fs.readFileSync(logFile, 'utf8'); } catch { /* no log */ }
    const lines = log.split('\n').filter((l) => /episode|nudge|notify/.test(l));
    console.log('\n--- what the nudger did ---');
    console.log(lines.length ? lines.join('\n') : '(nothing: no stall was detected. Did you send a message and wait about a minute?)');
    process.exit(code || 0);
  });
})();
