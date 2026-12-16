#!/usr/bin/env node
// Stand-in for `claude --input-format stream-json --output-format stream-json` as driven by the VS Code panel.
// On the first user message it reports a long first-byte retry wait and then hangs, until it is nudged.
'use strict';
let buf = '';
let stalled = false;
let interrupted = false;
const out = (o) => process.stdout.write(JSON.stringify(o) + '\n');
out({ type: 'system', subtype: 'init', session_id: 's1' });
process.stdin.setEncoding('utf8');
process.stdin.on('data', (d) => {
  buf += d;
  let i;
  while ((i = buf.indexOf('\n')) >= 0) {
    const line = buf.slice(0, i);
    buf = buf.slice(i + 1);
    let m;
    try { m = JSON.parse(line); } catch { out({ type: 'system', subtype: 'bad_json' }); continue; }
    if (m.type === 'control_request' && m.request && m.request.subtype === 'interrupt') {
      interrupted = true;
      out({ type: 'control_response', response: { subtype: 'success', request_id: m.request_id } });
      out({ type: 'result', subtype: 'error_during_execution', is_error: true, result: 'INTERRUPTED' });
      stalled = false;
    } else if (m.type === 'user') {
      const text = [].concat(m.message.content).map((c) => (typeof c === 'string' ? c : c.text)).join('');
      if (text === 'start') {
        stalled = true;
        out({ type: 'system', subtype: 'api_retry', attempt: 1, max_retries: 1, retry_delay_ms: 0, error_status: null, error: 'no response headers within 180000ms', no_response: { waited_ms: 180000, retry_wait_ms: 600000 } });
      } else {
        out({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text: `RESUMED interrupted=${interrupted} got=${text}` }] } });
        out({ type: 'result', subtype: 'success', is_error: false, result: 'ok' });
        setTimeout(() => process.exit(0), 300);
      }
    }
  }
});
