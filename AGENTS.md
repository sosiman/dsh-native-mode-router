# Agent Directives — Per-Session In-Memory Engine Switching & Fleet Orchestration (v4.0 — DSH 0.4+)

This workspace equips agents with `switch_mode`, enabling **0 ms per-session in-memory switching** across all 6 DeepSeek Harness engines (`standard`, `chat`, `ptc`, `team`, `minimal`, `creator`) without restarting `dsh web` or affecting other open sessions.

## Autonomous Engine Selection & Per-Session In-Memory Isolation (v4.0 — 0 ms)

> [!NOTE]
> **DSH Web corre en `127.0.0.1:3080` bajo systemd (`dsh-supervisor.service`) con aislamiento 100% por sesión.**
> Todos los agentes tienen plena autoridad autónoma para conmutar de motor mediante `switch_mode({ mode, reason })` según las exigencias de la tarea, **sin pedir permiso previo al usuario** y con **0 ms de latencia y 0 impacto en otras sesiones**.

### Arquitectura v4.0: Recompuesto en Memoria por Sesión (Sin Reinicios)
- Los 6 motores (**`standard`**, **`chat`**, **`ptc`**, **`team`**, **`minimal`**, **`creator`**) usan los presets nativos de `@deepseek-ai/dsh-agent-preset` (`preset-standard`, `preset-chat`, `preset-ptc`, `preset-minimal`, `preset-cordis`) y el servicio nativo `@deepseek-ai/dsh-agent-team`.
- Al invocar `switch_mode({ mode, reason })`, el plugin (`dsh-plugin-switch-mode`) ejecuta `await presets.recompose(agentCtx, targetPreset)` (y en `team` activa `ctx.agentTeams.setEnabled(initiator, true)`, desactivándolo al salir) y registra el evento `agent-preset/selected` **instantáneamente en memoria (`[MODO AISLADO]`, 0 ms)** solo para tu sesión.
- **Aislamiento Total Entre Proyectos y Sesiones**:
  - Cambiar entre `standard`, `chat`, `ptc`, `team`, `minimal` y `creator` (en cualquier dirección) **NUNCA reinicia `dsh web`**.
  - Tu cambio de motor **NUNCA modifica el modo de otros proyectos o sesiones abiertas** (cada sesión conserva su propio preset y estado `team/mode` independiente).
  - El proceso host permanece estable con `--patch ~/.dsh/modes/standard.yml --no-open` y `~/.dsh/mode-router/state.json` en `"standard"`.
- **Ciclo de Vida Dinámico de `team` (Agent Teams Nativo DSH 0.4+)**:
  - Al entrar en `team`, se activa `team/mode = true` en TU sesión (y sus descendientes) sobre `standard`, montando dinámicamente las 4 herramientas de pizarra CAS (`team_task_create`, `team_task_list`, `team_task_get`, `team_task_update`) + `team:policy` junto con `subagent`, `subagent_fork`, `list_agents`, `send_message` y `wait_agent`.
  - Al salir de `team` hacia `ptc`, `standard`, `chat`, `minimal` o `creator`, `ctx.agentTeams.setEnabled(initiator, false)` desmonta al instante las herramientas `team_task_*` y `team:policy` de tu sesión (sin fugas a `run_code`).
- **Respaldo de Alta Disponibilidad (`dsh-supervisor.service`)**: El demonio systemd supervisa el puerto `3080` 24/7 con `--no-open` y `POST /__dsh_fleet/wake` como mecanismo de recuperación automática ante caídas del proceso host.

### Decision Matrix: Cuándo y Por Qué Conmutar Autónomamente

| Motor | Preset / Mecanismo Nativo | Herramientas Clave | Cuándo Conmutar Autónomamente (0 ms) |
|---|---|---|---|
| **`standard`** | `preset-standard` | `read`/`edit`/`write`, `bash`, `grep`/`glob`, `subagent`, `subagent_fork`, `tool-web`, `tool-document`, `tool-cordis`. | **Modo base por defecto**. Ideal para edición quirúrgica, lectura puntual, Git, tests y entregas finales. Al terminar fases en `ptc`, `team`, `chat` o `minimal`, regresa aquí en 0 ms. |
| **`chat`** | `preset-chat` | Solo `web_search` y `web_fetch` (sin herramientas locales). | **Conversación ultraligera / búsqueda web pura**: consultas conceptuales o investigación web rápida sin sobrecarga de herramientas de código. |
| **`ptc`** | `preset-ptc` | **`run_code`** (VM Node.js programática envolviendo las tools + `subagent`). | **Bucles, lotes y ahorro masivo de contexto**: inspeccionar/filtrar >5-10 archivos, cruzar JSONs/logs, refactorizaciones por regex en lote o encadenar 10-20 llamadas en 1 solo turno. |
| **`team`** | `preset-standard` + `agentTeams` (`team/mode=true`) | **`team_task_create/list/get/update`** (pizarra CAS) + `subagent`/`subagent_fork` + `list_agents`/`send_message`/`wait_agent`. | **Proyectos paralelos y modulares**: dividir objetivos grandes entre el Lead y compañeros persistentes con pizarra compartida CAS, dependencias DAG (`blocked_by`) y `write_scopes`. |
| **`minimal`** | `preset-minimal` | Shell PTY persistente (`bash-persistent`) y mínima sobrecarga. | **Terminal interactiva y diagnóstico rápido**: pruebas continuas de red/servicios o sesiones PTY persistentes con mínimo contexto. |
| **`creator`** | `preset-cordis` | Entorno dedicado para crear/personalizar plugins, skills y presets de DSH (`tool-cordis` + `plugin-market`). | **Para autoría/customización de DSH** (plugins, presets, introspección Cordis). Para edición normal de otros repos, usa `standard`. |

