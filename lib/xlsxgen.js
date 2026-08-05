'use strict';
/** Build the exception report (.xlsx) colour-coded by severity, plus the CE checklist sheet. */
const ExcelJS = require('exceljs');

const SEV_FILL = {
  HIGH: 'FFFF5D7A', MED: 'FFFFC24D', LOW: 'FF3EE7FF', INFO: 'FF9FB0D6',
};

async function buildReportXlsx(report, checklist, meta) {
  const wb = new ExcelJS.Workbook();
  wb.creator = 'CopyDesk AI';
  wb.created = new Date();

  // --- Exception report
  const ws = wb.addWorksheet('Exception report');
  ws.columns = [
    { header: 'Severity', key: 'sev', width: 12 },
    { header: 'Rule id', key: 'rule', width: 26 },
    { header: 'Location', key: 'loc', width: 16 },
    { header: 'Finding', key: 'finding', width: 70 },
    { header: 'Disposition', key: 'disp', width: 14 },
  ];
  ws.getRow(1).font = { bold: true };
  report.forEach(r => {
    const row = ws.addRow({ sev: r.sev, rule: r.rule, loc: r.location, finding: r.finding, disp: (r.disposition || '').toUpperCase() });
    const c = row.getCell('sev');
    c.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: SEV_FILL[r.sev] || 'FFEEEEEE' } };
    c.font = { bold: true };
    row.getCell('finding').alignment = { wrapText: true };
  });

  // --- CE checklist
  const cs = wb.addWorksheet('CE checklist');
  cs.columns = [
    { header: '#', key: 'n', width: 5 },
    { header: 'Checklist point', key: 'pt', width: 46 },
    { header: 'Evidenced', key: 'ev', width: 30 },
    { header: 'Done', key: 'done', width: 8 },
  ];
  cs.getRow(1).font = { bold: true };
  checklist.forEach((c, i) => {
    const row = cs.addRow({ n: i + 1, pt: c[0], ev: c[1], done: '✓' });
    row.getCell('done').fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF3FF0A8' } };
  });

  // --- Summary
  const su = wb.addWorksheet('Summary');
  su.columns = [{ key: 'k', width: 24 }, { key: 'v', width: 40 }];
  [['File', meta.filename], ['Paragraphs', meta.paragraphs], ['Words', meta.words],
   ['Model', meta.model], ['AI used', meta.aiUsed ? 'yes' : 'no (deterministic only)'],
   ['HIGH', meta.counts.HIGH], ['MED', meta.counts.MED], ['LOW', meta.counts.LOW],
   ['Author queries', meta.counts.queries]].forEach(([k, v]) => {
    const row = su.addRow({ k, v }); row.getCell('k').font = { bold: true };
  });

  return wb.xlsx.writeBuffer();
}

module.exports = { buildReportXlsx };
