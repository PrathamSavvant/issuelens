import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { createApp, settings } from './http.ts';

const data = process.env.DATA_DIR || '.data';
mkdirSync(data, { recursive: true });
const vite = process.argv.includes('--dev') ? await (await import('vite')).createServer({ server: { middlewareMode: true, hmr: false }, appType: 'spa' }) : null;
const app = createApp({ ...settings(process.env), db: join(data, 'investigations.sqlite'), middleware: vite?.middlewares });
const port = Number(process.env.PORT || 4173);
app.server.listen(port, process.env.HOST || '0.0.0.0', () => console.log(`IssueLens · http://localhost:${port}`));
const shutdown = async () => { await vite?.close(); await app.close(); };
process.once('SIGTERM', () => { void shutdown(); });
process.once('SIGINT', () => { void shutdown(); });
