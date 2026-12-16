'use strict';
// Stdio (stream-json) mode: used when Claude Code is driven by an editor (the VS Code panel) over pipes.
// VS Code launches `<claudeProcessWrapper> <path-to-claude> --output-format stream-json --input-format stream-json ...`.
// We pass every line through untouched, watch for `system/api_retry` events, and when Claude reports a long
// wait we inject an interrupt (optional) and a user message on Claude's stdin, exactly like a person would.
const fs = require('fs');
const { spawn } = require('child_process');
const { createDetector } = require('./detect');
const platform = require('./platform');

const NUDGE_ID = 'claude-nudge-';

function makeLogger(file) {
  return (msg) => {
    try {
      fs.appendFileSync(file, `${new Date().toISOString()} ${msg}\n`);
    } catch {
      /* never break the session */
    }
  };
}

// Splits a byte stream into complete lines; partial lines are held until their newline arrives.
function lineSplitter(onLine, onFlush) {
  let buf = '';
  return {
    push(chunk) {
      buf += chunk;
      let i;
      while ((i = buf.indexOf('\n')) >= 0) {
        onLine(buf.slice(0, i + 1));
        buf = buf.slice(i + 1);
      }
      if (buf.length > 4 * 1024 * 1024) { onFlush(buf); buf = ''; } // pathological: never hoard memory
    },
    end() {
      if (buf) onFlush(buf);
      buf = '';
    },
  };
}

function parse(line) {
  try {
    return JSON.parse(line);
  } catch {
    return null;
  }
}

// Build the injected stdin lines for a nudge.
function buildLines(cfg, seq) {
  const lines = [];
  if (cfg.stdioMode === 'cancel') {
    lines.push({ delay: 0, line: JSON.stringify({ type: 'control_request', request_id: `${NUDGE_ID}int-${seq}`, request: { subtype: 'interrupt' } }) + '\n' });
  }
  const delay = cfg.stdioMode === 'cancel' ? cfg.cancelDelayMs : 0;
  lines.push({ delay, line: JSON.stringify({ type: 'user', message: { role: 'user', content: [{ type: 'text', text: cfg.message }] } }) + '\n' });
  return lines;
}

function run(cfg, claudeBin, claudeArgs) {
  const log = makeLogger(cfg.logFile);
  const cmd = platform.resolveCommand(claudeBin, claudeArgs);
  if (!cmd) {
    process.stderr.write(`claude-nudge: could not find "${claudeBin}"\n`);
    return 127;
  }
  const child = spawn(cmd.file, cmd.args, { stdio: ['pipe', 'pipe', 'inherit'], env: process.env, windowsHide: true });
  log(`stdio mode: started pid=${child.pid} stdioMode=${cfg.stdioMode} dryRun=${cfg.dryRun} bin=${claudeBin}`);

  const det = createDetector({ ...cfg, minSightings: 1 }, { log });
  let seq = 0;
  let childAlive = true;

  const toChild = (line) => {
    if (childAlive && child.stdin.writable) child.stdin.write(line);
  };

  // editor -> claude (line-buffered so injected lines never land in the middle of an editor line)
  const fromEditor = lineSplitter(
    (line) => {
      const msg = parse(line);
      if (msg && msg.type === 'user') {
        det.userInput(Date.now());
        det.clear(); // the user acted; do not stack a nudge on top
      }
      toChild(line);
    },
    (rest) => toChild(rest)
  );
  process.stdin.setEncoding('utf8');
  process.stdin.on('data', (d) => fromEditor.push(d));
  process.stdin.on('end', () => {
    fromEditor.end();
    if (childAlive) child.stdin.end();
  });

  // claude -> editor
  child.stdout.setEncoding('utf8');
  const fromClaude = lineSplitter(
    (line) => {
      const msg = line.includes('"') ? parse(line) : null;
      if (msg) {
        if (msg.type === 'control_response' && JSON.stringify(msg).includes(NUDGE_ID)) {
          log('swallowed control_response for our interrupt');
          return; // the editor must never see responses to requests it did not make
        }
        if (msg.type === 'system' && msg.subtype === 'api_retry') {
          const noResp = msg.no_response || {};
          const holdMs = Math.max(Number(msg.retry_delay_ms) || 0, Number(noResp.retry_wait_ms) || 0);
          log(`api_retry attempt=${msg.attempt}/${msg.max_retries} delayMs=${msg.retry_delay_ms} status=${msg.error_status} error=${JSON.stringify(msg.error)} noResponse=${JSON.stringify(noResp)} holdMs=${holdMs}`);
          if (holdMs >= cfg.retryMinDelayMs) det.sight(Date.now(), holdMs + 5000);
        } else if (msg.type === 'assistant' || msg.type === 'stream_event' || msg.type === 'result') {
          det.clear(); // real progress: the retry worked
        }
      }
      process.stdout.write(line);
    },
    (rest) => process.stdout.write(rest)
  );
  child.stdout.on('data', (d) => fromClaude.push(d));

  const timers = [];
  const tick = setInterval(() => {
    for (const a of det.tick(Date.now())) {
      if (a.type === 'nudge') {
        seq += 1;
        if (cfg.dryRun) {
          log(`DRY RUN: would nudge (stdio ${cfg.stdioMode}) with "${cfg.message}"`);
          continue;
        }
        log(`nudge (stdio ${cfg.stdioMode}) "${cfg.message}"`);
        let t = 0;
        for (const step of buildLines(cfg, seq)) {
          t += step.delay;
          timers.push(setTimeout(() => toChild(step.line), t));
        }
      } else if (a.type === 'notify') {
        log(`notify: ${a.message}`);
        if (cfg.notify) platform.notify('claude-nudge', a.message); // never write to stdout: it is the protocol
      }
    }
  }, 1000);

  return new Promise((resolve) => {
    child.on('error', (e) => {
      process.stderr.write(`claude-nudge: failed to start claude: ${e.message}\n`);
      childAlive = false;
      clearInterval(tick);
      resolve(127);
    });
    child.on('close', (code, signal) => {
      childAlive = false;
      clearInterval(tick);
      timers.forEach(clearTimeout);
      fromClaude.end();
      log(`claude exited code=${code} signal=${signal}`);
      resolve(code === null ? 1 : code);
    });
    for (const sig of ['SIGTERM', 'SIGINT', 'SIGHUP']) {
      process.on(sig, () => {
        try {
          child.kill(sig);
        } catch {
          /* ignore */
        }
      });
    }
  });
}

module.exports = { run, buildLines, NUDGE_ID };
