#!/usr/bin/env bash
# Aplica y verifica los parches post-update y de perfil limpio para DSH 0.4+ (Mode Router v4.0).
#
# En DSH 0.4.x+:
#   1. Agent Teams (@deepseek-ai/dsh-agent-team, dsh-tool-agent-team, dsh-client-ui-agent-team)
#      es nativo y aislado por sesion (ctx.agentTeams.setEnabled + evento team/mode):
#      NO requiere parches en node_modules.
#   2. @deepseek-ai/dsh-llm-deepseek sigue necesitando la guarda allDeferred para evitar
#      el rechazo HTTP 400 ("at least one tool must have defer_loading=false") al conmutar presets.
#   3. ~/.dsh/profiles/web/cordis.patch.yml necesita el override de `preset-chat` incluyendo
#      `switch_mode` en `tool-registry-native.allow` (si falta, entrar en `chat` atrapa la sesion).
#      Este script lo inserta/actualiza automaticamente de forma idempotente.
#   4. Limpia symlinks rotos en ~/.dsh/profiles/node_modules/@deepseek-ai y retira el bundle
#      experimental eliminado de ~/.dsh/profiles/web/package.json si aun existiera.
#
# Uso:
#   bash apply-team-isolation-patches.sh          # verifica y aplica todo lo que falte
#   bash apply-team-isolation-patches.sh --check  # solo comprueba estado (exit 0 = OK)

set -euo pipefail

CHECK_ONLY=0
if [ "${1:-}" = "--check" ]; then
  CHECK_ONLY=1
fi

DSH_HOME="${DSH_HOME:-$HOME/.dsh}"

DSH_BIN="${DSH_BIN:-$(command -v dsh || true)}"
if [ -n "$DSH_BIN" ] && [ -e "$DSH_BIN" ]; then
  DSH_REAL="$(readlink -f "$DSH_BIN")"
  DSH_PKG_ROOT="$(dirname "$(dirname "$DSH_REAL")")"
else
  DSH_PKG_ROOT="$HOME/.local/share/pi-node/node-v24.22.2-linux-x64/lib/node_modules/@deepseek-ai/dsh"
fi

DSH_NM="$DSH_PKG_ROOT/node_modules/@deepseek-ai"
if [ ! -d "$DSH_NM" ]; then
  echo "ERROR: no encuentro @deepseek-ai en $DSH_NM" >&2
  exit 1
fi

LLM_DEEPSEEK_JS="$DSH_NM/dsh-llm-deepseek/lib/index.js"
PROFILE_DIR="$DSH_HOME/profiles/web"
PROFILE_PKG_JSON="$PROFILE_DIR/package.json"
CORDIS_PATCH_YML="$PROFILE_DIR/cordis.patch.yml"
PROFILE_NM_DS="$DSH_HOME/profiles/node_modules/@deepseek-ai"

if [ ! -f "$LLM_DEEPSEEK_JS" ]; then
  echo "ERROR: archivo esperado no encontrado: $LLM_DEEPSEEK_JS" >&2
  exit 1
fi

echo "DSH_ROOT: $DSH_PKG_ROOT"

