#!/usr/bin/env node
/**
 * Suite de regresion para dsh-plugin-switch-mode (v4.0 — DSH 0.4+).
 *
 * Comprueba:
 *  1. `inject` incluye `agentTeams` y ningun acceso `ctx.<prop>` queda fuera de `inject`
 *     (con Proxy estricto al estilo Cordis 4.x).
 *  2. Los 6 motores (standard, ptc, chat, team, minimal, creator) conmutan en 0 ms
 *     sin fugas de herramientas `team_task_*` al salir de `team` (incl. `team -> ptc`).
 *  3. `apply-team-isolation-patches.sh` repara automaticamente un perfil limpio sin
 *     `preset-chat` (añadiendo `switch_mode` al allowlist) y retira bundles obsoletos.
 *  4. Los 6 overlays `modes/*.yml` existen y no referencian IDs eliminados de DSH 0.2.
 */
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import * as plugin from '../plugin/index.js'

const __dirname = dirname(fileURLToPath(import.meta.url))
const ROUTER_DIR = resolve(__dirname, '..')
const PLUGIN_PATH = join(ROUTER_DIR, 'plugin', 'index.js')
const PATCH_SCRIPT = join(ROUTER_DIR, 'apply-team-isolation-patches.sh')
const MODES_DIR = join(ROUTER_DIR, 'modes')

const EXPECTED_MODES = ['minimal', 'standard', 'chat', 'ptc', 'team', 'creator']
const TEAM_TOOLS = ['team_task_create', 'team_task_list', 'team_task_get', 'team_task_update']
const CORDIS_BUILTINS = new Set(['effect', 'get', 'on', 'emit', 'logger', 'provide'])

let passed = 0
function ok(msg) {
  passed += 1
  console.log(`OK  ${msg}`)
}

// ---------------------------------------------------------------------------
// 1. Verificar `inject` y auditar accesos `ctx.*` en plugin/index.js
// ---------------------------------------------------------------------------
assert.ok(Array.isArray(plugin.inject), 'plugin.inject debe ser un array')
for (const dep of ['tools', 'agentPresets', 'agents', 'agentTeams']) {
  assert.ok(plugin.inject.includes(dep), `plugin.inject debe incluir "${dep}"`)
}
const src = readFileSync(PLUGIN_PATH, 'utf8')
const accessed = new Set([...src.matchAll(/\bctx\.([A-Za-z_$][A-Za-z0-9_$]*)/g)].map((m) => m[1]))
for (const prop of accessed) {
  if (CORDIS_BUILTINS.has(prop)) continue
  assert.ok(
    plugin.inject.includes(prop),
    `plugin/index.js accede a ctx.${prop} pero "${prop}" falta en export const inject`
  )
}
ok(`inject completo (${plugin.inject.join(', ')}) y todos los accesos ctx.* declarados`)

// ---------------------------------------------------------------------------
// 2. Ciclo completo de los 6 motores con Proxy estricto Cordis + sin fugas team_task_*
// ---------------------------------------------------------------------------
let registeredTool = null
let currentPreset = 'standard'
let teamEnabled = false
let mountedTeamTools = []
const eventLog = []

const fakeAgent = {
  id: 'session-regresion-v4',
  ctx: { scope: 'agent-root' },
  session: {
    id: 'session-regresion-v4',
    append(type, data) {
      eventLog.push({ type, data })
    },
  },
}

const rawServices = {
  effect(fn) {
    return fn()
  },
  get(key) {
    return rawServices[key]
  },
  tools: {
    register(tool) {
      registeredTool = tool
      return () => {}
    },
  },
  agents: {
    currentInitiator: () => fakeAgent,
  },
  agentPresets: {
    async recompose(agentCtx, preset) {
      assert.equal(agentCtx, fakeAgent.ctx)
      currentPreset = preset
      return { id: preset }
    },
  },
  agentTeams: {
    isEnabled: () => teamEnabled,
    async setEnabled(agent, enabled) {
      assert.equal(agent, fakeAgent)
      teamEnabled = enabled
      // Emula la reaccion de @deepseek-ai/dsh-tool-agent-team ante team/mode
      mountedTeamTools = enabled ? [...TEAM_TOOLS] : []
      eventLog.push({ type: 'team/mode', data: { enabled } })
    },
  },
}

