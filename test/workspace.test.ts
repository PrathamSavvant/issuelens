import { once } from 'node:events';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createApp, settings } from '../server/http.ts';
import type { Options } from '../server/http.ts';
import type { Run } from '../server/contracts.ts';
import { GitHubRepository } from '../server/repository.ts';
import { GroqBadRequest, replayModel } from '../server/model.ts';
import { githubTarget, repositoryTarget, validRepository } from '../server/github-target.ts';
import { browseIssues, browserCopy } from '../src/github.ts';
import { markdownReport } from '../src/report.ts';
import { createStore } from '../server/store.ts';

async function serve(settings: Partial<Options> = {}) {
  const app = createApp({ db: ':memory:', ...settings });
  app.server.listen(0, '127.0.0.1');
  await once(app.server, 'listening');
  const address = app.server.address();
  assert.ok(address && typeof address === 'object');
  const base = 'http://127.0.0.1:' + address.port + '/api';
  const cookie = (await fetch(base + '/config')).headers.get('set-cookie')!.split(';')[0];
  const request = (path = '', data?: unknown, session = cookie) => fetch(base + '/runs' + path, {
    headers: { Cookie: session, 'Content-Type': 'application/json' },
    ...(data ? { method: 'POST', body: JSON.stringify(data) } : {}),
  });
  async function finish(input: unknown) {
    const response = await request('', input);
    assert.equal(response.status, 202);
    const { id } = await response.json() as Run;
    const stream = await request('/' + id + '/events');
    return JSON.parse((await stream.text()).trim().split('\n').at(-1)!.slice(6)) as Run;
  }
  const list = (repository: string) => fetch(base + '/github/issues', {
    method: 'POST', headers: { Cookie: cookie, 'Content-Type': 'application/json' }, body: JSON.stringify({ repository }),
  });
  return { request, finish, list, close: app.close };
}

const issue = { number: 103, title: 'Broken dashboard', body: 'The dashboard is broken.', state: 'open',
  labels: [], html_url: 'https://github.com/demo/review/issues/103' };
const input = { mode: 'github', repository: 'demo/review', issue: 103 };

test('repository picker handles repository, clone and issues URLs separately from individual issues', () => {
  for (const value of ['demo/review', 'https://github.com/demo/review/', 'https://github.com/demo/review.git',
    'https://github.com/demo/review/issues?q=open']) assert.equal(repositoryTarget(value), input.repository);
  for (const value of [issue.html_url, 'demo/..', 'https://github.com/demo/review/pull/1', 'https://github.com.evil/demo/review',
    'https://user@github.com/demo/review', 'demo/review/issues/1', 'demo/evil%2Frepo'])
    assert.equal(repositoryTarget(value), null, value);
  assert.equal(repositoryTarget('demo/review', 'other/project'), null);
});

const choice = { number: issue.number, title: issue.title, state: issue.state };
const copy = { ...choice, body: issue.body };
const items = [issue, { ...issue, pull_request: {} }, { ...issue, html_url: 'https://github.com/other/project/issues/103' }];

test('a rejected Groq turn retries once with retrieved evidence and keeps validation', async t => {
  const github = new GitHubRepository(input.repository, '', async () => Response.json(issue));
  let calls = 0;
  const api = await serve({ github, model: { ...replayModel, async next(messages, _issue, _signal, draft) {
    calls++;
    if (calls === 2) throw new GroqBadRequest('Rejected');
    if (calls === 3) {
      assert.equal(draft?.finishOnly, true);
      assert.deepEqual(draft?.sourceIds, ['issue:103']);
      assert.equal(messages.length, 2);
      assert.ok(messages[1].content?.includes(issue.title));
    }
    const name = calls === 1 ? 'read_issue' : 'submit_triage';
    const args = calls === 1 ? { issue: 103 } : { verdict: 'needs_info', sources: ['issue:103'],
      summary: 'The report lacks steps to reproduce.', comment: 'Which dashboard was affected?' };
    return { calls: [{ id: String(calls), type: 'function', function: { name, arguments: JSON.stringify(args) } }], tokens: 1 };
  } } });
  t.after(api.close);
  const run = await api.finish(input);
  assert.equal(calls, 3);
  assert.equal(run.status, 'review');
  assert.ok(run.events.some(item => item.title === 'Evidence review passed'));
});

