'use strict';
/**
 * Deterministic QC engine (no LLM). Each rule emits findings with a severity,
 * a disposition (auto-fixable / query-only / manual), and — where it can safely
 * auto-fix — a suggested edit {original, proposed}. Data-touching checks are
 * always query-only. Mirrors PRD §6.2.
 */

const US_SPELLING = [
  [/\banalyse(d|s|r)?\b/gi, m => m.replace(/analyse/i, 'analyze').replace(/Analyse/, 'Analyze')],
  [/\bcolour(s|ed|ing)?\b/gi, m => m.replace(/colour/i, 'color')],
  [/\bcentre(s|d)?\b/gi, m => m.replace(/centre/i, 'center')],
  [/\bhaemorrhage(s|d)?\b/gi, m => m.replace(/haemorrhage/i, 'hemorrhage')],
  [/\btumour(s)?\b/gi, m => m.replace(/tumour/i, 'tumor')],
  [/\boedema\b/gi, () => 'edema'],
  [/\bfoetal\b/gi, () => 'fetal'],
  [/\blabelled\b/gi, () => 'labeled'],
  [/\bmodelling\b/gi, () => 'modeling'],
];

let seq = 0;
const nid = () => 'd' + String(++seq).padStart(3, '0');

function pushEdit(list, { rule, sev, para, loc, msg, original, proposed, disposition, data }) {
  list.push({
    id: nid(), rule_id: rule, severity: sev, para, location: loc || ('¶' + para),
    message: msg, original: original ?? null, proposed: proposed ?? null,
    disposition: disposition || (proposed != null ? 'auto' : 'manual'),
    touches_data: !!data, source: 'det-engine',
  });
}

function runRules(paragraphs) {
  seq = 0;
  const findings = [];
  const bodyText = paragraphs.map(p => p.text).join('\n');

  paragraphs.forEach(p => {
    const t = p.text;
    if (!t.trim()) return;

    // Compose all micro-style auto-fixes into ONE proposal per paragraph, so
    // multiple fixes on the same line apply together (and export cleanly).
    let fixed = t;
    const applied = [];
    let sev = 'LOW';

    // stats-notation (P < 0.05 -> P<0.05, uppercase roman P)
    const statsFixed = fixed.replace(/\bp\s*([<>=≤≥])\s*(0?\.\d+)/gi, (mm, op, n) => 'P' + op + n);
    if (statsFixed !== fixed) { applied.push('micro.stats-notation'); sev = 'MED'; fixed = statsFixed; }

    // unit-spacing (10ml -> 10 mL, 2hours -> 2 h)
    let unitFixed = fixed
      .replace(/\b(\d+(?:\.\d+)?)\s*ml\b/g, '$1 mL')
      .replace(/\b(\d+(?:\.\d+)?)\s*(mg|kg|mm|cm|mL|L|mmol|mol)\b/g, '$1 $2')
      .replace(/\b(\d+(?:\.\d+)?)\s*hours?\b/g, '$1 h');
    if (unitFixed !== fixed) { applied.push('micro.unit-spacing'); fixed = unitFixed; }

    // US spelling
    let spellFixed = fixed;
    US_SPELLING.forEach(([re, fn]) => { spellFixed = spellFixed.replace(re, fn); });
    if (spellFixed !== fixed) { applied.push('spelling.us'); fixed = spellFixed; }

    // doubled punctuation
    const punctFixed = fixed.replace(/([,.;:])\1+/g, '$1');
    if (punctFixed !== fixed) { applied.push('micro.double-punct'); fixed = punctFixed; }

    // double spaces (last, tidies anything the above left behind)
    const spaceFixed = fixed.replace(/ {2,}/g, ' ');
    if (spaceFixed !== fixed) { applied.push('micro.double-space'); fixed = spaceFixed; }

    if (fixed !== t) {
      const label = { 'micro.stats-notation': 'stats notation', 'micro.unit-spacing': 'unit spacing',
        'spelling.us': 'US spelling', 'micro.double-punct': 'doubled punctuation', 'micro.double-space': 'double spaces' };
      pushEdit(findings, {
        rule: applied.length === 1 ? applied[0] : 'micro.autofix',
        sev, para: p.idx, disposition: 'auto', original: t, proposed: fixed,
        msg: 'Micro-style: ' + applied.map(r => label[r] || r).join(', ') + '.',
      });
    }
  });

  // -- title.sentence-case  (heuristic on the title paragraph)
  const title = paragraphs.find(p => (p.style && /title/i.test(p.style))) || paragraphs[0];
  if (title && title.text.trim()) {
    const words = title.text.trim().split(/\s+/).filter(w => w.length > 3);
    const capped = words.filter(w => /^[A-Z][a-z]+$/.test(w));
    if (words.length >= 4 && capped.length / words.length > 0.6) {
      pushEdit(findings, { rule: 'title.sentence-case', sev: 'HIGH', para: title.idx, loc: 'Title',
        msg: 'Title appears to be in Title Case; house style requires sentence case.', disposition: 'manual' });
    }
  }

  // -- structure.keyword-count (3–6)
  const kwPara = paragraphs.find(p => /^\s*key[\s-]?words?\b/i.test(p.text));
  if (kwPara) {
    const after = kwPara.text.replace(/^\s*key[\s-]?words?\s*[:.-]?\s*/i, '');
    const kws = after.split(/[;,]/).map(s => s.trim()).filter(Boolean);
    if (kws.length && (kws.length < 3 || kws.length > 6)) {
      pushEdit(findings, { rule: 'structure.keyword-count', sev: 'MED', para: kwPara.idx, loc: 'Keywords',
        msg: `${kws.length} keywords found (house style requires 3–6).`, disposition: 'manual' });
    }
  }

  // -- xref.uncited-table / uncited-figure
  ['Table', 'Figure'].forEach(kind => {
    const defRe = new RegExp('^\\s*' + kind + '\\s+([IVX]+|\\d+)\\b', 'i');
    const defined = new Set();
    paragraphs.forEach(p => { const m = defRe.exec(p.text); if (m) defined.add(m[1].toUpperCase()); });
    defined.forEach(num => {
      const citeRe = new RegExp('\\b' + kind + '\\s+' + num + '\\b', 'i');
      // count citations outside the caption paragraph
      let cites = 0;
      paragraphs.forEach(p => { if (!defRe.test(p.text) && citeRe.test(p.text)) cites++; });
      if (cites === 0) {
        pushEdit(findings, { rule: `xref.uncited-${kind.toLowerCase()}`, sev: 'MED', para: 0, loc: `${kind} ${num}`,
          msg: `${kind} ${num} is defined but never cited in the body.`, disposition: 'query' });
      }
    });
  });

  // -- xref.numbering-gap in references
  const refNums = [];
  paragraphs.forEach(p => { const m = /^\s*(\d{1,3})[.)]\s+\p{L}/u.exec(p.text); if (m) refNums.push(parseInt(m[1], 10)); });
  if (refNums.length > 3) {
    for (let i = 1; i < refNums.length; i++) {
      if (refNums[i] - refNums[i - 1] > 1) {
        pushEdit(findings, { rule: 'xref.numbering-gap', sev: 'HIGH', para: 0, loc: 'References',
          msg: `Reference numbering gap: ${refNums[i - 1]} → ${refNums[i]}.`, disposition: 'manual' });
        break;
      }
    }
  }

  return { findings, bodyText };
}

module.exports = { runRules };
