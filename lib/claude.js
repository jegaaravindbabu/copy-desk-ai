'use strict';
/**
 * Claude judgment layer (PRD §6.3 / §7). Server-side only — the API key is read
 * from process.env.ANTHROPIC_API_KEY and never shipped to the browser.
 * Uses tool-use so every proposal is machine-parseable {edits, queries}.
 * Hard rule in the system prompt: never alter reported numeric/scientific data —
 * raise a query instead. Degrades gracefully if no key is configured.
 */
const Anthropic = require('@anthropic-ai/sdk');

const MODEL = process.env.COPYDESK_MODEL || 'claude-sonnet-4-5';

const SYSTEM = `You are a scholarly copyeditor for the Gazzetta Medica Italiana (Edizioni Minerva Medica) house style.
Apply these rules to the manuscript text you are given (paragraphs are prefixed with their index like [12]).

STYLE RULES
- Titles and headings: sentence case (capitalize only the first word and proper nouns/abbreviations).
- Abbreviations: define once at first mention "Full Term (ABBR)", then use the abbreviation thereafter.
- US spelling; closed-up prefixes (e.g. "post-operative" -> "postoperative" where house style closes it).
- Statistics: P uppercase roman, no space around operators (P<0.05).
- Units: space between number and unit, capital L for litre (10 mL); "hours" -> "h".
- References: full author lists, journal names abbreviated and italic, DOIs where available.

BEHAVIOUR
- Propose, don't impose. Return every change as a reversible proposal with a short rationale and the rule id.
- HARD RULE: never alter a reported number, percentage, dose, p-value, sample size, or scientific claim.
  If something looks internally inconsistent (e.g. abstract says three patients (10%) but a table implies five),
  raise a QUERY, never an edit. Mark such items touches_data=true.
- Reference metadata: only repair from evidence. If you are unsure of a field, raise a query rather than invent it.
- Run a final self-proofread over your own edits to catch introduced typos.
- Draft author queries politely in the journal's query voice.
Return your result ONLY by calling the tool "submit_copyedit".`;

const TOOL = {
  name: 'submit_copyedit',
  description: 'Return the structured copyedit: proposed edits and author queries.',
  input_schema: {
    type: 'object',
    properties: {
      edits: {
        type: 'array',
        items: {
          type: 'object',
          properties: {
            rule_id: { type: 'string', description: 'e.g. abbrev.define-once, title.sentence-case' },
            para: { type: 'integer', description: 'paragraph index the edit applies to' },
            original: { type: 'string', description: 'the exact original span' },
            proposed: { type: 'string', description: 'the replacement text' },
            severity: { type: 'string', enum: ['HIGH', 'MED', 'LOW', 'INFO'] },
            touches_data: { type: 'boolean' },
            rationale: { type: 'string' },
          },
          required: ['rule_id', 'para', 'original', 'proposed', 'severity', 'rationale'],
        },
      },
      queries: {
        type: 'array',
        items: {
          type: 'object',
          properties: {
            rule_id: { type: 'string' },
            para: { type: 'integer' },
            target: { type: 'string', description: 'e.g. abstract.results, Table III' },
            text: { type: 'string', description: 'the author query' },
            reason: { type: 'string', enum: ['internal_inconsistency', 'uncited_object', 'missing_metadata', 'ethics', 'mesh', 'other'] },
            touches_data: { type: 'boolean' },
            severity: { type: 'string', enum: ['HIGH', 'MED', 'LOW', 'INFO'] },
          },
          required: ['rule_id', 'text', 'reason', 'severity'],
        },
      },
    },
    required: ['edits', 'queries'],
  },
};

function buildUserContent(paragraphs, findings) {
  // Send indexed paragraphs; cap length to keep latency/cost sane.
  const MAX = 24000;
  let text = '';
  for (const p of paragraphs) {
    const line = `[${p.idx}] ${p.text}\n`;
    if (text.length + line.length > MAX) { text += '…(truncated)\n'; break; }
    text += line;
  }
  const detNote = findings.length
    ? `\n\nThe deterministic engine already flagged these (do not repeat them, focus on the judgment layer): ${findings.map(f => f.rule_id).slice(0, 40).join(', ')}.`
    : '';
  return `MANUSCRIPT (all changes accepted, one paragraph per line):\n\n${text}${detNote}`;
}

/**
 * @returns {Promise<{edits:Array, queries:Array, model:string, used:boolean, error?:string}>}
 */
async function claudeCopyedit(paragraphs, findings) {
  const key = process.env.ANTHROPIC_API_KEY;
  if (!key) return { edits: [], queries: [], model: MODEL, used: false, error: 'no_api_key' };

  const client = new Anthropic({ apiKey: key });
  try {
    const resp = await client.messages.create({
      model: MODEL,
      max_tokens: 4096,
      system: SYSTEM,
      tools: [TOOL],
      tool_choice: { type: 'tool', name: 'submit_copyedit' },
      messages: [{ role: 'user', content: buildUserContent(paragraphs, findings) }],
    });
    const block = (resp.content || []).find(b => b.type === 'tool_use' && b.name === 'submit_copyedit');
    const out = block ? block.input : { edits: [], queries: [] };
    return {
      edits: Array.isArray(out.edits) ? out.edits : [],
      queries: Array.isArray(out.queries) ? out.queries : [],
      model: MODEL, used: true,
    };
  } catch (e) {
    return { edits: [], queries: [], model: MODEL, used: false, error: String(e && e.message || e) };
  }
}

module.exports = { claudeCopyedit, MODEL };