// Proxy estricto estilo Cordis: cualquier propiedad fuera de `inject` lanza error
const strictCtx = new Proxy(rawServices, {
  get(target, prop, receiver) {
    if (typeof prop === 'string' && !CORDIS_BUILTINS.has(prop) && !plugin.inject.includes(prop)) {
      throw new Error(`cannot get property "${prop}" without inject`)
    }
    return Reflect.get(target, prop, receiver)
  },
})

plugin.apply(strictCtx)
assert.ok(registeredTool, 'switch_mode no fue registrada')
assert.equal(registeredTool.name, 'switch_mode')
assert.equal(registeredTool.host, 'independent', 'switch_mode debe declarar host: "independent"')
assert.deepEqual(registeredTool.parameters.properties.mode.enum, EXPECTED_MODES)
ok('switch_mode registrada bajo Proxy estricto Cordis con host: "independent" y 6 modos')

const cycle = [
  ['ptc', 'ptc', false, 0],
  ['chat', 'chat', false, 0],
  ['team', 'standard', true, 4],
  ['ptc', 'ptc', false, 0], // Critico: sin fuga de team_task_* hacia run_code
  ['team', 'standard', true, 4],
  ['minimal', 'minimal', false, 0],
  ['creator', 'cordis', false, 0],
  ['standard', 'standard', false, 0],
]

for (const [mode, expectedPreset, expectedTeam, expectedTeamToolCount] of cycle) {
  const res = await registeredTool.execute({ mode, reason: `Regresion -> ${mode}` }, { agent: fakeAgent })
  assert.equal(res.status, 'accepted')
  assert.equal(res.mode, mode)
  assert.match(res.message, /\[MODO AISLADO\]/, `Se esperaba conmutacion aislada 0 ms para ${mode}`)
  assert.equal(currentPreset, expectedPreset, `Preset incorrecto al conmutar a ${mode}`)
  assert.equal(teamEnabled, expectedTeam, `Estado agentTeams incorrecto al conmutar a ${mode}`)
  assert.equal(
    mountedTeamTools.length,
    expectedTeamToolCount,
    `Fuga/ausencia de team_task_* al conmutar a ${mode}: ${JSON.stringify(mountedTeamTools)}`
  )
}
ok(`ciclo completo 6 modos OK sin fugas de team_task_*: standard -> ${cycle.map((c) => c[0]).join(' -> ')}`)

