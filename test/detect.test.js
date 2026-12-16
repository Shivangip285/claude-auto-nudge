'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { createDetector, stripAnsi, looksLikeRetryStatus, buildSteps } = require('../src/detect');
const { DEFAULTS } = require('../src/config');

const BANNER = '\x1b[2K\x1b[1G\x1b[33mNo response from API\x1b[0m · Retrying in 9m · check your network';
const BANNER2 = 'Waiting for API response · will retry in 2m 35s · check your network';
const cfg = (o = {}) => ({ ...DEFAULTS, ...o });

// Simulate a banner redrawn every second from t0 to t1 (inclusive), ticking each second.
function run(det, t0, t1, text = BANNER) {
  const out = [];
  for (let t = t0; t <= t1; t += 1000) {
    det.feed(text, t);
    out.push(...det.tick(t).map((a) => ({ ...a, t })));
  }
  return out;
}

test('stripAnsi removes escapes and normalises whitespace', () => {
  assert.strictEqual(stripAnsi('\x1b[31mhi\x1b[0m\r\n  there').trim(), 'hi there');
});

test('no nudge before grace period', () => {
  const d = createDetector(cfg());
  assert.deepStrictEqual(run(d, 0, 15000), []);
});

test('nudges once grace elapses, then respects cooldown', () => {
  const d = createDetector(cfg());
  const acts = run(d, 0, 70000).filter((a) => a.type === 'nudge');
  assert.strictEqual(acts[0].t, 20000);
  assert.strictEqual(acts[1].t, 50000); // 30s cooldown
});

test('second banner wording is detected', () => {
  const d = createDetector(cfg());
  assert.strictEqual(run(d, 0, 21000, BANNER2).filter((a) => a.type === 'nudge').length, 1);
});

test('retry countdown wording variants are detected', () => {
  const d = createDetector(cfg());
  const variant = 'Connection unavailable. Attempt again in 7 minutes.';
  assert.strictEqual(run(d, 0, 21000, variant).filter((a) => a.type === 'nudge').length, 1);
});

test('generic retry mentions without a countdown do not trigger', () => {
  const d = createDetector(cfg());
  const mention = 'I will retry this request after checking the API settings.';
  assert.deepStrictEqual(run(d, 0, 60000, mention), []);
});

test('retry debug candidates include likely variants but exclude ordinary mentions', () => {
  assert.strictEqual(looksLikeRetryStatus('Connection unavailable. Attempt again in 7 minutes.'), true);
  assert.strictEqual(looksLikeRetryStatus('I will retry this request later.'), false);
});

test('fixture: real Claude Code 2.1.346 redraws are detected', () => {
  const fs = require('fs');
  const path = require('path');
  const fixture = JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures', 'claude-2.1.346-waiting-banner.json'), 'utf8'));
  const replay = (patterns) => {
    const d = createDetector(cfg({ patterns, graceMs: 8000, idleMs: 0 }));
    const actions = [];
    let i = 0;
    for (let t = 0; t <= fixture.chunks[fixture.chunks.length - 1][0] + 1000; t += 250) {
      while (i < fixture.chunks.length && fixture.chunks[i][0] <= t) {
        const [at, text] = fixture.chunks[i++];
        d.feed(text, at);
      }
      actions.push(...d.tick(t));
    }
    return { nudges: actions.filter((a) => a.type === 'nudge'), started: d.state.episodeStart !== null };
  };
  const current = replay(DEFAULTS.patterns);
  assert.ok(current.nudges.length > 0, 'expected a nudge while replaying the captured banner');
  const originalPatterns = replay(DEFAULTS.patterns.slice(0, 2));
  assert.strictEqual(originalPatterns.started, false, 'the original intact-banner patterns should miss split redraws');
});

test('a single printed mention (e.g. in chat text) never nudges', () => {
  const d = createDetector(cfg());
  d.feed(BANNER, 0);
  const acts = [];
  for (let t = 0; t <= 60000; t += 1000) acts.push(...d.tick(t));
  assert.deepStrictEqual(acts, []);
});

