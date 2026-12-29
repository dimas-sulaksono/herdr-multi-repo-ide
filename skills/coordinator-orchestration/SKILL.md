---
name: coordinator-orchestration
description: Vendor-agnostic Coordinator workflow for orchestrating 1-Worker-per-Repo coding agents via Herdr (`herdr-app` + `hc`), with On-Demand MCP Toggle to minimize RAM usage.
---

# Coordinator Orchestration (Herdr `hc` + `herdr-app`)

## Configuration (Single Line)

```sh
WORKER_CLI="agy"   # Change to "opencode" or "claude" to switch all new workers
```

---

## Verified Herdr CLI Reference

| Action | Command |
|---|---|
| List live terminals (`address`, `agent`, `cwd`, `status`, `where`) | `hc ls --json` |
| List spaces, tabs, and panes (`id`, `name`, `terminal`, `pane`) | `herdr-app ls` |
| Inspect one terminal | `hc get <address> --json` |
| Open a new tab in target repo & start worker | `herdr-app do tab.new --name "worker-<repo-name>" --folder "<repo-path>" --argv "[\"$WORKER_CLI\"]"` |
| Rename an existing tab | `herdr-app do tab.rename --id "<tab-id>" --name "worker-<repo-name>"` |
| Send a prompt to a worker | `hc send "<address>" "<prompt>"` |
| Wait until a worker finishes (`status` leaves `working`) | `hc wait "<address>"` |
| Read worker screen and history | `hc read "<address>"` |
| Stop/interrupt a worker | `hc interrupt "<address>"` |

> **Status values from `hc ls --json`:** `working` (busy), `blocked` (needs input), `done` (finished unread), `idle` (ready for next task). Plain shells omit `status`.

---

## Rule 1: Strict 1-Worker-per-Repo

Before spawning **anything**, inspect active Herdr state:

```sh
hc ls --json
herdr-app ls
```

Identify a repo worker by **both**:
1. Its tab/pane name starts with `worker-` (specifically `worker-<repo-name>`), **AND**
2. Its `terminals[].cwd` matches the target repository root (e.g., `$WORKSPACE_ROOT/repos/<repo-a>`).

Then apply:
1. **Worker exists & `status` is `idle` or `done`:** Reuse it via `hc send "<address>" "<prompt>"`.
2. **Worker exists & `status` is `working` (or `blocked`):** Do **NOT** spawn a second worker in the same repo. If `blocked`, read output (`hc read`) and surface the blocker; if `working`, wait with `hc wait "<address>"`.
3. **No worker exists for that repo:** Create a new tab in `<repo-path>` named `worker-<repo-name>` running `$WORKER_CLI`, find its `<address>` via `hc ls --json`, and send the task.

---

## Rule 2: Token-Saving Delegation

1. **Never read entire target repositories as Coordinator.** Delegate exploration and edits to the target repo's Worker.
2. **Every Worker prompt MUST include:** exact file paths, clear acceptance criteria (+ verification command), and a return format instruction (*"Reply with a concise summary and exact list of changed files."*).
3. **Cross-repo tasks run in parallel:** Dispatch each repo slice to its own Worker concurrently (respecting 1-Worker-per-Repo), then wait on all dispatched addresses and summarize together.

---

## Rule 3: On-Demand MCP Toggle (Save RAM)

Keep `~/.gemini/config/mcp_config.json` equal to `~/.gemini/config/mcp_minimal.json` (`{"mcpServers": {}}`) by default so standard sessions start with near-zero MCP RAM overhead.

When a delegated task **explicitly requires** browser automation, Postman, or Google Workspace:

```sh
cp ~/.gemini/config/mcp_full.json ~/.gemini/config/mcp_config.json
herdr-app do tab.new --name "worker-<repo-name>" --folder "<repo-path>" --argv "[\"$WORKER_CLI\"]"
sleep 2
cp ~/.gemini/config/mcp_minimal.json ~/.gemini/config/mcp_config.json
```

Use direct `node <resolved-entrypoint.js>` paths inside `mcp_full.json` instead of `npx` wrappers to avoid extra wrapper processes.

---

## Worker Prompt Template

```text
Task: <1-sentence goal>
Target repo: <absolute repo path>
Exact files:
- <path 1>
- <path 2>
Acceptance criteria:
- <criterion 1>
- <verification command to run>
Return format:
Reply with a concise summary (max 5 bullets) and the exact list of changed files when done.
```
