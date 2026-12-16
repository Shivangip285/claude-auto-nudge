'use strict';
// Minimal fake of the Anthropic Messages API for contract tests against the REAL Claude Code binary.
// The first streaming request hangs forever (a "no response headers" stall); later ones get a valid SSE reply.
const http = require('http');

function sse(res, text) {
  res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' });
  const ev = (name, data) => res.write(`event: ${name}\ndata: ${JSON.stringify(data)}\n\n`);
  ev('message_start', { type: 'message_start', message: { id: 'msg_fake', type: 'message', role: 'assistant', model: 'claude-fake', content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 10, output_tokens: 1 } } });
  ev('content_block_start', { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } });
  ev('content_block_delta', { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text } });
  ev('content_block_stop', { type: 'content_block_stop', index: 0 });
  ev('message_delta', { type: 'message_delta', delta: { stop_reason: 'end_turn', stop_sequence: null }, usage: { output_tokens: 5 } });
  ev('message_stop', { type: 'message_stop' });
  res.end();
}

// hangMode: 'silent' = never answer; 'after-headers' = start the stream, then go quiet.
function startFakeApi({ hangStreams = 1, replyText = 'CONTRACT_OK', hangMode = 'silent', port = 0 } = {}) {
  const requests = [];
  let streamCount = 0;
  const hung = [];
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (d) => (body += d));
    req.on('end', () => {
      let json = {};
      try { json = JSON.parse(body || '{}'); } catch { /* ignore */ }
      const isMessages = /\/v1\/messages/.test(req.url) && !/count_tokens/.test(req.url);
      const entry = { url: req.url, stream: !!json.stream, t: Date.now(), body };
      requests.push(entry);
      if (isMessages && json.stream) {
        streamCount += 1;
        entry.n = streamCount;
        if (streamCount <= hangStreams) {
          hung.push(res);
          entry.hung = true;
          if (hangMode === 'after-headers') {
            res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' });
            res.write(`event: message_start\ndata: ${JSON.stringify({ type: 'message_start', message: { id: 'msg_fake', type: 'message', role: 'assistant', model: 'claude-fake', content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 10, output_tokens: 1 } } })}\n\n`);
          }
          return;
        }
        return sse(res, replyText);
      }
      if (isMessages) {
        res.writeHead(200, { 'content-type': 'application/json' });
        return res.end(JSON.stringify({ id: 'msg_fake', type: 'message', role: 'assistant', model: 'claude-fake', content: [{ type: 'text', text: 'ok' }], stop_reason: 'end_turn', stop_sequence: null, usage: { input_tokens: 5, output_tokens: 1 } }));
      }
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end('{}');
    });
  });
  return new Promise((resolve) => {
    server.listen(port, '127.0.0.1', () => {
      resolve({
        url: `http://127.0.0.1:${server.address().port}`,
        requests,
        close: () => { hung.forEach((r) => { try { r.destroy(); } catch { /* ignore */ } }); server.close(); },
      });
    });
  });
}

module.exports = { startFakeApi };
