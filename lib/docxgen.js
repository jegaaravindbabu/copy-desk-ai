'use strict';
/**
 * Build a real tracked-changes .docx from the review decisions.
 * Accepted edits are written as <w:del>(original)</w:del><w:ins>(proposed)</w:ins>
 * so the recipient sees genuine Word tracked changes. Author queries are placed
 * in a "NOTES FOR THE AUTHORS" block at the top (PRD §6.5). Built by hand as
 * OOXML + JSZip so the revisions are authentic, not a visual imitation.
 */
const JSZip = require('jszip');

const esc = s => String(s == null ? '' : s)
  .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
  .replace(/"/g, '&quot;');

const AUTHOR = 'CopyDesk AI';
const DATE = new Date().toISOString().replace(/\.\d+Z$/, 'Z');
let rev = 0;
const rid = () => ++rev;

function run(text, opts = {}) {
  const rpr = opts.bold ? '<w:rPr><w:b/></w:rPr>' : '';
  return `<w:r>${rpr}<w:t xml:space="preserve">${esc(text)}</w:t></w:r>`;
}
function insRun(text) {
  return `<w:ins w:id="${rid()}" w:author="${AUTHOR}" w:date="${DATE}"><w:r><w:t xml:space="preserve">${esc(text)}</w:t></w:r></w:ins>`;
}
function delRun(text) {
  return `<w:del w:id="${rid()}" w:author="${AUTHOR}" w:date="${DATE}"><w:r><w:delText xml:space="preserve">${esc(text)}</w:delText></w:r></w:del>`;
}
function para(inner, opts = {}) {
  const ppr = opts.style ? `<w:pPr><w:pStyle w:val="${opts.style}"/></w:pPr>` : '';
  return `<w:p>${ppr}${inner}</w:p>`;
}

/**
 * @param {Array} paragraphs  [{idx, text, ...}]
 * @param {Object} decisions  { [paraIdx or proposalId]: {original, proposed} } for accepted edits
 * @param {Array} acceptedEdits  [{para, original, proposed}]
 * @param {Array} queries  [{location, text}]
 */
async function buildTrackedDocx(paragraphs, acceptedEdits, queries) {
  rev = 0;
  // index accepted edits by paragraph
  const byPara = new Map();
  (acceptedEdits || []).forEach(e => {
    if (e.para == null || e.original == null || e.proposed == null) return;
    if (!byPara.has(e.para)) byPara.set(e.para, []);
    byPara.get(e.para).push(e);
  });

  const blocks = [];

  // Author-query block
  if (queries && queries.length) {
    blocks.push(para(run('NOTES FOR THE AUTHORS', { bold: true })));
    queries.forEach((q, i) => {
      blocks.push(para(run(`Q${i + 1}${q.location ? ' [' + q.location + ']' : ''}: ${q.text}`)));
    });
    blocks.push(para(run('———')));
  }

  // Body with tracked changes
  paragraphs.forEach(p => {
    const edits = byPara.get(p.idx);
    if (edits && edits.length) {
      // apply the first edit whose original occurs in the paragraph; fall back to whole-para replace
      let text = p.text;
      let built = '';
      let handled = false;
      for (const e of edits) {
        const at = text.indexOf(e.original);
        if (at >= 0) {
          built += run(text.slice(0, at));
          built += delRun(e.original) + insRun(e.proposed);
          text = text.slice(at + e.original.length);
          handled = true;
        }
      }
      if (handled) { built += run(text); blocks.push(para(built, { style: p.style })); }
      else { // whole-paragraph tracked replacement
        blocks.push(para(delRun(p.text) + insRun(edits[0].proposed), { style: p.style }));
      }
    } else {
      blocks.push(para(run(p.text), { style: p.style }));
    }
  });

  const documentXml =
`<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
<w:body>
${blocks.join('\n')}
<w:sectPr><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440"/></w:sectPr>
</w:body>
</w:document>`;

  const contentTypes =
`<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
<Default Extension="xml" ContentType="application/xml"/>
<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>
</Types>`;

  const rels =
`<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>
</Relationships>`;

  const zip = new JSZip();
  zip.file('[Content_Types].xml', contentTypes);
  zip.file('_rels/.rels', rels);
  zip.file('word/document.xml', documentXml);
  return zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' });
}

module.exports = { buildTrackedDocx };
