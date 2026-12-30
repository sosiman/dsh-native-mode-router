import { mkdirSync, writeFileSync, renameSync, readdirSync, statSync, existsSync, readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'

export const name = 'switch-mode-tool'
export const inject = ['tools', 'agentPresets', 'agents', 'agentTeams']

const MODES = ['minimal', 'standard', 'chat', 'ptc', 'team', 'creator']
const VALID_AGENT_PRESETS = ['standard', 'chat', 'ptc', 'minimal', 'cordis']
const REQUEST_DIR = join(homedir(), '.dsh', 'mode-router')
const REQUEST_FILE = join(REQUEST_DIR, 'request.json')
const STATE_FILE = join(REQUEST_DIR, 'state.json')
const SESSIONS_DIR = join(homedir(), '.dsh', 'sessions')

function readCurrentState() {
  try {
    if (!existsSync(STATE_FILE)) return null
    return JSON.parse(readFileSync(STATE_FILE, 'utf8'))
  } catch {
    return null
  }
}

function resolveActiveSessionId(rawAgentId) {
  if (rawAgentId) {
    return String(rawAgentId).startsWith('session-') ? String(rawAgentId) : `session-${rawAgentId}`
  }
  try {
    if (!existsSync(SESSIONS_DIR)) return null
    const workspaces = readdirSync(SESSIONS_DIR, { withFileTypes: true })
    let latestTime = 0
    let latestId = null
    for (const ws of workspaces) {
      if (!ws.isDirectory() || !ws.name.startsWith('--')) continue
      const wsPath = join(SESSIONS_DIR, ws.name)
      const sessions = readdirSync(wsPath, { withFileTypes: true })
      for (const s of sessions) {
        if (!s.isDirectory()) continue
        const zstdV4 = join(wsPath, s.name, 'session.v4.jsonl.zstd')
        const zstdV3 = join(wsPath, s.name, 'session.v3.jsonl.zstd')
        const zstd = existsSync(zstdV4) ? zstdV4 : (existsSync(zstdV3) ? zstdV3 : null)
        if (zstd) {
          const mtime = statSync(zstd).mtimeMs
          if (mtime > latestTime) {
            latestTime = mtime
            latestId = s.name
          }
        }
      }
    }
    return latestId
  } catch {
    return null
  }
}

const PARAMETERS = {
  type: 'object',
  properties: {
    mode: {
      type: 'string',
      enum: MODES,
      description: 'Motor destino: standard (desarrollo general), chat (conversación ligera solo web), ptc (bucles/batch JS con run_code), team (multiagente nativo con pizarra CAS), minimal (shell PTY rápido), creator (plugins y customización Cordis).'
    },
    reason: {
      type: 'string',
      description: 'Motivo técnico del cambio y tarea que continuarás.'
    },
  },
  required: ['mode', 'reason'],
  additionalProperties: false,
}

const OUTPUT_SCHEMA = {
  type: 'object',
  properties: {
    status: { type: 'string', enum: ['accepted'] },
    mode: { type: 'string' },
    message: { type: 'string' },
  },
  required: ['status', 'mode', 'message'],
  additionalProperties: false,
}

export function apply(ctx) {
  ctx.effect(() => ctx.tools.register({
    name: 'switch_mode',
    host: 'independent',
    description:
      'Conmuta en caliente el motor de la sesión en memoria (0 ms, aislado por sesión) con Auto-Wakeup fallback.\n' +
      '• standard: Desarrollo general, lectura/edición de ficheros, bash, git, subagents y documentos.\n' +
      '• chat: Conversación ultraligera con búsqueda y lectura web (sin herramientas locales).\n' +
      '• ptc: Bucles masivos con run_code en Node.js VM sin quemar tokens.\n' +
      '• team: Orquestación multiagente nativa (Agent Teams: pizarra compartida CAS + subagents).\n' +
      '• minimal: Terminal PTY persistente de latencia mínima para diagnósticos rápidos.\n' +
      '• creator: Entorno de introspección y creación para plugins/presets Cordis.',
    parameters: PARAMETERS,
    output: {
      schema: OUTPUT_SCHEMA,
      render: (_args, value) => [{ type: 'text', text: String(value.message) }],
    },
    async execute(args, exec) {
      const mode = args?.mode
      const reason = args?.reason
      if (!MODES.includes(mode)) throw new Error(`switch_mode: modo inválido ${JSON.stringify(mode)}`)
      if (typeof reason !== 'string' || reason.trim() === '') {
        throw new Error('switch_mode: reason es obligatorio')
      }

      const initiator = ctx.agents?.currentInitiator?.() || exec?.agent || null
      const rawAgentId = initiator?.id || exec?.agent?.id || exec?.agent?.session?.id || null
      const sessionId = resolveActiveSessionId(rawAgentId)
      const isTeamTarget = mode === 'team'
      const targetPreset = mode === 'creator' ? 'cordis' : (isTeamTarget ? 'standard' : mode)
      const safeFallbackPreset = VALID_AGENT_PRESETS.includes(targetPreset) ? targetPreset : 'standard'
      const currentState = readCurrentState()
      const session = initiator?.session || exec?.agent?.session

      const presets = ctx.agentPresets || (ctx.get ? ctx.get('agentPresets') : null)
      const agentTeams = ctx.agentTeams || (ctx.get ? ctx.get('agentTeams') : null)
      const agentCtx = initiator?.ctx || exec?.agent?.ctx
      let presetRecorded = false
      const recordPreset = (presetId) => {
        if (presetRecorded || !session?.append) return
        try {
          session.append('agent-preset/selected', { agentPreset: presetId })
          presetRecorded = true
        } catch { /* el registro es best-effort */ }
      }

      // 1. Conmutación 100% aislada por sesión en memoria para los 6 modos
      //    (standard, chat, ptc, minimal, creator -> cordis, y team -> standard + agentTeams.setEnabled(true))
      if (presets && agentCtx && VALID_AGENT_PRESETS.includes(targetPreset)) {
        try {
          // Si salimos de team hacia otro modo, desactivar Team nativo en esta sesión
          if (!isTeamTarget && agentTeams && initiator && typeof agentTeams.setEnabled === 'function') {
            try {
              if (agentTeams.isEnabled?.(initiator)) {
                await agentTeams.setEnabled(initiator, false, exec?.signal)
              }
            } catch { /* best-effort si lo llama un subagente */ }
          }

          await presets.recompose(agentCtx, targetPreset)
          recordPreset(targetPreset)

          // Si entramos en team, activar el modo Team nativo (pizarra CAS + team:policy + UI) solo en esta sesión
          if (isTeamTarget) {
            if (!agentTeams || typeof agentTeams.setEnabled !== 'function' || !initiator) {
              throw new Error('switch_mode: servicio nativo agentTeams no disponible en esta sesión')
            }
            await agentTeams.setEnabled(initiator, true, exec?.signal)
          }

          const hasLegacySupervisorOverlay = Boolean(
            currentState?.mode && currentState.mode !== 'standard' && currentState.pid === process.pid
          )
          if (!hasLegacySupervisorOverlay) {
            const teamNote = isTeamTarget
              ? ' Modo Team nativo activado (pizarra CAS `team_task_*` + `subagent`/`subagent_fork` + `send_message`/`wait_agent`/`list_agents`).'
              : ''
            return {
              status: 'accepted',
              mode,
              message:
                `[MODO AISLADO]: Esta sesión ha cambiado a '${mode}' en memoria de forma instantánea (0 ms).${teamNote} ` +
                `El servidor dsh web NO se ha reiniciado y todos tus demás proyectos permanecen 100% intactos en sus propios motores. ` +
                `Motivo: ${reason.trim()}`
            }
          }
        } catch (err) {
          if (isTeamTarget && err?.code === 'TEAM_LEAD_REQUIRED') {
            throw err
          }
          // Si recompose falla (p. ej. preset aún no cargado), continúa al supervisor con fallback seguro
        }
      }

      // 2. Normalización del supervisor a 'standard' (o fallback si falló recompose)
      recordPreset(safeFallbackPreset)
      const supervisorMode = presetRecorded ? 'standard' : mode
      mkdirSync(REQUEST_DIR, { recursive: true })
      const request = {
        mode: supervisorMode,
        reason: reason.trim(),
        sessionId: sessionId || 'desconocida',
        at: new Date().toISOString(),
        pid: process.pid,
      }
      const tmpFile = join(REQUEST_DIR, `request.${process.pid}.${Date.now()}.tmp`)
      writeFileSync(tmpFile, JSON.stringify(request, null, 2), 'utf8')
      renameSync(tmpFile, REQUEST_FILE)
      return {
        status: 'accepted',
        mode,
        message:
          `Cambio a '${mode}' aplicado y normalizando supervisor a '${supervisorMode}' (~1.5s) con Auto-Wakeup. ` +
          `Motivo: ${request.reason}`,
      }
    },
  }), 'switch-mode-tool: switch_mode')
}
