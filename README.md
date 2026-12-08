# job-search-skill

An agentic AI skill for **Antigravity**, **Claude Code**, **Codex**, and **OpenCode** that searches, fetches, and ranks job listings from authenticated and SPA-protected job portals using a persistent Chrome DevTools Protocol (CDP) session, matched against your local user profile.

## Features

- **Zero-bypass authenticated scraping**: Reuses a persistent visible Google Chrome session (`--remote-debugging-port=9222`) where you log in once manually. Never bypasses CAPTCHAs or login walls.
- **Multi-portal support**:
  - **Naukri**: Recommended jobs, keyword searches, applied-jobs history exclusion, and optional CDP auto-apply for internal one-click postings (`internal_direct`).
  - **LinkedIn**: Recommended and keyword searches with full `About the job` descriptions, plus Easy Apply automation (when no unanswered required fields exist).
  - **Instahyre**: Matching opportunities with full JDs, exact experience ranges, function tags, recruiter/agency detection, and on-platform `Apply now` automation.
  - **Infosys Careers**: SPA/Akamai-protected job search (`--disable-quic`).
- **Applied-job tracking**: Records applied and already-applied jobs in `~/.config/job-search/applied_jobs.json` across Naukri, Instahyre, and LinkedIn.
- **Zero external dependencies**: Uses Node.js v22+ built-in `WebSocket` and `fetch`, plus Python 3.10+ standard library only.
- **Portable & privacy-first**: No personal data, resumes, or credentials are stored in the skill. All user preferences live locally in `~/.config/job-search/profile.json`.

## Prerequisites

- **Google Chrome** (or Chromium)
- **Node.js v22+**
- **Python 3.10+**

## Installation

### Antigravity
```bash
git clone https://github.com/mochiron-desu/job-search-skill.git ~/.gemini/config/skills/job-search
```

### Claude Code / Generic Agents
```bash
git clone https://github.com/mochiron-desu/job-search-skill.git ~/.claude/skills/job-search
```

Or install via `skills` CLI (if available):
```bash
npx skills add mochiron-desu/job-search-skill
```

## Setup

See **[SETUP.md](./SETUP.md)** for full step-by-step instructions (for both **Linux/macOS** and **Windows PowerShell**) on:
1. Launching the persistent Chrome CDP profile (`~/.local/share/job-search-chrome` or `%LOCALAPPDATA%\job-search-chrome`)
2. Signing into Naukri, LinkedIn, and Instahyre
3. Creating your local `~/.config/job-search/profile.json`

## Repository Structure

```text
.
├── SKILL.md                  # Agent skill instructions (/job-search)
├── SETUP.md                  # Cross-platform setup & troubleshooting guide for LLMs/users
├── README.md
└── scripts/
    ├── cdp_fetch.mjs         # Generic CDP network interceptor (Naukri, Infosys)
    ├── linkedin_fetch.mjs    # LinkedIn job card + JD extractor via CDP
    ├── instahyre_fetch.mjs   # Instahyre matching opportunities + full JD fetcher via CDP
    ├── auto_apply.mjs        # Multi-portal on-platform CDP auto-apply (Naukri, Instahyre, LinkedIn Easy Apply)
    ├── naukri_auto_apply.mjs # Naukri-only CDP auto-apply + applied_jobs.json tracker
    ├── sync_applied.mjs      # Sync applied-job history from Naukri, Instahyre, and LinkedIn
    └── score_jobs.py         # Multi-mode job ranker & filter against profile.json
```

## Scoring Modes

`score_jobs.py` supports `--mode` presets (`fullstack`, `backend`, `ai`, `cloud`, `custom`) and automatically merges `positive_weights` and `negative_weights` from `~/.config/job-search/profile.json`, filters by `max_min_exp`, expands location aliases (`bengaluru`/`bangalore`, `remote`/`work from home`/`wfh`, etc.), and excludes already-applied or diversity-tagged postings when configured.
