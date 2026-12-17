import { issueChoices, recentIssuesPath, validRepository } from './github-target.ts';
import { z } from 'zod';
import { IssueRecord, PullRecord, ComparisonRecord } from './contracts.ts';
import type { Comparison, Issue, Pull } from './contracts.ts';
import { sampleIssues, samplePull } from './fixtures.ts';

export interface Repository {
  issue(number: number, signal?: AbortSignal): Promise<Issue>;
  search(query: string, signal?: AbortSignal): Promise<Issue[]>;
  pull(number: number, signal?: AbortSignal): Promise<Pull>;
  release(pull: number, tag: string, signal?: AbortSignal): Promise<Comparison>;
}

const terms = (query: string) => query.toLowerCase().match(/[a-z0-9_-]{2,}/g)?.slice(0, 8) ?? [];
const score = (issue: Issue, words: string[]) => words.reduce((total, word) => total + (issue.title.toLowerCase().includes(word) ? 3 : 0) + (issue.body.toLowerCase().includes(word) ? 1 : 0), 0);

export const sampleRepository: Repository = {
  async issue(number) {
    const record = sampleIssues.find(issue => issue.number === number);
    if (!record) throw new Error('This issue does not exist in the sample repository.');
    return record;
  },
  async search(query) {
    return sampleIssues.map(issue => ({ issue, score: score(issue, terms(query)) }))
      .filter(hit => hit.score > 0).sort((a, b) => b.score - a.score).slice(0, 4).map(hit => hit.issue);
  },
  async pull(number) {
    if (number !== samplePull.number) throw new Error('This pull request does not exist in the sample repository.');
    return samplePull;
  },
  async release(pull, tag) {
    if (pull !== samplePull.number) throw new Error('The sample PR is unavailable.');
    const containsFix = tag === 'v2.6.0' ? true : tag === 'v2.3.0' ? false : null;
    const detail = containsFix === null ? 'The reported release is unavailable.' : containsFix ? 'The fix commit is included in the reported release.' : 'The reported release predates the fix commit.';
    return { id: `compare:${pull}:${tag}`, title: `PR #${pull} in ${tag}`, url: null, pull, tag, containsFix, detail };
  },
};

const RawIssue = z.object({
  number: z.number(), title: z.string(), body: z.string().nullable(), state: z.enum(['open', 'closed']),
  html_url: z.string(), pull_request: z.unknown().optional(),
  labels: z.array(z.union([z.string(), z.object({ name: z.string() })])).default([]),
});
const RawPull = z.object({ number: z.number(), title: z.string(), body: z.string().nullable(), html_url: z.string(), merge_commit_sha: z.string().nullable(), merged_at: z.string().nullable() });

export class GitHubUnavailable extends Error {}

export class GitHubRepository implements Repository {
  readonly name: string;
  private readonly token: string;
  private readonly request: typeof fetch;

  constructor(name: string, token: string, request: typeof fetch = fetch) {
    if (!validRepository(name)) throw new Error('GITHUB_REPO must use owner/name format.');
    this.name = name;
    this.token = token;
    this.request = request;
  }

  private get base() { return `/repos/${this.name}`; }

  private async api(path: string, signal?: AbortSignal, body?: unknown): Promise<unknown> {
    const timeout = AbortSignal.timeout(12000);
    const response = await this.request(`https://api.github.com${path}`, {
      headers: { Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28', 'User-Agent': 'IssueLens',
        ...(this.token ? { Authorization: `Bearer ${this.token}` } : {}), ...(body ? { 'Content-Type': 'application/json' } : {}) },
      method: body ? 'POST' : 'GET', body: body ? JSON.stringify(body) : undefined,
      signal: signal ? AbortSignal.any([signal, timeout]) : timeout, redirect: 'error',
    }).catch(error => {
      signal?.throwIfAborted();
      if (body) throw error;
      throw new GitHubUnavailable('Could not reach GitHub. Check the network and try again.');
    });
    if (response.status === 403 || response.status === 429) {
      const seconds = Number(response.headers.get('retry-after')) ||
        (Number(response.headers.get('x-ratelimit-reset')) - Date.now() / 1000);
      const wait = seconds > 0 ? 'Try again in ' + Math.ceil(seconds / 60) + ' min.' : 'Try again later.';
      throw new GitHubUnavailable('GitHub denied access or reached its request limit. ' + wait);
    }
    if (response.status >= 500) throw new GitHubUnavailable('GitHub is temporarily unavailable. Try again later.');
    if (!response.ok) throw new Error(`GitHub request failed (${response.status}).`);
    return response.json();
  }