test('a failed AI review preserves the loaded issue as local checks with no label or write access', async t => {
  const github = new GitHubRepository(input.repository, '', async () => Response.json(issue));
  const api = await serve({ github, githubWrites: true, model: { ...replayModel, async next() { throw new Error('sensitive upstream error'); } } });
  t.after(api.close);
  const run = await api.finish(input);
  assert.equal(run.status, 'complete');
  assert.equal(run.analysisFallback, true);
  assert.equal(run.localChecks, true);
  assert.equal(run.proposal?.label, '');
  assert.equal(run.writable, false);
  assert.equal(run.proposal?.evidence[0].url, issue.html_url);
  assert.ok(!JSON.stringify(run).includes('sensitive upstream error'));
});

test('browser reads omit credentials, match issue number and exclude PRs and unrelated records', async t => {
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    assert.equal(init.credentials, 'omit');
    assert.equal(init.redirect, 'error');
    assert.equal(new Headers(init.headers).has('authorization'), false);
    assert.equal(new URL(url).origin, 'https://api.github.com');
    return Response.json(url.includes('/search/issues') ? { items } : issue);
  });
  assert.deepEqual(await browseIssues(input.repository), [choice]);
  assert.deepEqual(await browserCopy(input.repository, issue.number), copy);
  assert.equal(await browserCopy(input.repository, 101), undefined);
});

test('public token checks visibility, works across repos and never enables writes or exposes credentials', async t => {
  const opts = settings({ GITHUB_PUBLIC_TOKEN: 'public-test', GITHUB_TOKEN: 'pinned-test', ENABLE_GITHUB_WRITES: 'true' });
  assert.equal(opts.githubWrites, false);
  const api = await serve(opts);
  t.after(api.close);
  const real = globalThis.fetch;
  const paths: string[] = [];
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    if (url.startsWith('http://127.0.0.1:')) return real(url, init);
    assert.equal(init.method, 'GET');
    assert.equal(new Headers(init.headers).get('authorization'), 'Bearer public-test');
    const path = new URL(url).pathname;
    paths.push(path);
    if (path === '/repos/demo/private') return Response.json({ full_name: 'demo/private', private: true, visibility: 'private' });
    if (path === '/repos/demo/review') return Response.json({ full_name: input.repository, private: false, visibility: 'public' });
    if (path === '/search/issues') return Response.json({ items });
    return Response.json(issue);
  });
  assert.deepEqual(await (await api.list(input.repository)).json(), [choice]);
  const run = await api.finish(input);
  assert.equal(run.status, 'complete');
  assert.equal(run.writable, false);
  assert.ok(!JSON.stringify(run).includes('public-test'));
  assert.equal((await api.list('demo/private')).status, 404);
  assert.equal((await api.finish({ ...input, repository: 'demo/private' })).status, 'failed');
  assert.equal((await api.request('', { ...input, browserIssue: copy })).status, 400);
  assert.deepEqual(paths, ['/repos/demo/review', '/search/issues', '/repos/demo/review',
    '/repos/demo/review/issues/103', '/repos/demo/private', '/repos/demo/private']);
});

test('anonymous 403 and 429 use an attributed read-only browser copy, never override a verified issue or a 404', async t => {
  const api = await serve({ model: replayModel });
  t.after(api.close);
  const real = globalThis.fetch;
  let status = 403;
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    if (url.startsWith('http://127.0.0.1:')) return real(url, init);
    return status === 200 ? Response.json(issue) : new Response(null, { status, headers: { 'retry-after': '90' } });
  });
  const data = { ...input, browserIssue: { ...copy, title: 'Browser title' } };
  assert.equal((await api.request('', { ...data, issue: 42 })).status, 400);
  assert.equal((await api.request('', { ...data, browserIssue: { ...copy, url: issue.html_url } })).status, 400);
  const run = await api.finish(data);
  assert.equal(run.browserSource, true);
  assert.equal(run.status, 'review');
  assert.equal(run.proposal?.evidence[0].title, 'Browser title');
  assert.equal(run.proposal?.evidence[0].url, issue.html_url);
  assert.match(markdownReport(run), /browser supplied/);
  assert.equal((await api.request('/' + run.id + '/decision', { decision: 'approve', revision: run.proposal!.revision })).status, 403);
  status = 429;
  assert.match((await api.finish(input)).events.at(-1)!.detail, /2 min/);
  assert.equal((await api.finish({ ...data, localChecks: true })).browserSource, true);
  status = 404;
  assert.equal((await api.finish(data)).status, 'failed');
  status = 200;
  const verified = await api.finish({ ...data, localChecks: true });
  assert.equal(verified.browserSource, undefined);
  assert.equal(verified.proposal?.evidence[0].title, issue.title);
});

