// Shared by the server and UI. Never pass a pasted URL to fetch.
export function validRepository(name: string) {
  return /^[a-z\d][a-z\d-]{0,38}\/[\w.-]{1,100}$/i.test(name) && !/\/\.{1,2}$/.test(name);
}

export function githubTarget(value: string, configured?: string | null) {
  const input = value.trim();
  const match = /^https:\/\/github\.com\/([^/?#]+\/[^/?#]+)\/issues\/([1-9]\d{0,8})\/?(?:[?#]\S*)?$/i.exec(input);
  if (match && validRepository(match[1])) {
    if (configured && match[1].toLowerCase() !== configured.toLowerCase()) return null;
    return { repository: configured || match[1], issue: Number(match[2]) };
  }
  if (configured && /^#?[1-9]\d{0,8}$/.test(input)) {
    return { repository: configured, issue: Number(input.replace('#', '')) };
  }
  return null;
}

export function repositoryTarget(value: string, configured?: string | null) {
  const match = /^(?:https:\/\/github\.com\/)?([^/?#]+\/[^/?#]+)(?:\/issues)?\/?(?:[?#]\S*)?$/i.exec(value.trim());
  const name = match?.[1].replace(/\.git$/i, '');
  if (!name || !validRepository(name) || (configured && configured.toLowerCase() !== name.toLowerCase())) return null;
  return configured || name;
}

export type IssueChoice = { number: number; title: string; state: 'open' | 'closed' };
export type BrowserIssue = IssueChoice & { body: string };

export function recentIssuesPath(name: string) {
  const query = new URLSearchParams({ q: 'repo:' + name + ' is:issue', sort: 'updated', order: 'desc', per_page: '12' });
  return '/search/issues?' + query;
}

// Search can include unrelated results or PRs. Only accept canonical issue URLs in this repository.
export function issueChoice(name: string, item: unknown): IssueChoice | null {
  if (!item || typeof item !== 'object') return null;
  const row = item as Record<string, unknown>;
  const link = typeof row.html_url === 'string' && githubTarget(row.html_url, name);
  if (!link || row.pull_request || link.issue !== row.number || typeof row.title !== 'string' ||
      (row.state !== 'open' && row.state !== 'closed')) return null;
  return { number: link.issue, title: row.title.slice(0, 180), state: row.state };
}

export function issueChoices(name: string, result: unknown) {
  if (!result || typeof result !== 'object' || !('items' in result) || !Array.isArray(result.items))
    throw new Error('GitHub returned an invalid issue list.');
  return result.items.map(row => issueChoice(name, row)).filter((item): item is IssueChoice => !!item).slice(0, 12);
}
