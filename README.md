# AI Code Review Bot

A production-ready GitHub App that automatically reviews Pull Requests with Claude. Unlike generic linters, it reads your project's conventions (CLAUDE.md, ARCHITECTURE.md, `.codereviewrc.json`) and posts thoughtful, context-aware inline comments — focused on real issues like bugs, security, performance, and architectural fit.

---

## Features

- **GitHub App** — installs on any repo, listens to PR webhooks
- **Context-aware reviews** — reads `CLAUDE.md`, `ARCHITECTURE.md`, and `.codereviewrc.json` from the PR head before reviewing
- **Inline comments** — posts comments on the exact lines, with severity (`critical` / `high` / `medium` / `low` / `info`) and category (`bug` / `security` / `performance` / `style` / `architecture`)
- **Structured output** — Claude returns JSON validated by Zod; nothing is free-form
- **Convention-driven** — `.codereviewrc.json` lets each repo tune ignored paths, focus areas, severity threshold, and language
- **Memory-lite** — past review summaries are stored in SQLite and fed into future reviews of the same repo
- **Manual mode** — review any PR by URL from the CLI without setting up a GitHub App
- **Cost guard** — caps diff size; skips lockfiles, build artifacts, binary blobs

---

## Tech Stack

- **TypeScript** on **Node.js 20+**
- **Fastify** — webhook HTTP server
- **@octokit/auth-app** + **@octokit/rest** — GitHub App authentication and API
- **@octokit/webhooks** — webhook signature validation and event dispatch
- **@anthropic-ai/sdk** — Claude API
- **better-sqlite3** — local persistence (no external DB needed for MVP)
- **parse-diff** — unified diff parsing
- **Zod** — schema validation for env vars and Claude output
- **Pino** — structured JSON logging

---

## Architecture

```
GitHub  ── webhook ──▶  Fastify server  ──▶  Webhook handler
                                              │
                                              ▼
                                       Reviewer orchestrator
                                              │
              ┌───────────────────────────────┼───────────────────────────────┐
              ▼                               ▼                               ▼
     Fetch PR + diff               Read conventions               Recent review history
     (Octokit installation         (CLAUDE.md, .codereviewrc      (SQLite — same repo)
      auth)                         from PR head SHA)
              │                               │                               │
              └───────────────────────────────┼───────────────────────────────┘
                                              ▼
                                  Build structured prompt
                                              │
                                              ▼
                                  Anthropic Claude call
                                              │
                                              ▼
                                  Parse + Zod-validate JSON
                                              │
                                              ▼
                                  Persist + post review
                                  (inline comments + summary)
```

---

## Setup

### 1. Create a GitHub App

1. Open <https://github.com/settings/apps/new>
2. Fill in:
   - **GitHub App name**: e.g. `My Code Reviewer`
   - **Homepage URL**: any URL (your repo, your site)
   - **Webhook URL**: where this server will run (use `https://smee.io/<random>` for local testing)
   - **Webhook secret**: generate a strong random string and copy it
3. **Permissions** (Repository permissions):
   - **Pull requests**: Read & write
   - **Contents**: Read-only
   - **Metadata**: Read-only
4. **Subscribe to events**: `Pull request`, `Pull request review`
5. **Where can this GitHub App be installed?**: "Only on this account" (for personal use)
6. **Create GitHub App**
7. After creation:
   - Note the **App ID** (top of the settings page)
   - Click **Generate a private key** at the bottom — a `.pem` file downloads
   - Save it as `private-key.pem` in this project folder

### 2. Install the app on your repositories

- On your GitHub App's page, click **Install App** in the sidebar
- Choose the account/org and select repos to enable reviews for

### 3. Configure the bot

```bash
cp .env.example .env
# Edit .env:
#   GITHUB_APP_ID=<from step 1>
#   GITHUB_APP_PRIVATE_KEY_PATH=./private-key.pem
#   GITHUB_WEBHOOK_SECRET=<from step 1>
#   ANTHROPIC_API_KEY=<your key from console.anthropic.com>
```

### 4. Install and run

```bash
npm install
npm run db:setup
npm run dev
```

The server now listens on `PORT` (default 3000).

### 5. Expose to GitHub (for local dev)