  async requirePublic(signal?: AbortSignal) {
    // A misconfigured public token must never turn this service into a private repo reader.
    const repo = await this.api(this.base, signal);
    const metadata = z.object({ private: z.literal(false), visibility: z.literal('public'), full_name: z.string() }).safeParse(repo);
    if (!metadata.success || metadata.data.full_name.toLowerCase() !== this.name.toLowerCase())
      throw new Error('Choose a public GitHub repository.');
  }

  async recentIssues(signal?: AbortSignal) {
    return issueChoices(this.name, await this.api(recentIssuesPath(this.name), signal));
  }

  private issueRecord(raw: z.infer<typeof RawIssue>) {
    if (raw.pull_request) throw new Error('Choose an issue number rather than a pull request.');
    return IssueRecord.parse({ id: `issue:${raw.number}`, number: raw.number, title: raw.title.slice(0, 180),
      body: (raw.body ?? '').slice(0, 2400), state: raw.state, url: `https://github.com/${this.name}/issues/${raw.number}`,
      labels: raw.labels.map(label => typeof label === 'string' ? label : label.name).slice(0, 20) });
  }

  async issue(number: number, signal?: AbortSignal) {
    try {
      return this.issueRecord(RawIssue.parse(await this.api(`${this.base}/issues/${number}`, signal)));
    } catch (error) {
      if (error instanceof Error && error.message.includes('(404)')) throw new Error('Issue unavailable. Check the issue URL and repository permissions.');
      throw error;
    }
  }

  async search(query: string, signal?: AbortSignal) {
    const common = new Set(['the', 'for', 'and', 'from', 'with', 'repo', 'issue', 'pull', 'state', 'label', 'updated', 'sort', 'order', 'created', 'in', 'is', 'or', 'not']);
    const words = terms(query).filter(word => !common.has(word));
    if (!words.length) return [];
    const options = new URLSearchParams({ q: `repo:${this.name} is:issue ${words.map(word => `"${word}"`).join(' ')}`, per_page: '6' });
    const result = z.object({ items: z.array(RawIssue) }).parse(await this.api(`/search/issues?${options}`, signal));
    const prefix = `https://github.com/${this.name.toLowerCase()}/issues/`;
    return result.items.filter(issue => !issue.pull_request && issue.html_url.toLowerCase().startsWith(prefix)).slice(0, 4).map(issue => this.issueRecord(issue));
  }

  async pull(number: number, signal?: AbortSignal) {
    const path = `${this.base}/pulls/${number}`;
    const raw = RawPull.parse(await this.api(path, signal));
    const files = z.array(z.object({ filename: z.string() })).parse(await this.api(`${path}/files?per_page=10`, signal));
    return PullRecord.parse({ id: `pr:${raw.number}`, number: raw.number, title: raw.title.slice(0, 180), body: (raw.body ?? '').slice(0, 1800),
      url: `https://github.com/${this.name}/pull/${raw.number}`, mergeSha: raw.merged_at ? raw.merge_commit_sha : null, mergedAt: raw.merged_at,
      files: files.map(file => file.filename.slice(0, 200)) });
  }

  async release(pull: number, tag: string, signal?: AbortSignal) {
    const record = await this.pull(pull, signal);
    const base = { id: `compare:${pull}:${tag}`, title: `PR #${pull} in ${tag}`, pull, tag };
    if (!record.mergeSha) return { ...base, url: record.url, containsFix: false, detail: 'GitHub reports that the pull request has no merged commit.' };
    const ref = encodeURIComponent(tag);
    let tagExists: boolean;
    try { await this.api(`${this.base}/git/ref/tags/${ref}`, signal); tagExists = true; }
    catch (error) { if (!(error instanceof Error) || !error.message.includes('(404)')) throw error; tagExists = false; }
    if (!tagExists) return { ...base, url: null, containsFix: null, detail: 'No exact tag exists for this version.' };
    const comparison = `${encodeURIComponent(record.mergeSha)}...${ref}`;
    const state = z.object({ status: z.enum(['ahead', 'identical', 'behind', 'diverged']) }).parse(await this.api(`${this.base}/compare/${comparison}?per_page=1`, signal));
    const containsFix = state.status === 'ahead' || state.status === 'identical';
    return ComparisonRecord.parse({ ...base, url: `https://github.com/${this.name}/compare/${comparison}`, containsFix,
      detail: containsFix ? 'The exact release tag contains the merged fix commit.' : 'The merged fix commit is not an ancestor of the exact release tag.' });
  }

  async applyLabel(issue: number, label: string) {
    const existing = await this.issue(issue);
    if (!existing.labels.includes(label)) await this.api(`${this.base}/issues/${issue}/labels`, undefined, { labels: [label] });
    return { label, url: existing.url, at: new Date().toISOString() };
  }
}
