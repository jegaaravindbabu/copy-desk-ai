'use strict';
/**
 * POST /api/export
 * Body JSON: { paragraphs, acceptedEdits, queries, report, checklist, meta }
 * Returns:   { docxB64, xlsxB64, docxName, xlsxName }
 */
const { buildTrackedDocx } = require('../lib/docxgen');
const { buildReportXlsx } = require('../lib/xlsxgen');

function readBody(req) {
  return new Promise((resolve, reject) => {
    if (req.body && typeof req.body === 'object') return resolve(req.body);
    let data = '';
    req.on('data', c => { data += c; if (data.length > 60e6) req.destroy(); });
    req.on('end', () => { try { resolve(JSON.parse(data || '{}')); } catch (e) { reject(e); } });
    req.on('error', reject);
  });
}

function baseName(meta) {
  const f = (meta && meta.filename || 'manuscript.docx').replace(/\.docx$/i, '');
  return f.replace(/[^\w.-]+/g, '_');
}

module.exports = async (req, res) => {
  res.setHeader('Content-Type', 'application/json');
  if (req.method !== 'POST') { res.statusCode = 405; return res.end(JSON.stringify({ error: 'POST only' })); }
  try {
    const b = await readBody(req);
    const paragraphs = b.paragraphs || [];
    const acceptedEdits = b.acceptedEdits || [];
    const queries = b.queries || [];
    const meta = b.meta || { filename: 'manuscript.docx', paragraphs: paragraphs.length, words: 0, model: '-', aiUsed: false, counts: { HIGH: 0, MED: 0, LOW: 0, queries: queries.length } };

    const docx = await buildTrackedDocx(paragraphs, acceptedEdits, queries);
    const xlsx = await buildReportXlsx(b.report || [], b.checklist || [], meta);

    const base = baseName(meta);
    res.statusCode = 200;
    res.end(JSON.stringify({
      docxB64: Buffer.from(docx).toString('base64'),
      xlsxB64: Buffer.from(xlsx).toString('base64'),
      docxName: `${base}_CE_tracked.docx`,
      xlsxName: `${base}_QC_report.xlsx`,
    }));
  } catch (e) {
    res.statusCode = 500;
    res.end(JSON.stringify({ error: String(e && e.message || e) }));
  }
};
