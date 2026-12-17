import type { Run } from './contracts.ts';

export function confidence(run: Run) {
  const p = run.proposal;
  if (!p) return null;
  const evidence = p.evidence.filter(item => p.sources.includes(item.id));
  const original = run.report ?? evidence.find(e => 'state' in e && e.number === run.issue);
  const prior = evidence.find(e => 'state' in e && e.number < run.issue);
  const body = original && 'body' in original ? original.title + ' ' + original.body : '';
  const versions = (body.match(/\bv?\d+(?:\.\d+)+(?:[-+][a-z\d.-]+)?\b/gi) ?? [])
    .map(tag => tag.toLowerCase().replace(/^v/, ''));
  const comparison = evidence.find(e => 'containsFix' in e && e.containsFix !== null &&
    versions.includes(e.tag.toLowerCase().replace(/^v/, '')) &&
    evidence.some(pr => 'mergeSha' in pr && !!pr.mergeSha && pr.number === e.pull));
  const reasons: string[] = [];
  if (prior && 'number' in prior) reasons.push('The review cites earlier issue #' + prior.number + '.');
  if (comparison && 'containsFix' in comparison) {
    reasons.push(comparison.tag + (comparison.containsFix ? ' contains the merge commit for PR #' :
      ' does not contain the merge commit for PR #') + comparison.pull + '.');
  }
  if (run.browserSource) reasons.push('The selected issue came from the browser and could not be independently verified.');
  const limited = p.verdict === 'needs_info' || run.analysisFallback || run.browserSource || !original;
  const linked = prior && 'state' in prior && comparison && 'containsFix' in comparison &&
    evidence.some(item => 'mergeSha' in item && item.number === comparison.pull &&
      (item.body.match(/#\d+\b/g)?.includes('#' + prior.number) || prior.body.match(/#\d+\b/g)?.includes('#' + item.number)));
  const strong = linked && comparison && 'containsFix' in comparison && comparison.containsFix && p.verdict === 'regression';
  const level = limited ? 'Limited' : strong ? 'Strong' : prior || comparison ? 'Moderate' : 'Limited';
  if (!reasons.length) reasons.push('The report has no cited earlier issue or verified release comparison.');
  const gap = p.verdict === 'needs_info' ? 'More reproduction details are needed to classify the issue.' :
    run.analysisFallback ? 'AI analysis was unavailable. Verify the local checks manually.' :
    strong ? 'The fix shipped. Reproduction is still needed to establish the cause.' :
    p.verdict === 'duplicate' ? 'Compare the steps and build before closing this as a duplicate.' :
    'Reproduce the behavior on the reported build to confirm it.';
  return { level, reasons, gap };
}

export function sourceGroup(run: Run) {
  if (run.mode === 'custom') return 'Pasted reports';
  if (run.mode === 'github') return run.repository?.toLowerCase() || 'GitHub (legacy)';
  return 'Sample records';
}

function emptyGroup(name: string, dates: string[]) {
  return {
    name, runs: 0, finished: 0, failed: 0, pending: 0, applied: 0, high: 0, testCases: 0,
    days: dates.map(date => ({ date, count: 0 })),
    verdicts: { regression: 0, duplicate: 0, needs_info: 0, new_issue: 0, ready: 0 },
    recurring: [] as { number: number; title: string; issues: number[]; runId: string }[],
    attention: [] as { id: string; title: string; issue: number; reason: string }[],
  };
}
export type Analytics = ReturnType<typeof emptyGroup>;

// Count investigation attempts by creation day. Multiple reruns of one report
// cannot create a recurring issue on their own.
export function summarize(runs: Iterable<Run>, now = Date.now()): Analytics[] {
  const dates = Array.from({ length: 7 }, (_, i) => new Date(now - (6 - i) * 86400000).toISOString().slice(0, 10));
  const groups = new Map<string, Analytics>();
  const references = new Map<string, Map<number, Analytics['recurring'][number]>>();
  for (const run of runs) {
    const index = dates.indexOf(run.createdAt.slice(0, 10));
    if (index < 0) continue;
    const name = sourceGroup(run);
    if (!groups.has(name)) {
      groups.set(name, emptyGroup(name, dates));
      references.set(name, new Map());
    }
    const group = groups.get(name)!;
    group.runs++;
    group.days[index].count++;
    if (run.status === 'failed') group.failed++;
    const p = run.proposal;
    if (!p) continue;
    group.finished++;
    if (run.status === 'review') group.pending++;
    if (run.status === 'applied') group.applied++;
    if (p.brief?.priority === 'High') group.high++;
    group.testCases += run.testPlan?.cases.length ?? 0;
    group.verdicts[p.verdict === 'new_issue' && !p.label ? 'ready' : p.verdict]++;
    const original = p.evidence.find(e => 'state' in e && e.number === run.issue);
    if (group.attention.length < 6 && (run.status === 'review' || run.status === 'complete')) {
      group.attention.push({ id: run.id, issue: run.issue, title: run.report?.title || original?.title || 'Custom report',
        reason: p.verdict === 'needs_info' ? 'Needs information' : p.brief?.priority === 'High' ? 'High priority' :
          run.status === 'review' ? 'Ready for review' : 'Report ready' });
    }
    if (name === 'GitHub (legacy)') continue;
    const refs = references.get(name)!;
    for (const e of p.evidence) {
      if (!('state' in e) || e.number >= run.issue || !p.sources.includes(e.id)) continue;
      if (!refs.has(e.number)) refs.set(e.number, { number: e.number, title: e.title, issues: [], runId: run.id });
      const entry = refs.get(e.number)!;
      if (!entry.issues.includes(run.issue)) entry.issues.push(run.issue);
    }
  }
  for (const [name, group] of groups) {
    group.recurring = [...references.get(name)!.values()].filter(e => e.issues.length > 1)
      .sort((a, b) => b.issues.length - a.issues.length).slice(0, 5);
  }
  return [...groups.values()];
}
