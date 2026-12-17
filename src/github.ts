import { issueChoice, issueChoices, recentIssuesPath, validRepository } from '../server/github-target.ts';
import type { BrowserIssue } from '../server/github-target.ts';

// Anonymous, fixed-origin requests only. The server still handles all authenticated reads.
async function publicRead(path: string) {
  const response = await fetch('https://api.github.com' + path, {
    credentials: 'omit', redirect: 'error', referrerPolicy: 'no-referrer', signal: AbortSignal.timeout(6500),
  });
  if (!response.ok) throw new Error('GitHub could not load this public record.');
  return response.json();
}

export async function browseIssues(name: string) {
  if (!validRepository(name)) throw new Error('Invalid GitHub repository.');
  return issueChoices(name, await publicRead(recentIssuesPath(name)));
}

export async function browserCopy(name: string, issue: number): Promise<BrowserIssue | undefined> {
  if (!validRepository(name) || !Number.isSafeInteger(issue) || issue < 1) return;
  try {
    const raw = await publicRead('/repos/' + name + '/issues/' + issue);
    const choice = issueChoice(name, raw);
    if (choice?.number === issue && (raw.body === null || typeof raw.body === 'string'))
      return { ...choice, body: (raw.body ?? '').slice(0, 2400) };
  } catch { /* The server can still retrieve the issue when browser access is blocked. */ }
}
