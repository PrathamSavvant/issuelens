import { createServer } from 'node:http';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { randomUUID } from 'node:crypto';
import { createReadStream, existsSync, statSync } from 'node:fs';
import { extname, join, resolve, sep } from 'node:path';
import { Decision, NewRun, Question } from './contracts.ts';
import type { Issue, Run, Timeline } from './contracts.ts';
import { analyzeReport, answerQuestion, usesAI } from './assistant.ts';
import { cases } from './fixtures.ts';
import { investigate, runTimeoutMs } from './investigate.ts';
import { OllamaModel, OpenAIModel, replayModel } from './model.ts';
import type { Model } from './model.ts';
import type { Repository } from './repository.ts';
import { GitHubRepository, GitHubUnavailable, sampleRepository } from './repository.ts';
import { validRepository } from './github-target.ts';
import type { BrowserIssue } from './github-target.ts';
import { generatePlan } from './test-plan.ts';
import { createStore } from './store.ts';

const uuid = /^[a-f\d]{8}-[a-f\d]{4}-4[a-f\d]{3}-[89ab][a-f\d]{3}-[a-f\d]{12}$/i;
const mime: Record<string, string> = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.ico': 'image/x-icon' };

class RequestError extends Error {
  readonly status: number;
  constructor(status: number, message: string) { super(message); this.status = status; }
}

async function readJson(request: IncomingMessage) {
  if (!request.headers['content-type']?.startsWith('application/json')) throw new RequestError(415, 'Send an application/json request.');
  const chunks: Buffer[] = [];
  let size = 0;
  const limit = 20480;
  if (Number(request.headers['content-length']) > limit) throw new RequestError(413, 'Request is too large.');
  for await (const chunk of request) {
    const buffer = Buffer.from(chunk);
    size += buffer.length;
    if (size > limit) throw new RequestError(413, 'Request is too large.');
    chunks.push(buffer);
  }
  try { return JSON.parse(Buffer.concat(chunks).toString('utf8')) as unknown; }
  catch { throw new RequestError(400, 'Invalid JSON request.'); }
}

function json(response: ServerResponse, status: number, value: unknown) {
  response.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  response.end(JSON.stringify(value));
}

export type Options = {
  publicGitHubToken?: string;
  db: string; staticRoot?: string; model?: Model; github?: GitHubRepository; githubWrites?: boolean;
  middleware?: (request: IncomingMessage, response: ServerResponse, next: () => void) => void;
};

export function settings(env: NodeJS.ProcessEnv) {
  const github = env.GITHUB_REPO ? new GitHubRepository(env.GITHUB_REPO, env.GITHUB_TOKEN ?? '') : undefined;
  return {
    publicGitHubToken: github ? undefined : env.GITHUB_PUBLIC_TOKEN?.trim(),
    github, githubWrites: Boolean(github && env.GITHUB_TOKEN && env.ENABLE_GITHUB_WRITES === 'true'),
    model: env.OPENAI_API_KEY ? new OpenAIModel(env.OPENAI_API_KEY, env.OPENAI_MODEL || 'gpt-5.4-mini') :
      env.GROQ_API_KEY?.trim() ? new OpenAIModel(env.GROQ_API_KEY.trim(), env.GROQ_MODEL?.trim() || 'openai/gpt-oss-120b', 'Groq') :
      env.OLLAMA_URL ? new OllamaModel(env.OLLAMA_URL, env.OLLAMA_MODEL || 'qwen3') : undefined,
  };
}

