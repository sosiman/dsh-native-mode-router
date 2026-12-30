---
name: dsh-native-modes
description: "Autonomous 0ms per-session in-memory switching across all 6 DeepSeek Harness native modes (Standard, Chat, PTC, Team, Minimal, Creator) using switch_mode on DSH 0.4+, with native per-session Agent Teams (CAS task board + subagents), clean teardown, and Auto-Wakeup fallback."
version: 4.0.0
author: LOKTAR Multi-Agent Architecture
platforms: [linux]
metadata:
  tags: [dsh, switch_mode, chat, ptc, team, minimal, standard, creator, in-memory, per-session, agent-team, multi-agent]
---

# DeepSeek Harness Native Engines & Per-Session In-Memory Switching (v4.0 — DSH 0.4+)

This skill is the authoritative guide for AI agents operating inside DeepSeek Harness (DSH 0.4+).

---

## 1. Per-Session In-Memory Architecture (0 ms, Zero Restarts)

> [!NOTE]
> **DSH Web runs 24/7 on `127.0.0.1:3080` under systemd (`dsh-supervisor.service`) with 100% per-session engine isolation.**
> All autonomous agents have full authority to switch execution engines via `switch_mode({ mode, reason })` without asking the user for permission.

In v4.0 (DSH 0.4+), all 6 engines use native `@deepseek-ai/dsh-agent-preset` definitions (`preset-standard`, `preset-chat`, `preset-ptc`, `preset-minimal`, `preset-cordis`) plus the native per-session `@deepseek-ai/dsh-agent-team` service:

1. **Instant Recomposition (`0 ms`)**: Calling `switch_mode({ mode, reason })` executes `await presets.recompose(agentCtx, targetPreset)` (and `await ctx.agentTeams.setEnabled(initiator, true|false)` when entering/leaving `team`) directly in memory (`[MODO AISLADO]`) for your session only.
2. **Zero Server Restarts**: Switching between `standard`, `chat`, `ptc`, `team`, `minimal`, or `creator` (in any direction) **never restarts `dsh web`**, keeps your conversation state intact, and leaves the host daemon stable on `--patch ~/.dsh/modes/standard.yml --no-open` (`state.json` stays `"standard"`).
3. **Zero Cross-Session Interference**: Other workspaces and browser tabs remain completely untouched in their own independent presets and `team/mode` state.
4. **Native `team` Tool & UI Teardown**:
   - Entering `team` activates `team/mode = true` on `standard`, mounting the 4 CAS task board tools (`team_task_create`, `team_task_list`, `team_task_get`, `team_task_update`) + `team:policy` alongside `subagent`, `subagent_fork`, `list_agents`, `send_message`, and `wait_agent`.
   - Leaving `team` for `ptc`, `standard`, `chat`, `minimal`, or `creator` immediately sets `team/mode = false` so `team_task_*` and `team:policy` unmount cleanly (never leaking into `ptc`'s `run_code`).

### The 6 Native Modes: Decision Matrix

| Mode | Native Preset / Service | Exposed Capabilities | When An Agent Must Autonomously Switch (0 ms) |
|---|---|---|---|
| **`standard`** | `preset-standard` | `read`/`edit`/`write`, `bash`, `grep`/`glob`, `subagent`, `subagent_fork`, `tool-web`, `tool-document`, `tool-cordis`. | **Universal Base Mode**. Use for targeted edits, file reading, Git, unit tests, and final delivery. Always switch back to `standard` after finishing specialized phases. |
| **`chat`** | `preset-chat` | `web_search` and `web_fetch` only (no local filesystem/shell tools). | **Lightweight Q&A / Web research**: pure conceptual questions or quick web lookups with minimal prompt/tool overhead. |
| **`ptc`** | `preset-ptc` | **`run_code`** (Node.js VM programmatic tool execution via `tool-registry-ptc`) + `subagent`/`subagent_fork`. | **Batch computation & context savings**: inspecting/transforming >5-10 files, cross-referencing JSONs/logs, bulk regex, or chaining 10-20 tool calls in 1 turn without inflating context. |
| **`team`** | `preset-standard` + `agentTeams` (`team/mode=true`) | **`team_task_create/list/get/update`** (CAS board) + `subagent`/`subagent_fork` + `list_agents`/`send_message`/`wait_agent`. | **Modular parallel work**: dividing complex initiatives across Lead + persistent teammates with shared CAS task board, DAG blockers (`blocked_by`), and advisory `write_scopes`. |
| **`minimal`** | `preset-minimal` | Persistent PTY shell (`bash-persistent`) + ultra-low prompt footprint. | **Interactive terminal diagnostics**: sustained PTY troubleshooting or network/process debugging. |
| **`creator`** | `preset-cordis` | Authoring environment for customizing DSH plugins, skills, and presets (`tool-cordis` + `plugin-market`). | **For DSH plugin/preset customization.** Use `standard` for normal software repositories. |

---

## 2. Strategic Multi-Engine Patterns (0 ms Chaining)

1. **Speed & Context Pattern (`standard -> ptc -> standard`)**:
   - Switch to `ptc` (0 ms), run one `run_code` pipeline over dozens of files/logs returning only distilled findings, then switch immediately back to `standard` (0 ms) for surgical edits.
2. **Parallel Squad Pattern (`standard -> team -> standard`)**:
   - Switch to `team` (0 ms), create DAG tasks with disjoint `write_scopes` via `team_task_create`, spawn specialized persistent teammates via `subagent` / `subagent_fork`, coordinate via `send_message` / `wait_agent` / `list_agents`, verify diffs, and switch back to `standard` (0 ms) upon completion.
3. **Lightweight Research Pattern (`standard -> chat -> standard`)**:
   - Switch to `chat` (0 ms) for pure web research / conceptual discussions without carrying local tool schemas.

---

## 3. Native Agent Teams (`team` Mode — DSH 0.4+)

In DSH 0.4+, `@deepseek-ai/dsh-agent-team`, `@deepseek-ai/dsh-tool-agent-team`, and `@deepseek-ai/dsh-client-ui-agent-team` are first-class native packages (no `node_modules` team patches required).

### Coordination Tools
- **Teammate Lifecycle & Messaging**: `subagent`, `subagent_fork`, `list_agents`, `send_message`, `wait_agent`.
- **CAS Shared Task Board**:
  - `team_task_create({ subject, description, blocked_by, write_scopes })`
  - `team_task_list({ status, owner, ready, cursor, limit })`
  - `team_task_get({ task_id })`
  - `team_task_update({ task_id, expected_revision, action, ... })` (`claim`, `release`, `edit`, `set_dependencies`, `complete`, `reopen`, `reassign`, `delete`).

### Operating Protocol
1. Split write work into disjoint `write_scopes` and order dependencies with `blocked_by`.
2. Use `team_task_update` with the latest `expected_revision` (atomic CAS).
3. On completion, return to `standard`:
   `switch_mode({ mode: "standard", reason: "Team orchestration completed, returning to standard development" })`.

---

## 4. Operational Guardrails & Post-Upgrade Maintenance
- **Never run `dsh web` manually** (`dsh-supervisor.service` owns `127.0.0.1:3080`). Open UI with `dsh-open`.
- **Live Fleet Telemetry**: `dsh-top --once` (detects `agent-preset/selected` + `team/mode`) or `curl -s http://127.0.0.1:3080/__dsh_fleet/status`.
- **Post-Upgrade Patch Check**: `bash mode-router-real/apply-team-isolation-patches.sh --check` (verifies native Agent Teams + `allDeferred` guard in `dsh-llm-deepseek`).
