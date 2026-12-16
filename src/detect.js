'use strict';
// Pure detection/decision logic. No I/O, no timers: callers pass `now` (ms) so it is fully testable.

// Strip CSI, OSC and other terminal escape sequences, then normalise whitespace.
const ANSI_RE = new RegExp(
  [
    '\\u001b\\[[0-?]*[ -/]*[@-~]',                    // CSI
    '\\u001b\\][^\\u0007\\u001b]*(?:\\u0007|\\u001b\\\\)', // OSC
    '\\u001b[PX^_][^\\u001b]*\\u001b\\\\',            // DCS/SOS/PM/APC
    '\\u001b[@-Z\\\\-_]',                              // 2-char escapes
  ].join('|'),
  'g'
);

function stripAnsi(s) {
  return String(s).replace(ANSI_RE, ' ').replace(/[\u0000-\u0008\u000b-\u001f]/g, ' ').replace(/\s+/g, ' ');
}

const RETRY_ACTION_RE = /\b(?:retry(?:ing)?|try(?:ing)? again|attempt(?:ing)? again|reconnect(?:ing)?|backoff)\b/i;
const WAIT_RE = /\b(?:wait(?:ing)?|delay(?:ed)?|next attempt)\b/i;
const SERVICE_RE = /\b(?:api|network|connection|server|response|request|service|unavailable|timeout)\b/i;
const DURATION_RE = /\b\d+(?:\.\d+)?\s*(?:s|secs?|seconds?|m|mins?|minutes?|h|hrs?|hours?)\b|\b\d{1,2}:\d{2}\b/i;

function looksLikeRetryStatus(text) {
  const clean = stripAnsi(text);
  const hasRetryAction = RETRY_ACTION_RE.test(clean);
  const hasService = SERVICE_RE.test(clean);
  const hasWait = WAIT_RE.test(clean);
  const hasDuration = DURATION_RE.test(clean);
  return (hasRetryAction && (hasDuration || (hasService && hasWait))) || (hasService && hasWait && hasDuration);
}

function createDetector(cfg, hooks = {}) {
  const patterns = cfg.patterns.map((p) => new RegExp(p, 'i'));
  const log = hooks.log || (() => {});

  const s = {
    tail: '',              // small rolling buffer so a banner split across chunks still matches
    episodeStart: null,    // first sighting of the current banner episode
    lastSeen: null,        // most recent sighting
    sightings: 0,
    lastUserInput: -Infinity,
    lastNudge: -Infinity,
    nudgeTimes: [],        // rolling-hour record
    consecutive: 0,
    backoffs: 0,
    pausedUntil: 0,
    lastBannerAny: -Infinity,
    holdUntil: 0,          // structured signals (stdio mode) keep an episode alive until this time
    structured: false,
  };

  function feed(data, now) {
    s.tail = (s.tail + stripAnsi(data)).slice(-600);
    if (patterns.some((re) => re.test(s.tail))) {
      if (s.episodeStart === null || now - s.lastSeen > cfg.staleMs) {
        s.episodeStart = now;
        s.sightings = 0;
        s.structured = false;
        log(`banner episode started`);
      }
      s.lastSeen = now;
      s.lastBannerAny = now;
      s.sightings += 1;
      s.tail = ''; // consume, so the same text is not re-counted until it is redrawn
    }
  }

  function userInput(now) {
    s.lastUserInput = now;
  }

  function episodeActive(now) {
    return s.episodeStart !== null && (now - s.lastSeen <= cfg.staleMs || now <= s.holdUntil);
  }

  // Structured signal (stdio mode): Claude told us it is waiting `holdMs` before retrying.
  function sight(now, holdMs = 0) {
    if (!episodeActive(now)) {
      s.episodeStart = now;
      s.sightings = 0;
      log('retry episode started (structured)');
    }
    s.structured = true;
    s.lastSeen = now;
    s.lastBannerAny = now;
    s.sightings += 1;
    s.holdUntil = Math.max(s.holdUntil, now + holdMs);
  }

  // Claude made progress (or the user acted): the stall is over.
  function clear() {
    if (s.episodeStart !== null) log('episode cleared');
    s.episodeStart = null;
    s.sightings = 0;
    s.holdUntil = 0;
    s.structured = false;
  }

  function tick(now) {
    const actions = [];

    // A healthy stretch resets the streak and ends any finished episode.
    if (now - s.lastBannerAny > cfg.healthyResetMs) {
      if (s.consecutive || s.backoffs) log('healthy; resetting streak');
      s.consecutive = 0;
      s.backoffs = 0;
    }
    if (s.episodeStart !== null && !episodeActive(now)) {
      log('banner episode ended');
      s.episodeStart = null;
      s.sightings = 0;
    }
    if (!episodeActive(now)) return actions;
    if (now < s.pausedUntil) return actions;
    const elapsed = s.structured ? now - s.episodeStart : s.lastSeen - s.episodeStart;
    if (elapsed < cfg.graceMs) return actions;
    if (s.sightings < cfg.minSightings) return actions;
    if (now - s.lastUserInput < cfg.idleMs) return actions;
    if (now - s.lastNudge < cfg.cooldownMs) return actions;

    s.nudgeTimes = s.nudgeTimes.filter((t) => now - t < 3600000);
    if (s.nudgeTimes.length >= cfg.maxPerHour) {
      const until = s.nudgeTimes[0] + 3600000;
      s.pausedUntil = until;
      actions.push({ type: 'notify', message: `Hit ${cfg.maxPerHour} nudges/hour; pausing until the window frees. API may be down.` });
      return actions;
    }
    if (s.consecutive >= cfg.maxConsecutive) {
      const wait = Math.min(cfg.backoffBaseMs * 2 ** s.backoffs, cfg.backoffMaxMs);
      s.backoffs += 1;
      s.consecutive = 0;
      s.pausedUntil = now + wait;
      actions.push({ type: 'notify', message: `Nudged ${cfg.maxConsecutive}x with no recovery; backing off ${Math.round(wait / 1000)}s. Likely an API incident.` });
      return actions;
    }

    s.lastNudge = now;
    s.nudgeTimes.push(now);
    s.consecutive += 1;
    actions.push({ type: 'nudge', steps: buildSteps(cfg) });
    return actions;
  }

  return { feed, sight, clear, tick, userInput, state: s };
}

// Ordered writes to the pty. Text and Enter are separate writes: TUIs often treat a single
// write containing "\r" as pasted text rather than a submit.
function buildSteps(cfg) {
  const steps = [];
  if (cfg.mode === 'cancel') {
    steps.push({ data: '\u001b', delay: 0 });
    if (cfg.cancelClearInput) steps.push({ data: '\u0015', delay: cfg.cancelDelayMs });
    steps.push({ data: cfg.message, delay: cfg.cancelClearInput ? 150 : cfg.cancelDelayMs });
  } else steps.push({ data: cfg.message, delay: 0 });
  steps.push({ data: '\r', delay: cfg.enterDelayMs });
  return steps;
}

module.exports = { createDetector, stripAnsi, looksLikeRetryStatus, buildSteps };