test('GitHub links accept real issue paths and never target another host or pinned repository', () => {
  assert.deepEqual(githubTarget(issue.html_url + '?a=1#comment'), { repository: 'demo/review', issue: 103 });
  assert.deepEqual(githubTarget('#103', 'demo/review'), githubTarget(issue.html_url));
  assert.equal(githubTarget(issue.html_url, 'different/project'), null);
  for (const bad of ['123', 'https://github.com.bad.com/demo/review/issues/1', 'https://github.com/demo/../issues/2',
    issue.html_url + '/labels', issue.html_url.replace('issues', 'pull'), issue.html_url.replace('103', '0'),
    'https://user@github.com/demo/review/issues/1', 'https://github.com/demo/a%2Fb/issues/1']) {
    assert.equal(githubTarget(bad), null, bad);
  }
  for (const name of ['../repo', 'demo/..', 'demo/.', 'demo/repo?admin', 'demo/repo/pulls']) assert.equal(validRepository(name), false);
});

test('public issue checks run anonymously with no model, preserve citations, and isolate history', async t => {
  const api = await serve();
  t.after(api.close);
  const real = globalThis.fetch;
  let calls = 0;
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    if (url.startsWith('http://127.0.0.1:')) return real(url, init);
    assert.equal(url, 'https://api.github.com/repos/demo/review/issues/103');
    assert.equal(new Headers(init.headers).has('authorization'), false);
    assert.equal(init.method, 'GET');
    calls++;
    return Response.json(issue);
  });
  assert.equal((await api.request('', { ...input, repository: 'demo/..' })).status, 400);
  assert.equal((await api.request('', { ...input, localChecks: false })).status, 503);
  const run = await api.finish(input);
  assert.equal(run.status, 'complete');
  assert.equal(run.writable, false);
  assert.deepEqual(run.proposal?.sources, ['issue:103']);
  assert.equal(run.proposal?.evidence[0].url, issue.html_url);
  assert.equal((await api.request('/' + run.id + '/decision', { decision: 'approve', revision: run.proposal!.revision })).status, 409);
  const chat = await (await api.request('/' + run.id + '/chat', { question: 'What is missing?' })).json();
  assert.equal(chat[0].engine, 'local');
  assert.equal(calls, 1);
  const history = await (await api.request()).json();
  assert.equal(history[0].title, issue.title);
  assert.equal(history[0].repository, input.repository);
  assert.ok(!JSON.stringify(history).includes(issue.body));
  assert.deepEqual(await (await api.request('', undefined, '')).json(), []);
  assert.match(markdownReport(run), /https:\/\/github.com\/demo\/review\/issues\/103/);
});

test('a pinned GitHub investigation reuses the selected issue, validates the model verdict and rejects unrelated URLs', async t => {
  let reads = 0;
  const github = new GitHubRepository('demo/review', 'unit-test', async () => {
    reads++;
    return Response.json(issue);
  });
  const api = await serve({ github, model: replayModel });
  t.after(api.close);
  assert.equal((await api.list('other/project')).status, 403);
  assert.equal((await api.request('', { ...input, browserIssue: copy })).status, 400);
  assert.equal((await api.request('', { ...input, repository: 'other/project' })).status, 403);
  const run = await api.finish({ mode: 'github', issue: 103 });
  assert.equal(run.status, 'review');
  assert.equal(run.proposal?.verdict, 'needs_info');
  assert.equal(reads, 1);
  assert.equal((await api.request('/' + run.id + '/decision', { decision: 'approve', revision: run.proposal!.revision })).status, 403);
});

