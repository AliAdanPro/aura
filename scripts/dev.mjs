import { spawn } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * Runs the API and the Vite dev server together.
 *
 * Vite proxies /api to the API process (see vite.config.ts), so the browser
 * only ever talks to one origin and cookies behave exactly as they do in
 * production.
 */
const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const isWindows = process.platform === 'win32';

const processes = [];
let shuttingDown = false;

/**
 * Both children are launched as `node <script>` with no shell. Going through a
 * shell breaks on Windows, where process.execPath contains a space
 * ("C:\Program Files\nodejs\node.exe") and would be split on it.
 */
function run(name, args, color) {
  const child = spawn(process.execPath, args, {
    cwd: root,
    stdio: ['ignore', 'pipe', 'pipe'],
    env: { ...process.env, FORCE_COLOR: '1' },
  });

  const prefix = `\x1b[${color}m[${name}]\x1b[0m`;

  const forward = (stream, target) => {
    let buffer = '';
    stream.on('data', (chunk) => {
      buffer += chunk.toString();
      const lines = buffer.split('\n');
      buffer = lines.pop() ?? '';
      for (const line of lines) {
        // SQLite's experimental-feature warning is expected; don't alarm anyone.
        if (line.includes('ExperimentalWarning') || line.includes('--trace-warnings')) continue;
        target.write(`${prefix} ${line}\n`);
      }
    });
  };

  forward(child.stdout, process.stdout);
  forward(child.stderr, process.stderr);

  child.on('exit', (code) => {
    if (shuttingDown) return;
    console.log(`${prefix} exited with code ${code}`);
    shutdown(code ?? 1);
  });

  processes.push(child);
  return child;
}

function shutdown(code = 0) {
  if (shuttingDown) return;
  shuttingDown = true;

  for (const child of processes) {
    if (child.exitCode === null) {
      try {
        if (isWindows) spawn('taskkill', ['/pid', String(child.pid), '/f', '/t']);
        else child.kill('SIGTERM');
      } catch {
        // Already gone.
      }
    }
  }
  setTimeout(() => process.exit(code), 250);
}

process.on('SIGINT', () => shutdown(0));
process.on('SIGTERM', () => shutdown(0));

// Scope the API's watcher to source directories, so writes to data/aura.db
// never restart the server.
run(
  'api',
  [
    `--watch-path=${join(root, 'server')}`,
    `--watch-path=${join(root, 'shared')}`,
    join(root, 'server', 'index.ts'),
  ],
  '33',
);
run('web', [join(root, 'node_modules', 'vite', 'bin', 'vite.js')], '36');
