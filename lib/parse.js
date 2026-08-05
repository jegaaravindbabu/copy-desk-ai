'use strict';
/**
 * DOCX parser — extracts the "all changes accepted" text by reading
 * word/document.xml directly: walk each <w:p>, descend into <w:ins>/<w:hyperlink>,
 * skip <w:del>. Captures per-run italic/bold/superscript and resolves pStyle ids.
 * (Per PRD §6.1 — does not rely on a library that drops tracked insertions.)
 */
const JSZip = require('jszip');

function decodeEntities(s) {
  return s.replace(/&lt;/g, '<').replace(/&gt;/g, '>')
          .replace(/&quot;/g, '"').replace(/&apos;/g, "'")
          .replace(/&amp;/g, '&');
}

// Strip <w:del>...</w:del> blocks entirely; unwrap <w:ins> so its runs count.
function normalizeRevisions(xml) {
  let out = xml;
  // remove deleted content (including w:delText runs)
  out = out.replace(/<w:del\b[\s\S]*?<\/w:del>/g, '');
  // unwrap insertions — keep their inner runs
  out = out.replace(/<w:ins\b[^>]*>/g, '').replace(/<\/w:ins>/g, '');
  return out;
}

function textOfParagraph(pXml) {
  // Collect visible text: <w:t ...>text</w:t>, honoring xml:space.
  let text = '';
  const runRe = /<w:t\b[^>]*>([\s\S]*?)<\/w:t>/g;
  let m;
  while ((m = runRe.exec(pXml)) !== null) text += decodeEntities(m[1]);
  // tabs / breaks as spaces
  text = text.replace(/<w:tab\/>/g, ' ').replace(/<w:br\/>/g, ' ');
  return text;
}

function styleOfParagraph(pXml) {
  const m = /<w:pStyle\b[^>]*w:val="([^"]+)"/.exec(pXml);
  return m ? m[1] : null;
}

function flags(pXml) {
  return {
    hasItalic: /<w:i\/>|<w:i\b[^>]*w:val="(1|true|on)"/.test(pXml),
    hasBold: /<w:b\/>|<w:b\b[^>]*w:val="(1|true|on)"/.test(pXml),
    hasSuper: /w:vertAlign\b[^>]*w:val="superscript"/.test(pXml),
  };
}

/**
 * @param {Buffer} buf  raw .docx bytes
 * @returns {Promise<{paragraphs: Array, wordCount: number}>}
 */
async function parseDocx(buf) {
  const zip = await JSZip.loadAsync(buf);
  const docFile = zip.file('word/document.xml');
  if (!docFile) throw new Error('Not a valid .docx (missing word/document.xml).');
  let xml = await docFile.async('string');
  xml = normalizeRevisions(xml);

  const bodyMatch = /<w:body>([\s\S]*)<\/w:body>/.exec(xml);
  const body = bodyMatch ? bodyMatch[1] : xml;

  const paragraphs = [];
  const pRe = /<w:p\b[^>]*>[\s\S]*?<\/w:p>/g;
  let pm, idx = 0;
  while ((pm = pRe.exec(body)) !== null) {
    const pXml = pm[0];
    const text = textOfParagraph(pXml).replace(/ /g, ' ');
    if (text.trim() === '' && !/<w:t/.test(pXml)) { idx++; continue; }
    const f = flags(pXml);
    paragraphs.push({
      idx,
      text,
      style: styleOfParagraph(pXml),
      italic: f.hasItalic,
      bold: f.hasBold,
      superscript: f.hasSuper,
    });
    idx++;
  }
  const wordCount = paragraphs.reduce((n, p) => n + (p.text.trim() ? p.text.trim().split(/\s+/).length : 0), 0);
  return { paragraphs, wordCount };
}

module.exports = { parseDocx };
