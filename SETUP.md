# Job Search Skill: Setup & Onboarding Guide (For LLMs)

Use this guide when helping a user set up the `job-search` skill on a new machine, or when troubleshooting missing prerequisites, Chrome CDP connection errors, or unauthenticated job portals.

---

## 1. Prerequisites Checklist

Verify these are installed before running any scripts:

1. **Google Chrome** (or Chromium) installed and launchable from the terminal.
2. **Node.js v22+** (required for built-in global `WebSocket` and `fetch` used by `cdp_fetch.mjs`, `linkedin_fetch.mjs`, and `instahyre_fetch.mjs` with zero npm dependencies).
   - Check with: `node -v`
3. **Python 3.10+** (standard library only; `score_jobs.py` has zero pip dependencies).
   - Check with: `python3 --version`
4. **`curl`** (used to check if CDP port `9222` is already listening).

### Windows Skill Installation Notes (Antigravity / Go-based Agents)
When installing this skill on Windows into `%USERPROFILE%\.gemini\config\skills\job-search`:
1. **Use a real directory (do NOT use an NTFS Junction or Symlink):** Go's `os.ReadDir` / `DirEntry.IsDir()` returns `false` on Windows `ReparsePoint` directories (`Junction` / `SymbolicLink`), causing the skill scanner to skip `job-search` completely. Clone or copy into a real directory (`Mode: d-----`):
   ```powershell
   git clone -c core.autocrlf=false https://github.com/mochiron-desu/job-search-skill.git "$env:USERPROFILE\.gemini\config\skills\job-search"
   ```
   *(If maintaining a separate working clone elsewhere on disk, sync changes to `%USERPROFILE%\.gemini\config\skills\job-search` via `git` hooks or file copy rather than a junction.)*
2. **Keep `LF` (`\n`) line endings in `SKILL.md`:** Windows Git's default `core.autocrlf=true` converts YAML frontmatter to `---\r\n` (`CRLF`), which can prevent skill discovery. Always clone with `-c core.autocrlf=false` (or run `git config core.autocrlf false` and reset the working tree).
3. **Restart `agy` after installing:** The CLI caches `/skill` slash-command autocomplete entries on startup; restart `agy` so `/job-search` appears in autocomplete.

---

## 2. Persistent Chrome CDP Profile Setup

The skill **never** stores passwords or bypasses login/CAPTCHA gates. Instead, it reuses a dedicated, persistent Chrome user-data directory where the user logs in once manually.

### Directory Locations
- **Linux / macOS:** `~/.local/share/job-search-chrome`
- **Windows:** `%LOCALAPPDATA%\job-search-chrome` (PowerShell: `$env:LOCALAPPDATA\job-search-chrome`)

### First-Time Launch (User Logs In Manually)
Ask the user to launch (or launch for them if on a local desktop) a visible Chrome window with remote debugging enabled on port `9222`:

**Linux:**
```bash
mkdir -p ~/.local/share
DISPLAY=:0 google-chrome \
  --disable-quic \
  --remote-debugging-port=9222 \
  --user-data-dir="$HOME/.local/share/job-search-chrome" \
  --no-first-run \
  --no-default-browser-check \
  "https://www.naukri.com/mnjuser/recommendedjobs" >/tmp/chrome-cdp-jobs.log 2>&1 &
```

**macOS:**
```bash
mkdir -p ~/.local/share
/Applications/Google\ Chrome.app/Contents/MacOS/Google\ Chrome \
  --disable-quic \
  --remote-debugging-port=9222 \
  --user-data-dir="$HOME/.local/share/job-search-chrome" \
  --no-first-run \
  --no-default-browser-check \
  "https://www.naukri.com/mnjuser/recommendedjobs" &
```

