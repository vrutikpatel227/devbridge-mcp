# DevBridge MCP

*One PowerShell Command. Any AI. Your Full Dev Machine.*

A lean, production-ready remote MCP platform inspired by Desktop Commander Remote:

1. **Developer logs into Dashboard** (`http://localhost:3000` locally or `https://app.yourdomain.com` online).
2. **Copies 1 PowerShell command** (`irm .../connect.ps1?token=... | iex`) and pastes it into Windows PowerShell — no repo clone or manual install needed.
3. **Connects ChatGPT / Claude / Cursor** via MCP (`https://.../mcp/c/<key>` or `/mcp`) and executes file edits (`edit_block`), interactive terminal sessions (`start_process`, `interact_with_process`), project scaffolding, and full-PC developer operations live!

## Zero-Bloat Cloud Storage

The server stores **only tiny account/device/key metadata** (< 2 KB per user). Files, source code, and terminal output stay on the developer's machine and stream live over WebSocket/SSE.

## Quick Start (Localhost)

```powershell
pnpm install
pnpm build
pnpm build:dashboard
pnpm test
pnpm start:server
pnpm start:dashboard
```
