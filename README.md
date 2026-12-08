# DevBridge MCP

*One Permanent PowerShell Command. Any AI Chatbot. Your Full Dev Machine.*

🚀 **Live Demo & Dashboard:** **[https://devbridge-mcp.onrender.com/](https://devbridge-mcp.onrender.com/)**

A clean, production-ready Universal Model Context Protocol (MCP) platform inspired by Desktop Commander Remote:

1. **Developer logs into Dashboard** ([https://devbridge-mcp.onrender.com/](https://devbridge-mcp.onrender.com/) online or `http://127.0.0.1:4000` locally).
2. **Copies 1 permanent PowerShell command** (`irm ".../connect.ps1?token=..." | iex`) tied to their email — paste it into Windows PowerShell and reuse the exact same command every time after `Ctrl+C`.
3. **Connects any MCP-compatible AI** (**ChatGPT, Claude, Cursor, Windsurf, Cline, Custom Agents**) via `https://.../mcp/c/<key>` (or `/mcp` with Bearer auth) to execute file edits (`edit_block`), folder creation, search, interactive terminals, and full-PC developer operations live!

---

## How It Works (Visual Flowchart)

![DevBridge MCP Visual Flowchart](docs/devbridge-flowchart.png)

---

## Key Features

- **Universal MCP Server**: Works with ChatGPT (Developer Mode → Create as a plugin, **No authentication**), Claude, Cursor, Windsurf, Cline, and custom AI SDKs.
- **Permanent Per-Email PowerShell Agent**: Deterministic token per account so you never need to re-pair after `Ctrl+C`.
- **Safety Guard (1-Click Approve / Reject)**: Destructive actions (`delete_file`, `stop_process`, `rm`, `del`, `taskkill`) pause automatically and pop up an **Approve & Run / Reject** banner in the Dashboard.
- **Full-Screen Live AI Terminal**: Real-time SSE execution stream with filter tabs (`All`, `Done`, `Error`) and latency tracking.
- **Per-User Monthly Token Usage**: Tracks estimated MCP tokens and tool calls per account with a daily bar chart.
- **Zero-Bloat Cloud Storage**: Stores only minimal metadata (`users`, `devices`, `connect_keys`, `token_usage` — `< 2 KB` per user). Source code and files stay on your local PC.

---

## Quick Start (From `.zip` or Clone)

```powershell
pnpm install
pnpm build
pnpm build:dashboard
pnpm test
pnpm start:server
```

Open `http://127.0.0.1:4000` in your browser (the unified server serves both the Dashboard UI and the API/MCP/WebSocket endpoints on port `4000`).

---

## Cloud Deployment (Render + Supabase PostgreSQL)

1. Create a free PostgreSQL database on **Supabase** and copy the **Session pooler (IPv4)** connection string (`DATABASE_URL`).
2. Deploy this repository on **Render** using the included `Dockerfile` / `render.yaml` Blueprint.
3. Set these environment variables in Render:
   - `HOST=0.0.0.0`
   - `PORT=4000`
   - `JWT_SECRET=<random-secret>`
   - `DATABASE_URL=<supabase-session-pooler-uri>`
   - `PUBLIC_URL=https://<your-app>.onrender.com`

---

## Fully Tested & Production Ready (15 / 15 PASS)

Every local build, automated Vitest E2E test, and live production endpoint on Render + Supabase has been verified end-to-end (**15 / 15 Checks Passed, 0 Failed**):

![DevBridge MCP A-to-Z QA Test Report](docs/devbridge-test-report.png)

- Full Markdown Report: [`TEST_REPORT.md`](TEST_REPORT.md)
- Visual Test Report PDF: [`DevBridge-MCP-Test-Report.pdf`](DevBridge-MCP-Test-Report.pdf)
- Complete 5-Page Architecture & Admin Guide PDF: [`DevBridge-MCP-Complete-Guide.pdf`](DevBridge-MCP-Complete-Guide.pdf)
