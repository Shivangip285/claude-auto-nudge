'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');

const retryAction = '(?:retry(?:ing)?|try(?:ing)? again|attempt(?:ing)? again|reconnect(?:ing)?|backoff)';
const duration = '(?:\\d+(?:\\.\\d+)?\\s*(?:s|secs?|seconds?|m|mins?|minutes?|h|hrs?|hours?)|\\d{1,2}:\\d{2})';

const DEFAULTS = {
  // Regex sources (case-insensitive). Require a retry signal and, for generic wording, a countdown.
  patterns: [
    'No response from API[\\s\\S]{0,200}?Retry',
    'Waiting for API response[\\s\\S]{0,200}?(retry|check your network)',
    `\\b${retryAction}\\b[\\s\\S]{0,100}\\b${duration}\\b`,
    `\\b${duration}\\b[\\s\\S]{0,100}\\b${retryAction}\\b`,
    `\\b(?:api|network|connection|server|response|request|service|unavailable|timeout)\\b[\\s\\S]{0,100}\\b(?:wait(?:ing)?|delay(?:ed)?|next attempt)\\b[\\s\\S]{0,100}\\b${duration}\\b`,
    'will retry in \\d',
    'check your network',
  ],
  mode: 'cancel',           // "cancel": interrupt, clear the restored prompt, then send the message.
  stdioMode: 'cancel',      // mode used when wrapping the VS Code panel (stream-json): interrupt first, then message
  retryMinDelayMs: 20000,   // stdio: ignore api_retry events whose wait is shorter than this (Claude's own quick retries)
  message: 'continue',      // text typed into Claude Code
  graceMs: 20000,           // banner must persist this long before we act
  minSightings: 2,          // banner must be seen on this many separate redraws
  staleMs: 15000,           // real Claude Code may redraw only the changed banner fragment every 10 s
  idleMs: 8000,             // never nudge within this time of the user typing
  cooldownMs: 30000,        // minimum time between nudges
  maxPerHour: 12,           // hard cap on nudges in any rolling hour
  maxConsecutive: 5,        // nudges in a row (no healthy gap) before backing off
  healthyResetMs: 120000,   // this long without a banner resets the consecutive counter
  backoffBaseMs: 60000,     // first backoff pause; doubles each time, capped below
  backoffMaxMs: 900000,
  cancelClearInput: true,   // Ctrl+U clears the interrupted prompt restored by Claude Code
  cancelDelayMs: 400,       // pause after Esc before typing
  enterDelayMs: 200,        // pause between typing the message and pressing Enter
  notify: true,
  dryRun: false,
  debug: false,             // log short chunks that look like retry status text
  logFile: null,            // default: ~/.claude-nudge.log
  claudeBin: 'claude',
};

function defaultConfigPath() {
  return process.env.CLAUDE_NUDGE_CONFIG || path.join(os.homedir(), '.claude-nudge.json');
}

function loadConfig(file, overrides = {}) {
  let fromFile = {};
  const p = file || defaultConfigPath();
  try {
    fromFile = JSON.parse(fs.readFileSync(p, 'utf8'));
  } catch (e) {
    if (e.code !== 'ENOENT') {
      process.stderr.write(`claude-nudge: ignoring unreadable config ${p}: ${e.message}\n`);
    }
  }
  const cfg = { ...DEFAULTS, ...fromFile, ...stripUndefined(overrides) };
  if (!['queue', 'cancel'].includes(cfg.mode)) cfg.mode = 'cancel';
  if (!['queue', 'cancel'].includes(cfg.stdioMode)) cfg.stdioMode = 'cancel';
  if (overrides && overrides.mode) cfg.stdioMode = cfg.mode; // an explicit --nudge-mode applies to both
  if (!cfg.logFile) cfg.logFile = path.join(os.homedir(), '.claude-nudge.log');
  return cfg;
}

function stripUndefined(o) {
  return Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined));
}

module.exports = { DEFAULTS, loadConfig, defaultConfigPath };