export function createApp(options: Options) {
  const store = createStore(options.db);
  store.recover();
  const active = new Map<string, { owner: string; controller: AbortController }>();
  const starts: Record<'live' | 'replay', number[]> = { live: [], replay: [] };
  let questions: number[] = [];
  let lookups: number[] = [];
  const staticRoot = resolve(options.staticRoot ?? 'dist');
  const sse = new Set<ServerResponse>();

  function selectGitHub(name: string) {
    if (!validRepository(name)) throw new RequestError(400, 'Choose a valid GitHub repository.');
    if (options.github && options.github.name.toLowerCase() !== name.toLowerCase())
      throw new RequestError(403, 'This server only accepts issues from its configured repository.');
    // Never use a dedicated repository's credentials for an arbitrary visitor-supplied name.
    return options.github ?? new GitHubRepository(name, options.publicGitHubToken || '');
  }

  function start(run: Run, owner: string, github?: GitHubRepository, browserIssue?: BrowserIssue) {
    const controller = new AbortController();
    active.set(run.id, { owner, controller });
    const replay = run.mode === 'replay';
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(runTimeoutMs)]);
    store.change(run.id, owner, ['queued'], current => {
      current.status = 'running';
      store.event(current, { kind: 'system', title: 'Investigation started', detail: run.report ? 'Standalone report. No repository connection.' : `Issue #${run.issue} · ${replay ? 'Deterministic demo replay' : run.mode === 'github' ? (run.localChecks ? 'Local checks on GitHub' : 'Live AI on GitHub') + ' · ' + run.repository : 'Live AI on sample records'}` });
    });
    const emit = (item: Omit<Timeline, 'at'>) => { store.change(run.id, owner, ['running'], current => store.event(current, item)); };
    async function processIssue() {
      if (run.report) return analyzeReport(run.report, options.model, signal, emit);
      let repository: Repository = sampleRepository;
      let selected: Issue | undefined;
      if (github) {
        // Confirm access before waiting on a model. Reuse this exact snapshot throughout the run.
        emit({ kind: 'system', title: 'Connecting to GitHub', detail: github.name + '#' + run.issue });
        let source: Issue;
        try {
          if (!options.github && options.publicGitHubToken) await github.requirePublic(signal);
          source = await github.issue(run.issue, signal);
        } catch (error) {
          signal.throwIfAborted();
          if (!(error instanceof GitHubUnavailable) || !browserIssue) throw error;
          // Only anonymous read-only runs can use a browser copy. Never accept a URL or ID from it.
          source = { ...browserIssue, id: 'issue:' + run.issue, labels: [],
            url: 'https://github.com/' + github.name + '/issues/' + run.issue };
          store.change(run.id, owner, ['running'], current => { current.browserSource = true; });
          emit({ kind: 'system', title: 'Using browser copy', detail: 'GitHub was unavailable to the server. The selected issue was supplied by this browser and could not be independently verified.' });
        }
        signal.throwIfAborted();
        emit({ kind: 'result', title: 'Issue loaded', detail: source.title });
        selected = source;
        if (run.localChecks) {
          const result = await analyzeReport({ title: source.title, body: source.body, live: false }, undefined, signal, emit);
          return { ...result, proposal: { ...result.proposal, sources: [source.id], evidence: [source] } };
        }
        repository = {
          issue: async (number, abort) => number === source.number ? source : github.issue(number, abort),
          search: github.search.bind(github), release: github.release.bind(github), pull: github.pull.bind(github),
        };
      }
      try {
        const proposal = await investigate({ issue: run.issue, repository, signal, replay, model: replay ? replayModel : options.model!, emit });
        return { proposal, fallback: false };
      } catch (error) {
        signal.throwIfAborted();
        if (!selected) throw error;
        emit({ kind: 'system', title: 'Using local checks', detail: 'AI could not complete a verified review. Checking only the loaded issue. No label will be proposed.' });
        const result = await analyzeReport({ title: selected.title, body: selected.body, live: false }, undefined, signal, emit);
        return { fallback: true, proposal: { ...result.proposal, sources: [selected.id], evidence: [selected] } };
      }
    }
    const task = processIssue();
    void task.then(({ proposal, fallback }) => {
      store.change(run.id, owner, ['running'], current => {
        current.proposal = proposal;
        if (run.report || run.localChecks || fallback) {
          if (github && fallback) {
            current.localChecks = true;
            current.writable = false;
          }
          current.status = 'complete';
          current.analysisFallback = fallback;
          store.event(current, { kind: 'review', title: 'Report ready', detail: 'Review your brief or ask a follow-up. No GitHub action is available.' });
          return;
        }
        current.status = 'review';
        store.event(current, { kind: 'action', title: 'Approval requested', detail: `Proposed label: ${proposal.label}` });
      });
    }).catch(error => {
      store.change(run.id, owner, ['running'], current => {
        current.status = signal.aborted && controller.signal.aborted ? 'cancelled' : 'failed';
        const detail = signal.aborted ? 'The run reached its time limit. Start a fresh investigation.' : error instanceof Error ? error.message.slice(0, 260) : 'The agent encountered an unexpected error.';
        store.event(current, { kind: 'error', title: 'Investigation ended', detail });
      });
    }).finally(() => active.delete(run.id));
  }

  function stream(response: ServerResponse, id: string, owner: string) {
    response.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache, no-transform', Connection: 'keep-alive', 'X-Accel-Buffering': 'no' });
    response.flushHeaders();
    sse.add(response);
    let previous = '';
    let heartbeat = Date.now();
    const tick = () => {
      const run = store.get(id, owner);
      if (!run) { response.end(); return; }
      const snapshot = JSON.stringify(run);
      if (snapshot !== previous) { response.write(`data: ${snapshot}\n\n`); previous = snapshot; }
      if (['complete', 'review', 'applied', 'rejected', 'cancelled', 'failed'].includes(run.status)) { response.end(); return; }
      if (Date.now() - heartbeat > 10000) { response.write(': keepalive\n\n'); heartbeat = Date.now(); }
    };
    const interval = setInterval(tick, 175);
    response.once('close', () => { clearInterval(interval); sse.delete(response); });
    tick();
  }

  async function handle(request: IncomingMessage, response: ServerResponse) {
    const path = new URL(request.url ?? '/', 'http://localhost').pathname;
    const method = request.method ?? 'GET';
    response.setHeader('X-Content-Type-Options', 'nosniff');
    response.setHeader('Referrer-Policy', 'same-origin');
    if (!path.startsWith('/api/')) {
      if (options.middleware) { options.middleware(request, response, () => response.writeHead(404).end()); return; }
      if (method !== 'GET' && method !== 'HEAD') throw new RequestError(405, 'Method is unavailable.');
      const file = path === '/' ? join(staticRoot, 'index.html') : resolve(staticRoot, `.${decodeURIComponent(path)}`);
      if (!file.startsWith(`${staticRoot}${sep}`) || !existsSync(file) || !statSync(file).isFile()) throw new RequestError(404, 'File unavailable. Run npm run build first if you are setting up the app.');
      response.writeHead(200, { 'Content-Type': `${mime[extname(file)] ?? 'application/octet-stream'}; charset=utf-8`, 'Cache-Control': path.startsWith('/assets/') ? 'public, max-age=31536000, immutable' : 'no-cache',
        'Content-Security-Policy': "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self' https://api.github.com; object-src 'none'; frame-ancestors 'none'" });
      if (method === 'HEAD') { response.end(); return; }
      createReadStream(file).pipe(response);
      return;
    }

    const origin = request.headers.origin;
    if (method === 'POST' && origin && new URL(origin).host !== request.headers.host) throw new RequestError(403, 'This request must come from the app origin.');
    const incoming = (request.headers.cookie ?? '').match(/(?:^|;\s*)investigator_session=([^;]+)/)?.[1];
    const owner = incoming && uuid.test(incoming) ? incoming : randomUUID();
    if (owner !== incoming) {
      const secure = request.headers['x-forwarded-proto'] === 'https' ? '; Secure' : '';
      response.setHeader('Set-Cookie', `investigator_session=${owner}; Path=/; HttpOnly; SameSite=Strict; Max-Age=604800${secure}`);
    }

    if (method === 'GET' && path === '/api/config') {
      json(response, 200, { cases, liveAI: Boolean(options.model), githubRepo: options.github?.name ?? null, githubWrites: Boolean(options.githubWrites),
        browserReads: !options.github && !options.publicGitHubToken });
      return;
    }
    if (method === 'POST' && path === '/api/github/issues') {
      const data = await readJson(request);
      if (!data || typeof data !== 'object' || !('repository' in data) || typeof data.repository !== 'string')
        throw new RequestError(400, 'Choose a GitHub repository.');
      const repo = selectGitHub(data.repository);
      const now = Date.now();
      lookups = lookups.filter(time => now - time < 60000);
      if (lookups.length >= 20) throw new RequestError(429, 'Too many repository searches. Try again in a minute.');
      lookups.push(now);
      try {
        if (!options.github && options.publicGitHubToken) await repo.requirePublic();
        json(response, 200, await repo.recentIssues());
      } catch (error) {
        if (error instanceof GitHubUnavailable) throw new RequestError(503, error.message);
        throw new RequestError(404, 'Could not list issues. Check the repository name and access, or use an issue link.');
      }
      return;
    }
    if (method === 'GET' && path === '/api/analytics') {
      json(response, 200, store.analytics(owner));
      return;
    }
    if (method === 'GET' && path === '/api/runs') {
      json(response, 200, store.recent(owner));
      return;
    }
    if (method === 'POST' && path === '/api/runs') {
      const parsed = NewRun.safeParse(await readJson(request));
      if (!parsed.success) throw new RequestError(400, 'Provide a valid issue number or a report of 8 to 3,000 characters.');
      const { mode } = parsed.data;
      const report = parsed.data.mode === 'custom' ? parsed.data.report : undefined;
      const issue = parsed.data.mode === 'custom' ? 0 : parsed.data.issue;
      let github: GitHubRepository | undefined;
      const localChecks = parsed.data.mode === 'github' && (parsed.data.localChecks ?? !options.model);
      if (parsed.data.mode === 'github') {
        const target = parsed.data.repository || options.github?.name;
        if (!target) throw new RequestError(400, 'Paste a full GitHub issue URL.');
        github = selectGitHub(target);
        if (parsed.data.browserIssue && (options.github || options.publicGitHubToken || parsed.data.browserIssue.number !== issue))
          throw new RequestError(400, 'Browser copies are only available for matching anonymous public issues.');
      }
      const live = report ? report.live : mode !== 'replay' && !localChecks;
      if (!report && mode !== 'github' && !cases.some(sample => sample.issue === issue)) throw new RequestError(404, 'Choose one of the sample issues.');
      if (live && !options.model) throw new RequestError(503, 'Configure OpenAI, Groq or Ollama to enable live AI.');
      if (active.size >= 6 || [...active.values()].some(run => run.owner === owner)) throw new RequestError(429, 'An investigation is already running or the server is busy.');
      const bucket = live || github ? 'live' : 'replay';
      const now = Date.now();
      starts[bucket] = starts[bucket].filter(time => now - time < 600000);
      if (starts[bucket].length >= (bucket === 'live' ? 16 : 75)) throw new RequestError(429, 'The demo has reached its run limit. Try again in a few minutes.');
      starts[bucket].push(now);
      const run = store.create(owner, issue, mode, report, github ? {
        repository: github.name, localChecks, writable: !localChecks && github === options.github && !!options.githubWrites,
      } : undefined);
      start(run, owner, github, parsed.data.mode === 'github' ? parsed.data.browserIssue : undefined);
      json(response, 202, store.get(run.id, owner));
      return;
    }
    const match = /^\/api\/runs\/([a-f\d-]+)(?:\/(events|stop|decision|chat|tests))?$/.exec(path);
    if (!match || !uuid.test(match[1])) throw new RequestError(404, 'Endpoint unavailable.');
    const [, id, action] = match;
    const run = store.get(id, owner);
    if (!run) throw new RequestError(404, 'Investigation unavailable in this session.');

    if (method === 'GET' && !action) { json(response, 200, run); return; }
    if (method === 'GET' && action === 'events') { stream(response, id, owner); return; }
    if (method === 'POST' && action === 'stop') {
      const stopped = store.change(id, owner, ['queued', 'running'], current => {
        current.status = 'cancelled';
        store.event(current, { kind: 'system', title: 'Investigation stopped', detail: 'You stopped this run. Start again to investigate from the beginning.' });
      });
      if (!stopped) throw new RequestError(409, 'This run is no longer in progress.');
      active.get(id)?.controller.abort();
      json(response, 200, stopped);
      return;
    }
    if (method === 'POST' && (action === 'chat' || action === 'tests')) {
      const isPlan = action === 'tests';
      const input = await readJson(request);
      const parsed = isPlan ? null : Question.safeParse(input);
      if (parsed && !parsed.success) throw new RequestError(400, 'Ask a question of 2 to 500 characters.');
      if (isPlan && (!input || typeof input !== 'object' || Array.isArray(input) || Object.keys(input).length)) {
        throw new RequestError(400, 'Test cases are generated from saved findings only.');
      }
      if (!run.proposal || run.status === 'applying') throw new RequestError(409, 'Wait for a completed investigation.');
      if (isPlan && run.testPlan) { json(response, 200, run.testPlan); return; }
      if (isPlan && run.proposal.verdict === 'needs_info') throw new RequestError(409, 'Collect reproduction details first.');
      if (!isPlan && (run.chat?.length ?? 0) >= 20) throw new RequestError(429, 'This discussion reached 20 questions. Start another investigation to continue.');
      if (active.has(id) || active.size >= 6) throw new RequestError(429, 'A request is already running. Try again shortly.');
      if (usesAI(run)) {
        const now = Date.now();
        questions = questions.filter(time => now - time < 600000);
        if (questions.length >= 60) throw new RequestError(429, 'AI requests are busy. Try again in a few minutes.');
        questions.push(now);
      }
      const controller = new AbortController();
      active.set(id, { owner, controller });
      try {
        if (!parsed) {
          const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(180000)]);
          const plan = await generatePlan(run, options.model, signal).catch(() => {
            throw new RequestError(502, 'Could not generate valid test cases. Check the model connection and try again.');
          });
          const saved = store.change(id, owner, ['complete', 'review', 'applied', 'rejected', 'applying'], current => {
            current.testPlan = plan;
          });
          if (!saved) throw new RequestError(409, 'Refresh the investigation and try again.');
          json(response, 200, plan);
          return;
        }
        const turn = await answerQuestion(run, parsed.data.question, options.model, controller.signal);
        const saved = store.change(id, owner, ['complete', 'review', 'applied', 'rejected', 'applying'], current => {
          (current.chat ??= []).push(turn);
        });
        if (!saved) throw new RequestError(409, 'Refresh the investigation and try again.');
        json(response, 200, saved.chat);
      } finally { active.delete(id); }
      return;
    }
    if (method === 'POST' && action === 'decision') {
      if (run.mode === 'custom') throw new RequestError(409, 'Pasted reports have no repository actions.');
      const parsed = Decision.safeParse(await readJson(request));
      if (!parsed.success) throw new RequestError(400, 'Send a valid proposal revision and review decision.');
      const { decision, revision } = parsed.data;
      if (run.proposal?.revision !== revision || run.status !== 'review') throw new RequestError(409, 'This proposal is no longer awaiting a decision.');
      if (decision === 'reject') {
        const rejected = store.change(id, owner, ['review'], current => {
          current.status = 'rejected';
          store.event(current, { kind: 'action', title: 'Proposal rejected', detail: 'The reviewer declined the proposed action.' });
        });
        if (!rejected) throw new RequestError(409, 'Another decision was recorded first.');
        json(response, 200, rejected);
        return;
      }
      if (run.mode === 'github' && (!run.writable || !options.githubWrites || !options.github ||
          run.repository?.toLowerCase() !== options.github.name.toLowerCase())) throw new RequestError(403, 'GitHub writes are disabled for this demo.');
      const applying = store.change(id, owner, ['review'], current => {
        current.status = 'applying';
        store.event(current, { kind: 'action', title: 'Proposal approved', detail: run.proposal!.label });
      });
      if (!applying) throw new RequestError(409, 'Another decision was recorded first.');
      try {
        const recorded = run.mode === 'github' ? await options.github!.applyLabel(run.issue, run.proposal.label) : { label: run.proposal.label, url: null, at: new Date().toISOString() };
        const completed = store.change(id, owner, ['applying'], current => {
          current.status = 'applied'; current.action = recorded;
          store.event(current, { kind: 'action', title: run.mode === 'github' ? 'GitHub label applied' : 'Demo label applied', detail: recorded.label });
        });
        json(response, 200, completed);
      } catch (error) {
        store.change(id, owner, ['applying'], current => {
          current.status = 'review';
          store.event(current, { kind: 'error', title: 'GitHub write needs attention', detail: error instanceof Error ? error.message : 'The label could not be confirmed.' });
        });
        throw new RequestError(502, 'The GitHub label write could not be confirmed. Review the latest state and retry approval.');
      }
      return;
    }
    throw new RequestError(405, 'Method is unavailable.');
  }

  const server = createServer((request, response) => {
    void handle(request, response).catch(error => {
      if (response.headersSent) { response.end(); return; }
      if (!(error instanceof RequestError)) console.error(error instanceof Error ? error.message : 'Server error');
      json(response, error instanceof RequestError ? error.status : 500, { error: error instanceof RequestError ? error.message : 'The request could not be completed.' });
    });
  });

  async function close() {
    for (const response of sse) response.end();
    for (const run of active.values()) run.controller.abort();
    await new Promise<void>(done => server.close(() => done()));
    while (active.size) await new Promise(done => setTimeout(done, 10));
    store.close();
  }

  return { server, close };
}
