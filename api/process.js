'use strict';
/**
 * POST /api/process
 * Body JSON: { filename: string, fileB64: string }  (a .docx as base64)
 * Returns:   { meta, paragraphs, proposals, report, checklist, ai }
 *
 * Pipeline (PRD §6): parse -> deterministic QC -> Claude judgment pass -> assemble.
 * Deterministic runs first and free; Claude is only asked for the judgment layer.
 */
const { parseDocx } = require('../lib/parse');
const { runRules } = require('../lib/rules');
const { claudeCopyedit } = require('../lib/claude');

function readBody(req) {
  return new Promise((resolve, reject) => {
    if (req.body && typeof req.body === 'object') return resolve(req.body);
    let data = '';
    req.on('data', c => { data += c; if (data.length > 60e6) req.destroy(); });
    req.on('end', () => { try { resolve(JSON.parse(data || '{}')); } catch (e) { reject(e); } });
    req.on('error', reject);
  });
}

let pid = 0;
const npid = () => 'p' + String(++pid).padStart(3, '0');

function detToProposal(f) {
  const type = f.proposed != null ? 'edit' : (f.disposition === 'query' ? 'query' : 'flag');
  return {
    id: npid(), rule: f.rule_id, sev: f.severity, model: 'det-engine', para: f.para,
    type, touches_data: f.touches_data, disposition: f.disposition,
    original: f.original, proposed: f.proposed, query: type === 'query' ? f.message : null,
    rationale: f.message, location: f.location,
  };
}

function aiEditToProposal(e) {
  return {
    id: npid(), rule: e.rule_id || 'ai.edit', sev: e.severity || 'MED', model: 'claude', para: e.para ?? 0,
    type: 'edit', touches_data: !!e.touches_data, disposition: e.touches_data ? 'query' : 'auto',
    original: e.original, proposed: e.proposed, query: null,
    rationale: e.rationale || '', location: '¶' + (e.para ?? 0),
  };
}
function aiQueryToProposal(q) {
  return {
    id: npid(), rule: q.rule_id || 'ai.query', sev: q.severity || 'MED', model: 'claude', para: q.para ?? 0,
    type: 'query', touches_data: !!q.touches_data, disposition: 'query',
    original: null, proposed: null, query: q.text, rationale: 'Reason: ' + (q.reason || 'other') + (q.target ? ' · ' + q.target : ''),
    location: q.target || ('¶' + (q.para ?? 0)),
  };
}

function buildChecklist(paragraphs, proposals) {
  const has = rule => proposals.some(p => p.rule.startsWith(rule));
  const cnt = rule => proposals.filter(p => p.rule.startsWith(rule)).length;
  return [
    ['Document parsed (all changes accepted)', `${paragraphs.length} paragraphs`],
    ['Title reviewed for sentence case', has('title.') ? 'flagged' : 'ok'],
    ['Abbreviations define-once', has('abbrev.') ? cnt('abbrev.') + ' proposals' : 'no issues'],
    ['US spelling enforced', has('spelling.') ? cnt('spelling.') + ' fixes' : 'no issues'],
    ['Statistics notation P<0.05', has('micro.stats') ? cnt('micro.stats') + ' fixes' : 'ok'],
    ['Units spaced, capital L', has('micro.unit') ? cnt('micro.unit') + ' fixes' : 'ok'],
    ['Double spaces / punctuation', (cnt('micro.double-space') + cnt('micro.double-punct')) + ' fixes'],
    ['Keywords 3–6', has('structure.keyword') ? 'flagged' : 'ok'],
    ['Every table/figure cited', has('xref.uncited') ? cnt('xref.uncited') + ' queries' : 'ok'],
    ['Reference numbering in order', has('xref.numbering') ? 'gap flagged' : 'ok'],
    ['Data-touching items raised as queries', proposals.filter(p => p.touches_data).length + ' queries'],
    ['Author queries drafted', proposals.filter(p => p.type === 'query').length + ' total'],
  ];
}

module.exports = async (req, res) => {
  res.setHeader('Content-Type', 'application/json');
  if (req.method !== 'POST') { res.statusCode = 405; return res.end(JSON.stringify({ error: 'POST only' })); }
  try {
    const body = await readBody(req);
    if (!body.fileB64) { res.statusCode = 400; return res.end(JSON.stringify({ error: 'Missing fileB64' })); }
    const buf = Buffer.from(body.fileB64, 'base64');

    // 1) parse
    const { paragraphs, wordCount } = await parseDocx(buf);

    // 2) deterministic QC
    const { findings } = runRules(paragraphs);

    // 3) Claude judgment pass
    const ai = await claudeCopyedit(paragraphs, findings);

    // 4) assemble unified proposals
    const proposals = [
      ...findings.map(detToProposal),
      ...ai.edits.map(aiEditToProposal),
      ...ai.queries.map(aiQueryToProposal),
    ];
    const order = { HIGH: 0, MED: 1, LOW: 2, INFO: 3 };
    proposals.sort((a, b) => (order[a.sev] ?? 9) - (order[b.sev] ?? 9));

    const report = proposals.map(p => ({
      sev: p.sev, rule: p.rule, location: p.location,
      finding: p.type === 'query' ? (p.query || p.rationale) : (p.rationale || 'Proposed edit'),
      disposition: p.disposition,
    }));

    const checklist = buildChecklist(paragraphs, proposals);

    res.statusCode = 200;
    res.end(JSON.stringify({
      meta: {
        filename: body.filename || 'manuscript.docx',
        paragraphs: paragraphs.length, words: wordCount,
        model: ai.model, aiUsed: ai.used, aiError: ai.error || null,
        counts: {
          HIGH: proposals.filter(p => p.sev === 'HIGH').length,
          MED: proposals.filter(p => p.sev === 'MED').length,
          LOW: proposals.filter(p => p.sev === 'LOW').length,
          queries: proposals.filter(p => p.type === 'query').length,
        },
      },
      paragraphs, proposals, report, checklist,
    }));
  } catch (e) {
    res.statusCode = 500;
    res.end(JSON.stringify({ error: String(e && e.message || e) }));
  }
};
