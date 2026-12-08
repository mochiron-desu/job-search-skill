---
name: job-search
description: >-
  Search, fetch, and rank job listings from authenticated or SPA-protected job portals (such as Naukri,
  LinkedIn, and Infosys Careers) using a persistent Chrome DevTools Protocol (CDP) browser session and
  match them against the user's locally stored profile and resume. Trigger whenever the user asks to
  "search for jobs", "check Naukri", "check LinkedIn jobs", "find matching jobs", "use job-search", or
  asks for job recommendations.
---

# Job Search & Ranking (`/job-search`)

Reuses a visible Google Chrome session with `--remote-debugging-port=9222` to inspect authenticated job feeds (like Naukri `mnjuser/recommendedjobs`, LinkedIn Jobs, Instahyre `candidate/opportunities`) and SPA/WAF-protected portals (like `career.infosys.com`) without bypassing anti-bot or login gates, then ranks results against a locally generated user profile.

> **First-time setup or troubleshooting:** Read [SETUP.md](./SETUP.md) for prerequisites, persistent Chrome CDP profile setup, portal logins, and `profile.json` onboarding instructions.

---

## Step 0: Load or Create Local User Profile

Personal details must **never** be hardcoded in this skill directory so the skill remains shareable. Instead, store user-specific preferences locally at:

```text
~/.config/job-search/profile.json
```

1. **If `~/.config/job-search/profile.json` exists:** Read it (and any `resume_path` / `portfolio_path` referenced inside it) to get the user's experience level, target roles, core tech stack, preferred locations, and stacks to avoid.
2. **If `~/.config/job-search/profile.json` does NOT exist:** Ask the user for their details (or a path to their resume/portfolio file) and generate `~/.config/job-search/profile.json` locally before scoring jobs.

Example `~/.config/job-search/profile.json`:

```json
{
  "name": "Candidate Name",
  "resume_path": "/path/to/resume.pdf",
  "portfolio_path": "/path/to/portfolio.json",
  "years_of_experience": 2.5,
  "preferred_locations": ["bengaluru", "remote"],
  "default_mode": "fullstack",
  "exclude_diversity": false,
  "positive_weights": {
    "Node.js": { "pattern": "\\bnode\\.?js\\b", "weight": 8 },
    "TypeScript": { "pattern": "\\btypescript\\b", "weight": 7 },
    "PostgreSQL": { "pattern": "\\bpostgres(?:ql)?\\b", "weight": 7 }
  },
  "negative_weights": {
    "Java": { "pattern": "\\bjava\\b", "weight": -8 }
  },
  "search_urls": {
    "naukri": [
      "https://www.naukri.com/node-dot-js-backend-jobs-in-bengaluru?experience=2"
    ],
    "linkedin": [
      "https://www.linkedin.com/jobs/search/?keywords=Node.js%20Backend&location=Bengaluru%2C%20Karnataka%2C%20India&f_E=2%2C3"
    ]
  }
}
```

> All fields in `profile.json` are optional. `score_jobs.py` merges `positive_weights` and `negative_weights` with its built-in mode presets (`fullstack`, `backend`, `ai`, `cloud`), or uses `positive_weights` alone when `--mode custom` is passed.

---

## Step 1: Ensure Chrome CDP Session is Active

Check if CDP is already listening on port `9222`:

```bash
curl -s http://127.0.0.1:9222/json | head -n 10
```

If nothing is listening on `9222`, launch a visible Chrome window using the persistent profile directory `~/.local/share/job-search-chrome`:

```bash
DISPLAY=:0 google-chrome --disable-quic --remote-debugging-port=9222 --user-data-dir="$HOME/.local/share/job-search-chrome" --no-first-run --no-default-browser-check "https://www.naukri.com/mnjuser/recommendedjobs" >/tmp/chrome-cdp-jobs.log 2>&1 &
```

> **Note:** `--disable-quic` avoids `ERR_SOCKET_NOT_CONNECTED` on portals behind Akamai (e.g., `career.infosys.com`).
> If the target portal requires login or shows a CAPTCHA/anti-bot challenge, **stop and ask the user** to log in or complete the challenge in the visible Chrome window. Never bypass login walls or CAPTCHAs.

---

## Step 2: Fetch Live Job JSON via CDP

