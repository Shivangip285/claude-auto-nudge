#!/usr/bin/env node
// Stand-in for Claude Code: shows a redrawing "Retrying in" banner until it receives "continue" + Enter.
'use strict';
let buf = '';
let n = 0;
if (process.stdin.isTTY) process.stdin.setRawMode(true);
process.stdin.on('data', (d) => {
  const s = d.toString();
  if (s.includes('\u001b')) process.stdout.write('\r\nGOT_ESC\r\n');
  buf += s;
  if (buf.includes('continue') && buf.includes('\r')) {
    process.stdout.write('\r\nRESUMED\r\n');
    setTimeout(() => process.exit(0), 500);
  }
});
const iv = setInterval(() => {
  n += 1;
  const secs = 540 - n;
  process.stdout.write(`\x1b[2K\x1b[1G\x1b[33mNo response from API\x1b[0m · Retrying in ${Math.floor(secs / 60)}m · check your network`);
  if (n > 25) { clearInterval(iv); process.stdout.write('\r\nGAVE_UP\r\n'); setTimeout(() => process.exit(3), 500); }
}, 1000);
