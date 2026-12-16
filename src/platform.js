'use strict';
// All OS-specific behaviour lives here so the rest of the tool stays portable.
const fs = require('fs');
const path = require('path');
const { execFile } = require('child_process');

const isWin = process.platform === 'win32';
const isMac = process.platform === 'darwin';

function isExecutable(p) {
  try {
    if (!fs.statSync(p).isFile()) return false;
    if (isWin) return true;
    fs.accessSync(p, fs.constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

// Find `bin` on PATH. On Windows honour PATHEXT (claude.exe, claude.cmd, ...).
function which(bin) {
  if (bin.includes('/') || bin.includes('\\')) return isExecutable(bin) ? bin : null;
  const dirs = (process.env.PATH || process.env.Path || '').split(path.delimiter).filter(Boolean);
  const exts = isWin ? (process.env.PATHEXT || '.EXE;.CMD;.BAT;.COM').split(';') : [''];
  for (const dir of dirs) {
    for (const ext of exts) {
      const candidate = path.join(dir, bin + (isWin && path.extname(bin) ? '' : ext));
      if (isExecutable(candidate)) return candidate;
    }
  }
  return null;
}

// Returns { file, args } suitable for node-pty. Windows .cmd/.bat shims must go through cmd.exe.
function resolveCommand(bin, args) {
  const found = which(bin);
  if (!found) return null;
  if (isWin && /\.(cmd|bat)$/i.test(found)) {
    return { file: process.env.ComSpec || 'cmd.exe', args: ['/d', '/s', '/c', found, ...args] };
  }
  return { file: found, args };
}

function psQuote(s) {
  return String(s).replace(/'/g, "''");
}
function xmlEscape(s) {
  return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

// Best-effort desktop notification; never throws.
function notify(title, message) {
  const done = () => {};
  try {
    if (isMac) {
      const esc = (x) => String(x).replace(/\\/g, '\\\\').replace(/"/g, '\\"');
      execFile('osascript', ['-e', `display notification "${esc(message)}" with title "${esc(title)}"`], done);
    } else if (isWin) {
      const script = [
        "[Windows.UI.Notifications.ToastNotificationManager, Windows.UI.Notifications, ContentType = WindowsRuntime] | Out-Null",
        "$t = [Windows.UI.Notifications.ToastNotificationManager]::GetTemplateContent([Windows.UI.Notifications.ToastTemplateType]::ToastText02)",
        "$n = $t.GetElementsByTagName('text')",
        `$n.Item(0).AppendChild($t.CreateTextNode('${psQuote(xmlEscape(title))}')) | Out-Null`,
        `$n.Item(1).AppendChild($t.CreateTextNode('${psQuote(xmlEscape(message))}')) | Out-Null`,
        "$toast = [Windows.UI.Notifications.ToastNotification]::new($t)",
        "[Windows.UI.Notifications.ToastNotificationManager]::CreateToastNotifier('{1AC14E77-02E7-4E5D-B744-2EB1AE5198B7}\\WindowsPowerShell\\v1.0\\powershell.exe').Show($toast)",
      ].join('; ');
      execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], { windowsHide: true }, done);
    } else {
      execFile('notify-send', [title, message], done);
    }
  } catch {
    /* ignore */
  }
}

// node-pty's macOS/Linux spawn-helper must be executable; some installs lose the exec bit
// (symptom: "posix_spawnp failed"). Best effort, never throws.
function ensureSpawnHelper() {
  if (isWin) return;
  try {
    const pkg = `@lydell/node-pty-${process.platform}-${process.arch}`;
    const root = path.dirname(require.resolve(`${pkg}/package.json`));
    const walk = (dir, depth) => {
      if (depth > 3) return;
      for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, e.name);
        if (e.isDirectory()) walk(full, depth + 1);
        else if (e.name === 'spawn-helper') fs.chmodSync(full, 0o755);
      }
    };
    walk(root, 0);
  } catch {
    /* helper not present on this platform build; nothing to do */
  }
}

module.exports = { isWin, isMac, which, resolveCommand, notify, ensureSpawnHelper };