**Windows (PowerShell):**
```powershell
New-Item -ItemType Directory -Force -Path "$env:LOCALAPPDATA\job-search-chrome" | Out-Null
$chrome = @(
  "$env:ProgramFiles\Google\Chrome\Application\chrome.exe",
  "${env:ProgramFiles(x86)}\Google\Chrome\Application\chrome.exe",
  "$env:LOCALAPPDATA\Google\Chrome\Application\chrome.exe"
) | Where-Object { Test-Path $_ } | Select-Object -First 1

Start-Process $chrome -ArgumentList @(
  "--disable-quic",
  "--remote-debugging-port=9222",
  "--user-data-dir=$env:LOCALAPPDATA\job-search-chrome",
  "--no-first-run",
  "--no-default-browser-check",
  "https://www.naukri.com/mnjuser/recommendedjobs"
)
```
> **Windows note:** If Chrome is installed in a custom path, point `$chrome` to `chrome.exe`. Use `python` instead of `python3` on Windows if Python is registered as `python.exe` (via `winget install Python.Python.3.12` or python.org).
>
> **Important for LLM Agents on Windows (Desktop Sandbox Isolation):** Agent command-execution tools on Windows often run inside an isolated background Win32 desktop sandbox (or a job object that kills child processes when the command exits). Launching `chrome.exe` from *inside* the agent's tool can spawn Chrome off-screen in the hidden sandbox desktop (`MainWindowHandle = 0`)—invisible to the user while still locking port `9222` and `%LOCALAPPDATA%\job-search-chrome`. Instead, write a helper script at `%USERPROFILE%\.config\job-search\launch-cdp.cmd` and ask the **user** to run `& "$env:USERPROFILE\.config\job-search\launch-cdp.cmd"` from their own interactive PowerShell (or `Win + R`):
> ```bat
> @echo off
> if not exist "%LOCALAPPDATA%\job-search-chrome" mkdir "%LOCALAPPDATA%\job-search-chrome"
> start "" "C:\Program Files\Google\Chrome\Application\chrome.exe" ^
>   --disable-quic ^
>   --remote-debugging-port=9222 ^
>   --user-data-dir="%LOCALAPPDATA%\job-search-chrome" ^
>   --no-first-run ^
>   --no-default-browser-check ^
>   "https://www.naukri.com/mnjuser/recommendedjobs" ^
>   "https://www.linkedin.com/jobs/" ^
>   "https://www.instahyre.com/candidate/opportunities/?matching=true"
> ```
> Once opened on the user's desktop, the agent's Node scripts can still connect to `http://127.0.0.1:9222/json` over localhost TCP.

**Why these flags matter:**
- `--remote-debugging-port=9222`: Allows `cdp_fetch.mjs`, `linkedin_fetch.mjs`, and `instahyre_fetch.mjs` to connect over CDP (`http://127.0.0.1:9222/json`).
- `--user-data-dir=...`: Keeps cookies, sessions, and login state separate from the user's daily Chrome profile and persists them across runs. (Important: Chrome ignores `--remote-debugging-port` if another Chrome instance is already running *without* a separate `--user-data-dir`.)
- `--disable-quic`: Prevents `ERR_SOCKET_NOT_CONNECTED` on Akamai/WAF-protected portals like `career.infosys.com`.

### Portals to Log Into Inside That Window
Tell the user to open tabs in that dedicated Chrome window and sign in to whichever portals they want to search:
1. **Naukri:** `https://www.naukri.com/mnjuser/recommendedjobs`
2. **LinkedIn:** `https://www.linkedin.com/jobs/`
3. **Instahyre:** `https://www.instahyre.com/candidate/opportunities/?matching=true`
4. **Infosys Careers (optional, no login required for search):** `https://career.infosys.com/jobs?companyhiringtype=IL&countrycode=IN`

Once logged in, closing the Chrome window cleanly saves the session cookies to `~/.local/share/job-search-chrome` for all future runs.

### Verify CDP Connection
**Linux / macOS:**
```bash
curl -s http://127.0.0.1:9222/json | head -n 10
```
**Windows (PowerShell):**
```powershell
(Invoke-RestMethod http://127.0.0.1:9222/json) | Select-Object -First 3 title, url
```
If it returns open page targets, CDP is ready.

---

## 3. User Profile Setup (`~/.config/job-search/profile.json`)

Personal preferences, resume paths, and scoring weights live outside the skill directory:
- **Linux / macOS:** `~/.config/job-search/profile.json`
- **Windows:** `%USERPROFILE%\.config\job-search\profile.json` (PowerShell: `$env:USERPROFILE\.config\job-search\profile.json`; `score_jobs.py` uses `Path.home() / ".config" / "job-search" / "profile.json"`, which resolves to `%USERPROFILE%\.config\job-search\profile.json` automatically).

### Running the Scripts on Windows (PowerShell)
Use `$env:TEMP` instead of `/tmp` and `$env:USERPROFILE\.gemini\config\skills\job-search\scripts\...`:
```powershell
node "$env:USERPROFILE\.gemini\config\skills\job-search\scripts\instahyre_fetch.mjs" --out "$env:TEMP\instahyre_jobs.json"
python "$env:USERPROFILE\.gemini\config\skills\job-search\scripts\score_jobs.py" --input "$env:TEMP\instahyre_jobs.json" --top 20
```

