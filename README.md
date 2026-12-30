# DSH Native Mode Router, Per-Session Isolation & Fleet Monitor (v4.0 — DSH 0.4+)

[![License: MITNC-1.1](https://img.shields.io/badge/License-MITNC--1.1-red.svg)](https://github.com/the-shop/mitnc/blob/v1.1/LICENSE)

Production-grade **0 ms per-session in-memory engine switching** across all **6 DeepSeek Harness (DSH 0.4+) modes** (`standard`, `chat`, `ptc`, `team`, `minimal`, `creator`), native per-session Agent Teams isolation, automatic turn recovery (Auto-Wakeup), and real-time fleet observability on Linux (`127.0.0.1:3080`).

---

## 1. System Overview & v4.0 Architecture (DSH >= 0.4.0)

DeepSeek Harness `0.4+` ships 5 native presets (`standard`, `chat`, `ptc`, `minimal`, `cordis`) plus a first-class per-session `@deepseek-ai/dsh-agent-team` service (`team/mode`). v4.0 unifies all **6 operational modes** behind a single autonomous `switch_mode` tool with **100% per-session isolation**:

1. **0 ms In-Memory Switching for All 6 Modes (`standard`, `chat`, `ptc`, `team`, `minimal`, `creator`)**: Calling `switch_mode({ mode, reason })` invokes `presets.recompose(agentCtx, targetPreset)` (and `ctx.agentTeams.setEnabled(initiator, true | false)` when entering/leaving `team`) and appends `agent-preset/selected` solely for the calling session (`[MODO AISLADO]`).
2. **Zero Server Restarts & Zero Cross-Session Interference**: `dsh web` stays up continuously on `--patch ~/.dsh/modes/standard.yml --no-open` (`state.json` stays `"standard"`). Other projects and tabs never restart, change mode, or lose running turns.
3. **Native Per-Session `team` Isolation (No Team `node_modules` Patches Needed)**:
   - Entering `team` recomposes to `standard` and activates `ctx.agentTeams.setEnabled(initiator, true)` (`team/mode = true`), mounting the 4 CAS task-board tools (`team_task_create`, `team_task_list`, `team_task_get`, `team_task_update`) + `team:policy` alongside `subagent`, `subagent_fork`, `list_agents`, `send_message`, and `wait_agent`.
   - Leaving `team` for `ptc`, `standard`, `chat`, `minimal`, or `creator` immediately calls `ctx.agentTeams.setEnabled(initiator, false)`, unmounting `team_task_*` and `team:policy` cleanly (zero leakage into `ptc`'s `run_code`).
4. **Safe `chat` Mode (No Lock-In)**:
   - Upstream `preset-chat` restricts `tool-registry-native` to `allow: [web_search, web_fetch]`, which would hide `switch_mode` and trap a session in `chat`.
   - `mode-router-real/apply-team-isolation-patches.sh` automatically ensures `~/.dsh/profiles/web/cordis.patch.yml` overrides `preset-chat` with `allow: [web_search, web_fetch, switch_mode]`.
5. **High-Availability Supervisor & Auto-Wakeup**: `dsh-supervisor.service` monitors port `3080` 24/7 with singleton PID lock (`~/.dsh/mode-router/supervisor.pid`), `--no-open` duplicate-tab protection, and `POST /__dsh_fleet/wake` (`auth: "anonymous"` on loopback `127.0.0.1`) for recovery fallback.
6. **Full Session-Accurate Telemetry**: `dsh-top` scans `.zstd` logs for both `agent-preset/selected` and `team/mode` (`enabled: true | false`) + `session_projcache` to show each session's exact isolated `REAL MODE`.

```
                  ┌──────────────────────────────────────────────┐
                  │          Autonomous Agent Turn Loop          │
                  └──────────────────────┬───────────────────────┘
                                         │
                         Calls: switch_mode(mode, reason)
                                         │
                                         ▼
                 ┌────────────────────────────────────────────────┐
                 │  dsh-plugin-switch-mode (Per-Session, 0 ms)    │
                 │  - Validates: standard|chat|ptc|team|minimal|  │
                 │    creator (-> cordis)                         │
                 │  - presets.recompose(agentCtx, targetPreset)   │
                 │  - agentTeams.setEnabled(initiator, isTeam)    │
                 │  - session.append('agent-preset/selected')     │
                 └───────────────────────┬────────────────────────┘
                                         │
                                         ▼
                  ┌──────────────────────────────────────────────┐
                  │  Isolated Session Resumes Immediately (0 ms) │
                  │  Other workspaces & host daemon untouched!   │
                  └──────────────────────────────────────────────┘
```

---

## 2. Directory Layout & Key Components

```
dsh-native-mode-router/
├── README.md                              # This master reference document
├── AGENTS.md                              # Global autonomous directives (symlinked to ~/.dsh/AGENTS.md)
├── SKILL.md                               # Canonical skill reference (symlinked to ~/.dsh/skills/dsh-native-modes/SKILL.md)
├── mode-router-real/
│   ├── README.md                          # Runtime, supervisor, patcher & reload reference
│   ├── supervisor.mjs                     # Singleton supervisor (24/7 host watchdog & Auto-Wakeup fallback)
│   ├── apply-team-isolation-patches.sh    # Idempotent patcher/checker (--check): allDeferred + preset-chat + cleanup
│   ├── modes/                             # Cordis YAML overlays (DSH 0.4+ tool-registry-* IDs)
│   │   ├── standard.yml
│   │   ├── chat.yml
│   │   ├── ptc.yml
│   │   ├── team.yml
│   │   ├── minimal.yml
│   │   └── creator.yml
│   ├── tests/
│   │   └── test-switch-mode.mjs           # Automated regression tests (inject, 6 modes, team teardown, preset-chat)
│   └── plugin/                            # dsh-plugin-switch-mode Cordis tool plugin (v4.0.0)
│       ├── index.js                       # Registers switch_mode (host: 'independent') & in-memory switching
│       └── package.json
└── dsh-plugin-fleet-monitor/              # Web UI plugin & fleet management
    ├── install.sh                         # Installs fleet-monitor, dsh-top, dsh-open, optional .desktop entry
    ├── restart.sh                         # Clean service restart helper
    ├── lib/
    │   ├── index.js                       # Host endpoints: /__dsh_fleet/status, /wake (anonymous), /launch-terminal
    │   └── client.js                      # Web frontend section: Settings > Monitor en Vivo (settings.section)
    ├── bin/
    │   ├── dsh-top                        # Real-time fleet monitor CLI (6 modes + team/mode detection)
    │   ├── dsh-open                       # User launcher: opens active DSH Web URL in browser (avoids EADDRINUSE)
    │   └── dsh-empty                      # Helper CLI for cleaning empty archived/stale sessions
    ├── share/
    │   └── dsh-web.desktop                # Optional desktop/menu entry calling dsh-open
    └── package.json
```

---

## 3. The 6 Modes: Decision Matrix

Agents have full autonomous authority to chain engines across sub-phases at **0 ms cost** without asking permission:

| Engine | Native Preset / Service | Primary Purpose | When An Agent Must Autonomously Switch |
|---|---|---|---|
| **`standard`** | `preset-standard` | `read`/`edit`/`write`, `bash`, `subagent`, `subagent_fork`, `tool-web`, `tool-document`, `tool-cordis`. | **Universal Default Mode**. Surgical code edits, git workflows, reading, unit tests, and final delivery. Return here when done in `ptc`/`team`/`chat`/`minimal`. |
| **`chat`** | `preset-chat` (`allow: [web_search, web_fetch, switch_mode]`) | Web search & fetch only (zero local filesystem/shell tool bloat). | **Lightweight Q&A / Web research**: pure conceptual questions or quick web lookups without coding tool overhead. |
| **`ptc`** | `preset-ptc` (`tool-registry-ptc`) | **`run_code`** in Node.js VM (wrapping tools programmatically + `subagent`). | **Mass loops & context savings**: inspecting/transforming >5–10 files, cross-referencing JSONs/logs, bulk regex, or chaining 10–20 tool calls in 1 turn. |
| **`team`** | `preset-standard` + `agentTeams` (`team/mode=true`) | **4 CAS task-board tools (`team_task_*`)** + `team:policy` + `subagent`/`subagent_fork` + `list_agents`/`send_message`/`wait_agent`. | **Modular parallel work**: Lead + persistent teammates sharing a durable CAS task board, DAG blockers (`blocked_by`), and advisory `write_scopes`. |
| **`minimal`** | `preset-minimal` | Persistent PTY bash shell (`bash-persistent`), minimal footprint. | **Interactive shell diagnostics**: sustained PTY troubleshooting or network/service debugging. |
| **`creator`** | `preset-cordis` | Authoring environment for DSH plugins, skills, and presets (`tool-cordis` + `plugin-market`). | **For customizing DSH itself** (plugins, presets, Cordis introspection). Use `standard` for normal repositories. |

---

## 4. Autonomous Tool: `switch_mode` & Native Agent Teams (`team`)

Exported by `dsh-plugin-switch-mode` (`~/.dsh/profiles/web/node_modules/dsh-plugin-switch-mode`, `inject = ['tools', 'agentPresets', 'agents', 'agentTeams']`, `host: 'independent'`):

```json
switch_mode({
  "mode": "team",
  "reason": "Dividing architecture refactor across Explorer and Implementer teammates"
})
```

### Native Agent Teams Tools in `team` Mode (DSH 0.4+)
- **Teammate Lifecycle & Messaging**: `subagent`, `subagent_fork` (with model selection), `list_agents`, `send_message`, `wait_agent`.
- **Shared CAS Task Board (`@deepseek-ai/dsh-tool-agent-team`)**:
  - `team_task_create({ subject, description, blocked_by, write_scopes })`
  - `team_task_list({ status, owner, ready, cursor, limit })`
  - `team_task_get({ task_id })`
  - `team_task_update({ task_id, expected_revision, action, ... })` (`claim`, `release`, `edit`, `set_dependencies`, `complete`, `reopen`, `reassign`, `delete`).

---

## 5. Systemd Daemon, Patching, Host Reload & Regression Tests

```bash
# Check supervisor service status
systemctl --user status dsh-supervisor.service

# Audit / apply post-upgrade patches (dsh-llm-deepseek allDeferred + preset-chat allowlist + cleanup)
bash mode-router-real/apply-team-isolation-patches.sh --check
bash mode-router-real/apply-team-isolation-patches.sh

# Run automated regression tests (router + fleet-monitor + dsh-top)
node mode-router-real/tests/test-switch-mode.mjs
npm --prefix dsh-plugin-fleet-monitor test
```

> [!IMPORTANT]
> **Host ESM Cache Reload**: Node caches host plugin modules (`mode-router-real/plugin/index.js`, `dsh-plugin-fleet-monitor/lib/index.js`) for the lifetime of the `dsh web` process. After editing host plugin code, run `systemctl --user restart dsh-supervisor.service` (client bundles reload automatically via `dsh-client-hmr`).

---

## 6. Opening the Web UI (`dsh-open`) & Fleet Observability (`dsh-top`)

Because `dsh-supervisor.service` owns port `3080` continuously, running `dsh web` manually fails with `listen EADDRINUSE`. Use **`dsh-open`**:

```bash
dsh-open              # Ensure supervisor is running and open the active token URL in your browser
dsh-open --url        # Print the active authenticated URL without launching a browser
dsh-open --status     # Check dsh-supervisor.service status
dsh-open --restart    # Restart dsh-supervisor.service and open the fresh URL
```

- **Interactive CLI / Snapshot**: `/usr/local/bin/dsh-top` (or `dsh-top --once`) — shows per-session `REAL MODE` (`⚡ STANDARD`, `💬 CHAT`, `🧩 PTC`, `👥 TEAM`, `🐚 MINIMAL`, `🛠️ CREATOR`).
- **Web UI Integration**: *Settings > Monitor en Vivo* (`settings.section` slot in DSH 0.4+).

---

## 7. License

This project is licensed under the **MIT + No Capture License (MITNC-1.1)** — see [LICENSE](LICENSE). Copyright (c) 2026 sosiman.
