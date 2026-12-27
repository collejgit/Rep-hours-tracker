# repapp-mcp

A small, read-only [MCP](https://modelcontextprotocol.io) server that lets Claude query your
RepApp / "Colletti Coastal Properties" app (github.com/collejgit/Rep-hours-tracker) directly —
its expense tracker and REP-hours log — instead of you exporting a CSV by hand each time.

Good news: your app already has the API this needs (`/api/expenses`, `/api/expenses/yoy`,
`/api/expenses/export`, `/api/entries`, `/api/export`), protected by the same `APP_PASSWORD`
you already use to log in. No changes to `server.js` were required.

This server only makes GET requests. It cannot create, edit, or delete anything in RepApp.

## Tools it exposes

- `repapp_list_expenses` — expenses for a year (optionally filtered to one property), with
  category/property/month totals.
- `repapp_expenses_year_over_year` — the same year-over-year comparison the app's own YoY view uses.
- `repapp_export_expenses_csv` — the same CSV your "Export" button downloads.
- `repapp_list_rep_hours` — REP hours entries for a year, with totals and progress toward goal.
- `repapp_export_rep_hours_csv` — the REP-hours CSV export.

## Setup

### 1. Install dependencies

```bash
cd repapp-mcp
npm install
```

### 2. Get your app's URL and password

- `REPAPP_BASE_URL` — your Render service URL (or custom domain), no trailing slash,
  e.g. `https://colletti-coastal.onrender.com`.
- `REPAPP_PASSWORD` — the same `APP_PASSWORD` set in your Render dashboard under
  Service → Environment. The server uses it only to call `POST /api/auth` and get a
  bearer token, exactly like the app's own login screen does.

Keep this password out of any chat transcript — set it as an environment variable in
your MCP client's config (below), not by pasting it into a conversation.

### 3. Add it to your Claude config

**Claude Desktop** — edit your `claude_desktop_config.json` (Settings → Developer →
Edit Config) and add:

```json
{
  "mcpServers": {
    "repapp": {
      "command": "node",
      "args": ["/absolute/path/to/repapp-mcp/index.js"],
      "env": {
        "REPAPP_BASE_URL": "https://your-app.onrender.com",
        "REPAPP_PASSWORD": "your-app-password"
      }
    }
  }
}
```

Restart Claude Desktop afterward.

**Claude Code** — from the `repapp-mcp` directory:

```bash
claude mcp add repapp -- node "$(pwd)/index.js"
```

then set `REPAPP_BASE_URL` and `REPAPP_PASSWORD` for it (Claude Code will prompt you, or
you can set them in the same `env` block shown above if you edit its MCP config directly).

### 4. Try it

Once connected, ask Claude something like "pull my RepApp expenses for 2026" or "compare
RepApp expenses 2025 vs 2026" — no manual CSV export needed.

## How auth works

`repapp-mcp` never stores or hard-codes your password in code — it reads it from the
`REPAPP_PASSWORD` environment variable at startup, calls `POST /api/auth` once to get a
bearer token (the same call the app's own frontend makes), and reuses that token for
subsequent calls, re-authenticating automatically if it ever expires or is rejected.

## Tested against

This was smoke-tested end-to-end against a local instance of the actual `server.js` from
your repo (seeded with a sample expense) before being handed off — tool listing, the
expenses/property-filter/YoY/CSV/rep-hours calls, input validation on a malformed year,
and the wrong-password error path all behaved as expected.