test('banner that clears on its own resets the episode', () => {
  const d = createDetector(cfg());
  assert.deepStrictEqual(run(d, 0, 10000), []);
  for (let t = 11000; t <= 30000; t += 1000) assert.deepStrictEqual(d.tick(t), []);
  // new episode needs a fresh grace period
  assert.deepStrictEqual(run(d, 31000, 45000), []);
});

test('does not nudge while the user is typing', () => {
  const d = createDetector(cfg());
  let acts = [];
  for (let t = 0; t <= 40000; t += 1000) {
    d.feed(BANNER, t);
    if (t >= 15000) d.userInput(t);
    acts.push(...d.tick(t));
  }
  assert.strictEqual(acts.filter((a) => a.type === 'nudge').length, 0);
  // once the user stops, it acts after idleMs
  acts = run(d, 41000, 60000).filter((a) => a.type === 'nudge');
  assert.ok(acts.length >= 1);
});

test('backs off and notifies after maxConsecutive nudges', () => {
  const d = createDetector(cfg({ cooldownMs: 1000, graceMs: 1000, maxConsecutive: 3 }));
  const acts = run(d, 0, 30000);
  assert.strictEqual(acts.filter((a) => a.type === 'nudge').length >= 3, true);
  const note = acts.find((a) => a.type === 'notify');
  assert.ok(note, 'expected a notify action');
  assert.match(note.message, /backing off/);
  // nothing fires during the pause
  const afterNote = acts.filter((a) => a.t > note.t && a.t < note.t + 59000 && a.type === 'nudge');
  assert.strictEqual(afterNote.length, 0);
});

test('hourly cap pauses nudging', () => {
  const d = createDetector(cfg({ cooldownMs: 1000, graceMs: 1000, maxConsecutive: 1000, maxPerHour: 4 }));
  const acts = run(d, 0, 20000);
  assert.strictEqual(acts.filter((a) => a.type === 'nudge').length, 4);
  assert.ok(acts.some((a) => a.type === 'notify' && /nudges\/hour/.test(a.message)));
});

test('healthy gap resets the consecutive counter', () => {
  const d = createDetector(cfg({ cooldownMs: 1000, graceMs: 1000, maxConsecutive: 3 }));
  run(d, 0, 4000); // ~2-3 nudges
  for (let t = 5000; t <= 200000; t += 5000) d.tick(t); // quiet for > healthyResetMs
  assert.strictEqual(d.state.consecutive, 0);
});

test('buildSteps: queue vs cancel mode', () => {
  assert.deepStrictEqual(buildSteps(cfg({ mode: 'queue' })).map((s) => s.data), ['continue', '\r']);
  assert.deepStrictEqual(buildSteps(cfg()).map((s) => s.data), ['\u001b', '\u0015', 'continue', '\r']);
  assert.deepStrictEqual(buildSteps(cfg({ mode: 'cancel', cancelClearInput: false })).map((s) => s.data), ['\u001b', 'continue', '\r']);
});

test('terminal episode must be observed across the whole grace period', () => {
  const d = createDetector(cfg({ graceMs: 20000, staleMs: 15000, idleMs: 0 }));
  const text = 'Waiting for API response · will retry in 9m · check your network';
  d.feed(text, 0);
  d.feed(text, 10000);
  d.feed(text, 19000);
  assert.deepStrictEqual(d.tick(20000), []);
  d.feed(text, 21000);
  assert.strictEqual(d.tick(21000).filter((a) => a.type === 'nudge').length, 1);
});

test('structured sight(): a long hold keeps the episode alive and clear() ends it', () => {
  const d = createDetector(cfg({ minSightings: 1 }));
  d.sight(0, 600000);
  const acts = [];
  for (let t = 0; t <= 40000; t += 1000) acts.push(...d.tick(t).map((a) => ({ ...a, t })));
  assert.strictEqual(acts.filter((a) => a.type === 'nudge')[0].t, 20000);
  d.clear();
  assert.deepStrictEqual(d.tick(100000), []);
});