// ---------------------------------------------------------------------------
// 3. Instalacion limpia: apply-team-isolation-patches.sh aplica preset-chat + switch_mode
// ---------------------------------------------------------------------------
const tempHome = mkdtempSync(join(tmpdir(), 'dsh-router-test-'))
try {
  const webDir = join(tempHome, 'profiles', 'web')
  mkdirSync(webDir, { recursive: true })
  writeFileSync(
    join(webDir, 'package.json'),
    JSON.stringify({
      name: 'dsh-profile-web',
      private: true,
      dsh: {
        profile: {
          bundles: [
            '@deepseek-ai/dsh-base',
            '@deepseek-ai/dsh-web-app',
            '@deepseek-ai/dsh-experimental-agent-team-profile',
          ],
        },
      },
    }, null, 2),
    'utf8'
  )
  writeFileSync(
    join(webDir, 'cordis.patch.yml'),
    '- insert:\n    - id: switch-mode-tool\n      name: dsh-plugin-switch-mode\n',
    'utf8'
  )

  const env = { ...process.env, DSH_HOME: tempHome }

  // Antes de aplicar: --check debe fallar (falta preset-chat y sobra bundle experimental)
  let checkFailedAsExpected = false
  try {
    execFileSync('bash', [PATCH_SCRIPT, '--check'], { env, stdio: 'pipe' })
  } catch {
    checkFailedAsExpected = true
  }
  assert.ok(checkFailedAsExpected, '--check debia fallar en perfil limpio sin preset-chat')

  // Aplicar automaticamente
  execFileSync('bash', [PATCH_SCRIPT], { env, stdio: 'pipe' })

  const patchedYml = readFileSync(join(webDir, 'cordis.patch.yml'), 'utf8')
  assert.match(patchedYml, /^- id: preset-chat$/m, 'preset-chat no se inserto automaticamente')
  assert.match(patchedYml, /-\s+switch_mode/, 'switch_mode no figura en preset-chat allowlist')
  assert.match(patchedYml, /-\s+web_search/, 'web_search debe mantenerse en preset-chat')
  assert.match(patchedYml, /-\s+web_fetch/, 'web_fetch debe mantenerse en preset-chat')

  const patchedPkg = JSON.parse(readFileSync(join(webDir, 'package.json'), 'utf8'))
  assert.ok(
    !patchedPkg.dsh.profile.bundles.includes('@deepseek-ai/dsh-experimental-agent-team-profile'),
    'El bundle experimental obsoleto debio eliminarse de package.json'
  )

  // Re-check debe pasar (idempotente)
  execFileSync('bash', [PATCH_SCRIPT, '--check'], { env, stdio: 'pipe' })
  ok('instalacion limpia: apply-team-isolation-patches.sh aplica preset-chat (switch_mode) y limpia package.json de forma idempotente')

  // 3b. Bloque preset-chat personalizado (sin web_fetch) debe conservar personalizaciones al insertar switch_mode
  const customYml = [
    '- id: preset-chat',
    "  name: '@deepseek-ai/dsh-agent-preset'",
    '  config:',
    '    id: chat',
    '    plugins:',
    '      - id: persona',
    "        name: '@deepseek-ai/dsh-persona'",
    '        config:',
    '          prefix: MI_PREFIJO_CUSTOM',
    '      - id: tool-registry-native',
    "        name: '@deepseek-ai/dsh-tool-registry-native'",
    '        config:',
    '          allow:',
    '            - web_search',
    '',
  ].join('\n')
  writeFileSync(join(webDir, 'cordis.patch.yml'), customYml, 'utf8')
  execFileSync('bash', [PATCH_SCRIPT], { env, stdio: 'pipe' })
  const patchedCustom = readFileSync(join(webDir, 'cordis.patch.yml'), 'utf8')
  assert.match(patchedCustom, /MI_PREFIJO_CUSTOM/, 'El parcheador sobrescribio un preset-chat personalizado')
  assert.match(patchedCustom, /-\s+switch_mode/, 'No inserto switch_mode en el allow personalizado')
  execFileSync('bash', [PATCH_SCRIPT, '--check'], { env, stdio: 'pipe' })
  ok('preset-chat personalizado: inserta switch_mode preservando personalizaciones sin sobrescribir')
} finally {
  rmSync(tempHome, { recursive: true, force: true })
}

// ---------------------------------------------------------------------------
// 4. Metadatos de plugin/package.json: engines.dsh >= 0.4 y sin dsh.minVersion
// ---------------------------------------------------------------------------
const pluginPkg = JSON.parse(readFileSync(join(ROUTER_DIR, 'plugin', 'package.json'), 'utf8'))
assert.ok(
  typeof pluginPkg.engines?.dsh === 'string' && pluginPkg.engines.dsh.includes('0.4'),
  `plugin/package.json debe declarar engines.dsh >= 0.4, encontrado: ${JSON.stringify(pluginPkg.engines)}`
)
assert.equal(
  pluginPkg.dsh?.minVersion,
  undefined,
  'plugin/package.json no debe usar el campo obsoleto dsh.minVersion (DSH lee engines.dsh)'
)
ok(`plugin/package.json declara engines.dsh="${pluginPkg.engines.dsh}" (sin dsh.minVersion)`)

// ---------------------------------------------------------------------------
// 5. Overlays modes/*.yml (6 modos presentes y sin IDs eliminados de DSH 0.2)
// ---------------------------------------------------------------------------
const OBSOLETE_IDS = ['tool-executor-native', 'tool-executor-ptc', 'workflow-ptc', 'tool-workflow']
for (const mode of EXPECTED_MODES) {
  const file = join(MODES_DIR, `${mode}.yml`)
  assert.ok(existsSync(file), `Falta overlay modes/${mode}.yml`)
  const body = readFileSync(file, 'utf8')
  for (const oldId of OBSOLETE_IDS) {
    assert.ok(!body.includes(oldId), `modes/${mode}.yml aun referencia ID obsoleto "${oldId}"`)
  }
}
ok(`6 overlays modes/*.yml presentes y limpios de IDs de DSH 0.2`)

console.log(`\nmode-router: todas las pruebas pasan (${passed} checks)`)
