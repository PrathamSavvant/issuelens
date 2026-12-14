// Local, read-only demo. Independent of any credentials in the main server configuration.
import { spawn } from 'node:child_process';
import type { ChildProcess } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { setTimeout as delay } from 'node:timers/promises';
import { once } from 'node:events';
import { createApp } from './http.ts';
import { OllamaModel } from './model.ts';

const host = '127.0.0.1';
const endpoint = 'http://' + host + ':11434';
const check = process.argv.includes('--check');
let child: ChildProcess | undefined;
function cleanup() {
  if (child?.pid && child.exitCode === null && !child.killed) child.kill();
}
process.on('exit', cleanup);

async function models(): Promise<string[] | undefined> {
  try {
    const result = await fetch(endpoint + '/api/tags', { signal: AbortSignal.timeout(1200), redirect: 'error' });
    if (result.ok) return (await result.json()).models.map((item: { name: string }) => item.name);
  } catch { /* Ollama may be stopped or missing. */ }
}

async function connect() {
  let installed = await models();
  if (!installed) {
    child = spawn('ollama', ['serve'], { windowsHide: true, stdio: 'ignore', env: { ...process.env, OLLAMA_HOST: host + ':11434' } });
    child.on('error', () => { child = undefined; });
    for (let i = 0; i < 12 && child && child.exitCode === null; i++) {
      await delay(350);
      installed = await models();
      if (installed) break;
    }
  }
  const name = ['qwen3:latest', 'qwen3:8b', 'qwen3'].find(n => installed?.includes(n));
  if (!name) cleanup();
  console.log(name ? 'Local AI available with ' + name : 'Qwen3 unavailable. Replay and local checks are ready.');
  return name ? new OllamaModel(endpoint, name) : undefined;
}

const model = await connect();
if (!check) mkdirSync('.data-demo', { recursive: true });
const app = createApp({ db: check ? ':memory:' : '.data-demo/issue.sqlite', model });
async function listen(port: number) {
  app.server.listen(port, host);
  await once(app.server, 'listening');
}
try { await listen(4174); }
catch (error) {
  if ((error as NodeJS.ErrnoException).code !== 'EADDRINUSE') throw error;
  await listen(0);
}
const address = app.server.address();
if (!address || typeof address === 'string') throw new Error('Missing local server address.');
const url = 'http://' + host + ':' + address.port;
console.log('IssueLens is read-only on ' + url);
if (check) {
  try {
    const config = await (await fetch(url + '/api/config')).json();
    if (config.githubWrites || config.githubRepo || config.liveAI !== !!model || !(await fetch(url)).ok) {
      throw new Error('Demo configuration check failed.');
    }
    console.log('Demo check passed.');
  } finally { await app.close(); cleanup(); }
} else {
  console.log('Keep this window open during the demo. Press Ctrl+C to stop.');
  if (process.platform === 'win32') {
    spawn('explorer.exe', [url], { windowsHide: true, stdio: 'ignore' }).unref();
  }
  const shutdown = async () => { await app.close(); cleanup(); };
  process.once('SIGINT', shutdown);
  process.once('SIGTERM', shutdown);
}
