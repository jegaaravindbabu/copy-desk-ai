# CopyDesk AI

An AI copyediting & QC console for journal manuscripts. Upload a `.docx`, and the app:

1. **Parses** it by walking `word/document.xml` (accepts tracked insertions, skips deletions).
2. Runs a **deterministic QC engine** — micro-style, structure, and cross-reference rules (no AI, fully reproducible).
3. Sends the judgment layer to the **Claude API** with structured tool-use output (`{edits, queries}`). Reported numbers are never edited — internal inconsistencies become author queries.
4. Lets a human **review** every proposal (accept / reject / edit), then **exports** a tracked-changes `.docx` plus an `.xlsx` QC report + checklist.

The Anthropic API key lives **only on the server** (a Vercel environment variable) and is never sent to the browser.

---

## What's in here

```
app/
├─ public/
│  ├─ index.html      ← the whole frontend (single file, no build step)
│  └─ sample.docx     ← the "Try the sample manuscript" file
├─ api/
│  ├─ process.js      ← POST /api/process  (parse → rules → Claude → assemble)
│  └─ export.js       ← POST /api/export   (tracked .docx + .xlsx)
├─ lib/
│  ├─ parse.js        ← docx XML parser
│  ├─ rules.js        ← deterministic rule engine
│  ├─ claude.js       ← Anthropic client (tool-use, key from env)
│  ├─ docxgen.js      ← tracked-changes .docx builder
│  └─ xlsxgen.js      ← exception report + checklist .xlsx builder
├─ package.json
└─ vercel.json
```

---

## Deploy to Vercel (you run this)

### 1. Install the Vercel CLI and log in
```bash
npm i -g vercel
vercel login
```

### 2. Deploy from this folder
```bash
cd "app"
vercel            # first run: answer the prompts, creates the project
vercel --prod     # promote to a live production URL
```
Vercel auto-detects it, installs dependencies, and builds the serverless functions. No git repo needed.

### 3. Add your Anthropic API key (server-side)
In the Vercel dashboard: **your project → Settings → Environment Variables → Add**

| Name | Value | Environments |
|------|-------|--------------|
| `ANTHROPIC_API_KEY` | `sk-ant-…` (from console.anthropic.com) | Production, Preview, Development |

Then redeploy so the key is picked up:
```bash
vercel --prod
```

> Until the key is set, the app still works in **deterministic-only** mode — it parses, runs the rule engine, and exports. The Claude judgment layer (abbreviation logic, reference repair, discrepancy detection, self-proofread) turns on once the key is present. The app shows a banner telling you which mode it's in.

### Optional: pin the model
By default the Claude client uses `claude-sonnet-4-5`. To use a different tier, set another env var:

| Name | Value |
|------|-------|
| `COPYDESK_MODEL` | e.g. `claude-opus-4-1` |

Verify the current model IDs for your account at https://docs.claude.com/en/docs/about-claude/models before shipping.

---

## Run it locally

```bash
cd "app"
npm install
vercel dev        # serves the static frontend AND the /api functions on localhost
```
Open the printed `http://localhost:3000`. Add `ANTHROPIC_API_KEY` to a local `.env` (or via `vercel env pull`) to enable the Claude pass locally.

> Plain `node`/`python -m http.server` will serve the page but **not** the `/api/*` functions — use `vercel dev` so the backend routes work.

---

## Cost note

Each manuscript is one Claude API call (only the relevant text is sent; the deterministic layer runs for free). Cost scales with document length and the model tier you pick — Sonnet is the balanced default; Haiku is cheaper for triage; Opus for the hardest judgment. Check current pricing at https://www.anthropic.com/pricing.

---

## Security

- API key: server-side env var only, never in the client bundle.
- Manuscript content is sent to Claude per request; nothing is placed in URLs or query strings.
- Every accept / reject / edit / export is recorded in the in-app audit log with the rule id and model + prompt version.
