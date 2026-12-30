# mode-router-real — Runtime Architecture, Supervisor & Patch Reference (v4.0 — DSH 0.4+)

Per-session 0 ms in-memory engine router (6 modes), high-availability supervisor watchdog, idempotent post-upgrade/profile patcher, and regression tests for DeepSeek Harness `>= 0.4.0` (`127.0.0.1:3080`).

## Subsystems

| Component | Path | Function | Status |
|---|---|---|---|
| **Switch Mode Plugin** | `plugin/index.js` | Cordis host tool `switch_mode(mode, reason)` (`inject = ['tools','agentPresets','agents','agentTeams']`, `host: 'independent'`). Recomposes active session preset (`standard`, `chat`, `ptc`, `minimal`, `cordis`) and toggles native `ctx.agentTeams.setEnabled(initiator, true\|false)` in 0 ms (`[MODO AISLADO]`). | Active (`~/.dsh/profiles/web/node_modules/dsh-plugin-switch-mode`) |
| **Supervisor Daemon** | `supervisor.mjs` | Singleton daemon keeping `dsh web` running 24/7 with `--patch ~/.dsh/modes/standard.yml --no-open` and `POST /__dsh_fleet/wake` recovery fallback. | Managed by `dsh-supervisor.service` |
| **Post-Upgrade & Profile Patcher** | `apply-team-isolation-patches.sh` | Verifies (`--check`) and idempotently applies: (1) `allDeferred` guard in `dsh-llm-deepseek`, (2) `preset-chat` override in `cordis.patch.yml` allowing `switch_mode`, (3) removal of obsolete experimental bundle from `package.json`, and (4) broken symlink cleanup. | Idempotent maintenance script |
| **Engine Overlays** | `modes/*.yml` | Fallback YAML overlays for all 6 modes (`standard`, `chat`, `ptc`, `team`, `minimal`, `creator`) updated for DSH 0.4+ (`tool-registry-native` / `tool-registry-ptc`). | Synced with `~/.dsh/modes/` |
| **Regression Suite** | `tests/test-switch-mode.mjs` | Verifies `inject` completeness, all 6 mode transitions + `team` teardown without leaks, clean-install `preset-chat` patching, and `modes/*.yml` sanity. | Run via `node tests/test-switch-mode.mjs` |

## Architecture v4.0: How Isolation Works on DSH 0.4+

1. **All 6 Modes Work in 0 ms Without Restarting `dsh web`**:
   - `standard`, `chat`, `ptc`, `minimal`, `creator` (`cordis`) map directly to DSH 0.4's built-in presets.
   - `team` recomposes to `standard` and invokes `await ctx.agentTeams.setEnabled(initiator, true)` (recording `team/mode` per session).
2. **Zero `team` Leaks**:
   - Leaving `team` for `ptc`, `standard`, `chat`, `minimal`, or `creator` calls `await ctx.agentTeams.setEnabled(initiator, false)` before recomposing, so `@deepseek-ai/dsh-tool-agent-team` immediately unmounts `team_task_*` and retires `team:policy` (never leaking into `ptc`'s `run_code`).
3. **No Lock-In in `chat` Mode**:
   - Upstream `preset-chat` sets `tool-registry-native.allow = [web_search, web_fetch]`.
   - `apply-team-isolation-patches.sh` ensures `~/.dsh/profiles/web/cordis.patch.yml` includes `switch_mode` in `preset-chat`'s `allow` list so agents can always switch back out of `chat`.

## Host Code Reload Note (Node ESM Cache)

Because Node caches ESM modules inside the running `dsh web` process, editing `plugin/index.js` on disk does **not** take effect in the running host automatically. After modifying host plugin code:

```bash
systemctl --user restart dsh-supervisor.service
```

*(Client UI bundles reload automatically via `dsh-client-hmr`.)*

## Management & Verification Commands

```bash
# Check supervisor service status
systemctl --user status dsh-supervisor.service

# Audit global dsh-llm-deepseek patch + profile preset-chat allowlist
bash mode-router-real/apply-team-isolation-patches.sh --check

# Apply patches automatically on a fresh install or after upgrading @deepseek-ai/dsh
bash mode-router-real/apply-team-isolation-patches.sh

# Run router regression tests
node mode-router-real/tests/test-switch-mode.mjs

# Inspect per-session real modes without touching state.json
dsh-top --once
```
