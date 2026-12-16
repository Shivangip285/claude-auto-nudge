'use strict';
// Creates a small launcher that VS Code can use as `claudeCode.claudeProcessWrapper`.
// VS Code needs an absolute path to an executable; the launcher pins the absolute path of node and of this
// package, so it works even when VS Code was started from the dock/Start menu with a minimal PATH.
const fs = require('fs');
const os = require('os');
const path = require('path');

function run(cfg) {
  const dir = path.join(os.homedir(), '.claude-nudge');
  fs.mkdirSync(dir, { recursive: true });
  const entry = path.resolve(__dirname, '..', 'bin', 'claude-nudge.js');
  const isWin = process.platform === 'win32';
  const launcher = path.join(dir, isWin ? 'vscode-wrapper.cmd' : 'vscode-wrapper.sh');
  if (isWin) {
    fs.writeFileSync(launcher, `@echo off\r\n"${process.execPath}" "${entry}" --nudge-stdio %*\r\n`);
  } else {
    fs.writeFileSync(launcher, `#!/bin/sh\nexec "${process.execPath}" "${entry}" --nudge-stdio "$@"\n`, { mode: 0o755 });
    fs.chmodSync(launcher, 0o755);
  }
  const shown = JSON.stringify(launcher).slice(1, -1); // JSON-escaped path (Windows backslashes)
  console.log(`Created ${launcher}\n`);
  console.log('Add this to your VS Code settings (Preferences: Open User Settings (JSON)):\n');
  console.log(`  "claudeCode.claudeProcessWrapper": "${shown}"\n`);
  console.log('Then run "Developer: Reload Window". To see whether it took effect, open');
  console.log('"Developer: Open Extension Logs Folder" -> Anthropic.claude-code -> "Claude VSCode.log"');
  console.log('and look for the launch line; it should start with the wrapper path.');
  console.log(`\nNudges are logged to ${cfg.logFile}. Try it with --nudge-dry-run first by editing the launcher.`);
  if (isWin) {
    console.log('\nWindows note: the extension may refuse a .cmd wrapper ("native binary not found"). If so, use the');
    console.log('integrated-terminal route instead (see README, "VS Code panel").');
  }
  return 0;
}

module.exports = { run };