Use `scripts/cdp_fetch.mjs` (uses Node's built-in `WebSocket` and `fetch`, zero npm dependencies):

### Naukri Recommended Jobs (`Profile` tab)
```bash
node ~/.gemini/config/skills/job-search/scripts/cdp_fetch.mjs \
  --url "https://www.naukri.com/mnjuser/recommendedjobs" \
  --match-api "recom-jobs" \
  --out "/tmp/naukri_recom.json"
```

### Naukri Keyword Search (tailor URL keywords, location, and `experience=` to the user's profile)
```bash
node ~/.gemini/config/skills/job-search/scripts/cdp_fetch.mjs \
  --url "https://www.naukri.com/<role-keywords>-jobs-in-<city>?experience=<years>" \
  --match-api "jobapi/v3/search" \
  --out "/tmp/naukri_search.json"
```

### Sync Applied Jobs History (Naukri, Instahyre, LinkedIn)
Run `scripts/sync_applied.mjs` periodically (or before scoring) to sync all already-applied jobs from Naukri (`myapply/historypage`), Instahyre (`status=1` / `interest_facet=1`), and LinkedIn (`jobs-tracker`) into `~/.config/job-search/applied_jobs.json`:

```bash
node ~/.gemini/config/skills/job-search/scripts/sync_applied.mjs
```

### Naukri Applied Jobs History (raw JSON)
```bash
node ~/.gemini/config/skills/job-search/scripts/cdp_fetch.mjs \
  --url "https://www.naukri.com/myapply/historypage" \
  --match-api "applyapi/v5/history" \
  --out "/tmp/naukri_applied.json"
```

### Instahyre Matching Opportunities
Use `scripts/instahyre_fetch.mjs` (fetches paginated `candidate_matching` results plus full JD descriptions, experience ranges, and function tags from `employer_public_jobs`):

```bash
node ~/.gemini/config/skills/job-search/scripts/instahyre_fetch.mjs \
  --url "https://www.instahyre.com/candidate/opportunities/?matching=true" \
  --limit 60 \
  --out "/tmp/instahyre_jobs.json"
```

### Infosys Careers (`companyhiringtype=IL&countrycode=IN`)
```bash
node ~/.gemini/config/skills/job-search/scripts/cdp_fetch.mjs \
  --url "https://career.infosys.com/jobs?companyhiringtype=IL&countrycode=IN" \
  --match-api "getCareerSearchJobs" \
  --out "/tmp/infosys_jobs.json"
```

### LinkedIn Jobs (Recommended or Keyword Search)
Use `scripts/linkedin_fetch.mjs` (extracts job cards and clicks into the top N cards to capture `About the job` descriptions):

```bash
# Recommended jobs
node ~/.gemini/config/skills/job-search/scripts/linkedin_fetch.mjs \
  --url "https://www.linkedin.com/jobs/collections/recommended/" \
  --with-desc 15 \
  --out "/tmp/linkedin_recom.json"

# Keyword search (tailor keywords, location, and f_E experience level filter to the user)
node ~/.gemini/config/skills/job-search/scripts/linkedin_fetch.mjs \
  --url "https://www.linkedin.com/jobs/search/?keywords=<KEYWORDS>&location=<LOCATION>" \
  --with-desc 15 \
  --out "/tmp/linkedin_search.json"
```

---

## Step 3: Score & Rank Jobs

Run `scripts/score_jobs.py` against the saved JSON file(s). It automatically loads `~/.config/job-search/profile.json` if present:

```bash
python3 ~/.gemini/config/skills/job-search/scripts/score_jobs.py \
  --input /tmp/naukri_recom.json \
  --top 20
```

Supported flags:
- `--input`: One or more JSON files.
- `--profile`: Path to user profile JSON (default: `~/.config/job-search/profile.json`).
- `--source`: `naukri`, `infosys`, `linkedin`, `instahyre`, or `auto` (default: `auto`).
- `--mode`: `fullstack`, `backend`, `ai`, `cloud`, or `custom` (defaults to `default_mode` in profile, or `fullstack`).
- `--max-min-exp`: Maximum allowed `minimumExperience` (defaults to `years_of_experience + 1.5` from profile, or `4.0`).
- `--location`: Comma-separated location boost keywords (defaults to `preferred_locations` in profile).
- `--exclude-applied`: Optional path to `/tmp/naukri_applied.json` or `~/.config/job-search/applied_jobs.json` (or any JSON with `applyDetails` / `applied` / list of `jobId`s) to filter out already-applied jobs.
- `--exclude-diversity`: Exclude diversity-tagged postings (defaults to `exclude_diversity` in profile, or `false`).
- `--top`: Number of top results to print (default: `20`).
- `--export-json`: Optional path to export the top ranked results as JSON (used by `auto_apply.mjs`).

---

## Step 3.5: Optional On-Platform Auto-Apply (Naukri, Instahyre, LinkedIn Easy Apply)

Use `scripts/auto_apply.mjs` to auto-apply **only** to high-confidence jobs that apply directly on-platform without external redirects:
- **Naukri:** `internal_direct` jobs (`#apply-button`), skipping `external`, `walkin`, and `internal_questionnaire` (unless `--allow-questionnaire` is passed).
- **Instahyre:** `internal_direct` jobs (`Apply now`).
- **LinkedIn:** `easy_apply` jobs (steps through pre-filled Easy Apply modals; stops and flags `needs_manual` if any required field is empty).

Stops immediately if a login or CAPTCHA screen appears. Every applied or already-applied job is recorded in `~/.config/job-search/applied_jobs.json` so future runs skip them via `--exclude-applied ~/.config/job-search/applied_jobs.json`.

```bash
# 1. Export ranked high-confidence candidates
python3 ~/.gemini/config/skills/job-search/scripts/score_jobs.py \
  --input /tmp/naukri_recom.json /tmp/instahyre_jobs.json /tmp/linkedin_search.json \
  --exclude-applied /tmp/naukri_applied.json ~/.config/job-search/applied_jobs.json \
  --top 20 \
  --export-json /tmp/ranked_jobs.json

# 2. Dry-run first to inspect eligible on-platform jobs
node ~/.gemini/config/skills/job-search/scripts/auto_apply.mjs \
  --input /tmp/ranked_jobs.json \
  --min-score 35 \
  --dry-run

# 3. Auto-apply to high-confidence jobs
node ~/.gemini/config/skills/job-search/scripts/auto_apply.mjs \
  --input /tmp/ranked_jobs.json \
  --min-score 35 \
  --max-apply 10
```

---

## Step 4: Present Findings

When reporting results to the user:
1. Separate **fresh** postings (< 20 days old) from **stale** (`30+ Days Ago`) postings.
2. Flag **caveats** found in the JD body (e.g., header says `2-5 Yrs` but JD body requires `6+ Yrs`, mandatory local language, lower CTC band than expected, staffing agency listing, or mismatched primary stack).
3. Include clickable job URLs (`https://www.naukri.com...`, `https://www.linkedin.com...`, `https://www.instahyre.com...`, or `INFSYS-EXTERNAL-*` reference codes).