test('a missing issue fails before calling the model and explains the next step', async t => {
  const github = new GitHubRepository('demo/review', '', async () => new Response('', { status: 404 }));
  const api = await serve({ github, model: replayModel });
  t.after(api.close);
  const run = await api.finish(input);
  assert.equal(run.status, 'failed');
  assert.match(run.events.at(-1)!.detail, /Check the issue URL/);
  assert.ok(!run.events.some(item => item.kind === 'model'));
});

test('recent runs return only the latest 20 titles for the requesting browser', () => {
  const store = createStore(':memory:');
  try {
    for (let n = 1; n <= 25; n++) store.create('one', n, 'replay');
    store.create('two', 999, 'replay');
    const list = store.recent('one');
    assert.equal(list.length, 20);
    assert.equal(list[0].issue, 25);
    assert.equal(list[19].issue, 6);
  } finally { store.close(); }
});

test('Markdown handoff includes the checklist and omits raw conversation and pasted body', async t => {
  const api = await serve();
  t.after(api.close);
  const run = await api.finish({ mode: 'custom', report: { title: 'Test <img> [link](bad)', body: 'internal-sample-87' } });
  run.chat = [{ engine: 'local', question: 'private-question', answer: 'private-answer', sources: [] }];
  const md = markdownReport(run);
  assert.match(md, /Questions for the reporter/);
  assert.match(md, /Draft reply/);
  assert.doesNotMatch(md, /internal-sample-87|private-question|private-answer|<img>|\[link\]\(bad\)/);
});

test('a review cannot write to a different repository after configuration changes', async t => {
  const options = { github: new GitHubRepository('demo/review', '', async () => Response.json(issue)),
    githubWrites: true, model: replayModel, db: ':memory:' };
  const app = createApp(options);
  t.after(app.close);
  app.server.listen(0, '127.0.0.1');
  await once(app.server, 'listening');
  const address = app.server.address();
  assert.ok(address && typeof address === 'object');
  const endpoint = 'http://127.0.0.1:' + address.port + '/api/runs';
  const start = await fetch(endpoint, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(input) });
  const headers = { Cookie: start.headers.get('set-cookie')!.split(';')[0], 'Content-Type': 'application/json' };
  const url = endpoint + '/' + (await start.json()).id;
  const events = await fetch(url + '/events', { headers });
  const run = JSON.parse((await events.text()).trim().split('\n').at(-1)!.slice(6)) as Run;
  assert.equal(run.writable, true);
  let requests = 0;
  options.github = new GitHubRepository('other/project', '', async () => { requests++; return Response.json(issue); });
  const decision = await fetch(url + '/decision', { method: 'POST', headers,
    body: JSON.stringify({ decision: 'approve', revision: run.proposal!.revision }) });
  assert.equal(decision.status, 403);
  assert.equal(requests, 0);
});

test('two searches returning only the original issue trigger a constrained draft and review', async t => {
  let searches = 0;
  let reviews = 0;
  let step = 0;
  const data = { ...issue, body: 'The dashboard is blank after clicking refresh on v2.1.0.' };
  const github = new GitHubRepository(input.repository, '', async url => {
    if (String(url).includes('search/issues')) { searches++; return Response.json({ items: [data] }); }
    return Response.json(data);
  });
  const api = await serve({ github, model: {
    async next(_messages, _issue, _signal, draft) {
      step++;
      const name = step === 1 ? 'read_issue' : draft?.finishOnly ? 'submit_triage' : 'search_issues';
      if (draft?.finishOnly) assert.deepEqual(draft.verdicts, ['needs_info', 'new_issue']);
      const args = name === 'read_issue' ? { issue: 103 } : name === 'search_issues' ? { query: 'dashboard blank' } :
        { verdict: 'needs_info', sources: ['issue:103'], summary: 'More details about the browser are needed.', comment: 'Which browser were you using?' };
      return { calls: [{ id: String(step), type: 'function', function: { name, arguments: JSON.stringify(args) } }], tokens: 0 };
    },
    async review() { reviews++; return { review: { supported: true, note: 'Supported by the original issue.' }, tokens: 0 }; },
  } });
  t.after(api.close);
  const run = await api.finish(input);
  assert.equal(run.status, 'review');
  assert.equal(searches, 2);
  assert.equal(step, 4);
  assert.equal(reviews, 1);
  assert.deepEqual(run.proposal?.sources, ['issue:103']);
});
