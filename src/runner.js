'use strict';
const fs = require('fs');
const { createDetector, stripAnsi, looksLikeRetryStatus } = require('./detect');
const platform = require('./platform');

function makeLogger(file) {
  return (msg) => {
    try {
      fs.appendFileSync(file, `${new Date().toISOString()} ${msg}\n`);
    } catch {
      /* logging must never break the session */
    }
  };
}

function run(cfg, claudeArgs) {
  platform.ensureSpawnHelper();
  const pty = require('@lydell/node-pty');
  const log = makeLogger(cfg.logFile);

  const cmd = platform.resolveCommand(cfg.claudeBin, claudeArgs);
  if (!cmd) {
    process.stderr.write(`claude-nudge: could not find "${cfg.claudeBin}" on PATH. Install Claude Code or pass --nudge-claude <path>.\n`);
    return 127;
  }

  const stdin = process.stdin;
  const stdout = process.stdout;
  const term = pty.spawn(cmd.file, cmd.args, {
    name: process.env.TERM || 'xterm-256color',
    cols: stdout.columns || 80,
    rows: stdout.rows || 24,
    cwd: process.cwd(),
    env: process.env,
  });
  log(`started pid=${term.pid} mode=${cfg.mode} dryRun=${cfg.dryRun}`);

  const det = createDetector(cfg, { log });

  term.onData((d) => {
    stdout.write(d);
    det.feed(d, Date.now());
    if (cfg.debug) {
      const clean = stripAnsi(d).trim();
      if (looksLikeRetryStatus(clean)) log(`debug candidate chunk: ${clean.slice(0, 300)}`);
    }
  });

  if (stdin.isTTY) stdin.setRawMode(true);
  stdin.resume();
  stdin.on('data', (d) => {
    det.userInput(Date.now());
    term.write(d.toString());
  });
  stdout.on('resize', () => {
    try {
      term.resize(stdout.columns, stdout.rows);
    } catch {
      /* pty may already be gone */
    }
  });

  function perform(steps) {
    let t = 0;
    for (const step of steps) {
      t += step.delay;
      setTimeout(() => {
        try {
          term.write(step.data);
        } catch {
          /* exited */
        }
      }, t);
    }
  }

  const timer = setInterval(() => {
    for (const a of det.tick(Date.now())) {
      if (a.type === 'nudge') {
        if (cfg.dryRun) {
          log(`DRY RUN: would nudge (${cfg.mode}) with "${cfg.message}"`);
        } else {
          log(`nudge (${cfg.mode}) "${cfg.message}"`);
          perform(a.steps);
        }
      } else if (a.type === 'notify') {
        log(`notify: ${a.message}`);
        stdout.write('\u0007');
        if (cfg.notify) platform.notify('claude-nudge', a.message);
      }
    }
  }, 1000);

  return new Promise((resolve) => {
    const finish = (code) => {
      clearInterval(timer);
      if (stdin.isTTY) {
        try {
          stdin.setRawMode(false);
        } catch {
          /* ignore */
        }
      }
      stdin.pause();
      log(`claude exited code=${code}`);
      resolve(code);
    };
    term.onExit(({ exitCode }) => finish(exitCode));
    for (const sig of ['SIGTERM', 'SIGHUP']) {
      process.on(sig, () => {
        try {
          term.kill();
        } catch {
          /* ignore */
        }
      });
    }
  });
}

module.exports = { run };