GitHub needs to reach your webhook. Use [smee.io](https://smee.io):

```bash
npm install -g smee-client
smee --url https://smee.io/<your-channel> --target http://localhost:3000/webhook
```

Set your GitHub App's webhook URL to the smee.io URL.

For production, deploy to Railway / Fly.io / Render / VDS and set the webhook URL to your real domain.

---

## Per-repo configuration (`.codereviewrc.json`)

Drop this file at the root of any repo to tune the bot's behavior for that repo. The bot reads it from the PR head SHA.

```json
{
  "ignore": [
    "dist/**",
    "build/**",
    "node_modules/**",
    "*.lock",
    "*.snap",
    "*.min.js",
    "package-lock.json",
    "yarn.lock"
  ],
  "focus": ["security", "bug", "performance", "architecture"],
  "severityThreshold": "low",
  "maxComments": 20,
  "language": "en",
  "skipDraftPRs": true
}
```

| Field | Default | What it does |
|-------|---------|--------------|
| `ignore` | `["*.lock", "package-lock.json", "yarn.lock", "*.min.js"]` | Glob patterns for files the bot should never review |
| `focus` | All categories | Restricts comments to these categories |
| `severityThreshold` | `low` | Drops comments below this severity (`info` < `low` < `medium` < `high` < `critical`) |
| `maxComments` | 20 | Hard cap to avoid spamming a PR |
| `language` | `en` | Review comments language (`en`, `az`, `ru`, `tr`) |
| `skipDraftPRs` | `false` | Skip PRs marked as draft |

The bot ALSO reads `CLAUDE.md` and `ARCHITECTURE.md` if present and feeds them to Claude as context.

---

## Manual CLI mode

Review any PR without setting up the webhook. Useful for testing or one-off reviews.

```bash
# Set env vars (or use .env)
export ANTHROPIC_API_KEY=...
export GITHUB_APP_ID=...
export GITHUB_APP_PRIVATE_KEY_PATH=./private-key.pem

# Review a specific PR
npm run review -- https://github.com/owner/repo/pull/123

# Dry-run (don't post the review, print to stdout)
npm run review -- https://github.com/owner/repo/pull/123 --dry-run
```

---

## API Endpoints

| Method | Path | Purpose |
|--------|------|---------|
| `POST` | `/webhook` | GitHub webhook receiver |
| `GET` | `/health` | Liveness check (returns `{ status: "ok" }`) |
| `GET` | `/reviews/:owner/:repo` | List recent reviews for a repo (JSON) |

---

## How the review prompt works

The bot builds a structured prompt with four blocks:

1. **Role**: senior engineer reviewing this specific repo
2. **Conventions**: contents of `CLAUDE.md`, `ARCHITECTURE.md`, `.codereviewrc.json`
3. **Recent context**: summaries of the last 5 reviews on this repo (helps Claude maintain consistency)
4. **The PR**: title, description, parsed diff (only changed files), file paths

Claude responds with strict JSON:

```json
{
  "summary": "Brief one-paragraph summary of what the PR does",
  "decision": "approve" | "request_changes" | "comment",
  "concerns": [
    {
      "file": "src/auth/login.ts",
      "line": 42,
      "side": "RIGHT",
      "severity": "high",
      "category": "security",
      "message": "Password is compared with == which is timing-attack vulnerable. Use crypto.timingSafeEqual.",
      "suggestion": "if (!crypto.timingSafeEqual(Buffer.from(input), Buffer.from(stored))) { ... }"
    }
  ],
  "highlights": [
    "Test coverage for the new payment flow is comprehensive."
  ]
}
```

The output is validated with Zod. If parsing fails, the bot retries once with a strict reminder, then posts a fallback summary.

---

## Roadmap

- [x] Webhook + manual CLI mode
- [x] Convention-aware prompting
- [x] Inline review comments with severity
- [x] Memory-lite (recent reviews per repo)
- [ ] Vector memory across all reviews (Voyage AI embeddings + sqlite-vec)
- [ ] Suggested edits API (GitHub's `suggested change` block)
- [ ] Re-review on push (debounced)
- [ ] Slack / Discord summary notifications
- [ ] Per-org installation analytics dashboard

---

## Project Structure

```
ai-code-review-bot/
├── src/
│   ├── index.ts              # Fastify server entry
│   ├── config.ts             # Env loading + Zod validation
│   ├── logger.ts             # Pino logger
│   ├── github/
│   │   ├── auth.ts           # App + installation auth
│   │   ├── client.ts         # Octokit factory
│   │   ├── webhook.ts        # Webhook handler (verifies signature)
│   │   └── review.ts         # Post inline comments to PR
│   ├── ai/
│   │   ├── claude.ts         # Anthropic SDK wrapper
│   │   ├── prompts.ts        # Prompt builders
│   │   └── reviewer.ts       # End-to-end review orchestration
│   ├── context/
│   │   ├── conventions.ts    # Read repo conventions from PR head
│   │   └── diff.ts           # Parse + filter unified diff
│   └── storage/
│       ├── db.ts             # SQLite init
│       └── reviews.ts        # Reviews table CRUD
├── scripts/
│   ├── setup-db.ts           # Create schema
│   └── review-cli.ts         # Manual review CLI
├── examples/
│   └── example-review.json   # Sample Claude output
├── data/                     # SQLite database lives here
├── .env.example
├── .gitignore
├── package.json
├── tsconfig.json
└── README.md
```

---

## License

MIT.
