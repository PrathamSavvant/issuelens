import type { Issue, Pull } from './contracts.ts';
import { sampleReports } from './sample-reports.ts';

export const cases = [
  { issue: 101, title: 'CSV export stops after 100 rows', area: 'Exports', intent: 'Check a possible regression', description: 'An older fix looks relevant. Did it ship in the reported release?' },
  { issue: 102, title: 'Missing rows in the report download', area: 'Exports', intent: 'Investigate a suspected duplicate', description: 'Compare a new report with a known issue and its fix.' },
  { issue: 103, title: 'The dashboard is broken', area: 'Dashboard', intent: 'Ask for the missing details', description: 'Decide what to ask when the report has little evidence.' },
];

const records = [
  ...cases.map(item => ({ number: item.issue, title: item.title, body: sampleReports[item.issue]!, state: 'open' as const })),
  { number: 41, title: 'Export reads the first page of orders only', body: 'On v2.3.0, CSV export stops after 100 rows because the exporter reads only the first page of the orders API. Reproduced with 240 orders. Fixed by PR #58.', state: 'closed' },
  { number: 69, title: 'Report date filter omits orders near midnight', body: 'Filtered reports can omit records near midnight when selecting two dates in local time. CSV and on-screen totals agree. This affects timezone handling.', state: 'open' },
  { number: 76, title: 'Dashboard card shows stale totals after refresh', body: 'Only the Revenue card lags after refresh and updates after 30 seconds. Browser cache settings are unrelated.', state: 'closed' },
] as const;

export const sampleIssues: Issue[] = records.map(issue => ({ ...issue, id: `issue:${issue.number}`, labels: [], url: null }));
export const samplePull: Pull = {
  id: 'pr:58', number: 58, title: 'Follow pagination cursors during CSV export',
  body: 'Closes #41. The exporter now follows each cursor before serializing all rows.',
  url: null, mergeSha: 'f125a2c', mergedAt: '2026-11-20T10:30:00Z', files: ['reports/export_csv.py', 'tests/test_export_csv.py'],
};
