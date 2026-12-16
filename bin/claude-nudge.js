#!/usr/bin/env node
'use strict';
const { loadConfig } = require('../src/config');
const pkg = require('../package.json');

const HELP = `claude-auto-nudge ${pkg.version}
Runs Claude Code and nudges it when it stalls on "No response from API · Retrying in …".

Usage: claude-auto-nudge [nudge options]   (short alias: cnudge) [claude args...]

Nudge options (all other arguments go to claude unchanged):
  --nudge-dry-run          log what would be sent, send nothing
  --nudge-mode <m>         cancel (default: Esc, clear input, then message) | queue (type message only)
  --nudge-message <text>   text to send (default "continue")
  --nudge-grace <seconds>  how long the banner must persist first (default 20)
  --nudge-config <file>    config path (default ~/.claude-nudge.json)
  --nudge-claude <path>    claude executable (default "claude" on PATH)
  --nudge-no-notify        no desktop notifications
  --nudge-debug            log banner-like output to the log, to capture real wording
  --nudge-print-config     show effective config and exit
  --nudge-stdio            force stdio (stream-json) mode, used for the VS Code panel
  --nudge-vscode-setup     create the VS Code wrapper script and print the setting to add
  -h, --help               this help (only when it is the sole argument)

Log: ~/.claude-nudge.log`;

function parse(argv) {
  const o = { overrides: {}, rest: [], printConfig: false, help: false, config: undefined, stdio: false, vscodeSetup: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const next = () => argv[++i];
    switch (a) {
      case '--nudge-dry-run': o.overrides.dryRun = true; break;
      case '--nudge-mode': o.overrides.mode = next(); break;
      case '--nudge-message': o.overrides.message = next(); break;
      case '--nudge-grace': o.overrides.graceMs = Number(next()) * 1000; break;
      case '--nudge-config': o.config = next(); break;
      case '--nudge-claude': o.overrides.claudeBin = next(); break;
      case '--nudge-stdio': o.stdio = true; break;
      case '--nudge-vscode-setup': o.vscodeSetup = true; break;
      case '--nudge-debug': o.overrides.debug = true; break;
      case '--nudge-no-notify': o.overrides.notify = false; break;
      case '--nudge-print-config': o.printConfig = true; break;
      case '--nudge-help': o.help = true; break;
      default: o.rest.push(a);
    }
  }
  if (o.rest.length === 1 && (o.rest[0] === '-h' || o.rest[0] === '--help')) { o.help = true; o.rest = []; }
  return o;
}

async function main() {
  const o = parse(process.argv.slice(2));
  if (o.help) { console.log(HELP); return 0; }
  const cfg = loadConfig(o.config, o.overrides);
  if (o.printConfig) { console.log(JSON.stringify(cfg, null, 2)); return 0; }
  if (o.vscodeSetup) return require('../src/vscode-setup').run(cfg);

  // Editors (the VS Code panel) drive claude over pipes with stream-json; there is no terminal to wrap.
  const isStreamJson = o.rest.includes('stream-json');
  if (o.stdio || (!process.stdin.isTTY && isStreamJson)) {
    // VS Code runs: <wrapper> <path-to-claude> <claude args...>
    let bin = cfg.claudeBin;
    let args = o.rest;
    if (args.length && !args[0].startsWith('-')) { bin = args[0]; args = args.slice(1); }
    return require('../src/stdio').run(cfg, bin, args);
  }
  return require('../src/runner').run(cfg, o.rest);
}

main().then((code) => process.exit(code || 0), (e) => { console.error(e); process.exit(1); });
