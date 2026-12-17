import { confidence } from '../server/insights.ts';
import type { Run } from '../server/contracts.ts';

// Export the reviewed findings only. Keep conversations and raw report bodies private.
function plain(value: string) {
  return value.replace(/\s+/g, ' ').trim().replace(/[\\`*_{}\[\]()<>#+!|~]/g, '\\$&');
}

export function markdownReport(run: Run) {
  const p = run.proposal;
  if (!p) throw new Error('No findings to export.');
  const original = p.evidence.find(e => 'state' in e && e.number === run.issue);
  const title = run.report?.title || original?.title || 'Custom report';
  const source = run.mode === 'github' ? (run.repository || 'GitHub') + ' #' + run.issue :
    run.report ? 'Pasted report' : 'Sample #' + run.issue;
  const method = run.mode === 'replay' ? 'Demo replay' : run.analysisFallback ? 'Local fallback' :
    run.localChecks || (run.report && !run.report.live) ? 'Local checks' : 'AI investigation';
  const lines = ['# ' + plain(title), '', plain(source) + ' · ' + method + ' · ' + run.createdAt.slice(0, 10),
    '', '## Findings', '', '**' + plain(p.label || (p.verdict === 'needs_info' ? 'Needs information' : 'Ready to verify')) + '**',
    '', plain(p.summary)];
  const rating = confidence(run);
  if (rating) lines.push('', '## Evidence confidence · ' + rating.level, '', ...rating.reasons.map(s => '- ' + plain(s)), '- ' + plain(rating.gap));
  if (p.brief) {
    lines.push('', '## Suggested priority · ' + p.brief.priority, '', plain(p.brief.impact),
      '', p.verdict === 'needs_info' ? '## Questions for the reporter' : '## Suggested checks', '',
      ...p.brief.checklist.map(text => '- [ ] ' + plain(text)));
    if (p.brief.files.length) lines.push('', '## Files to inspect', '',
      ...p.brief.files.map(file => '- ' + plain(file.path) + ' (PR #' + file.pull + ')'));
  }
  lines.push('', '## Evidence', '');
  if (run.browserSource) lines.push('- The browser supplied the selected issue. The server could not independently verify it.');
  if (run.report) lines.push('- Submitted report only');
  for (const record of p.evidence) {
    const name = ('number' in record ? ('files' in record ? 'PR ' : 'Issue ') + '#' + record.number + ' · ' : '') + plain(record.title);
    const link = record.url?.startsWith('https://github.com/') ? '[' + name + '](' + record.url + ')' : name;
    lines.push('- ' + link + ('detail' in record ? ' — ' + plain(record.detail) : ''));
  }
  if (run.testPlan) {
    const origin = { ai: 'AI-generated', local: 'Local templates', sample: 'Demo examples' }[run.testPlan.engine];
    lines.push('', '## Proposed regression tests', '', origin + ' · Not run');
    for (const c of run.testPlan.cases) lines.push('', '### ' + plain(c.title), '',
      '- **Given** ' + plain(c.given), '- **When** ' + plain(c.when), '- **Then** ' + plain(c.then), '- Source ' + plain(c.source));
  }
  lines.push('', '## Draft reply', '', plain(p.comment), '', '---', '',
    'IssueLens · ' + (run.action ? (run.mode === 'github' ? 'Label applied on GitHub' : 'Label applied in demo') :
      run.status === 'rejected' ? 'Recommendation rejected' : 'No label applied'), '');
  return lines.join('\n');
}

export function downloadReport(run: Run) {
  const blob = new Blob([markdownReport(run)], { type: 'text/markdown;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = 'issuelens-' + (run.issue || 'report') + '-' + run.id.slice(0, 8) + '.md';
  anchor.click();
  setTimeout(() => URL.revokeObjectURL(url), 10000);
}