if [ "$CHECK_ONLY" = "0" ] && [ -d "$PROFILE_NM_DS" ]; then
  BROKEN_COUNT=0
  for link in "$PROFILE_NM_DS"/*; do
    if [ -L "$link" ] && [ ! -e "$link" ]; then
      rm -f "$link"
      BROKEN_COUNT=$((BROKEN_COUNT + 1))
    fi
  done
  if [ "$BROKEN_COUNT" -gt 0 ]; then
    echo "[CLEANED] Eliminados $BROKEN_COUNT symlinks rotos en $PROFILE_NM_DS"
  fi
fi

python3 - "$CHECK_ONLY" "$DSH_NM" "$LLM_DEEPSEEK_JS" "$PROFILE_PKG_JSON" "$CORDIS_PATCH_YML" <<'PY'
import json
import re
import shutil
import sys
import time
from pathlib import Path

check_only = sys.argv[1] == "1"
dsh_nm = Path(sys.argv[2])
llm_ds_path = Path(sys.argv[3])
profile_pkg_path = Path(sys.argv[4])
cordis_patch_path = Path(sys.argv[5])

errors = []
changed = []

PRESET_CHAT_BLOCK = """- id: preset-chat
  name: '@deepseek-ai/dsh-agent-preset'
  config:
    id: chat
    order: 2
    plugins:
      - id: persona
        name: '@deepseek-ai/dsh-persona'
        config:
          prefix: 该助手为DeepSeek，由深度求索公司创造。
          complete: true
          includeRuntimeContext: false
      - id: optional-working-directory-context
        name: '@deepseek-ai/dsh-working-directory-context'
        config:
          required: false
      - id: latest-reminder
        name: '@deepseek-ai/dsh-latest-reminder'
      - id: tool-registry-native
        name: '@deepseek-ai/dsh-tool-registry-native'
        config:
          allow:
            - web_search
            - web_fetch
            - switch_mode
      - id: tool-web
        name: '@deepseek-ai/dsh-tool-web'
        config:
          fetch: true
          searchTimeoutMs: 60000
      - id: compaction
        name: cordis:group
        group: true
        isolate:
          compaction: true
        config:
          - id: compaction-basic
            name: '@deepseek-ai/dsh-compaction-basic'
          - id: command-compact
            name: '@deepseek-ai/dsh-command-compact'
"""

def backup(path: Path):
    if path.exists():
        bak = Path(f"{path}.bak.{int(time.time())}")
        shutil.copy2(path, bak)

# ---------------------------------------------------------------------------
# 1. Verificar Agent Teams nativo (DSH 0.4+)
# ---------------------------------------------------------------------------
native_team_pkgs = [
    "dsh-agent-team/lib/index.js",
    "dsh-tool-agent-team/lib/index.js",
    "dsh-client-ui-agent-team/lib/client.js",
]
missing_team = [p for p in native_team_pkgs if not (dsh_nm / p).is_file()]
if missing_team:
    errors.append("Faltan paquetes nativos de Agent Teams (esperado DSH 0.4+): " + ", ".join(missing_team))
else:
    print("[OK] Agent Teams nativo presente (aislamiento por sesion via team/mode, sin parches necesarios).")

# ---------------------------------------------------------------------------
# 2. @deepseek-ai/dsh-llm-deepseek/lib/index.js
#    Evita error de API DeepSeek ("at least one tool must have defer_loading=false").
# ---------------------------------------------------------------------------
s3 = llm_ds_path.read_text(encoding="utf-8")
marker3 = "const allDeferred = options.tools.length > 0 && options.tools.every((t) => t.deferLoading === true);"
if marker3 in s3:
    print("[OK] dsh-llm-deepseek: guarda allDeferred (defer_loading) activa.")
elif check_only:
    errors.append("dsh-llm-deepseek sin guarda allDeferred")
else:
    old_tools = '''\t\t...options.tools === void 0 ? {} : { tools: options.tools.map((tool) => ({
\t\t\tname: tool.name,
\t\t\tdescription: tool.description,
\t\t\tinput_schema: tool.parameters,
\t\t\t...tool.deferLoading === true ? { defer_loading: true } : {}
\t\t})) }'''
    new_tools = '''\t\t...options.tools === void 0 ? {} : { tools: (() => {
\t\t\tconst allDeferred = options.tools.length > 0 && options.tools.every((t) => t.deferLoading === true);
\t\t\treturn options.tools.map((tool) => ({
\t\t\t\tname: tool.name,
\t\t\t\tdescription: tool.description,
\t\t\t\tinput_schema: tool.parameters,
\t\t\t\t...(tool.deferLoading === true && !allDeferred ? { defer_loading: true } : {})
\t\t\t}));
\t\t})() }'''
    if s3.count(old_tools) != 1:
        errors.append("dsh-llm-deepseek: bloque deferLoading inesperado; revisar manualmente")
    else:
        backup(llm_ds_path)
        llm_ds_path.write_text(s3.replace(old_tools, new_tools, 1), encoding="utf-8")
        changed.append("dsh-llm-deepseek")
        print("[PATCHED] dsh-llm-deepseek: guarda allDeferred aplicada.")

# ---------------------------------------------------------------------------
# 3. Verificar / limpiar ~/.dsh/profiles/web/package.json (sin bundle experimental obsoleto)
# ---------------------------------------------------------------------------
if profile_pkg_path.exists():
    pkg = json.loads(profile_pkg_path.read_text(encoding="utf-8"))
    bundles = pkg.get("dsh", {}).get("profile", {}).get("bundles", [])
    obsolete = "@deepseek-ai/dsh-experimental-agent-team-profile"
    if obsolete in bundles:
        if check_only:
            errors.append(f"profile web/package.json aun referencia el bundle eliminado {obsolete}")
        else:
            backup(profile_pkg_path)
            pkg["dsh"]["profile"]["bundles"] = [b for b in bundles if b != obsolete]
            profile_pkg_path.write_text(json.dumps(pkg, indent=2) + "\n", encoding="utf-8")
            changed.append("profile-package.json")
            print(f"[PATCHED] profile web/package.json: eliminado bundle obsoleto {obsolete}.")
    else:
        print("[OK] profile web/package.json limpio para DSH 0.4+.")
else:
    errors.append(f"package.json no encontrado en {profile_pkg_path}")

# ---------------------------------------------------------------------------
# 4. Verificar / aplicar preset-chat con allow: [web_search, web_fetch, switch_mode]
#    en ~/.dsh/profiles/web/cordis.patch.yml (evita quedar atrapado en chat)
# ---------------------------------------------------------------------------
def has_chat_switch_mode(text: str) -> bool:
    m = re.search(r'(?m)^- id: preset-chat\b.*?(?=^\- |\Z)', text, re.DOTALL)
    if not m:
        return False
    block = m.group(0)
    # Si un preset-chat personalizado no define allow:, no filtra herramientas (switch_mode permitido)
    if not re.search(r'(?m)^\s*allow:', block):
        return True
    return bool(re.search(r'(?m)^\s*-\s*switch_mode\s*$|allow:\s*\[[^\]]*\bswitch_mode\b', block))

if cordis_patch_path.exists():
    cp_text = cordis_patch_path.read_text(encoding="utf-8")
    if has_chat_switch_mode(cp_text):
        print("[OK] cordis.patch.yml: preset-chat permite switch_mode (sin trampa en chat).")
    elif check_only:
        errors.append("cordis.patch.yml: preset-chat no incluye switch_mode en tool-registry-native.allow")
    else:
        m = re.search(r'(?m)^- id: preset-chat\b.*?(?=^\- |\Z)', cp_text, re.DOTALL)
        if m:
            block = m.group(0)
            # 1) allow en formato array inline: allow: [a, b] o allow: []
            inline_re = re.compile(r'(?m)^(\s*allow:\s*)\[([^\]]*)\]')
            # 2) allow en formato lista YAML multilinea: allow:\n  - item
            block_list_re = re.compile(r'(?m)^(\s*allow:\s*\n)(\s*)-\s+([^\n]+)')
            if inline_re.search(block):
                def _add_inline(match):
                    items = match.group(2).strip()
                    return f"{match.group(1)}[{items}, switch_mode]" if items else f"{match.group(1)}[switch_mode]"
                new_block = inline_re.sub(_add_inline, block, count=1)
                backup(cordis_patch_path)
                updated_cp = cp_text[:m.start()] + new_block + cp_text[m.end():]
                cordis_patch_path.write_text(updated_cp, encoding="utf-8")
                changed.append("cordis.patch.yml (preset-chat)")
                print("[PATCHED] cordis.patch.yml: añadido switch_mode al allow inline de preset-chat (personalizaciones intactas).")
            elif block_list_re.search(block):
                new_block = block_list_re.sub(r'\1\2- \3\n\2- switch_mode', block, count=1)
                backup(cordis_patch_path)
                updated_cp = cp_text[:m.start()] + new_block + cp_text[m.end():]
                cordis_patch_path.write_text(updated_cp, encoding="utf-8")
                changed.append("cordis.patch.yml (preset-chat)")
                print("[PATCHED] cordis.patch.yml: añadido switch_mode a la lista allow de preset-chat (personalizaciones intactas).")
            else:
                errors.append(
                    "cordis.patch.yml: bloque preset-chat personalizado con formato allow inesperado; "
                    "no se sobrescribe para no perder cambios. Añade 'switch_mode' manualmente a su allow."
                )
        else:
            backup(cordis_patch_path)
            sep = "" if (not cp_text or cp_text.endswith("\n")) else "\n"
            updated_cp = cp_text + sep + PRESET_CHAT_BLOCK
            cordis_patch_path.write_text(updated_cp, encoding="utf-8")
            changed.append("cordis.patch.yml (preset-chat)")
            print("[PATCHED] cordis.patch.yml: bloque preset-chat con switch_mode aplicado.")
else:
    if check_only:
        errors.append(f"cordis.patch.yml no encontrado en {cordis_patch_path}")
    else:
        cordis_patch_path.parent.mkdir(parents=True, exist_ok=True)
        cordis_patch_path.write_text(PRESET_CHAT_BLOCK, encoding="utf-8")
        changed.append("cordis.patch.yml (preset-chat)")
        print(f"[PATCHED] Creado {cordis_patch_path} con preset-chat (switch_mode permitido).")

if errors:
    for e in errors:
        print(f"ERROR: {e}", file=sys.stderr)
    sys.exit(2)

if changed:
    print("\nParches aplicados: " + ", ".join(changed))
    print("Reinicia el servicio para cargar cambios de host: systemctl --user restart dsh-supervisor.service")
PY