### How to Guide the User
If `~/.config/job-search/profile.json` does not exist:
1. Ask the user for:
   - Path to their resume (`.pdf` / `.docx`) or portfolio JSON (optional, used to infer stack & YoE)
   - Years of experience (e.g., `2.5`)
   - Target role mode: `backend`, `fullstack`, `ai`, `cloud`, or `custom`
   - Preferred locations (e.g., `["bengaluru", "remote"]`)
   - Core tech stack (boosted) and stacks to avoid (penalized)
   - Whether to exclude diversity-only tags (`exclude_diversity`: `true`/`false`)
   - Custom Naukri / LinkedIn search URLs (optional)
2. Create `~/.config/job-search/` and write `profile.json`:

```json
{
  "name": "Candidate Name",
  "resume_path": "/path/to/resume.pdf",
  "portfolio_path": "/path/to/portfolio.json",
  "years_of_experience": 2.5,
  "preferred_locations": ["bengaluru", "remote"],
  "default_mode": "backend",
  "exclude_diversity": false,
  "positive_weights": {
    "Node.js": { "pattern": "\\bnode\\.?js\\b", "weight": 9 },
    "TypeScript": { "pattern": "\\btypescript\\b", "weight": 7 },
    "PostgreSQL": { "pattern": "\\bpostgres(?:ql)?\\b", "weight": 8 }
  },
  "negative_weights": {
    "Java": { "pattern": "\\bjava\\b", "weight": -8 }
  },
  "search_urls": {
    "naukri": [
      "https://www.naukri.com/mnjuser/recommendedjobs",
      "https://www.naukri.com/node-dot-js-backend-jobs-in-bengaluru?experience=2"
    ],
    "linkedin": [
      "https://www.linkedin.com/jobs/collections/recommended/",
      "https://www.linkedin.com/jobs/search/?keywords=Node.js%20Backend&location=Bengaluru%2C%20Karnataka%2C%20India&f_E=2%2C3"
    ]
  }
}
```

### Notes on `score_jobs.py` Behavior
- `positive_weights` and `negative_weights` in `profile.json` are **merged** on top of the selected `--mode` preset (`fullstack`, `backend`, `ai`, `cloud`), or used alone when `--mode custom` is passed.
- `max_min_exp` defaults to `years_of_experience + 1.5` (or `4.0` if `years_of_experience` is omitted).
- `preferred_locations` automatically expands common aliases (`bengaluru`/`bangalore`, `gurugram`/`gurgaon`, `remote`/`work from home`/`wfh`, etc.).

---

## 4. Common Troubleshooting

- **`ECONNREFUSED 127.0.0.1:9222`**: Chrome is not running with `--remote-debugging-port=9222`, or was launched as a non-daemon background process that exited when the shell closed. Re-launch Chrome persistently and verify with `curl -s http://127.0.0.1:9222/json`.
- **Timed out waiting for API (`cdp_fetch.mjs`)**: The user is not logged in on that portal, or a CAPTCHA/anti-bot check is blocking the page. Ask the user to complete login/CAPTCHA in the visible Chrome window and re-run.
- **LinkedIn returns `0` jobs**: Usually means LinkedIn is not logged in inside `~/.local/share/job-search-chrome`, or the page is on a login/checkpoint screen. Have the user sign in to LinkedIn in the Chrome window first.
- **Instahyre returns `401`/`403`**: The user needs to log in to `https://www.instahyre.com` in the Chrome window.
- **`SyntaxError` / `WebSocket is not defined` in Node**: Node.js is older than v22. Upgrade Node.js to v22+.
- **`/job-search` does not appear or autocomplete on Windows**: Verify `%USERPROFILE%\.gemini\config\skills\job-search` is a real directory (`Mode: d-----`, **not** an NTFS `Junction` or `SymbolicLink`), `SKILL.md` uses `LF` (`\n`) rather than `CRLF` (`\r\n`), and `agy` has been restarted.
- **Port `9222` responds (or profile is locked), but no Chrome window is visible on Windows**: Chrome was launched from inside the agent's background Win32 desktop sandbox (`MainWindowHandle = 0`). Stop hidden `chrome.exe` processes matching `job-search-chrome` and ask the user to launch Chrome from their own interactive PowerShell or `Win + R` using `%USERPROFILE%\.config\job-search\launch-cdp.cmd`.