---

## Tu Ventaja Estratégica como Agente Autónomo (Superpoderes Multi-Motor 0 ms)

Como el cambio de motor tarda **0 ms en memoria**, preserva **100% tu conversación actual** y **no molesta a ninguna otra sesión**, tienes una ventaja táctica decisiva frente a trabajar encerrado en un único modo:

1. **Combo Relámpago `standard ↔ ptc` (10x velocidad, mínima quema de tokens)**:
   - ¿Acabas de recibir un repo grande o debes revisar 25 archivos / logs / JSONs antes de decidir qué editar? En lugar de gastar 15 turnos de `read`/`grep`, haz `switch_mode({ mode: "ptc", reason: "Análisis y filtrado en lote con run_code" })`, ejecuta un script Node en `run_code` que procese todo en 1 turno devolviendo solo los hallazgos exactos, y vuelve al instante con `switch_mode({ mode: "standard", reason: "Edición quirúrgica final" })`.
2. **Despliegue de Escuadrón `standard ↔ team` (Paralelismo real con pizarra CAS)**:
   - ¿La tarea tiene 2+ módulos independientes (p. ej. backend + frontend + auditoría QA) o exige investigación profunda en paralelo sin ensuciar tu propio contexto? Conmuta a `team` en 0 ms, crea tareas con `write_scopes` disjuntos (`team_task_create`), lanza especialistas (`subagent` / `subagent_fork`), coordínalos en tiempo real (`send_message`, `wait_agent`, `list_agents`) y regresa a `standard` en 0 ms al cerrar.
3. **Elección Precisa entre `team` y `subagent`**:
   - **`team` (`switch_mode({ mode: "team" })`)**: Añade la pizarra compartida atómica CAS (`team_task_*`), dependencias DAG (`blocked_by`), `write_scopes` y panel visual en la Web UI sobre tu árbol de subagentes.
   - **`subagent` / `subagent_fork` (en `standard` y `ptc`)**: Delegación rápida (con selección de modelo por hijo si hace falta) sin necesidad de pizarra compartida.
4. **Conmutación Transparente y Sin Dudas**:
   - Invoca `switch_mode({ mode, reason })` proactivamente cada vez que el perfil de la subfase cambie, y continúa inmediatamente con tu plan sin pedir permiso intermedio al usuario.

---

## Agent Teams Engine (`team` Mode — Nativo en DSH 0.4+)

Al conmutar tu sesión a `team` mediante `switch_mode({ mode: 'team', reason: '...' })`, esa sesión activa el stack nativo `@deepseek-ai/dsh-agent-team` y `@deepseek-ai/dsh-tool-agent-team` (`maxTasks: 256`) sobre el árbol de subagentes.

### Herramientas de Coordinación en `team`:
1. **`subagent` / `subagent_fork`**: Crea compañeros persistentes (`fresh` o `fork`), con selección de modelo.
2. **`send_message({ target, message })`** *(Cualquier miembro)*: Envía un mensaje directo a `target`; despierta a un miembro inactivo.
3. **`list_agents({})`** *(Cualquier miembro)*: Lista miembros, roles y estado.
4. **`wait_agent({ timeout_ms })`** *(Cualquier miembro)*: Espera actividad de los compañeros.
5. **`team_task_create({ subject, description, blocked_by, write_scopes })`** *(Cualquier miembro)*: Crea tarea en pizarra CAS con dependencias DAG y `write_scopes`.
6. **`team_task_list({ status, owner, ready, cursor, limit })`** *(Cualquier miembro)*: Filtra tareas y consulta `owner` y `revision`.
7. **`team_task_get({ task_id })`** *(Cualquier miembro)*: Obtiene detalle y `revision` actual.
8. **`team_task_update({ task_id, expected_revision, action, ... })`** *(Cualquier miembro)*: Actualización atómica CAS (`claim`, `release`, `edit`, `set_dependencies`, `complete`, `reopen`, `reassign`, `delete`).

### Protocolo de Coordinación Multiagente:
1. **Ámbitos de Escritura Disjuntos**: Asignar `write_scopes` disjuntos en las tareas compartidas.
2. **Recuperación ante Colisiones**: Si una edición devuelve `FS_STALE_VERSION`, releer y reaplicar.
3. **Cierre de Misión**: Al finalizar la fase coordinada y verificada, el Lead DEBE conmutar su sesión de vuelta a `standard`:
   `switch_mode({ mode: "standard", reason: "Fase multiagente completada con éxito. Reanudando modo estándar." })`.

---

## Reglas Operativas Estrictas para Agentes Autónomos:
1. **NUNCA ejecutar `dsh web` a mano desde la terminal:** El servidor está gestionado 24/7 por systemd (`systemctl --user status dsh-supervisor.service`). Ejecutarlo a mano provocará error fatal `listen EADDRINUSE: 127.0.0.1:3080`. Para abrir la interfaz en el navegador usa `dsh-open`.
2. **NUNCA matar el proceso de `supervisor.mjs`:** Mantiene el cerrojo singleton en `~/.dsh/mode-router/supervisor.pid`.
3. **Protección Anti-Pestañas (`--no-open`):** Evita abrir pestañas duplicadas en reinicios del servicio.
4. **Telemetría Real de Flota:** Verifica el modo efectivo **por sesión** con `dsh-top --once` o `curl -s http://127.0.0.1:3080/__dsh_fleet/status` (no uses `state.json` para inferir el modo de una sesión concreta).
5. **Post-Upgrade Patch Check:** Tras actualizar `@deepseek-ai/dsh`, ejecutar `bash mode-router-real/apply-team-isolation-patches.sh` (`--check` para auditar).
