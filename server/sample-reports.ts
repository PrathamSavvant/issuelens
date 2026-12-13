export const sampleReports: Readonly<Partial<Record<number, string>>> = {
  101: 'On v2.6.0, I opened Reports > Orders and selected Download CSV. The table showed 350 orders but the file only held 100 rows. It also happened after clearing filters. Expected all 350 orders.',
  102: 'Using v2.3.0. Reports > Orders > Download CSV truncates the file after the first 100 rows. The table shows all 240 records. No filters applied. Can reproduce every time.',
  103: "The dashboard doesn't work. It was fine last week. Can you fix it?",
};
