#!/usr/bin/env bash
# Prueba los scripts del paquete contra un remoto falso y un gh falso.
# Uso: bash tests/scripts.test.sh

set -uo pipefail

package=$(cd "$(dirname "$0")/.." && pwd)
agent_count=$(ls "${package}"/.apm/agents/*.agent.md | wc -l | tr -d ' ')
skills="${package}/.apm/skills"
work=$(mktemp -d "${TMPDIR:-/tmp}/scripts-test.XXXXXX") || exit 1
# TMPDIR puede terminar en '/': mktemp deja la barra duplicada en la ruta y el
# guardia de abajo no reconocería el directorio. Normaliza sin resolver symlinks.
work=$(cd "${work:?}" && pwd) || exit 1
trap 'rm -rf "${work:?}"' EXIT
failures=0

# Un fallo de preparación no puede tocar el repositorio desde el que se lanza el test:
# antes de borrar o de escribir un .env, el directorio actual tiene que estar bajo $work.
guard() {
  case "${PWD}/" in
    "${work:?}/"*) ;;
    *)
      echo "ERROR: ${PWD} no está bajo ${work}: no se borra ni se escribe nada." >&2
      exit 1
      ;;
  esac
}

check() {
  local name=$1
  shift
  if "$@" >/dev/null 2>&1; then
    echo "ok    ${name}"
  else
    echo "FALLA ${name}"
    failures=$((failures + 1))
  fi
}

# gh falso: anota cada llamada y responde lo justo.
mkdir -p "${work}/bin"
cat >"${work}/bin/gh" <<'GH'
#!/usr/bin/env bash
echo "$*" >>"$FAKE_GH_LOG"
echo "${GH_TOKEN:-}" >"$FAKE_GH_TOKEN"
case "$1 $2" in
  "label list") [[ -n "${FAKE_GH_LABELS:-}" ]] && echo "$FAKE_GH_LABELS"; exit 0 ;;
  "label create") [[ "${FAKE_GH_LABEL_DENIED:-}" == 1 ]] && exit 1; exit 0 ;;
  "pr list") [[ "${FAKE_GH_PR_FAIL:-}" == 1 ]] && exit 1; [[ -n "${FAKE_GH_PR_URL:-}" ]] && echo "$FAKE_GH_PR_URL"; exit 0 ;;
  "pr view") echo '{"number":9,"reviewDecision":"CHANGES_REQUESTED","body":"Closes #1"}'; exit 0 ;;
  "issue create") echo "https://github.com/owner/repo/issues/7"; exit 0 ;;
  "issue view") echo '{"body":"hola"}'; exit 0 ;;
  "pr create") echo "https://github.com/owner/repo/pull/9"; exit 0 ;;
  "api user") [[ -n "${FAKE_GH_USER_ERROR:-}" ]] && { echo "$FAKE_GH_USER_ERROR" >&2; exit 1; }; [[ "$*" == *--include* ]] && printf 'HTTP/2.0 200 OK\netag: "u"\n\n{"login":"ada"}\n' || echo ada; exit 0 ;;
  "api repos/owner/repo/collaborators?per_page=100&page=1") printf 'HTTP/2.0 200 OK\netag: "c"\n\n[{"login":"ada"}]\n'; exit 0 ;;
esac
exit 0
GH
chmod +x "${work}/bin/gh"
export PATH="${work}/bin:${PATH}"
export FAKE_GH_LOG="${work}/gh.log"
export FAKE_GH_TOKEN="${work}/gh.token"
unset GIT_WORKFLOW_BASE

git init -q --bare -b main "${work}/origin.git"
git clone -q "${work}/origin.git" "${work}/repo" 2>/dev/null
cd "${work}/repo" || exit 1
git config user.email test@example.com
git config user.name Test
echo .env >.gitignore
git add .gitignore
git commit -q -m init
guard
echo "FORGE_TOKEN=token-del-env" >.env
git push -q origin HEAD:main HEAD:staging
git fetch -q origin

# gh.sh: gh con el token del .env, no con el del entorno ni con la sesión de gh.
ghsh="${skills}/manage-issue/scripts/gh.sh"
check "gh.sh lanza gh" env GH_TOKEN=token-de-la-sesion GITHUB_TOKEN=token-de-la-sesion bash "$ghsh" repo view
check "gh.sh pasa el token del .env" test "$(cat "$FAKE_GH_TOKEN")" = token-del-env
guard
printf '# comentario\nexport FORGE_TOKEN = "token con comillas"\r\n' >.env
check "gh.sh rechaza un token con espacios" bash -c "! bash '$ghsh' repo view 2>/dev/null"
guard
printf '# comentario\nexport FORGE_TOKEN="token-entre-comillas"\r\n' >.env
bash "$ghsh" repo view >/dev/null 2>&1
check "gh.sh quita export, comillas y retorno de carro" test "$(cat "$FAKE_GH_TOKEN")" = token-entre-comillas
guard
mv .env env.bak
: >"$FAKE_GH_LOG"
check "sin .env, gh.sh falla" bash -c "! bash '$ghsh' repo view 2>/dev/null"
check "sin .env, no se llama a gh" test ! -s "$FAKE_GH_LOG"
check "sin .env, ensure-label sale con 3" bash -c "bash '${skills}/manage-issue/scripts/ensure-label.sh' feat 2>/dev/null; test \$? -eq 3"
guard
mv env.bak .env
git rm -q --cached .gitignore && mv .gitignore gitignore.bak
check "con el .env fuera de .gitignore, gh.sh falla" bash -c "! bash '$ghsh' repo view 2>/dev/null"
mv gitignore.bak .gitignore && git add .gitignore
guard
printf 'FORGE_TOKEN=token-con-comentario  # mi token\n' >.env
bash "$ghsh" repo view >/dev/null 2>&1
check "gh.sh quita un comentario detrás del token" test "$(cat "$FAKE_GH_TOKEN")" = token-con-comentario
guard
printf 'FORGE_TOKEN="token-entre-comillas" # mi token\n' >.env
bash "$ghsh" repo view >/dev/null 2>&1
check "gh.sh quita un comentario detrás de las comillas" test "$(cat "$FAKE_GH_TOKEN")" = token-entre-comillas
guard
echo "FORGE_TOKEN=token-del-env" >.env
guard
printf 'GITHUB_TOKEN=token-antiguo\n' >.env
bash "$ghsh" repo view >/dev/null 2>&1
check "gh.sh sigue leyendo GITHUB_TOKEN si no hay FORGE_TOKEN" test "$(cat "$FAKE_GH_TOKEN")" = token-antiguo
check "check-status dice qué variable dio el token" bash -c "\"${skills}/check-status/scripts/check-status.sh\" | grep -q '^Token de GitHub: GITHUB_TOKEN en .env'"
guard
printf 'GITHUB_TOKEN=token-antiguo\nFORGE_TOKEN=token-nuevo\n' >.env
bash "$ghsh" repo view >/dev/null 2>&1
check "con las dos, gh.sh usa FORGE_TOKEN" test "$(cat "$FAKE_GH_TOKEN")" = token-nuevo
guard
printf 'FORGE_TOKEN=\nGITHUB_TOKEN=token-antiguo\n' >.env
bash "$ghsh" repo view >/dev/null 2>&1
check "un FORGE_TOKEN vacío cae en GITHUB_TOKEN" test "$(cat "$FAKE_GH_TOKEN")" = token-antiguo
guard
echo "FORGE_TOKEN=token-del-env" >.env
check "gh.sh deja el token para GitHub Enterprise" test "$(bash -c "source '$ghsh'; load_github_token; echo \$GH_ENTERPRISE_TOKEN")" = token-del-env
git worktree add -q "${work}/worktree" -b worktree-test 2>/dev/null
check "en un worktree, gh.sh usa el .env de la copia principal" bash -c "cd '${work}/worktree' && bash '$ghsh' repo view"
check "en un worktree, el token es el del .env" test "$(cat "$FAKE_GH_TOKEN")" = token-del-env
git worktree remove --force "${work}/worktree"
git branch -q -D worktree-test
for copy in "${skills}"/*/scripts/gh.sh; do
  check "gh.sh es igual en $(basename "$(dirname "$(dirname "$copy")")")" cmp -s "$ghsh" "$copy"
done

# manage-branch: siete tipos, knowledge incluido; los demás se rechazan.
check "manage-branch acepta knowledge" "${skills}/manage-branch/scripts/manage-branch.sh" 5 knowledge add-notes
check "la rama sale de staging sin seguirla" test -z "$(git config branch.5-knowledge-add-notes.merge)"
check "manage-branch rechaza un tipo mal escrito" bash -c "! '${skills}/manage-branch/scripts/manage-branch.sh' 6 feta x 2>/dev/null"

# manage-empty-commit: abre la rama y se niega en la rama base.
check "manage-empty-commit en la rama de trabajo" "${skills}/manage-empty-commit/scripts/manage-empty-commit.sh" 5
check "el commit vacío es chore: open #5" test "$(git log -1 --format=%s)" = "chore: open #5"
git switch -q -c staging origin/staging 2>/dev/null
check "manage-empty-commit se niega en staging" bash -c "! '${skills}/manage-empty-commit/scripts/manage-empty-commit.sh' 5 2>/dev/null"
git switch -q 5-knowledge-add-notes

# ensure-label: existe, se crea, o no hay permiso (2), o el tipo no vale (1).
label="${skills}/manage-issue/scripts/ensure-label.sh"
FAKE_GH_LABELS=feat check "ensure-label con la etiqueta ya creada" "$label" feat
check "ensure-label crea la que falta" "$label" knowledge
check "ensure-label creó knowledge" grep -q "label create knowledge" "$FAKE_GH_LOG"
FAKE_GH_LABELS=Knowledge FAKE_GH_LABEL_DENIED=1 check "ensure-label acepta la etiqueta con otras mayúsculas" "$label" knowledge
FAKE_GH_LABEL_DENIED=1 "$label" fix >/dev/null 2>&1
check "ensure-label sin permiso sale con 2" test $? -eq 2
"$label" feta >/dev/null 2>&1
check "ensure-label rechaza un tipo mal escrito" test $? -eq 1
check "ensure-label es igual en manage-issue y manage-pr" cmp -s "$label" "${skills}/manage-pr/scripts/ensure-label.sh"

# check-commit: el mensaje se comprueba antes de crear el commit.
commit_check="${skills}/commit-changes/scripts/check-commit.sh"
check "check-commit acepta un commit con desglose" bash "$commit_check" $'perf(web): memoize the formatters\n\nRefs #50'
check "check-commit rechaza un mensaje sin tipo" bash -c "! bash '$commit_check' 'Update files.' 2>/dev/null"
check "check-commit exige BREAKING CHANGE con !" bash -c "! bash '$commit_check' 'feat!: drop the flag' 2>/dev/null"
check "check-commit acepta ! con su pie" bash "$commit_check" $'feat!: drop the flag\n\nBREAKING CHANGE: the flag is gone'
check "check-commit une las líneas del asunto como git" bash -c "! bash '$commit_check' \$'fix: keep the total\\nand more.' 2>/dev/null"
commit_repo=$(mktemp -d)
git -C "$commit_repo" init -q
git -C "$commit_repo" config user.name Test
git -C "$commit_repo" config user.email test@example.com
git -C "$commit_repo" config commit.gpgsign false
git -C "$commit_repo" config core.hooksPath /dev/null
git -C "$commit_repo" commit -q --allow-empty -m "chore: start"
echo uno >"$commit_repo/uno.txt"
check "commit-changes no crea un commit con un mensaje mal formado" bash -c "cd '$commit_repo' && ! bash '${skills}/commit-changes/scripts/commit-changes.sh' 'Update files.' uno.txt >/dev/null 2>&1 && [[ \$(git rev-list --count HEAD) == 1 ]] && git diff --cached --quiet"
check "commit-changes crea el commit con un mensaje válido" bash -c "cd '$commit_repo' && bash '${skills}/commit-changes/scripts/commit-changes.sh' 'ci: add the file' uno.txt >/dev/null && [[ \$(git log -1 --format=%s) == 'ci: add the file' ]]"
guard
rm -rf "$commit_repo"

# commit-changes: un fichero renombrado con git mv se commitea con sus dos paths.
rename_repo=$(mktemp -d)
setup_rename_repo() {
  rm -rf "$rename_repo"
  git init -q "$rename_repo"
  git -C "$rename_repo" config user.name Test
  git -C "$rename_repo" config user.email test@example.com
  git -C "$rename_repo" config commit.gpgsign false
  git -C "$rename_repo" config core.hooksPath /dev/null
  echo uno >"$rename_repo/a.txt"
  git -C "$rename_repo" add a.txt
  git -C "$rename_repo" commit -q --allow-empty -m "chore: start"
  git -C "$rename_repo" mv a.txt b.txt
  echo dos >"$rename_repo/b.txt"
}
setup_rename_repo
check "commit-changes commitea el rename nombrando solo el path nuevo" bash -c "cd '$rename_repo' && bash '${skills}/commit-changes/scripts/commit-changes.sh' 'feat: rename the file' b.txt >/dev/null && ! git ls-tree --name-only HEAD | grep -qx a.txt && test \"\$(git show HEAD:b.txt)\" = dos && test -z \"\$(git status --porcelain)\""
setup_rename_repo
check "commit-changes termina en 0 nombrando los dos paths del rename" bash -c "cd '$rename_repo' && bash '${skills}/commit-changes/scripts/commit-changes.sh' 'feat: rename the file' b.txt a.txt >/dev/null && ! git ls-tree --name-only HEAD | grep -qx a.txt && test \"\$(git show HEAD:b.txt)\" = dos && test -z \"\$(git status --porcelain)\""
setup_rename_repo
echo ajeno >"$rename_repo/otro.txt"
git -C "$rename_repo" add otro.txt
check "commit-changes no arrastra lo ya preparado en un rename" bash -c "cd '$rename_repo' && bash '${skills}/commit-changes/scripts/commit-changes.sh' 'feat: rename the file' b.txt >/dev/null && ! git show --name-only --format= HEAD | grep -qx otro.txt && test \"\$(git status --porcelain | grep -c '^A  otro.txt')\" -eq 1"
rm -rf "$rename_repo"

# check-title: inglés con verbo delante, sin tipo, sin número y con menos de 72 caracteres.
title="${skills}/manage-issue/scripts/check-title.sh"
check "check-title acepta un título bien formado" bash "$title" "Add a delivery-workflow test note"
check "check-title rechaza el tipo delante" bash -c "! bash '$title' 'docs: add a test note' 2>/dev/null"
check "check-title rechaza el tipo con ámbito delante" bash -c "! bash '$title' 'feat(login): add the form' 2>/dev/null"
check "check-title rechaza el número de la issue" bash -c "! bash '$title' 'Add the note for #50' 2>/dev/null"
check "check-title rechaza la minúscula inicial" bash -c "! bash '$title' 'add a test note' 2>/dev/null"
check "check-title rechaza el punto final" bash -c "! bash '$title' 'Add a test note.' 2>/dev/null"
check "check-title rechaza 72 caracteres o más" bash -c "! bash '$title' 'Add $(printf 'x%.0s' {1..68})' 2>/dev/null"
check "check-title rechaza acentos y eñes" bash -c "! bash '$title' 'Añadir nota de prueba' 2>/dev/null"
check "check-title rechaza un salto de línea" bash -c "! bash '$title' \$'Add a note\\nSecond line' 2>/dev/null"
check "check-title rechaza el tipo con barra delante" bash -c "bash '$title' 'docs/ui: add a note' 2>&1 | grep -q 'no lleva el tipo'"
check "check-title rechaza el tipo con espacio antes de los dos puntos" bash -c "bash '$title' 'docs : add a note' 2>&1 | grep -q 'no lleva el tipo'"
check "check-title rechaza el tipo en mayúsculas" bash -c "bash '$title' 'Docs(ui)!: add a note' 2>&1 | grep -q 'no lleva el tipo'"
check "check-title acepta dos puntos que no son un tipo" bash "$title" "Note: update the readme"
check "check-title acepta una palabra que empieza como un tipo" bash "$title" "Fixtures: add the login cases"
check "check-title cuenta igual en cualquier locale" bash -c "LC_ALL=en_US.UTF-8 bash '$title' 'Add $(printf 'x%.0s' {1..67})' && ! LC_ALL=en_US.UTF-8 bash '$title' 'Add $(printf 'x%.0s' {1..68})' 2>/dev/null"
check "check-title es igual en manage-issue y manage-pr" cmp -s "$title" "${skills}/manage-pr/scripts/check-title.sh"

# manage-pr: base detectada, draft, asignada y con etiqueta.
echo "cuerpo" >"${work}/body.md"
: >"$FAKE_GH_LOG"
check "manage-pr abre la PR" "${skills}/manage-pr/scripts/manage-pr.sh" 5-knowledge-add-notes "Add notes" "${work}/body.md" knowledge
check "la PR va contra staging, en draft, asignada y con etiqueta" grep -q -- "pr create --base staging --head 5-knowledge-add-notes --title Add notes --body-file ${work}/body.md --draft --assignee @me --label knowledge" "$FAKE_GH_LOG"
: >"$FAKE_GH_LOG"
FAKE_GH_LABEL_DENIED=1 "${skills}/manage-pr/scripts/manage-pr.sh" 5-knowledge-add-notes "Add notes" "${work}/body.md" fix >/dev/null 2>&1
check "sin permiso de etiquetas, la PR sale sin etiqueta" bash -c "grep -q 'pr create' '$FAKE_GH_LOG' && ! grep -q -- '--label' <(grep 'pr create' '$FAKE_GH_LOG')"
: >"$FAKE_GH_LOG"
check "manage-pr no abre la PR con el tipo en el título" bash -c "
  out=\$("${skills}/manage-pr/scripts/manage-pr.sh" 5-knowledge-add-notes 'docs: add notes' '${work}/body.md' knowledge 2>&1)
  [[ \$? -ne 0 && \$out == *'no lleva el tipo'* ]] && ! grep -q 'pr create' '$FAKE_GH_LOG'"
: >"$FAKE_GH_LOG"
existing=$(FAKE_GH_PR_URL=https://github.com/owner/repo/pull/3 "${skills}/manage-pr/scripts/manage-pr.sh" 5-knowledge-add-notes "docs: añadir notas" "${work}/body.md" knowledge 2>&1)
check "con la PR ya abierta, manage-pr devuelve su URL sin mirar el título" grep -q "ya existía: https://github.com/owner/repo/pull/3" <<<"$existing"
printf 'Closes #\n\nComo pide la issue #12.\n' >"${work}/body-con-numero.md"
check "con la PR ya abierta, manage-pr tampoco mira el cuerpo" bash -c "FAKE_GH_PR_URL=https://github.com/owner/repo/pull/3 "${skills}/manage-pr/scripts/manage-pr.sh" 5-knowledge-add-notes 'Add notes' '${work}/body-con-numero.md' knowledge | grep -q 'ya existía'"
check "con la PR ya abierta, no se crea otra" bash -c "! grep -q 'pr create' '$FAKE_GH_LOG'"

: >"$FAKE_GH_LOG"
check "manage-pr rechaza un cuerpo que nombra la issue" bash -c "
  out=\$("${skills}/manage-pr/scripts/manage-pr.sh" 5-knowledge-add-notes 'Add notes' '${work}/body-con-numero.md' knowledge 2>&1)
  [[ \$? -ne 0 && \$out == *'no nombra la issue'* ]] && ! grep -q 'pr create' '$FAKE_GH_LOG'"
# En GitHub, `#N` fuera de `Closes #`/`Closes #N` se rechaza; el error nombra fichero y línea; no se llama a `gh pr create`.
printf '## Por qué\n\nCambio.\n\n## Cómo probarlo\n\nok\n' >"${work}/body-limpio.md"
printf '## Issue\n\nCloses #\n\nEl detalle está en la issue #12.\n' >"${work}/body-issue-num.md"
: >"$FAKE_GH_LOG"
check "manage-pr rechaza #N fuera de Closes #/Closes #N" bash -c "
  out=\$("${skills}/manage-pr/scripts/manage-pr.sh" 5-knowledge-add-notes 'Add notes' '${work}/body-issue-num.md' knowledge 2>&1)
  [[ \$? -ne 0 ]] && [[ \$out == *'${work}/body-issue-num.md'* ]] && [[ \$out == *':5'* || \$out == *'línea 5'* ]] && ! grep -q 'pr create' '$FAKE_GH_LOG'"
# `Closes #` sin número permitido.
printf '## Por qué\n\nCambio.\n\nCloses #\n' >"${work}/body-closes-vacio.md"
check "manage-pr acepta Closes # sin número" "${skills}/manage-pr/scripts/manage-pr.sh" 5-knowledge-add-notes "Add notes" "${work}/body-closes-vacio.md" knowledge
# `Closes #N` aceptado y conserva número.
printf '## Por qué\n\nCambio.\n\nCloses #77\n' >"${work}/body-closes-num.md"
check "manage-pr acepta Closes #N" "${skills}/manage-pr/scripts/manage-pr.sh" 5-knowledge-add-notes "Add notes" "${work}/body-closes-num.md" knowledge
check "manage-pr Closes #N conserva número" grep -qF "Closes #77" "${work}/body-closes-num.md"
GIT_WORKFLOW_BASE=main "${skills}/manage-pr/scripts/manage-pr.sh" 5-knowledge-add-notes "Add notes" "${work}/body.md" feat >/dev/null 2>&1
check "GIT_WORKFLOW_BASE cambia la base" grep -q -- "pr create --base main" "$FAKE_GH_LOG"

# manage-issue: comprueba el título antes de llamar a gh, con etiqueta y asignada.
: >"$FAKE_GH_LOG"
check "manage-issue crea la issue" "${skills}/manage-issue/scripts/manage-issue.sh" "Add notes" "${work}/body.md" knowledge
check "la issue va asignada y con etiqueta" grep -q -- "issue create --title Add notes --body-file ${work}/body.md --assignee @me --label knowledge" "$FAKE_GH_LOG"
: >"$FAKE_GH_LOG"
check "manage-issue no crea la issue con el tipo en el título" bash -c "
  out=\$('${skills}/manage-issue/scripts/manage-issue.sh' 'docs: add notes' '${work}/body.md' knowledge 2>&1)
  [[ \$? -ne 0 && \$out == *'no lleva el tipo'* ]] && test ! -s '$FAKE_GH_LOG'"
: >"$FAKE_GH_LOG"
FAKE_GH_LABEL_DENIED=1 "${skills}/manage-issue/scripts/manage-issue.sh" "Add notes" "${work}/body.md" fix >/dev/null 2>&1
check "sin permiso de etiquetas, la issue sale sin etiqueta" bash -c "grep -q 'issue create' '$FAKE_GH_LOG' && ! grep -q -- '--label' <(grep 'issue create' '$FAKE_GH_LOG')"

# github-cache: el fichero vive en .git/ y no aparece como cambio.
node "${skills}/github-cache/scripts/github-cache.mjs" directory owner/repo >/dev/null
check "la caché se guarda en .git/" test -f .git/.git-workflow-cache.json
check "la caché no se guarda en la raíz" test ! -e .git-workflow-cache.json
check "la caché usa el token del .env" test "$(cat "$FAKE_GH_TOKEN")" = token-del-env
check "git no ve la caché" test -z "$(git status --porcelain)"

# issue-spec: lee la issue con el token del .env.
check "issue-spec lee la issue" test "$(node "${skills}/issue-spec/scripts/issue-spec.mjs" read 1)" = hola
check "issue-spec usa el token del .env" test "$(cat "$FAKE_GH_TOKEN")" = token-del-env
check "ISSUE_SPEC_GH no salta gh.sh" test "$(ISSUE_SPEC_GH=/usr/bin/false node "${skills}/issue-spec/scripts/issue-spec.mjs" read 1)" = hola

# check-status: informa del token del .env, de su cuenta y de Node.
status=$("${skills}/check-status/scripts/check-status.sh")
check "check-status lee el token del .env" grep -q "^Token de GitHub: FORGE_TOKEN en .env" <<<"$status"
check "check-status dice la cuenta del token" grep -q "^GitHub CLI: cuenta ada" <<<"$status"
check "check-status informa de Node" grep -q "^Node:" <<<"$status"
check "check-status informa de la pull request" grep -q "^Pull request: #9 CHANGES_REQUESTED issue #1" <<<"$status"

# check-status: constitución y documentación de dependencias.
const_line() { "${skills}/check-status/scripts/check-status.sh" --gates | grep "^Constitución:"; }
docs_line() { "${skills}/check-status/scripts/check-status.sh" --gates | grep "^Documentación:"; }
check "check-status dice constitución ausente sin ficheros" test "$(const_line)" = "Constitución: ausente (falta docs/CONSTITUTION.md; falta AGENTS.md)."
check "check-status dice documentación al día sin dependencias" test "$(docs_line)" = "Documentación: al día."
guard
mkdir -p docs
printf '# Constitución\n' > docs/CONSTITUTION.md
printf '<!-- delivery-workflow:context7 -->\n## Context7\n\n- react\n\n<!-- /delivery-workflow:context7 -->\n' > AGENTS.md
check "check-status con AGENTS solo de bloque Context7 dice constitución ausente" test "$(const_line)" = "Constitución: ausente (AGENTS.md solo tiene el bloque de Context7)."
printf '# Reglas del proyecto\n\nTexto.\n' > AGENTS.md
check "check-status dice constitución hecha con docs/CONSTITUTION.md y AGENTS.md" test "$(const_line)" = "Constitución: hecha"
check "check-status no necesita CLAUDE.md para la constitución" test ! -e CLAUDE.md
printf '# Reglas del proyecto\n\nTexto.\n\n<!-- delivery-workflow:context7 -->\n## Context7\n\n- react\n\n<!-- /delivery-workflow:context7 -->\n' > AGENTS.md
printf '{"dependencies":{"react":"^19.0.0","vite":"^5.0.0"}}' > package.json
check "check-status documentación desfasada nombra las faltantes de Context7" test "$(GIT_WORKFLOW_TOOL=opencode docs_line)" = "Documentación: desfasada. Context7: faltan vite."
printf '{"dependencies":{"react":"^19.0.0"}}' > package.json
check "check-status documentación al día con las dependencias en Context7" test "$(GIT_WORKFLOW_TOOL=opencode docs_line)" = "Documentación: al día."
# El bloque en CLAUDE.md también cuenta; CLAUDE.md no satisface la constitución.
printf '# Reglas del proyecto\n\nTexto.\n' > AGENTS.md
printf '<!-- delivery-workflow:context7 -->\n## Context7\n\n- react\n\n<!-- /delivery-workflow:context7 -->\n' > CLAUDE.md
check "check-status lee el bloque Context7 de CLAUDE.md" test "$(GIT_WORKFLOW_TOOL=opencode docs_line)" = "Documentación: al día."
printf '<!-- delivery-workflow:context7 -->\n## Context7\n\n- react\n\n<!-- /delivery-workflow:context7 -->\n' > AGENTS.md
check "check-status no usa CLAUDE.md para la constitución" test "$(const_line)" = "Constitución: ausente (AGENTS.md solo tiene el bloque de Context7)."
printf '# Reglas del proyecto\n\nTexto.\n\n<!-- delivery-workflow:context7 -->\n## Context7\n\n- react\n- vite\n\n<!-- /delivery-workflow:context7 -->\n' > AGENTS.md
# Sin docs-rag registrado, el inventario RAG no se mira.
printf '{"dependencies":{"react":"^19.0.0","vite":"^5.0.0"}}' > package.json
mkdir -p .docs-rag
printf '{"packages":{"npm:react":{"package":"react","version":"1.0.0","status":"indexed"}}}' > .docs-rag/inventory.json
check "check-status ignora el inventario RAG si docs-rag no está registrado" test "$(GIT_WORKFLOW_TOOL=opencode docs_line)" = "Documentación: al día."
# Registrado en la herramienta activa: separa faltantes y desfasadas por fuente.
printf '{"mcp":{"docs-rag":{"type":"local","command":["uv"]}}}' > opencode.json
check "check-status con docs-rag registrado separa Context7 y RAG" test "$(GIT_WORKFLOW_TOOL=opencode docs_line)" = "Documentación: desfasada. RAG: faltan vite; desfasadas react (proyecto 19.0.0, inventario 1.0.0)."
check "check-status no cuenta docs-rag de otra herramienta" test "$(GIT_WORKFLOW_TOOL=claude docs_line)" = "Documentación: al día."
printf '{"packages":{"npm:react":{"package":"react","version":"19.0.0","status":"indexed"},"npm:vite":{"package":"vite","version":"5.0.0","status":"indexed"}}}' > .docs-rag/inventory.json
check "check-status documentación al día con RAG registrado al día" test "$(GIT_WORKFLOW_TOOL=opencode docs_line)" = "Documentación: al día."
printf '{"dependencies":{"react":"^19.0.0","vite":"^5.0.0","vue":"^3.0.0"}}' > package.json
check "check-status con faltantes en Context7 y RAG" test "$(GIT_WORKFLOW_TOOL=opencode docs_line)" = "Documentación: desfasada. Context7: faltan vue. RAG: faltan vue."
# Sin bloque Context7, las dependencias directas faltan en Context7.
rm CLAUDE.md
printf '# Reglas del proyecto\n\nTexto.\n' > AGENTS.md
check "check-status sin bloque Context7 dice que faltan todas" test "$(GIT_WORKFLOW_TOOL=opencode docs_line)" = "Documentación: desfasada. Context7: faltan react, vite, vue. RAG: faltan vue."
guard
rm -rf docs AGENTS.md CLAUDE.md package.json opencode.json .docs-rag

# check-status: distingue la red bloqueada del token rechazado.
for rejected in 'gh: Bad credentials (HTTP 401)' 'HTTP 401: Bad credentials (https://api.github.com/user)'; do
  status=$(FAKE_GH_USER_ERROR="$rejected" "${skills}/check-status/scripts/check-status.sh")
  check "check-status con Bad credentials dice que GitHub rechaza el token del .env (${rejected:0:12})" grep -q "^GitHub CLI: GitHub rechaza el token del .env (GITHUB_TOKEN" <<<"$status"
done
# Requires authentication no es un rechazo del token: se repite el error sin inventar la causa.
status=$(FAKE_GH_USER_ERROR='HTTP 401: Requires authentication' "${skills}/check-status/scripts/check-status.sh")
check "check-status con Requires authentication repite el error" grep -qx "GitHub CLI: no se pudo comprobar la cuenta: HTTP 401: Requires authentication" <<<"$status"
check "check-status con Requires authentication no culpa al token del .env" bash -c '! grep -q "rechaza el token" <<<"$1"' _ "$status"
check "check-status con Requires authentication no pide otro token" bash -c '! grep -q "Crea otro" <<<"$1"' _ "$status"
for network_error in 'error connecting to api.github.com' 'Post "https://api.github.com/graphql": proxyconnect tcp: dial tcp 127.0.0.1:9: connect: connection refused'; do
  status=$(FAKE_GH_USER_ERROR="$network_error" "${skills}/check-status/scripts/check-status.sh")
  check "check-status sin red dice que la red está bloqueada (${network_error:0:20})" grep -q "^GitHub CLI: la red está bloqueada" <<<"$status"
  check "check-status sin red no pide otro token (${network_error:0:20})" bash -c '! grep -q "Crea otro" <<<"$1"' _ "$status"
done
status=$(FAKE_GH_USER_ERROR='algo inesperado' "${skills}/check-status/scripts/check-status.sh")
check "check-status con otro error lo repite" grep -qx "GitHub CLI: no se pudo comprobar la cuenta: algo inesperado" <<<"$status"

# mktemp: los tres scripts crean sus temporales bajo TMPDIR, con su nombre.
mkdir -p "${work}/mktemp-shim" "${work}/tmpdir"
cat >"${work}/mktemp-shim/mktemp" <<MKTEMP
#!/usr/bin/env bash
echo "\$*" >>"${work}/mktemp.log"
exec $(command -v mktemp) "\$@"
MKTEMP
chmod +x "${work}/mktemp-shim/mktemp"
: >"${work}/mktemp.log"
mkdir -p "${work}/fake-opencode-mktemp"
cat >"${work}/fake-opencode-mktemp/opencode" <<'OC'
#!/usr/bin/env bash
[[ "$1" == --version ]] && echo "2.4.3" && exit 0
exit 1
OC
chmod +x "${work}/fake-opencode-mktemp/opencode"
PATH="${work}/fake-opencode-mktemp:${work}/mktemp-shim:${PATH}" TMPDIR="${work}/tmpdir" "${skills}/check-status/scripts/check-status.sh" >/dev/null 2>&1
git switch -q -c 8-feat-temp-files 2>/dev/null
PATH="${work}/fake-opencode-mktemp:${work}/mktemp-shim:${PATH}" TMPDIR="${work}/tmpdir" "${skills}/manage-empty-commit/scripts/manage-empty-commit.sh" 8 >/dev/null 2>&1
echo temporal >temporal.txt
PATH="${work}/fake-opencode-mktemp:${work}/mktemp-shim:${PATH}" TMPDIR="${work}/tmpdir" bash "${skills}/commit-changes/scripts/commit-changes.sh" 'test: add a temporal file' temporal.txt >/dev/null 2>&1
for script in check-status manage-empty-commit commit-changes; do
  check "${script} usa mktemp con plantilla bajo TMPDIR" grep -qx "${work}/tmpdir/${script}.XXXXXX" "${work}/mktemp.log"
done
check "mktemp siempre recibe una plantilla" bash -c '! grep -qvE "/(check-status|manage-empty-commit|commit-changes)\.XXXXXX$" "$1"' _ "${work}/mktemp.log"
check "los temporales se borran al terminar" test -z "$(ls -A "${work}/tmpdir")"
git switch -q 5-knowledge-add-notes

# check-status: pide Node 24. El node falso solo responde la versión.
mkdir -p "${work}/fake-node"
cat >"${work}/fake-node/node" <<'NODE'
#!/usr/bin/env bash
[[ "$1" == -p ]] && echo "$FAKE_NODE_VERSION" && exit 0
exit 1
NODE
chmod +x "${work}/fake-node/node"
status=$(PATH="${work}/fake-node:${PATH}" FAKE_NODE_VERSION=23.7.0 "${skills}/check-status/scripts/check-status.sh")
check "check-status pide Node 24 con una versión anterior" grep -qx "Node: 23.7.0. Hace falta Node 24 o superior." <<<"$status"
status=$(PATH="${work}/fake-node:${PATH}" FAKE_NODE_VERSION=24.0.0 "${skills}/check-status/scripts/check-status.sh")
check "check-status acepta Node 24" grep -qx "Node: 24.0.0" <<<"$status"
# check-status: pide OpenCode 2.4.3 o superior. El opencode falso solo responde la versión.
mkdir -p "${work}/fake-opencode"
cat >"${work}/fake-opencode/opencode" <<'OPENCODE'
#!/usr/bin/env bash
[[ "$1" == --version ]] && echo "$FAKE_OPENCODE_VERSION" && exit 0
exit 1
OPENCODE
chmod +x "${work}/fake-opencode/opencode"
status=$(GIT_WORKFLOW_TOOL=opencode PATH="${work}/fake-opencode:${PATH}" FAKE_OPENCODE_VERSION=2.4.3 "${skills}/check-status/scripts/check-status.sh")
check "check-status acepta OpenCode 2.4.3" grep -qx "OpenCode: 2.4.3" <<<"$status"
status=$(GIT_WORKFLOW_TOOL=opencode PATH="${work}/fake-opencode:${PATH}" FAKE_OPENCODE_VERSION=2.5.0 "${skills}/check-status/scripts/check-status.sh")
check "check-status acepta OpenCode 2.5.0" grep -qx "OpenCode: 2.5.0" <<<"$status"
status=$(GIT_WORKFLOW_TOOL=opencode PATH="${work}/fake-opencode:${PATH}" FAKE_OPENCODE_VERSION=2.4.2 "${skills}/check-status/scripts/check-status.sh")
check "check-status pide OpenCode 2.4.3 con una versión anterior" grep -qx "OpenCode: 2.4.2. Hace falta OpenCode 2.4.3 o superior." <<<"$status"
status=$(GIT_WORKFLOW_TOOL=opencode PATH="${work}/fake-opencode:${PATH}" FAKE_OPENCODE_VERSION=2.4.10 "${skills}/check-status/scripts/check-status.sh")
check "check-status acepta OpenCode 2.4.10" grep -qx "OpenCode: 2.4.10" <<<"$status"
status=$(GIT_WORKFLOW_TOOL=opencode PATH="${work}/fake-opencode:${PATH}" FAKE_OPENCODE_VERSION=3.0.0 "${skills}/check-status/scripts/check-status.sh")
check "check-status acepta OpenCode 3.0.0" grep -qx "OpenCode: 3.0.0" <<<"$status"
status=$(GIT_WORKFLOW_TOOL=opencode PATH="${work}/fake-opencode:${PATH}" FAKE_OPENCODE_VERSION=1.99.99 "${skills}/check-status/scripts/check-status.sh")
check "check-status pide OpenCode 2.4.3 con 1.99.99" grep -qx "OpenCode: 1.99.99. Hace falta OpenCode 2.4.3 o superior." <<<"$status"
status=$(GIT_WORKFLOW_TOOL=opencode PATH="${work}/fake-opencode:${PATH}" FAKE_OPENCODE_VERSION=unknown "${skills}/check-status/scripts/check-status.sh")
check "check-status pide OpenCode 2.4.3 si no lee la versión" grep -qx "OpenCode: no se pudo leer la versión. Hace falta OpenCode 2.4.3 o superior." <<<"$status"
status=$(GIT_WORKFLOW_TOOL=cursor PATH="${work}/fake-opencode:${PATH}" FAKE_OPENCODE_VERSION=2.4.3 "${skills}/check-status/scripts/check-status.sh")
check "check-status con Cursor activo no escribe OpenCode aunque esté en PATH" bash -c '! grep -q "^OpenCode:" <<< "$1"' _ "$status"
mkdir -p "${work}/fake-opencode-fail"
cat >"${work}/fake-opencode-fail/opencode" <<'OPENCODE'
#!/usr/bin/env bash
[[ "$1" == --version ]] && echo "2.4.3" && exit 1
exit 1
OPENCODE
chmod +x "${work}/fake-opencode-fail/opencode"
status=$(GIT_WORKFLOW_TOOL=opencode PATH="${work}/fake-opencode-fail:${PATH}" "${skills}/check-status/scripts/check-status.sh")
check "check-status no confía en OpenCode si --version falla" grep -qx "OpenCode: no se pudo leer la versión. Hace falta OpenCode 2.4.3 o superior." <<<"$status"
# Un PATH solo con lo que el script necesita: así no depende de dónde esté instalado node.
mkdir -p "${work}/no-node"
for tool in basename bash cat dirname env git grep mktemp rm sed tail; do
  ln -s "$(command -v "$tool")" "${work}/no-node/${tool}"
done
status=$(PATH="${work}/bin:${work}/no-node" "${skills}/check-status/scripts/check-status.sh" 2>&1)
check "check-status sin Node lo dice" grep -qx "Node: no instalado. Hace falta Node 24 o superior." <<<"$status"
check "check-status sin OpenCode no escribe la línea" bash -c '! grep -q "^OpenCode:" <<< "$1"' _ "$status"
check "check-status sin Node dice que no comprueba la pull request" grep -qx "Pull request: no se pudo comprobar (falta Node)" <<<"$status"
check "check-status sin Node llega al final" grep -q "^Sin seguimiento:" <<<"$status"
export GIT_WORKFLOW_TOOL=cursor
status=$("${skills}/check-status/scripts/check-status.sh")

# check-status: la línea de modelos nunca para el script y pasa por sus tres estados.
check "check-status avisa de que no hay agentes de Cursor" grep -q "^Modelos: sin configurar" <<<"$status"
mkdir -p .cursor/agents
for agent in "${package}"/.apm/agents/*.agent.md; do
  cp "$agent" ".cursor/agents/$(basename "${agent%.agent.md}").md"
done
status=$("${skills}/check-status/scripts/check-status.sh")
check "check-status dice sin configurar con agentes y sin elecciones" grep -q "^Modelos: sin configurar" <<<"$status"
# cursor-agent falso con la lista del fixture: la prueba no depende de lo instalado ni de ninguna cuenta.
cat >"${work}/bin/cursor-agent" <<CA
#!/usr/bin/env bash
cat "${package}/tests/fixtures/configure-models/cursor-agent-models.txt"
CA
chmod +x "${work}/bin/cursor-agent"
check "apply funciona con un cursor-agent falso" node "${skills}/configure-models/scripts/configure-models.mjs" apply --basis eee --source https://example.invalid/dpa --set code-tester=composer-2.5
status=$("${skills}/check-status/scripts/check-status.sh")
check "check-status dice configurado" grep -q "^Modelos: configurado (cursor ${agent_count}/${agent_count}" <<<"$status"
cp "${package}/.apm/agents/concept-tester.agent.md" .cursor/agents/concept-tester.md
status=$("${skills}/check-status/scripts/check-status.sh")
check "check-status dice desincronizado" grep -q "^Modelos: desincronizado (cursor $((agent_count - 1))/${agent_count}" <<<"$status"
check "check-status sigue entero tras la línea de modelos" grep -q "^Último commit:" <<<"$status"
mkdir -p "${work}/solo/check-status/scripts"
cp "${skills}/check-status/scripts/"*.sh "${work}/solo/check-status/scripts/"
status=$("${work}/solo/check-status/scripts/check-status.sh")
check "check-status sin la skill configure-models sigue y lo dice" grep -q "^Modelos: no se pudo comprobar" <<<"$status"
check "check-status sin la skill configure-models llega al final" grep -q "^Sin seguimiento:" <<<"$status"

# check-status: clave de Context7 y remoto huérfano. HOME y XDG aislados; el valor no sale.
context7_home=$(mktemp -d "${TMPDIR:-/tmp}/context7-home.XXXXXX")
context7_status() {
  HOME="$context7_home" XDG_CONFIG_HOME="${1-}" GIT_WORKFLOW_TOOL="${2:-claude}" "${skills}/check-status/scripts/check-status.sh"
}
cp .env "${work}/env-context7.bak"
guard
printf 'FORGE_TOKEN=token-del-env\nCONTEXT7_API_KEY=sekreto-context7\n' >.env
status=$(context7_status)
check "check-status dice que CONTEXT7_API_KEY está en el .env" grep -qx "Context7: CONTEXT7_API_KEY está en el .env. Cárgalo antes de abrir el editor para que el servidor local la use." <<<"$status"
check "check-status no muestra el valor de CONTEXT7_API_KEY" bash -c '! grep -q sekreto-context7 <<<"$1"' _ "$status"
guard
printf 'FORGE_TOKEN=token-del-env\nCONTEXT7_API_KEY=\n' >.env
status=$(context7_status)
check "check-status no anuncia una CONTEXT7_API_KEY vacía" bash -c '! grep -q "^Context7:" <<<"$1"' _ "$status"
guard
printf 'FORGE_TOKEN=token-del-env\n' >.env
status=$(context7_status)
check "check-status no anuncia CONTEXT7_API_KEY si no está" bash -c '! grep -q "^Context7:" <<<"$1"' _ "$status"
mkdir -p "${context7_home}/.cursor"
printf '{"mcpServers":{"context7":{"url":"https://mcp.context7.com/mcp"}}}\n' >"${context7_home}/.cursor/mcp.json"
before=$(cat "${context7_home}/.cursor/mcp.json")
status=$(context7_status "" cursor)
check "check-status avisa del Context7 remoto de la herramienta activa" grep -qx "Context7 remoto: ~/.cursor/mcp.json todavía declara https://mcp.context7.com/mcp. El proyecto usa el local que instala apm. Si quieres quitar el viejo, hazlo a mano." <<<"$status"
check "check-status no modifica la config de usuario" test "$(cat "${context7_home}/.cursor/mcp.json")" = "$before"
status=$(context7_status "" claude)
check "check-status no avisa si el remoto está en otra herramienta" bash -c '! grep -q "^Context7 remoto:" <<<"$1"' _ "$status"
status=$(GIT_WORKFLOW_TOOL=no-existe HOME="$context7_home" "${skills}/check-status/scripts/check-status.sh")
check "check-status no avisa del remoto sin herramienta activa" bash -c '! grep -q "^Context7 remoto:" <<<"$1"' _ "$status"
guard
rm -f "${context7_home}/.cursor/mcp.json"
status=$(context7_status "" cursor)
check "check-status no avisa si no hay Context7 remoto" bash -c '! grep -q "^Context7 remoto:" <<<"$1"' _ "$status"
guard
mv "${work}/env-context7.bak" .env
guard
rm -rf "$context7_home"

# Simple mode: un clon aparte, para no mover la rama del repositorio de las demás pruebas.
git clone -q "${work}/origin.git" "${work}/solo-repo" 2>/dev/null
cd "${work}/solo-repo" || exit 1
git config user.email test@example.com
git config user.name Test
guard
echo "FORGE_TOKEN=token-del-env" >.env
check_status="${skills}/check-status/scripts/check-status.sh"
config=.delivery-workflow.yml
mode_line() { "$check_status" | grep "^Mode:"; }
# check-status lee el modo de origin/staging. Otro clon lo sube, como haría la persona.
git clone -q "${work}/origin.git" "${work}/solo-admin" 2>/dev/null
git -C "${work}/solo-admin" switch -q staging
set_config() {
  (
    cd "${work}/solo-admin" || exit 1
    guard
    rm -rf "$config"
    case "$1" in
      --sin) ;;
      --carpeta) mkdir "$config" && touch "${config}/x" ;;
      *) printf "$1" >"$config" ;;
    esac
    git add -A && git -c user.email=test@example.com -c user.name=Test commit -q --allow-empty -m "chore: set the mode" &&
      git push -q origin staging
  ) && git fetch -q origin
}
check "check-status sin fichero de modo dice team" test "$(mode_line)" = "Mode: team"
set_config 'mode: team\n'
check "check-status lee mode: team" test "$(mode_line)" = "Mode: team"
set_config '# Trabajo solo.\r\n\r\nmode: "simple"  # una persona\r\n'
check "check-status admite comillas, comentarios y retorno de carro" test "$(mode_line)" = "Mode: simple"
set_config "mode: 'simple'"
check "check-status admite comillas simples sin salto final" test "$(mode_line)" = "Mode: simple"
check "check-status lee el modo de origin/staging estando en main" test "$(git rev-parse --abbrev-ref HEAD) $(mode_line)" = "main Mode: simple"
for invalid in 'mode: solo\n' '' 'modo: simple\n' 'mode: equipo\n' 'mode:simple\n' 'mode: simple\nmode: team\n' 'mode: simple\notra: x\n' 'mode: "simple\n' '  mode: simple\n'; do
  set_config "$invalid"
  check "check-status rechaza «${invalid}»" bash -c "[[ \$('$check_status' | grep '^Mode:') == 'Mode: no válido.'* ]]"
done
set_config --carpeta
check "check-status rechaza una carpeta como fichero de modo" bash -c "[[ \$('$check_status' | grep '^Mode:') == 'Mode: no válido.'* ]]"
set_config --sin
printf 'mode: simple\n' >"$config"
check "check-status avisa de un fichero de modo que no está en origin" bash -c "[[ \$('$check_status' | grep '^Mode:') == 'Mode: team. .delivery-workflow.yml está en tu copia pero no en origin/staging'* ]]"
rm "$config"
set_config 'mode: simple\n'
own='[{"number":12,"reviewDecision":"","body":"Closes #5","isCrossRepository":false}]'
other='[{"number":13,"reviewDecision":"","body":"Closes #6","isCrossRepository":true}]'
: >"$FAKE_GH_LOG"
status=$(FAKE_GH_PR_URL=$own "$check_status")
check "check-status simple dice la rama por defecto" grep -qx "Rama por defecto: main" <<<"$status"
check "check-status simple nombra la pull request de staging y su issue" grep -qx "Pull request: #12 — issue #5" <<<"$status"
check "check-status simple la busca de staging a la rama por defecto" grep -q -- "pr list --head staging --base main --state open" "$FAKE_GH_LOG"
status=$(FAKE_GH_PR_URL='[]' "$check_status")
check "check-status simple dice que no hay ninguna" grep -qx "Pull request: ninguna abierta de staging a main" <<<"$status"
status=$(FAKE_GH_PR_URL=$other "$check_status")
check "check-status no cuenta la rama staging de un fork" grep -qx "Pull request: ninguna abierta de staging a main" <<<"$status"
status=$(FAKE_GH_PR_FAIL=1 "$check_status")
check "check-status simple dice que no pudo consultar" grep -q "^Pull request: no se pudo consultar" <<<"$status"
check "check-status simple llega al final aunque falle la consulta" grep -q "^Sin seguimiento:" <<<"$status"
status=$(GIT_WORKFLOW_BASE=main "$check_status")
check "check-status simple rechaza otra rama base" grep -q "^Mode: simple. La rama base es main" <<<"$status"
git remote set-head origin staging
check "check-status simple rechaza staging como rama por defecto" bash -c "'$check_status' | grep -q '^Mode: simple. La rama por defecto es staging'"
git remote set-head origin main
# Tras fusionar la primera pull request, el fichero está también en main: así se detecta si borran staging.
git -C "${work}/solo-admin" push -q origin staging:main
git fetch -q origin
git update-ref -d refs/remotes/origin/staging
check "check-status simple avisa si falta staging" bash -c "'$check_status' | grep -q '^Mode: simple. Falta la rama staging'"
git fetch -q origin

# pull-changes --simple: adelanta staging solo si puede cambiar a ella.
pull="${skills}/pull-changes/scripts/pull-changes.sh"
git branch -q staging origin/staging
pull_staging_before=$(git rev-parse refs/heads/staging)
printf 'remote-change\n' >>"${work}/solo-admin/.gitignore"
git -C "${work}/solo-admin" -c user.email=test@example.com -c user.name=Test commit -qam "chore: advance staging"
pull_remote_after=$(git -C "${work}/solo-admin" rev-parse HEAD)
git -C "${work}/solo-admin" push -q origin staging

check "pull-changes rechaza un argumento desconocido" bash -c "! '$pull' --otro 2>/dev/null"

printf 'local-staged\n' >>.gitignore
git add .gitignore
printf 'local-unstaged\n' >>.gitignore
pull_main_before=$(git rev-parse HEAD)
pull_index_before=$(git ls-files --stage)
pull_file_before=$(git hash-object .gitignore)

check_pull_rejection() {
  local scenario=$1 expected_staging=$2
  check "pull-changes --simple falla por conflicto (${scenario})" bash -c "! '$pull' --simple"
  check "pull-changes actualiza origin/staging al hacer fetch (${scenario})" test "$(git rev-parse origin/staging)" = "$pull_remote_after"
  check "pull-changes conserva HEAD en main (${scenario})" test "$(git symbolic-ref --short HEAD) $(git rev-parse HEAD)" = "main ${pull_main_before}"
  check "pull-changes conserva la referencia local de staging (${scenario})" test "$(git rev-parse --quiet --verify refs/heads/staging)" = "$expected_staging"
  check "pull-changes conserva el índice (${scenario})" test "$(git ls-files --stage)" = "$pull_index_before"
  check "pull-changes conserva el archivo (${scenario})" test "$(git hash-object .gitignore)" = "$pull_file_before"
}

check_pull_rejection "con staging local" "$pull_staging_before"
check "pull-changes sin --simple adelanta staging con cambios en main" "$pull"
check "pull-changes sin --simple conserva la rama actual" test "$(git symbolic-ref --short HEAD)" = main
check "pull-changes sin --simple actualiza staging" test "$(git rev-parse refs/heads/staging)" = "$pull_remote_after"
git branch -q -D staging
check_pull_rejection "sin staging local" ""

git restore --source=HEAD --staged --worktree .gitignore
printf 'local-compatible\n' >pull-compatible.txt
git add pull-compatible.txt
check "pull-changes --simple crea staging si el cambio es posible" "$pull" --simple
check "pull-changes --simple crea staging en origin/staging y cambia a ella" test "$(git symbolic-ref --short HEAD) $(git rev-parse HEAD)" = "staging ${pull_remote_after}"

git switch -q main
git branch -q -f staging "$pull_staging_before"
check "pull-changes --simple rechaza otra rama base" bash -c "! GIT_WORKFLOW_BASE=main '$pull' --simple 2>/dev/null"
check "pull-changes --simple funciona" "$pull" --simple
check "pull-changes --simple deja la rama en staging" test "$(git rev-parse --abbrev-ref HEAD)" = staging
check "pull-changes --simple adelanta staging" test "$(git rev-parse HEAD)" = "$(git rev-parse origin/staging)"
check "pull-changes --simple conserva cambios compatibles" test "$(git status --porcelain -- pull-compatible.txt)" = 'A  pull-compatible.txt'
check "pull-changes --simple conserva el contenido compatible" test "$(cat pull-compatible.txt)" = local-compatible
git restore --source=HEAD --staged --worktree pull-compatible.txt

# manage-empty-commit --simple: solo en staging.
empty="${skills}/manage-empty-commit/scripts/manage-empty-commit.sh"
check "manage-empty-commit --simple hace el commit en staging" "$empty" 8 --simple
check "el commit de staging es chore: open #8" test "$(git log -1 --format=%s)" = "chore: open #8"
check "manage-empty-commit sin la opción sigue rechazando staging" bash -c "! '$empty' 8 2>/dev/null"
git switch -q main
check "manage-empty-commit --simple se niega en main" bash -c "! '$empty' 8 --simple 2>/dev/null"
git switch -q -c 8-feat-otra
check "manage-empty-commit --simple se niega en otra rama" bash -c "! '$empty' 8 --simple 2>/dev/null"
check "manage-empty-commit rechaza una opción desconocida" bash -c "! '$empty' 8 --otra 2>/dev/null"

# manage-pr --simple-mode: de staging a la rama por defecto, lista.
: >"$FAKE_GH_LOG"
check "manage-pr --simple-mode abre la PR" "${skills}/manage-pr/scripts/manage-pr.sh" staging "Add notes" "${work}/body.md" feat main --simple-mode
check "la PR va de staging a main, sin draft, asignada y con etiqueta" grep -q -- "pr create --base main --head staging --title Add notes --body-file ${work}/body.md --assignee @me --label feat" "$FAKE_GH_LOG"
check "la PR sin draft no lleva --draft" bash -c "! grep -q -- '--draft' '$FAKE_GH_LOG'"

# setup-simple-mode: un remoto nuevo sin staging, para probar también que la crea.
setup="${skills}/setup-simple-mode/scripts/setup-simple-mode.sh"
git init -q --bare -b main "${work}/setup-origin.git"
git clone -q "${work}/setup-origin.git" "${work}/setup-repo" 2>/dev/null
cd "${work}/setup-repo" || exit 1
git config user.email test@example.com
git config user.name Test
echo .env >.gitignore
git add .gitignore
git commit -q -m init
git push -q origin main
git remote set-head origin main
guard
echo "FORGE_TOKEN=token-del-env" >.env
check "setup-simple-mode detect dice que falta staging" bash -c "'$setup' detect | grep -qx 'Staging en origin: no'"
check "setup-simple-mode rechaza una orden desconocida" bash -c "! '$setup' otra 2>/dev/null"
check "setup-simple-mode apply sin staging para" bash -c "! '$setup' apply 2>/dev/null"
check "setup-simple-mode apply sin staging no la crea" bash -c "! git ls-remote --exit-code origin refs/heads/staging >/dev/null"
echo cambio >>.gitignore
check "setup-simple-mode apply con cambios sin commit para" bash -c "! '$setup' apply --crear-staging 2>/dev/null"
git checkout -q -- .gitignore
check "setup-simple-mode apply --crear-staging funciona" "$setup" apply --crear-staging
check "setup-simple-mode deja la rama en staging" test "$(git rev-parse --abbrev-ref HEAD)" = staging
check "setup-simple-mode sube el fichero a origin/staging" test "$(git show origin/staging:.delivery-workflow.yml)" = "mode: simple"
check "setup-simple-mode no toca la rama por defecto" bash -c "! git cat-file -e origin/main:.delivery-workflow.yml 2>/dev/null"
check "check-status dice simple mode tras setup-simple-mode" bash -c "'$check_status' | grep -qx 'Mode: simple'"
commits=$(git rev-list --count origin/staging)
check "setup-simple-mode apply otra vez no hace commit" bash -c "'$setup' apply | grep -qx 'Fichero: sin cambios en origin/staging'"
check "setup-simple-mode apply otra vez deja staging igual" test "$(git rev-list --count origin/staging)" = "$commits"
git switch -q main
check "check-status dice simple mode desde main" bash -c "'$check_status' | grep -qx 'Mode: simple'"
check "setup-simple-mode reset funciona" "$setup" reset
check "setup-simple-mode reset borra el fichero de origin/staging" bash -c "! git cat-file -e origin/staging:.delivery-workflow.yml 2>/dev/null"
check "check-status vuelve a team mode tras reset" bash -c "'$check_status' | grep -qx 'Mode: team'"
check "setup-simple-mode reset sin fichero no hace nada" bash -c "'$setup' reset | grep -q 'Ya está en team mode'"
git remote set-head origin staging
check "setup-simple-mode rechaza staging como rama por defecto" bash -c "! '$setup' apply 2>/dev/null"
git remote set-head origin main
cd "${work}/repo" || exit 1
guard
rm -rf .cursor

# Las skills lanzan sus scripts con bash o node: así una regla de permisos vale para todos.
# repo-map es la excepción documentada: sus scripts son Python y se lanzan con `uv run` (o `python3`).
# La mención descriptiva de checks.md («El script está en …») no es un lanzamiento.
commands=$(grep -rhE '`[^`]*<carpeta de esta skill>/scripts/[^`]*`' "${skills}" | grep -v 'está en `' | grep -oE '`[^`]*<carpeta de esta skill>/scripts/[^`]*`')
check "las skills nombran sus scripts" test -n "$commands"
check "las skills lanzan sus scripts con bash, node, uv run o python3" bash -c '! grep -vE "^\`(bash|node|uv run|python3) " <<<"$1"' _ "$commands"

# Skills de gestión: existen, y no quedan nombres create-* ni skills en español.
for skill in edit-pull-request ready-pull-request close-issue; do
  check "la skill ${skill} existe" test -f "${skills}/${skill}/SKILL.md"
done
check "no quedan nombres create-* en .apm" bash -c "! grep -rqE 'create-(issue|branch|commit|pr|draft|empty-commit)' '${package}/.apm'"
check "no quedan skills con nombre en español" bash -c "! ls '${skills}' | grep -qE '^entrevista-'"

# release-version: la versión de apm.yml, sin etiqueta y mayor que la última.
release="${package}/.github/scripts/release-version.sh"
git init -q "${work}/release"
cd "${work}/release" || exit 1
git config user.email test@example.com
git config user.name Test
echo 'version: "0.1.0"' >apm.yml
git add apm.yml
git commit -q -m init
check "release-version sin etiquetas escribe la versión" test "$(bash "$release")" = 0.1.0
git tag v0.1.0
check "release-version falla si la etiqueta ya existe" bash -c "! bash '$release' 2>/dev/null"
echo 'version: "0.1.1"' >apm.yml
check "release-version acepta la versión siguiente" test "$(bash "$release")" = 0.1.1
git tag v0.10.0
check "release-version falla con una versión menor que la última" bash -c "! bash '$release' 2>/dev/null"
echo 'version: 0.11.0' >apm.yml
check "release-version compara por números y acepta sin comillas" test "$(bash "$release")" = 0.11.0
echo "version: '0.11.1'" >apm.yml
check "release-version acepta comillas simples" test "$(bash "$release")" = 0.11.1
echo "version: '0.11.1\"" >apm.yml
check "release-version falla con comillas que no cierran" bash -c "! bash '$release' 2>/dev/null"
printf 'version: "0.11.2"\nversion: "0.11.3"\n' >apm.yml
check "release-version usa solo la primera línea version" test "$(bash "$release")" = 0.11.2
git tag v0.12.0-rc1
echo 'version: "0.11.2"' >apm.yml
check "release-version no cuenta una etiqueta con sufijo" test "$(bash "$release")" = 0.11.2
echo 'version: "1.0"' >apm.yml
check "release-version falla sin X.Y.Z" bash -c "! bash '$release' 2>/dev/null"

# say-it-straight: skill de prosa sin scripts.
check "say-it-straight existe" test -f "${skills}/say-it-straight/SKILL.md"
check "say-it-straight declara su name" grep -q "^name: say-it-straight" "${skills}/say-it-straight/SKILL.md"
check "say-it-straight deja los commits en inglés fuera de alcance" grep -q "commit-changes" "${skills}/say-it-straight/SKILL.md"
check "say-it-straight prohíbe rastros del forge en docs" grep -q "Sin rastros del forge en el producto" "${skills}/say-it-straight/SKILL.md"
for agent in concept-developer concept-tester code-tester; do
  check "${agent} precarga say-it-straight" grep -q -- "- say-it-straight" "${package}/.apm/agents/${agent}.agent.md"
done
check "concept-developer no cita el forge en docs" grep -q "no citas issues ni pull requests" "${package}/.apm/agents/concept-developer.agent.md"
check "code-developer no cita el forge en comentarios" grep -q "no cites issues, pull requests" "${package}/.apm/agents/code-developer.agent.md"
check "concept-tester detecta citas del forge en docs" grep -q "cita del forge" "${package}/.apm/agents/concept-tester.agent.md"
for agent in pr-reviewer pr-second-reviewer; do
  check "${agent} rechaza el forge en docs y comentarios" grep -q "referencias al forge" "${package}/.apm/agents/${agent}.agent.md"
done

# docker-best-practices: check-docker.sh avisa de lo que no tiene versión fija.
checkdocker="${skills}/docker-best-practices/scripts/check-docker.sh"
mkdir -p "${work}/docker-good" "${work}/docker-bad"
cat >"${work}/docker-good/Dockerfile" <<'DOCKERFILE'
FROM node:24.22.3-trixie AS base
ARG TOOL_SHA256=abc
RUN npm install --global "pnpm@10.33.0"
RUN curl -fsSL -o /tmp/t.tgz https://example.org/t.tgz \
  && echo "${TOOL_SHA256}  /tmp/t.tgz" | sha256sum -c -
USER node
FROM base AS gui
USER root
RUN apt-get update --snapshot 20261116T000000Z \
  && apt-get install -y --no-install-recommends --snapshot 20261116T000000Z \
    libgtk-3-0t64=3.24.49-3 \
  && rm -rf /var/lib/apt/lists/*
USER node
DOCKERFILE
echo '*' >"${work}/docker-good/.dockerignore"
cat >"${work}/docker-bad/Dockerfile" <<'DOCKERFILE'
FROM node:24-bookworm
RUN apt-get update && apt-get install -y python3-venv
RUN npm install --global pnpm
RUN pip install apm-cli
RUN curl -fsSL -o /tmp/t.tgz https://example.org/t.tgz
RUN apt-get update
DOCKERFILE
mkdir -p "${work}/docker-cache"
cat >"${work}/docker-cache/Dockerfile" <<'DOCKERFILE'
FROM debian:trixie-20261104-slim
RUN --mount=type=cache,target=/var/cache/apt,sharing=locked \
    --mount=type=cache,target=/var/lib/apt,sharing=locked \
    rm -f /etc/apt/apt.conf.d/docker-clean \
    && apt-get update --snapshot 20261116T000000Z \
    && apt-get install -y --no-install-recommends --snapshot 20261116T000000Z curl=8.14.1-2
USER nobody
DOCKERFILE
echo '*' >"${work}/docker-cache/.dockerignore"
check "check-docker no avisa de un Dockerfile con todo fijado" bash "$checkdocker" "${work}/docker-good/Dockerfile"
bad=$(bash "$checkdocker" "${work}/docker-bad/Dockerfile" 2>&1) && bad_status=0 || bad_status=$?
check "check-docker sale con 1 si hay avisos" test "$bad_status" -eq 1
check "check-docker avisa de FROM sin versión exacta" grep -q ":1: FROM node:24-bookworm" <<<"$bad"
check "check-docker avisa de apt-get sin versión" grep -q "apt-get install sin versión fija: python3-venv" <<<"$bad"
check "check-docker avisa de apt-get sin --snapshot" grep -q "apt-get sin --snapshot" <<<"$bad"
check "check-docker avisa de npm --global sin versión" grep -q "npm install --global sin versión: pnpm" <<<"$bad"
check "check-docker avisa de pip sin versión" grep -q "pip install sin versión: apm-cli" <<<"$bad"
check "check-docker avisa de curl sin sha256sum" grep -q "curl o wget sin comprobar su sha256sum" <<<"$bad"
check "check-docker avisa de apt-get update sin install en el mismo RUN" grep -q ":6: apt-get update sin apt-get install" <<<"$bad"
check "check-docker acepta la caché de apt montada con BuildKit" bash "$checkdocker" "${work}/docker-cache/Dockerfile"
check "check-docker avisa si la imagen termina con root" grep -q "termina con root" <<<"$bad"
check "check-docker avisa si falta .dockerignore" grep -q "no hay .dockerignore" <<<"$bad"
check "check-docker sale con 2 si falta el Dockerfile" bash -c "bash '$checkdocker' '${work}/no-existe' 2>/dev/null; test \$? -eq 2"
for reference in versiones-fijas cache-de-capas compose-y-volumenes devcontainer gui-en-contenedores; do
  check "docker-best-practices enlaza references/${reference}.md" grep -q "references/${reference}.md" "${skills}/docker-best-practices/SKILL.md"
  check "docker-best-practices trae references/${reference}.md" test -f "${skills}/docker-best-practices/references/${reference}.md"
done


# data-protection-guideline: guía orientativa sin scripts.
dpg="${skills}/data-protection-guideline/SKILL.md"
check "data-protection-guideline existe" test -f "$dpg"
check "data-protection-guideline declara su name" grep -q "^name: data-protection-guideline" "$dpg"
check "data-protection-guideline dice que no actúa sin la sección" grep -qF "«Protección de datos: el proyecto no declara datos personales; la guía no actúa.»" "$dpg"
check "data-protection-guideline usa la salida sin hallazgos y no dice cumple" bash -c "grep -qF 'Sin hallazgos frente al checklist vX.Y.Z (AAAA-MM-DD).' '$dpg' && ! grep -qi 'cumple' '$dpg'"
frontmatter() {
  awk 'NR == 1 && $0 == "---" { inside = 1; next } inside && $0 == "---" { exit } inside { print }' "$1"
}
for agent in concept-developer concept-tester legal-advisor; do
  check "${agent} precarga data-protection-guideline" bash -c "$(declare -f frontmatter); frontmatter '${package}/.apm/agents/${agent}.agent.md' | grep -qx '  - data-protection-guideline'"
done
for agent in code-developer code-tester; do
  check "${agent} no precarga data-protection-guideline" bash -c "$(declare -f frontmatter); ! frontmatter '${package}/.apm/agents/${agent}.agent.md' | grep -q 'data-protection-guideline'"
done

# legal-advisor: agente del paquete, sin mcpServers (el MCP va en apm.yml).
la="${package}/.apm/agents/legal-advisor.agent.md"
check "legal-advisor declara su name" bash -c "$(declare -f frontmatter); frontmatter '$la' | grep -qx 'name: legal-advisor'"
for skill in issue-spec say-it-straight; do
  check "legal-advisor precarga ${skill}" bash -c "$(declare -f frontmatter); frontmatter '$la' | grep -qx '  - ${skill}'"
done
check "legal-advisor no declara mcpServers" bash -c "$(declare -f frontmatter); ! frontmatter '$la' | grep -q 'mcpServers'"
check "legal-advisor nombra el MCP eur-lex" grep -q 'eur-lex' "$la"
check "legal-advisor dice que no certifica cumplimiento" grep -qF "Orientativo: no certifica cumplimiento." "$la"
check "legal-advisor avisa sin Node 24" grep -qF "No se usó EUR-Lex: el MCP necesita Node 24 o superior." "$la"
check "legal-advisor está en agent-profiles con nivel pesado" node -e '
  const p = JSON.parse(require("fs").readFileSync(process.argv[1], "utf8"));
  process.exit(p.agents?.["legal-advisor"]?.tier === "heavy" ? 0 : 1);
' "${skills}/configure-models/assets/agent-profiles.json"
check "el paquete tiene agentes" test "${agent_count}" -gt 0
for agent in concept-developer concept-tester; do
  check "${agent} no usa el MCP eur-lex" grep -qF 'No usa el MCP `eur-lex`' "${package}/.apm/agents/${agent}.agent.md"
  check "${agent} devuelve «Consultas legales»" grep -qF "Consultas legales" "${package}/.apm/agents/${agent}.agent.md"
done

# apm.yml: el MCP eur-lex viaja con el paquete, fijado a una versión.
check "apm.yml declara el MCP eur-lex en dependencies.mcp" bash -c "grep -q '^  mcp:' '${package}/apm.yml' && grep -qF -- '- name: eur-lex' '${package}/apm.yml'"
check "apm.yml fija el MCP a 0.21.0" grep -qF '@cyanheads/eur-lex-mcp-server@0.21.0' "${package}/apm.yml"
check "apm.yml no usa latest" bash -c "! grep -q 'eur-lex-mcp-server@latest' '${package}/apm.yml'"

# apm.yml: el MCP context7 viaja con el paquete, fijado, en stdio y sin escribir la clave.
check "apm.yml declara el MCP context7 en dependencies.mcp" bash -c "grep -q '^  mcp:' '${package}/apm.yml' && grep -qF -- '- name: context7' '${package}/apm.yml'"
check "apm.yml fija context7 a 4.9.9" grep -qF '@upstash/context7-mcp@4.9.9' "${package}/apm.yml"
check "apm.yml no usa context7@latest" bash -c "! grep -q 'context7-mcp@latest' '${package}/apm.yml'"
check "apm.yml declara context7 en stdio con npx -y" bash -c "awk '/- name: context7/,/env:/' '${package}/apm.yml' | grep -q 'transport: stdio' && awk '/- name: context7/,/env:/' '${package}/apm.yml' | grep -qF 'command: npx'"
check "apm.yml pasa CONTEXT7_API_KEY por nombre, no por valor" bash -c "awk '/- name: context7/,0' '${package}/apm.yml' | grep -qF 'CONTEXT7_API_KEY: \"\${CONTEXT7_API_KEY}\"'"

# La skill setup-context7 no existe: ni carpeta, ni prompt, ni test, ni llamadas al script.
check "no queda la carpeta de setup-context7" test ! -e "${skills}/setup-context7"
check "no queda el prompt de setup-context7" test ! -e "${package}/opencode-commands/.apm/prompts/setup-context7.prompt.md"
check "no queda el test de setup-context7" test ! -e "${package}/tests/setup-context7.test.mjs"
check "ningún agente ni skill llama al script de setup-context7" bash -c "! grep -rq 'setup-context7.mjs' '${package}/.apm'"
check "README y docs no nombran la skill setup-context7" bash -c "! grep -rq 'setup-context7' '${package}/README.md' '${package}/docs'"

# delivery-workflow: consultas legales sin gastar ronda.
dw="${work}/delivery-workflow.md"
cat "${skills}/delivery-workflow/SKILL.md" "${skills}"/delivery-workflow/references/*.md >"$dw"
check "delivery-workflow llama a legal-advisor sin gastar ronda" bash -c "grep -qF '**Consultas legales:**' '$dw' && grep -qF 'No gasta ronda' '$dw' && grep -qF 'Un \`legal-advisor\` nuevo' '$dw'"
check "delivery-workflow pasa las respuestas a concept-developer" grep -qF '`concept-developer` con la ronda actual (0 si viene de la spec), las respuestas de `legal-advisor`' "$dw"
check "delivery-workflow nombra las consultas en el comentario de la ronda" grep -qF "los ids de las consultas legales" "$dw"
check "delivery-workflow pasa el primer id CL-NN libre a los dos agentes" grep -qF 'el encargo de `concept-developer` y de `concept-tester` lleva el primer id libre, que empieza en `CL-01`' "$dw"
for agent in concept-developer concept-tester; do
  check "${agent} recibe el primer id CL-NN libre sin valor por defecto" bash -c "grep -qF 'primer id \`CL-NN\` libre' '${package}/.apm/agents/${agent}.agent.md' && grep -qF 'desde el primer id libre del encargo' '${package}/.apm/agents/${agent}.agent.md' && ! grep -qiE 'por defecto|CL-01 si|empieza en .?CL-01' '${package}/.apm/agents/${agent}.agent.md'"
done
check "delivery-workflow cierra el bloque sin gastar ronda" bash -c "grep -qF '**Cierre del bloque:** No gasta ronda.' '$dw'"
check "delivery-workflow fija el tope de dos concept-developer y dos concept-tester por cierre" grep -qF 'Un cierre lanza como mucho dos `concept-developer` (el encargo de cierre del paso 3.1 y la única corrección del paso 3.5) y dos `concept-tester`' "$dw"
check "delivery-workflow cuenta el concept-developer del paso 3.7 en el cierre siguiente" grep -qF 'cuenta como la primera llamada del cierre siguiente, no como una extra' "$dw"
check "delivery-workflow corrige en el paso 3.7 lo de solo documentación sin task" bash -c "grep -qF 'ese \`concept-developer\` las corrige en esa misma llamada y no añade task' '$dw' && grep -qF 'el cierre siguiente lanza solo \`concept-tester\`' '$dw'"
check "delivery-workflow mantiene la task de code-developer si el fallo pide código" grep -qF 'Si alguna pide cambiar código o tests, también si se mezclan con documentación, añade la task de `code-developer`' "$dw"
check "concept-developer distingue la comprobación fallida del paso 3.7" bash -c "grep -qF 'corrígelas en esta misma llamada, sin añadir task' '${package}/.apm/agents/concept-developer.agent.md' && grep -qF 'Con comprobaciones fallidas de una ronda de código no cambia' '${package}/.apm/agents/concept-developer.agent.md'"
for agent in code-developer code-tester concept-developer concept-tester; do
  check "${agent} escribe el reporte en Reporte:, lo publica y devuelve 10 líneas" bash -c "grep -qF 'reporte completo en el fichero de la línea \`Reporte:\` del encargo, fuera del repositorio' '${package}/.apm/agents/${agent}.agent.md' && grep -qF 'como mucho 10 líneas' '${package}/.apm/agents/${agent}.agent.md' && grep -qF 'devuelve el reporte completo en el chat y di por qué' '${package}/.apm/agents/${agent}.agent.md'"
done
check "concept-tester solo escribe su reporte" grep -qF 'El único fichero que escribe es su reporte' "${package}/.apm/agents/concept-tester.agent.md"
check "delivery-workflow abre el encargo de cierre de documentación en sesión nueva" grep -qF 'El encargo de documentación final del cierre (paso 3.1) es la excepción: se abre siempre en sesión nueva' "$dw"
check "delivery-workflow pide concept-developer en sesión nueva para el cierre" grep -qF '`concept-developer` **en sesión nueva**, una sola vez, con el encargo de cierre' "$dw"
check "delivery-workflow pide cruzar la tabla de documentos antes de cerrar" grep -qF 'Cruza las entradas de la tabla `## Documentos` de `AGENTS.md`' "$dw"
check "delivery-workflow no olvida security.md y system-card.md" grep -qF 'incluyendo `docs/security.md` y `docs/system-card.md` si figuran' "$dw"
check "delivery-workflow pide el reporte de comprobados, cambiados y sin cambios" grep -qF 'reporta qué ficheros comprobó, cambió o dejó igual y por qué' "$dw"
check "concept-developer recibe el encargo de cierre en sesión nueva" grep -qF 'este encargo llega siempre en sesión nueva, aunque el orquestador pueda continuarte' "${package}/.apm/agents/concept-developer.agent.md"
check "concept-developer cruza la tabla de documentos antes de cerrar" grep -qF 'Cruza las entradas de la tabla `## Documentos` de `AGENTS.md`' "${package}/.apm/agents/concept-developer.agent.md"
check "concept-developer no deja sin revisar security.md y system-card.md" grep -qF 'incluye `docs/security.md` y `docs/system-card.md` si figuran' "${package}/.apm/agents/concept-developer.agent.md"
check "concept-developer reporta comprobados, cambiados y sin cambios con motivo" grep -qF 'los ficheros de documentación comprobados, los que has cambiado y los que has dejado igual con su motivo' "${package}/.apm/agents/concept-developer.agent.md"
check "delivery-workflow comprueba el rastro antes de dar por pasada la spec" grep -qF '`issue-spec trace N` confirma que cada task marcada tiene rastro' "$dw"
check "delivery-workflow corrige las observaciones sin gastar ronda" grep -qF 'La corrección no gasta ronda.' "$dw"
check "delivery-workflow publica las dos listas de observaciones" grep -qF 'sus observaciones de documentación y de redacción en dos listas' "$dw"
check "delivery-workflow y los agentes comparten el encargo de observaciones" bash -c "grep -qF 'el encargo de corrección reúne las dos listas' '$dw' && grep -qF 'la palabra observaciones' '${package}/.apm/agents/concept-developer.agent.md' && grep -qF 'tras una corrección de observaciones' '${package}/.apm/agents/concept-tester.agent.md'"
check "concept-tester separa las dos listas de observaciones" bash -c 'grep -qF "«Observaciones de documentación» y las «Observaciones de redacción» en dos listas separadas" "$1" && grep -qF "**Fallo**, solo en estos casos:" "$1"' _ "${package}/.apm/agents/concept-tester.agent.md"
check "concept-developer fija texto literal solo en contratos" grep -qF 'Fija un texto literal solo si la issue lo pide de forma expresa o si es un contrato' "${package}/.apm/agents/concept-developer.agent.md"
check "la plantilla de plan no pide frases exactas" bash -c '! grep -qF "**Frase:**" "$1" && grep -qF "**Tiene que decir:**" "$1" && grep -qF "→ Comprobación de concepto" "$1"' _ "${skills}/issue-spec/assets/plan.md"
check "code-tester deja la documentación fuera del veredicto" bash -c 'grep -qF "La documentación que falta o está desfasada no lo cambia" "$1" && grep -qF "son de \`concept-tester\`" "$1" && grep -qF "**Si la ronda no tiene task de \`code-developer\`:**" "$1"' _ "${package}/.apm/agents/code-tester.agent.md"
check "la plantilla de tasks no reserva una task al linter" bash -c "! grep -qi 'ejecutar el linter' '${skills}/issue-spec/assets/tasks.md'"
check "delivery-workflow nombra legal-advisor en herramientas" grep -qF '**Subagente `legal-advisor`:**' "$dw"
check "delivery-workflow acepta en simple mode los cambios descritos en el chat" bash -c "grep -qF 'Puede describirlos en el mismo mensaje' '$dw' && grep -qF 'si el mensaje describe cambios, los lleva con las palabras de la persona' '$dw'"
check "concept-developer cuenta los cambios pedidos en el chat" grep -qF 'Si el encargo trae cambios pedidos en el chat, cuentan como pedidos' "${package}/.apm/agents/concept-developer.agent.md"
# delivery-workflow: limpieza del contexto (pasos 2.4, 2.5, 3.1 y 3.7) y listas desde el fichero de reporte (pasos 2.3 y 3.3).
check "delivery-workflow limpia el contexto entre rondas, antes del cierre y antes del paso 3.7" bash -c '[[ $(grep -cF "resume en pocas líneas la huella, las tasks pendientes" "$1") -ge 2 ]] && [[ $(grep -cF "las observaciones anotadas, las respuestas legales y el primer \`CL-NN\` libre" "$1") -ge 2 ]] && [[ $(grep -cF "no vuelvas a usar" "$1") -ge 3 ]] && grep -qF "resume como en el paso 2.4 añadiendo las comprobaciones fallidas" "$1" && grep -qF "resume como en el paso 2.5" "$1"' _ "$dw"
check "delivery-workflow conserva el estado final antes del cierre" grep -qF 'el estado final (número de la última ronda y su veredicto)' "$dw"
check "delivery-workflow descarta el reporte del concept-tester que falló antes del paso 3.7" bash -c 'grep -qF "no vuelvas a usar el reporte del \`concept-tester\` que falló" "$1" && grep -qF "su diff" "$1"' _ "$dw"
check "delivery-workflow pide Reporte: en el encargo de los cuatro agentes del ciclo, con ruta por llamada y vuelta al chat" bash -c 'grep -qF "El encargo a \`code-developer\`, \`code-tester\`, \`concept-developer\` y \`concept-tester\` añade una línea \`Reporte: <ruta>\`" "$1" && grep -qF "uno por llamada" "$1" && grep -qF "\`<tmp>/delivery-<N>-r<ronda>-<paso>/<agente>.md\`" "$1" && grep -qF "sufijo \`-2\`" "$1" && grep -qF "devuelve el reporte completo en el chat" "$1"' _ "$dw"
check "delivery-workflow toma las listas de lo que devuelve cada agente en los pasos 2.3 y 3.3, con el fichero solo si no caben" bash -c 'grep -qF "No leas el fichero de la línea \`Reporte:\`: solo lo que no quepa, como fija «Formato del encargo»" "$1" && grep -qF "si no existe o el agente devolvió el reporte completo en el chat, las toman de su respuesta" "$1" && grep -qF "con el fichero de la línea \`Reporte:\`, como en el paso 2.3" "$1" && grep -qF "Construye el comentario \`<!-- Ronda N -->\` con las líneas que devolvió cada agente" "$1" && grep -qF "Construye el comentario \`<!-- Cierre -->\` con las líneas que devolvió cada agente" "$1"' _ "$dw"
check "delivery-workflow no cita ids de la spec de una issue" bash -c "! grep -qE '\\b(RF|RNF|CB|H)-[0-9]{2}\\b' '$dw'"

# setup-discord-notifications: skill instalable y apagada por defecto.
sd="${skills}/setup-discord-notifications"
check "setup-discord-notifications declara su name" grep -qx "name: setup-discord-notifications" "${sd}/SKILL.md"
sacm="${skills}/setup-auto-configure-models"
check "setup-auto-configure-models trae el script" test -f "${sacm}/scripts/setup-auto-configure-models.mjs"
check "configure-models trae post-apm-apply" test -f "${skills}/configure-models/scripts/post-apm-apply.mjs"
check "setup-auto-configure-models trae una description en español" bash -c "$(declare -f frontmatter); frontmatter '${sacm}/SKILL.md' | grep -qE '^description: .*(Activa|Úsala)'"

check "setup-discord-notifications trae una description en español" bash -c "$(declare -f frontmatter); frontmatter '${sd}/SKILL.md' | grep -qE '^description: .*(Activa|Úsala)'"
check "setup-discord-notifications nombra detect" grep -q 'detect' "${sd}/SKILL.md"
check "setup-discord-notifications trae el script y las tres plantillas de workflows" bash -c "test -f '${sd}/scripts/setup-discord-notifications.mjs' && for w in discord-pr-trigger discord-pr-confirmation-trigger discord-pr-publish; do test -f '${sd}/assets/workflows/'\$w.yml || exit 1; done"
check "setup-discord-notifications trae la copia de la acción" test -f "${sd}/assets/discord-pr-notifications/action.yml"
check "apm.yml no declara workflows ni Discord: instalar no activa nada" bash -c "! grep -qiE 'discord|workflows' '${package}/apm.yml'"
check "detect no escribe en el proyecto" bash -c "d=\$(mktemp -d) && git -C \$d init -q && git -C \$d remote add origin https://github.com/acme/app.git && node '${sd}/scripts/setup-discord-notifications.mjs' detect --root \$d >/dev/null 2>&1; [[ -z \$(find \$d -mindepth 1 -not -path '*/.git' -not -path '*/.git/*') ]]"

# setup-compliance: skill instalable con sus plantillas.
sc="${skills}/setup-compliance"
check "setup-compliance declara su name" grep -qx "name: setup-compliance" "${sc}/SKILL.md"
check "setup-compliance trae una description en español" bash -c "$(declare -f frontmatter); frontmatter '${sc}/SKILL.md' | grep -qE '^description: .*(Genera|documentación|Úsala)'"
check "setup-compliance nombra detect y write" bash -c "grep -q 'detect' '${sc}/SKILL.md' && grep -q 'write' '${sc}/SKILL.md'"
for t in ai-act dpia model-card data-card system-card security; do
  check "plantilla ${t} termina con la línea orientativa" bash -c "[[ \"\$(grep -v '^[[:space:]]*\$' '${sc}/assets/${t}.md' | tail -n 1)\" == 'Documento orientativo: no certifica cumplimiento ni es asesoramiento jurídico.' ]]"
  check "plantilla ${t} trae Fuente: y hueco y no dice cumple" bash -c "grep -q '^Fuente:' '${sc}/assets/${t}.md' && grep -qF '> **Hueco:**' '${sc}/assets/${t}.md' && ! grep -qi 'cumple' '${sc}/assets/${t}.md'"
done
check "setup-compliance trae la lista de señales de IA" test -f "${sc}/assets/ai-signals.json"
check "la guía del AI Act cita el CELEX 32024R1689" grep -qF "32024R1689" "${sc}/assets/ai-act-classification.md"
for n in 5 6 50; do
  check "el artículo ${n} del Reglamento de IA está guardado con su CELEX" bash -c "grep -qF 'Artículo ${n}' '${sc}/assets/reglamento-ia/articulo-${n}.md' && grep -qF '32024R1689' '${sc}/assets/reglamento-ia/articulo-${n}.md'"
done
check "el paso del art. 50 cita los apartados 1 a 6 y los dos roles" bash -c "step=\$(sed -n '/^### 5\\. Transparencia/,/^### 6\\./p' '${sc}/assets/ai-act-classification.md'); for a in 50.1 50.2 50.3 50.4 50.5 50.6; do grep -qF \"art. \$a\" <<<\"\$step\" || grep -qF \"\$a)\" <<<\"\$step\" || exit 1; done; grep -qF 'proveedor' <<<\"\$step\" && grep -qF 'responsable del despliegue' <<<\"\$step\""
check "el anexo III del Reglamento de IA está guardado con su CELEX" bash -c "grep -qF 'Anexo III' '${sc}/assets/reglamento-ia/anexo-III.md' && grep -qF '32024R1689' '${sc}/assets/reglamento-ia/anexo-III.md'"
check "el paso 1 recorre las letras a) a h) del art. 5.1 con sus excepciones" bash -c "step=\$(sed -n '/^### 1\\. Prácticas/,/^### 2\\./p' '${sc}/assets/ai-act-classification.md'); for l in a b c d e f g h; do grep -qF -- \"- **\$l)**\" <<<\"\$step\" || exit 1; done; grep -qF 'motivos médicos o de seguridad' <<<\"\$step\" && grep -qF 'hechos objetivos y verificables' <<<\"\$step\""
check "el paso 4 recorre las condiciones a) a d) del art. 6.3 y el registro del 6.4" bash -c "step=\$(sed -n '/^### 4\\. Excepciones/,/^### 5\\./p' '${sc}/assets/ai-act-classification.md'); for l in a b c d; do grep -qF -- \"- **\$l)**\" <<<\"\$step\" || exit 1; done; grep -qF 'art. 49.2' <<<\"\$step\" && grep -qF 'puesta en servicio' <<<\"\$step\" || grep -qF 'ponerlo en servicio' <<<\"\$step\""
check "el paso del art. 50 no se salta en alto riesgo" bash -c "grep -qF 'El paso 5 se evalúa además' '${sc}/assets/ai-act-classification.md' && ! grep -qF 'pasos en este orden y para en el primero' '${sc}/assets/ai-act-classification.md'"

# layered-architecture-guideline: skill, plantilla y precarga; sin verificador de un stack.
lag="${skills}/layered-architecture-guideline"
tpl="${lag}/assets/ARCHITECTURE.template.md"
check "layered-architecture-guideline existe" test -f "${lag}/SKILL.md"
for ref in errors flow-and-validation paradigm-and-signatures tests names-and-folders frameworks; do
  check "layered-architecture-guideline trae references/${ref}.md" test -f "${lag}/references/${ref}.md"
done
check "layered-architecture-guideline trae assets/ARCHITECTURE.template.md" test -f "$tpl"
check "layered-architecture-guideline trae assets/layered-architecture-guide.md" test -f "${lag}/assets/layered-architecture-guide.md"
check "SKILL.md nombra la guía condensada como último recurso" grep -q 'layered-architecture-guide.md' "${lag}/SKILL.md"
check "docs/research no duplica la guía de capas" bash -c "! test -e '${package}/docs/research/arquitectura-en-capas.md'"
for agent in concept-developer code-developer; do
  check "${agent} precarga layered-architecture-guideline" bash -c "$(declare -f frontmatter); frontmatter '${package}/.apm/agents/${agent}.agent.md' | grep -qx '  - layered-architecture-guideline'"
done
for agent in code-tester concept-tester; do
  check "${agent} no precarga layered-architecture-guideline" bash -c "$(declare -f frontmatter); ! frontmatter '${package}/.apm/agents/${agent}.agent.md' | grep -q 'layered-architecture-guideline'"
done
check "la plantilla tiene Herramienta, Comando y R-EST-06 (DEF)" bash -c "grep -q 'Herramienta:' '$tpl' && grep -q 'Comando:' '$tpl' && grep -qF 'R-EST-06 (DEF)' '$tpl'"
check "layered-architecture-guideline no trae scripts ni .cjs de un stack" bash -c "! test -e '${lag}/scripts/check-boundaries.sh' && ! test -e '${lag}/assets/boundaries.typescript.cjs'"
check "SKILL.md no nombra lenguajes ni herramientas concretas" bash -c "! grep -qiE '\\b(rust|nest|php|ruby|spring|django|fastapi|golang|kotlin|python|typescript|javascript)\\b|node\\.js|\\bnpm\\b|dependency-cruiser|depcruise|import-linter|archunit|c#' '${lag}/SKILL.md'"
check "ningún fichero versionado cita check-boundaries.sh ni boundaries.typescript.cjs" bash -c "! git -C '${package}' grep -l -E 'check-boundaries\\.sh|boundaries\\.typescript\\.cjs' -- ':!tests/scripts.test.sh'"
check "la guía condensada define las mismas reglas y etiquetas que la skill" node -e '
  const fs = require("fs");
  const path = require("path");
  const dir = process.argv[1];
  const re = /\*\*(R-[A-Z]{3}-\d{2}) \((INV|DEF|CONV)\)\*\*/g;
  const collect = (files) => {
    const found = new Map();
    const repeated = [];
    for (const file of files) {
      for (const [, id, tag] of fs.readFileSync(file, "utf8").matchAll(re)) {
        if (found.has(id)) repeated.push(id);
        else found.set(id, tag);
      }
    }
    return { found, repeated };
  };
  const refs = fs.readdirSync(path.join(dir, "references")).filter((f) => f.endsWith(".md")).sort().map((f) => path.join(dir, "references", f));
  const skill = collect([path.join(dir, "SKILL.md"), ...refs, path.join(dir, "assets", "ARCHITECTURE.template.md")]);
  const guide = collect([path.join(dir, "assets", "layered-architecture-guide.md")]);
  const problems = [];
  const count = (tag) => [...skill.found.values()].filter((t) => t === tag).length;
  if (count("INV") !== 39 || count("DEF") !== 31 || count("CONV") !== 25) problems.push(`cuentas ${count("INV")}/${count("DEF")}/${count("CONV")} (esperado 39/31/25)`);
  if (skill.repeated.length) problems.push(`definidas dos veces en la skill: ${skill.repeated.join(", ")}`);
  if (guide.repeated.length) problems.push(`definidas dos veces en la guía: ${guide.repeated.join(", ")}`);
  for (const [id, tag] of skill.found) if (guide.found.get(id) !== tag) problems.push(`${id}: skill ${tag}, guía ${guide.found.get(id) ?? "ausente"}`);
  for (const id of guide.found.keys()) if (!skill.found.has(id)) problems.push(`${id}: solo en la guía`);
  if (problems.length) {
    console.error(problems.join("\n"));
    process.exit(1);
  }
' "$lag"
check "la guía condensada repite el texto de las reglas de references" node -e '
  const fs = require("fs");
  const path = require("path");
  const dir = process.argv[1];
  const norm = (s) => s.replace(/\*\*|`|—/g, "").replace(/\s+/g, " ").trim();
  const ruleLines = (file) => fs.readFileSync(file, "utf8").split("\n").filter((l) => /^- \*\*R-[A-Z]{3}-\d{2} \((?:INV|DEF|CONV)\)\*\*/.test(l)).map(norm);
  const refDir = path.join(dir, "references");
  const refLines = fs.readdirSync(refDir).filter((f) => f.endsWith(".md")).sort().flatMap((f) => ruleLines(path.join(refDir, f)).map((l) => [f, l]));
  const guide = new Set(ruleLines(path.join(dir, "assets", "layered-architecture-guide.md")));
  const diff = refLines.filter(([, l]) => !guide.has(l));
  if (diff.length) {
    console.error(diff.map(([f, l]) => `${f}: ${l.slice(0, 70)}…`).join("\n"));
    process.exit(1);
  }
' "$lag"
check "la plantilla contempla varias partes" grep -qF 'varias partes' "$tpl"
check "la plantilla tiene Vocabulario de operaciones y Verbo de lectura" bash -c 'grep -qx "## Vocabulario de operaciones" "$1" && grep -qF "Verbo de lectura:" "$1"' _ "$tpl"
check "R-EST-09 prohíbe nombres genéricos y permite CRUD literal" bash -c 'grep -qE "^\- \*\*R-EST-09 \(DEF\)\*\*.*NO DEBE nombrarse con un verbo sin objeto de negocio.*cuando el negocio tiene un término propio.*\`create\` y \`delete\` con su objeto valen solo si son literalmente la operación del negocio" "$1"' _ "${lag}/references/names-and-folders.md"
check "la guía condensada declara el número real de reglas" node -e '
  const fs = require("fs");
  const text = fs.readFileSync(process.argv[1], "utf8");
  const ids = new Set([...text.matchAll(/\*\*(R-[A-Z]{3}-\d{2}) \((?:INV|DEF|CONV)\)\*\*/g)].map((m) => m[1]));
  const declared = Number((text.match(/^(\d+) reglas\./m) ?? [])[1]);
  if (declared !== ids.size) {
    console.error(`declara ${declared}, define ${ids.size}`);
    process.exit(1);
  }
' "${lag}/assets/layered-architecture-guide.md"
cd_agent="${package}/.apm/agents/concept-developer.agent.md"
check "concept-developer elige intensidad por módulo" bash -c 'grep -qF "Elige la intensidad de cada módulo (o la del proyecto, si no hay módulos) según «Intensidad y variante» de layered-architecture-guideline: ligera si es un CRUD sin reglas de negocio, completa en cuanto hay una; si no está claro y no puedes preguntar, ligera y anotada." "$1" && grep -qF "Lo que no puedas decidir (framework, organización, cómo se entregan los errores de dominio) queda como \`Por decidir\` y va a «Huecos»." "$1" && ! grep -qF "(intensidad, framework" "$1"' _ "$cd_agent"
check "SKILL.md paso 2 imita forma y hueco sin intensidad" bash -c 'grep -qF "imita la forma de los vecinos, no sus incumplimientos" "$1" && grep -qF "Hueco: framework o fronteras." "$1" && ! grep -qF "Hueco: intensidad" "$1" && test "$(wc -w < "$1")" -le 1500' _ "${lag}/SKILL.md"
check "plantilla anota intensidad por módulo" bash -c 'grep -qF "Una línea por módulo (una sola, del proyecto, si no hay módulos), ligera o completa según «Intensidad y variante»." "$1" && grep -qF "\`<módulo>\`: ligera | completa" "$1" && ! grep -qF "Intensidad: Por decidir" "$1"' _ "$tpl"
check "concept-developer usa modules/ solo con varios subdominios y deja la organización como hueco" bash -c 'grep -qF "\`modules/\` solo en ese caso" "$1" && grep -qF "un solo dominio va solo por capa" "$1" && grep -qF "(framework, organización, cómo se entregan" "$1"' _ "$cd_agent"
check "names-and-folders: solo por capa por defecto, módulo con varios subdominios" bash -c 'a=$(grep -n "por defecto): solo por capa" "$1" | head -1 | cut -d: -f1); b=$(grep -n "modules/<módulo>" "$1" | head -1 | cut -d: -f1); test -n "$a" && test -n "$b" && test "$a" -lt "$b" && grep -qF "Varios subdominios con poco en común: por módulo y capa" "$1"' _ "${lag}/references/names-and-folders.md"
check "la plantilla pone solo por capa como default de un dominio" grep -qF "solo por capa si hay un solo dominio" "$tpl"
check "interview-with-repo pregunta dominio o subdominios al crear ARCHITECTURE.md" bash -c 'grep -qF "un solo dominio o varios subdominios con poco en común" "$1" && grep -qF "docs/ARCHITECTURE.md" "$1"' _ "${package}/.apm/skills/interview-with-repo/SKILL.md"
check "R-AGT-03 imita forma no incumplimientos" bash -c 'grep -qE "^\- \*\*R-AGT-03 \(DEF\)\*\*.*Imita la forma, no los incumplimientos de reglas que tengan\." "$1" && test "$(grep -cE "^\- \*\*R-AGT-03 " "$1")" -eq 1' _ "${lag}/assets/layered-architecture-guide.md"
check "grep intensidad sin hueco ni Por decidir" bash -c 'hits=$(git -C "$1" grep -n -i "intensidad" -- .apm) && test -n "$hits" && ! git -C "$1" grep -n -i -E "Intensidad:[[:space:]]*Por decidir|\(intensidad,[[:space:]]*framework|Hueco:[[:space:]]*intensidad" -- .apm' _ "$package"

# =========================================================================
# Cuerpo de la PR en GitHub: un `#N` visible solo en `Closes #` / `Closes #N`.
# check-status avisa si la GitHub CLI es anterior a 2.82.1. Sin red: `gh` de prueba.
# =========================================================================

MANAGE_PR="${skills}/manage-pr/scripts/manage-pr.sh"
CHECK_STATUS="${skills}/check-status/scripts/check-status.sh"

cd "${work}/repo" || exit 1

mkdir -p "${work}/ghfake" "${work}/emptybin"
cat >"${work}/ghfake/gh" <<'GH'
#!/usr/bin/env bash
set -u
log="${FAKE_GH_CALLS_LOG:-/dev/null}"
{
  printf 'CALL'
  for a in "$@"; do printf ' %s' "$a"; done
  printf '\n'
} >>"$log" 2>/dev/null || true

args=("$@")
cmd="${args[0]:-}"
sub="${args[1]:-}"

case "${cmd}${sub:+ $sub}" in
  "pr create") exit 0 ;;
  "pr list") exit 0 ;;
  "pr view")
    if [[ "${FAKE_GH_PR_VIEW_MODE:-ok}" == "fail" ]]; then echo "cannot read remote" >&2; exit 1; fi
    printf '{"number":9,"reviewDecision":"","title":"%s","body":"","isCrossRepository":false}\n' "${FAKE_GH_REMOTE_TITLE:-}"
    exit 0
    ;;
  "api user") echo ada; exit 0 ;;
  "repo view") echo '{"owner":{"login":"owner"},"name":"repo"}'; exit 0 ;;
  "version")
    if [[ "${FAKE_GH_VERSION_MODE:-ok}" == "fail" ]]; then echo "no version" >&2; exit 1; fi
    printf '%s\n' "${FAKE_GH_VERSION_OUTPUT:-gh version 2.82.1}"
    exit 0
    ;;
  "label list") echo ''; exit 0 ;;
  "label create") exit 0 ;;
esac
exit 0
GH
chmod +x "${work}/ghfake/gh"

GHFAKE_BIN="${work}/ghfake"
GH_CALLS="${work}/gh-calls.log"
export FAKE_GH_CALLS_LOG="$GH_CALLS"

reset_ghfake_state() {
  : >"$GH_CALLS"
}

for tool in bash cat dirname basename env git grep sed awk mktemp rm cmp printf tail head sort tr mkdir ln chmod uname node; do
  ln -sf "$(command -v "$tool")" "${work}/emptybin/${tool}" 2>/dev/null || true
done

LP="${skills}/link-pr-to-issue/SKILL.md"
check "link-pr-to-issue usa gh pr edit M --body-file FICHERO" grep -qF 'pr edit M --body-file FICHERO' "$LP"
check "link-pr-to-issue lee gh.sh pr view M --json body --jq .body" grep -qF 'pr view M --json body --jq .body' "$LP"
check "link-pr-to-issue con FORGE_TOKEN del .env (gh.sh)" grep -qF 'FORGE_TOKEN' "$LP"
check "link-pr-to-issue conserva el resto en español" grep -qiF 'español' "$LP"
check "link-pr-to-issue si Closes #N ya está no lo dupliques" grep -qiF 'no lo dupliques' "$LP"
check "link-pr-to-issue Related to #N -> Closes #N" grep -qF 'Related to #N' "$LP"
check "link-pr-to-issue número solo en esa línea Closes" grep -qiF 'El número de la issue solo va en esa línea' "$LP"
check "addCloseIssueReferences conservado" grep -qF 'addCloseIssueReferences' "$LP"
check "addCloseIssueReferences api graphql" grep -qF 'api graphql' "$LP"
check "addCloseIssueReferences issueId" grep -qF 'issueId' "$LP"
check "addCloseIssueReferences pullRequestIds" grep -qF 'pullRequestIds' "$LP"
check "addCloseIssueReferences OWNER" grep -qF 'OWNER' "$LP"
check "addCloseIssueReferences REPO" grep -qF 'REPO' "$LP"
check "addCloseIssueReferences repo view --json owner,name" grep -qF 'repo view --json owner,name' "$LP"
check "la issue no se cierra a mano" grep -qiF 'no la cierra a mano' "$LP"
check "GitLab link-pr-to-issue usa gitlab.mjs mr edit --body-file" bash -c "grep -qF 'gitlab.mjs mr edit M --body-file FICHERO' '$LP'"
check "GitLab link-pr-to-issue no usa addCloseIssueReferences" bash -c "! awk '/#### En GitLab/,/#### Especificación/' '$LP' | grep -qF 'addCloseIssueReferences'"

ER="${skills}/edit-pull-request/SKILL.md"
check "edit-pull-request título con gh pr edit --title" grep -qF 'pr edit N --title' "$ER"
check "edit-pull-request cuerpo con gh pr edit --body-file" grep -qF 'pr edit N --body-file' "$ER"
check "edit-pull-request lee gh pr view N --json body --jq .body" grep -qF 'pr view N --json body --jq .body' "$ER"
check "edit-pull-request Closes #N conservado/repuesto" \
  bash -c "grep -qiF 'repón' '$ER' && grep -qiF 'orquestador' '$ER'"
check "GitLab edit-pull-request usa gitlab.mjs mr edit" \
  bash -c "grep -qF 'gitlab.mjs mr edit N --title' '$ER' && grep -qF 'gitlab.mjs mr edit N --body-file' '$ER'"

# manage-pr (GitHub): un `#N` visible solo en `Closes #` / `Closes #N`.
hpr="${work}/repo"
mpbranch=5-knowledge-add-notes
mptype=knowledge
run_manage_pr() {
  local body=$1 log=$2; shift 2
  : >"$log"
  ( cd "$hpr" && env PATH="${GHFAKE_BIN}:${PATH}" FAKE_GH_CALLS_LOG="$log" \
      "$MANAGE_PR" "$mpbranch" "Add notes" "$body" "$mptype" "$@" )
}

mkdir -p "${work}/pr-body-closes"
# cuerpo aceptado: Closes #; Closes #N; #N en ## Cómo probarlo; comentarios (HTML y dentro de código); bloques de código cercados/código en línea.
printf '## Por qué\n\nCambio.\n\n## Cómo probarlo\n\nReproduce con #42 y revisa.\n' >"${work}/pr-body-closes/como-probarlo.md"
printf '## Por qué\n\nCambio.\n\n<!-- referencia interna #7 -->\n\n<!--\nmulti\n#9\n-->\n\nCloses #\n' >"${work}/pr-body-closes/comentario.md"
printf '## Por qué\n\nCambio.\n\n```\n#123\nCloses #8\n```\n\nTexto con `#99` inline.\n\n<!-- dentro de comentario #5 -->\n\nCloses #\n' >"${work}/pr-body-closes/codigo.md"
printf '## Por qué\n\nCambio.\n\nCloses #\n' >"${work}/pr-body-closes/closes-vacio.md"
printf '## Por qué\n\nCambio.\n\nCloses #31\n' >"${work}/pr-body-closes/closes-num.md"

for f in como-probarlo comentario codigo closes-vacio closes-num; do
  check "manage-pr acepta cuerpo ${f}" run_manage_pr "${work}/pr-body-closes/${f}.md" "${work}/pr-body-closes/${f}.log"
done
# `#N` en `## Cómo probarlo`, comentarios y código aceptado.
check "manage-pr #N en ## Cómo probarlo aceptado" run_manage_pr "${work}/pr-body-closes/como-probarlo.md" "${work}/pr-body-closes/y1.log"
check "manage-pr #N en comentarios aceptado" run_manage_pr "${work}/pr-body-closes/comentario.md" "${work}/pr-body-closes/y2.log"
check "manage-pr #N en código aceptado" run_manage_pr "${work}/pr-body-closes/codigo.md" "${work}/pr-body-closes/y3.log"
check "manage-pr Closes # sin número se mantiene" run_manage_pr "${work}/pr-body-closes/closes-vacio.md" "${work}/pr-body-closes/y4.log"
check "manage-pr Closes #N se acepta y conserva" run_manage_pr "${work}/pr-body-closes/closes-num.md" "${work}/pr-body-closes/y5.log"
check "manage-pr Closes #N conserva el número" grep -qF 'Closes #31' "${work}/pr-body-closes/closes-num.md"

mkcase() { printf '%s' "$2" >"${work}/pr-body-closes/$1.md"; }
mkcase rej-issue $'## Issue\n\nCloses #\n\nEl detalle está en la issue #12.\n'
mkcase rej-issue2 $'## Issue\n\nRelated to #12\n'
mkcase rej-porque $'## Por qué\n\nArregla #12.\n\n## Cómo probarlo\n\nok\n'
mkcase rej-cambiado $'## Qué ha cambiado\n\nToca #12.\n\n## Cómo probarlo\n\nok\n'
mkcase rej-seccion $'## Otra\n\nMira #12\n'
mkcase rej-closes-extra $'Closes #12 más texto\n'
mkcase rej-num $'Nombra la #12 en prosa\n'
mkcase rej-fuera $'<!-- #5 -->\n```\n#6\n```\n\nTexto #7\n'

for c in rej-issue rej-issue2 rej-porque rej-cambiado rej-seccion rej-closes-extra rej-num rej-fuera; do
  log="${work}/pr-body-closes/${c}.log"
  : >"$log"
  out=$( ( cd "$hpr" && env PATH="${GHFAKE_BIN}:${PATH}" FAKE_GH_CALLS_LOG="$log" \
      "$MANAGE_PR" "$mpbranch" "Add notes" "${work}/pr-body-closes/${c}.md" "$mptype" ) 2>&1 )
  st=$?
  check "manage-pr rechaza ${c}" test "$st" -ne 0
  check "manage-pr ${c} no llama gh pr create" bash -c "! grep -q 'pr create' '$log'"
  check "manage-pr ${c} error nombra fichero" bash -c '[[ $1 == *".md"* ]]' _ "$out"
done

# error nombra fichero + línea (base 1).
printf '## Por qué\n\nCambio.\n\nMira #12\n' >"${work}/pr-body-closes/linea.md"
out=$( ( cd "$hpr" && env PATH="${GHFAKE_BIN}:${PATH}" FAKE_GH_CALLS_LOG="${work}/pr-body-closes/linea.log" \
    "$MANAGE_PR" "$mpbranch" "Add notes" "${work}/pr-body-closes/linea.md" "$mptype" ) 2>&1 )
check "manage-pr error nombra fichero" bash -c '[[ $1 == *linea.md* ]]' _ "$out"
check "manage-pr error nombra línea base 1" bash -c '[[ $1 == *linea.md:5* ]]' _ "$out"
check "manage-pr error dice #N solo va en Closes #/Closes #N" bash -c '[[ $1 == *Closes* ]]' _ "$out"

# `Closes #N` no se confunde con `Closes #`.
printf 'Closes #5\n' >"${work}/pr-body-closes/no-confundir.md"
check "Closes #N no se confunde con Closes #" run_manage_pr "${work}/pr-body-closes/no-confundir.md" "${work}/pr-body-closes/y6.log"

# GitLab sigue rechazando cualquier `#N` en el cuerpo.
check "GitLab manage-pr grep -Eq #[0-9] intacto" bash -c "grep -qF \"grep -Eq '#[0-9]'\" '$MANAGE_PR'"

# check-status: aviso si `gh` es anterior a 2.82.1; no cambia el código de salida.
reset_ghfake_state
csrepo="${work}/cs-repo"
mkdir -p "$csrepo"
( cd "$csrepo" && guard && git init -q && git config user.email t@e.com && git config user.name T \
    && echo .env >.gitignore && echo 'GITHUB_TOKEN=token-del-env' >.env && git add .gitignore && git commit -q -m init ) 2>/dev/null

run_cs() { local bin=$1; shift; ( cd "$csrepo" && env PATH="${bin}:${PATH}" FAKE_GH_PR_VIEW_MODE=ok "$@" "$CHECK_STATUS" 2>&1 ); }

# gh version legible <2.82.1 -> aviso no bloqueante; versión instalada + 2.82.1.
status_old=$( run_cs "${work}/ghfake" env FAKE_GH_VERSION_OUTPUT="gh version 2.68.0" ) || true
check "check-status gh version <2.82.1 aviso no bloqueante" bash -c '[[ $1 == *2.68.0* && $1 == *2.82.1* && $1 == *"desactualizado"* ]]' _ "$status_old"
check "check-status gh version <2.82.1 pide actualizar" bash -c '[[ $1 == *"Actualiza gh"* ]]' _ "$status_old"
check "check-status gh version <2.82.1 no bloqueante" bash -c '[[ $1 == *"no bloqueante"* ]]' _ "$status_old"

status_new=$( run_cs "${work}/ghfake" env FAKE_GH_VERSION_OUTPUT="gh version 2.82.1" ) || true
status_unread=$( run_cs "${work}/ghfake" env FAKE_GH_VERSION_MODE=fail ) || true
status_ge=$( run_cs "${work}/ghfake" env FAKE_GH_VERSION_OUTPUT="gh version 2.83.0" ) || true
status_maj=$( run_cs "${work}/ghfake" env FAKE_GH_VERSION_OUTPUT="gh version 3.0.0" ) || true
status_junk=$( run_cs "${work}/ghfake" env FAKE_GH_VERSION_OUTPUT="no hay versión" ) || true

# 2.82.1 sin aviso; >=2.82.1 sin aviso.
check "check-status gh version 2.82.1 sin aviso" bash -c '! [[ $1 == *"no bloqueante"* ]]' _ "$status_new"
check "check-status gh version >=2.82.1 sin aviso (2.83.0)" bash -c '! [[ $1 == *"no bloqueante"* ]]' _ "$status_ge"
check "check-status gh version >=2.82.1 sin aviso (3.0.0)" bash -c '! [[ $1 == *"no bloqueante"* ]]' _ "$status_maj"
# no legible sin aviso.
check "check-status gh version no legible sin aviso (falla)" bash -c '! [[ $1 == *"no bloqueante"* ]]' _ "$status_unread"
check "check-status gh version no legible sin aviso (formato)" bash -c '! [[ $1 == *"no bloqueante"* ]]' _ "$status_junk"
# código de salida sin cambios.
( run_cs "${work}/ghfake" env FAKE_GH_VERSION_OUTPUT="gh version 2.68.0" >/dev/null 2>&1 ); old_exit=$?
( run_cs "${work}/ghfake" env FAKE_GH_VERSION_OUTPUT="gh version 2.82.1" >/dev/null 2>&1 ); new_exit=$?
( run_cs "${work}/ghfake" env FAKE_GH_VERSION_MODE=fail >/dev/null 2>&1 ); unread_exit=$?
check "check-status gh version no cambia el código de salida" test "$old_exit" -eq "$new_exit"
check "check-status gh version no legible no cambia el código de salida" test "$unread_exit" -eq "$new_exit"
# salida sin cambios salvo el aviso.
norm_old=$(printf '%s\n' "$status_old" | grep -v 'no bloqueante')
check "check-status salida sin cambios salvo aviso gh version" test "$norm_old" = "$status_new"

status_nogh=$( ( cd "$csrepo" && env PATH="${work}/emptybin" "$CHECK_STATUS" 2>&1 ) ) || true
check "check-status gh obligatorio" bash -c '[[ $1 == *"no instalado"* && $1 == *"Hace falta"* ]]' _ "$status_nogh"
check "check-status no fija gh 2.82.1 como Hace falta" bash -c '! [[ $1 == *"Hace falta"*"2.82.1"* ]]' _ "$status_nogh"
# no se cambia token/cuenta/gh-requerido ni resto.
check "check-status sigue informando token" bash -c '[[ $1 == *"Token de GitHub"* ]]' _ "$status_new"
check "check-status sigue informando cuenta" bash -c '[[ $1 == *"GitHub CLI"* ]]' _ "$status_new"
check "check-status sigue llegando al final" bash -c '[[ $1 == *"Sin seguimiento"* ]]' _ "$status_new"
check "check-status gh version no cambia GitHub CLI" bash -c '[[ $1 == *"GitHub CLI"* ]]' _ "$status_old"

# no usar gh real: gh falso en PATH.
check "no usar gh real (gh falso en PATH)" test -x "${work}/ghfake/gh"

# En GitLab no hay aviso de versión de `gh`.
check "check-status GitLab no aplica gh version" \
  bash -c "grep -qE 'forge.*github' '$CHECK_STATUS' && ! awk '/forge.*gitlab/,/forge.*github/' '$CHECK_STATUS' | grep -qiF 'no bloqueante'"
check "check-status GitLab no menciona gh version ni 2.82.1" \
  bash -c "! awk '/forge.*gitlab/,/forge.*github/' '$CHECK_STATUS' | grep -qE 'gh version|2\.82\.1'"

# Mismo `gh.sh` y `gitlab.mjs` en las skills de PR.
check "gh.sh idéntico en las skills" bash -c '
  ref='"${skills}/link-pr-to-issue/scripts/gh.sh"'
  for s in link-pr-to-issue edit-pull-request; do cmp -s "$ref" '"${skills}"'/$s/scripts/gh.sh || exit 1; done'
check "gitlab.mjs igual por skill" bash -c '
  ref='"${skills}/link-pr-to-issue/scripts/gitlab.mjs"'
  for s in edit-pull-request manage-pr; do cmp -s "$ref" '"${skills}"'/$s/scripts/gitlab.mjs || exit 1; done'

# Lote: worktree por issue con la rama base abierta en la copia principal.
git init -q --bare -b staging "${work}/lote-origin.git"
git clone -q "${work}/lote-origin.git" "${work}/lote" 2>/dev/null
cd "${work}/lote" || exit 1
git config user.email test@example.com
git config user.name Test
git switch -q -c staging
printf '.env\n.claude/skills/\n.claude/agents/\n.claude/worktrees/\n' >.gitignore
echo '{}' >package-lock.json
mkdir -p .claude
echo '{}' >.claude/launch.json
git add -A
git commit -q -m init
git push -q origin staging
mkdir -p .claude/skills/demo .claude/agents .claude/worktrees/otra
echo skill >.claude/skills/demo/SKILL.md
echo agent >.claude/agents/demo.agent.md
echo copia >.claude/worktrees/otra/fichero
guard
echo 'FORGE_TOKEN=lote' >.env
# Repositorios anidados e ignorados: un worktree de Claude Code y un paquete instalado desde una ruta local.
git init -q .claude/worktrees/anidado
mkdir -p apm_modules/_local
git init -q apm_modules/_local/paquete
echo 'apm_modules/' >>.git/info/exclude
git commit -q --allow-empty -m "chore: advance staging"
git push -q origin staging
git reset -q --hard HEAD~1
branch_sh="${skills}/manage-branch/scripts/manage-branch.sh"
wt="${work}/lote-12"
check "manage-branch --worktree crea el worktree" "$branch_sh" 12 feat lote-uno --worktree
check "el worktree está en la rama de la issue" test "$(git -C "$wt" rev-parse --abbrev-ref HEAD)" = 12-feat-lote-uno
check "la rama del worktree sale de origin/staging" test "$(git -C "$wt" rev-parse HEAD)" = "$(git rev-parse origin/staging)"
check "la copia principal sigue en staging" test "$(git rev-parse --abbrev-ref HEAD)" = staging
check "el worktree tiene las skills de la copia principal" test -f "${wt}/.claude/skills/demo/SKILL.md"
check "el worktree tiene los agentes de la copia principal" test -f "${wt}/.claude/agents/demo.agent.md"
check "el worktree no copia los worktrees de la herramienta" test ! -e "${wt}/.claude/worktrees"
check "el worktree no copia repositorios anidados" test ! -e "${wt}/apm_modules"
check "el worktree no conserva una copia del .env" bash -c "test ! -e '${wt}/.env' || test -L '${wt}/.env'"
guard
echo 'FORGE_TOKEN=lote-actualizado' >.env
check "el worktree lee el .env actualizado" bash -c "cd '${wt}' && source '${skills}/check-status/scripts/gh.sh' && load_github_token && test \"\$GH_TOKEN\" = lote-actualizado"
check "el worktree queda sin cambios" test -z "$(git -C "$wt" status --porcelain)"
check "manage-branch --worktree dice el comando de las dependencias" bash -c "'$branch_sh' 13 fix lote-dos --worktree | grep -qx 'Dependencias: npm ci'"
check "manage-branch --worktree con la rama ya en un worktree sale con 0" bash -c "'$branch_sh' 12 feat lote-uno --worktree | grep -qx \"Worktree: \$(cd '$wt' && pwd -P)\""
mkdir "${work}/lote-14"
check "manage-branch --worktree rechaza una ruta ocupada" bash -c "! '$branch_sh' 14 feat lote-tres --worktree 2>/dev/null"
check "manage-branch --worktree=RUTA usa esa ruta" "$branch_sh" 15 docs lote-cuatro "--worktree=${work}/lote-otra"
check "el worktree de --worktree=RUTA está en su rama" test "$(git -C "${work}/lote-otra" rev-parse --abbrev-ref HEAD)" = 15-docs-lote-cuatro
check "manage-branch --worktree= sin ruta falla" bash -c "! '$branch_sh' 16 feat lote-cinco --worktree= 2>/dev/null"
cd "$wt" || exit 1
check "pull-changes en un worktree sale con 0 con staging abierta en otro" bash -c "'$pull' | grep -q 'staging está abierta en otro worktree'"
check "pull-changes no mueve staging abierta en otro worktree" test "$(git rev-parse staging)" = "$(git rev-parse origin/staging~1)"
check "pull-changes --simple en un worktree falla con staging abierta en otro" bash -c "! '$pull' --simple 2>/dev/null"
cd "${work}/lote" || exit 1
check "pull-changes en la copia principal sigue adelantando staging" "$pull"
check "staging queda en origin/staging" test "$(git rev-parse staging)" = "$(git rev-parse origin/staging)"

real_git=$(command -v git)
mkdir -p "${work}/git-env"
cat >"${work}/git-env/git" <<GIT
#!/usr/bin/env bash
case "\$1" in
  fetch|push) echo "\$1 prompt=\${GIT_TERMINAL_PROMPT:-} ssh=\${GIT_SSH_COMMAND:-}" >>"\$FAKE_GIT_ENV" ;;
esac
exec "$real_git" "\$@"
GIT
chmod +x "${work}/git-env/git"
export FAKE_GIT_ENV="${work}/git-env.log"
for script in manage-branch pull-changes launch-push setup-simple-mode; do
  check "${script} desactiva las preguntas de git" grep -qx 'export GIT_TERMINAL_PROMPT=0' "${skills}/${script}/scripts/${script}.sh"
done
: >"$FAKE_GIT_ENV"
env -u GIT_SSH_COMMAND PATH="${work}/git-env:${PATH}" "$pull" >/dev/null 2>&1
check "pull-changes hace fetch sin preguntas" grep -qx 'fetch prompt=0 ssh=ssh -o BatchMode=yes' "$FAKE_GIT_ENV"
: >"$FAKE_GIT_ENV"
GIT_SSH_COMMAND="ssh -i propia" PATH="${work}/git-env:${PATH}" "$pull" >/dev/null 2>&1
check "pull-changes respeta el GIT_SSH_COMMAND de la persona" grep -qx 'fetch prompt=0 ssh=ssh -i propia' "$FAKE_GIT_ENV"
: >"$FAKE_GIT_ENV"
git config core.sshCommand "ssh -i configurada"
env -u GIT_SSH_COMMAND PATH="${work}/git-env:${PATH}" "$pull" >/dev/null 2>&1
git config --unset core.sshCommand
check "pull-changes respeta el core.sshCommand de la persona" grep -qx 'fetch prompt=0 ssh=' "$FAKE_GIT_ENV"
: >"$FAKE_GIT_ENV"
(cd "$wt" && env -u GIT_SSH_COMMAND PATH="${work}/git-env:${PATH}" "${skills}/launch-push/scripts/launch-push.sh" >/dev/null 2>&1)
check "launch-push sube sin preguntas" grep -qx 'push prompt=0 ssh=ssh -o BatchMode=yes' "$FAKE_GIT_ENV"
: >"$FAKE_GIT_ENV"
env -u GIT_SSH_COMMAND PATH="${work}/git-env:${PATH}" "$branch_sh" 17 feat sin-preguntas >/dev/null 2>&1
check "manage-branch hace fetch sin preguntas" grep -qx 'fetch prompt=0 ssh=ssh -o BatchMode=yes' "$FAKE_GIT_ENV"
git switch -q staging
check "manage-branch --worktree=RUTA acepta una ruta que empieza por guion" "$branch_sh" 18 feat ruta-guion "--worktree=-guion"
check "el worktree de la ruta con guion está en su rama" test "$(git -C "${work}/lote/-guion" rev-parse --abbrev-ref HEAD)" = 18-feat-ruta-guion


# install-git-hooks: los cuatro hooks (commit-msg, pre-commit, post-commit y post-merge) en un
# repositorio desechable con las skills instaladas.
# Sin la config global de git: un core.hooksPath de la persona no puede cambiar el resultado.
export GIT_CONFIG_GLOBAL=/dev/null GIT_CONFIG_NOSYSTEM=1
installer="${skills}/commit-changes/scripts/install-git-hooks.sh"
hooks_repo="${work}/hooks-repo"
git clone -q "${work}/origin.git" "$hooks_repo" 2>/dev/null
mkdir -p "${hooks_repo}/.claude/skills" "${hooks_repo}/.agents/skills"
cp -R "${skills}/commit-changes" "${hooks_repo}/.claude/skills/commit-changes"
cp -R "${skills}/check-status" "${hooks_repo}/.claude/skills/check-status"
cd "$hooks_repo" || exit 1
git config user.email test@example.com
git config user.name Test
hooks_installer=".claude/skills/commit-changes/scripts/install-git-hooks.sh"
hooks_status() { .claude/skills/check-status/scripts/check-status.sh 2>/dev/null | grep '^Hooks de git:'; }

check "check-status dice Hooks de git: faltan antes de instalar" test "$(hooks_status)" = "Hooks de git: faltan"
check "install-git-hooks instala los cuatro hooks" bash -c "bash '$hooks_installer' && test -x .git/hooks/commit-msg && test -x .git/hooks/pre-commit && test -x .git/hooks/post-commit && test -x .git/hooks/post-merge"
check "los hooks llevan la marca del paquete en la línea 2" bash -c "for h in commit-msg pre-commit post-commit post-merge; do test \"\$(sed -n 2p .git/hooks/\$h)\" = '# delivery-workflow: git hook' || exit 1; done"
hooks_sum=$(cat .git/hooks/commit-msg .git/hooks/pre-commit .git/hooks/post-commit .git/hooks/post-merge | shasum)
hooks_again=$(bash "$hooks_installer")
check "install-git-hooks otra vez no cambia nada" test "$(cat .git/hooks/commit-msg .git/hooks/pre-commit .git/hooks/post-commit .git/hooks/post-merge | shasum)" = "$hooks_sum"
check "install-git-hooks otra vez dice que ya está instalado" bash -c '[[ $(grep -c "ya instalado" <<<"$1") -eq 4 ]]' _ "$hooks_again"
check "check-status dice Hooks de git: instalados después" test "$(hooks_status)" = "Hooks de git: instalados"
check "install-git-hooks no deja temporales en la carpeta de hooks" bash -c '! ls .git/hooks | grep -v "\.sample$" | grep -qE "^(commit-msg|pre-commit|post-commit|post-merge)\."'

# Un hook del paquete que ya no coincide con el actual: --status lo dice y la instalación lo reescribe.
hooks_current=$(cat .git/hooks/commit-msg)
printf '# versión antigua\n' >>.git/hooks/commit-msg
check "--status dice desactualizados con un hook del paquete distinto del actual" test "$(bash "$hooks_installer" --status)" = desactualizados
check "check-status dice Hooks de git: desactualizados" test "$(hooks_status)" = "Hooks de git: desactualizados"
check "la instalación reescribe el hook desactualizado" bash -c "bash '$hooks_installer' | grep -q '^commit-msg: actualizado' && test \"\$(cat .git/hooks/commit-msg)\" = \"\$1\"" _ "$hooks_current"
check "tras reescribirlo, --status dice instalados" test "$(bash "$hooks_installer" --status)" = instalados
chmod -x .git/hooks/pre-commit
check "un hook del paquete sin permiso de ejecución está desactualizado" test "$(bash "$hooks_installer" --status)" = desactualizados
bash "$hooks_installer" >/dev/null
check "la instalación devuelve el permiso de ejecución" test -x .git/hooks/pre-commit

# Paso 2: el mensaje.
check "commit-msg rechaza un mensaje mal formado" bash -c "! git commit -q --allow-empty -m 'Arreglo cosas.' 2>/dev/null"
bad_commit=$(git commit -q --allow-empty -m "Arreglo cosas." 2>&1)
check "commit-msg no crea el commit rechazado" test "$(git log --oneline | grep -c 'Arreglo')" -eq 0
check "commit-msg repite el mensaje de check-commit" grep -q "^El commit no es un Conventional Commit: Arreglo cosas\.$" <<<"$bad_commit"
check "commit-msg dice los tipos válidos" grep -q "Tipos: feat, fix" <<<"$bad_commit"
check "commit-msg deja pasar un mensaje válido" git commit -q --allow-empty -m "fix: handle empty titles"
check "commit-msg ignora las líneas de comentario" git commit -q --allow-empty -m "fix: keep the title" -m "# comentario sin tipo"
check "commit-msg deja pasar un fixup!" git commit -q --allow-empty -m "fixup! fix: handle empty titles"
check "commit-msg deja pasar un squash!" git commit -q --allow-empty -m "squash! fix: handle empty titles"
git switch -q -c hooks-merge
git commit -q --allow-empty -m "feat: add a branch commit"
git switch -q -
git commit -q --allow-empty -m "fix: add a base commit"
check "commit-msg no comprueba un commit de merge" git merge -q --no-ff hooks-merge -m "Merge branch hooks-merge"

# Paso 3: el .env.
guard
echo valor-privado-9f3 >.env
mkdir -p sub
echo valor-privado-9f3 >sub/.env
env_commit=$(git add -f .env && git commit -q -m "chore: add env" 2>&1)
check "pre-commit rechaza el .env" test -n "$env_commit"
check "pre-commit nombra el .env" grep -qx "  \.env" <<<"$env_commit"
check "pre-commit nunca escribe el contenido" bash -c '! grep -q "valor-privado-9f3" <<<"$1"' _ "$env_commit"
git reset -q
env_commit=$(git add -f sub/.env && git commit -q -m "chore: add env" 2>&1)
check "pre-commit rechaza un .env en una carpeta" grep -qx "  sub/\.env" <<<"$env_commit"
git reset -q
echo ejemplo >.env.example
echo ejemplo >.env.local.example
echo ejemplo >.env.sample
git add .env.example .env.local.example .env.sample
check "pre-commit deja pasar .env.example y parecidos" git commit -q -m "chore: add env examples"
guard
rm -f .env sub/.env

# Pasos 4 y 5 en repositorios aparte: un hook propio y core.hooksPath.
own_repo="${work}/hooks-own"
git clone -q "${work}/origin.git" "$own_repo" 2>/dev/null
mkdir -p "${own_repo}/.agents/skills"
cp -R "${skills}/commit-changes" "${own_repo}/.agents/skills/commit-changes"
cd "$own_repo" || exit 1
git config user.email test@example.com
git config user.name Test
printf '#!/bin/sh\necho hook-propio\n' >.git/hooks/pre-commit
chmod +x .git/hooks/pre-commit
own_before=$(cat .git/hooks/pre-commit)
own_out=$(bash .agents/skills/commit-changes/scripts/install-git-hooks.sh)
check "con un pre-commit propio, no lo toca" test "$(cat .git/hooks/pre-commit)" = "$own_before"
check "con un pre-commit propio, escribe la línea para encadenarlo" grep -q -- '--run pre-commit "\$@"' <<<"$own_out"
check "con un pre-commit propio, instala el commit-msg" test -x .git/hooks/commit-msg
check "con un pre-commit propio, el estado es otro gestor" test "$(bash .agents/skills/commit-changes/scripts/install-git-hooks.sh --status)" = "otro gestor"
git commit -q --allow-empty -m "chore: with own hook" >/dev/null 2>&1
bad_own=$(git commit -q --allow-empty -m "Sin tipo." 2>&1)
check "con skills en .agents/skills, commit-msg también rechaza" grep -q "^El commit no es un Conventional Commit" <<<"$bad_own"
chain=$(sed -n 's/^  \(if \[ -f .*\)$/\1/p' <<<"$own_out")
printf '#!/bin/sh\n%s\n' "$chain" >.git/hooks/pre-commit
check "el hook propio encadenado cuenta como instalado" test "$(bash .agents/skills/commit-changes/scripts/install-git-hooks.sh --status)" = instalados

# Hooks propios de post-commit y post-merge: tampoco se pisan, y sus líneas de encadenado pasan
# lo que git les dé (post-commit) y el indicador de squash (post-merge), como commit-msg pasa el fichero.
printf '#!/bin/sh\necho hook-propio-post\n' >.git/hooks/post-commit
printf '#!/bin/sh\necho hook-propio-merge\n' >.git/hooks/post-merge
chmod +x .git/hooks/post-commit .git/hooks/post-merge
own_post_before=$(cat .git/hooks/post-commit)
own_merge_before=$(cat .git/hooks/post-merge)
own_out2=$(bash .agents/skills/commit-changes/scripts/install-git-hooks.sh)
check "con un post-commit propio, no lo toca" test "$(cat .git/hooks/post-commit)" = "$own_post_before"
check "con un post-merge propio, no lo toca" test "$(cat .git/hooks/post-merge)" = "$own_merge_before"
check "con un post-commit propio, escribe la línea para encadenarlo" grep -q -- '--run post-commit "\$@"' <<<"$own_out2"
check "con un post-merge propio, la línea de encadenado pasa el squash" grep -q -- '--run post-merge "\$1"' <<<"$own_out2"
check "con hooks propios de post-commit y post-merge, el estado es otro gestor" test "$(bash .agents/skills/commit-changes/scripts/install-git-hooks.sh --status)" = "otro gestor"
guard
echo secreto >.env
check "la línea de encadenado rechaza el .env" bash -c "git add -f .env && ! git commit -q -m 'chore: add env' 2>/dev/null"
git reset -q
guard
rm -f .env

hp_repo="${work}/hooks-path"
git clone -q "${work}/origin.git" "$hp_repo" 2>/dev/null
mkdir -p "${hp_repo}/.claude/skills"
cp -R "${skills}/commit-changes" "${hp_repo}/.claude/skills/commit-changes"
cd "$hp_repo" || exit 1
git config core.hooksPath .husky
hp_out=$(bash .claude/skills/commit-changes/scripts/install-git-hooks.sh)
check "con core.hooksPath, el script lo dice" grep -q "core.hooksPath" <<<"$hp_out"
check "con core.hooksPath, no escribe .git/hooks/commit-msg" test ! -e .git/hooks/commit-msg
check "con core.hooksPath, no escribe .git/hooks/pre-commit" test ! -e .git/hooks/pre-commit
check "con core.hooksPath, no escribe .git/hooks/post-commit" test ! -e .git/hooks/post-commit
check "con core.hooksPath, no escribe .git/hooks/post-merge" test ! -e .git/hooks/post-merge
check "con core.hooksPath, no crea la carpeta" test ! -e .husky
check "con core.hooksPath, escribe la línea de commit-msg" grep -q -- '--run commit-msg "\$1"' <<<"$hp_out"
check "con core.hooksPath, escribe la línea de post-commit" grep -q -- '--run post-commit "\$@"' <<<"$hp_out"
check "con core.hooksPath, la línea de post-merge pasa el squash" grep -q -- '--run post-merge "\$1"' <<<"$hp_out"
check "con core.hooksPath, el estado es otro gestor" test "$(bash .claude/skills/commit-changes/scripts/install-git-hooks.sh --status)" = "otro gestor"

# Paso 7: un worktree usa los hooks de la carpeta común, y la skill de la copia principal.
cd "$hooks_repo" || exit 1
git worktree add -q "${work}/hooks-wt" -b hooks-wt 2>/dev/null
cd "${work}/hooks-wt" || exit 1
guard
rm -rf .claude .agents
check "en un worktree, la skill se busca en la copia principal" bash -c "! git commit -q --allow-empty -m 'Sin tipo.' 2>/dev/null"
check "en un worktree, un mensaje válido pasa" git commit -q --allow-empty -m "fix: commit from a worktree"
guard
echo secreto >.env
check "en un worktree, el .env se rechaza" bash -c "git add -f .env && ! git commit -q -m 'chore: add env' 2>/dev/null"
git reset -q
guard
rm -f .env
check "en un worktree, install-git-hooks no crea hooks propios" test ! -e "$(git rev-parse --git-dir)/hooks/commit-msg"
mv "${hooks_repo}/.claude" "${hooks_repo}/.claude.off"
check "sin la skill instalada, el commit pasa" git commit -q --allow-empty -m "Sin tipo."
no_skill=$(git commit -q --allow-empty -m "Sin tipo otra vez." 2>&1)
check "sin la skill instalada, avisa por stderr" grep -q "no encuentro commit-changes/scripts/check-commit.sh" <<<"$no_skill"
mv "${hooks_repo}/.claude.off" "${hooks_repo}/.claude"

# Paso 8: post-commit y post-merge reindexan la documentación del proyecto en segundo plano.
# La skill setup-docs-rag instalada, un node doble en el PATH que anota cada llamada y un .docs-rag fingido.
cp -R "${skills}/setup-docs-rag" "${hooks_repo}/.claude/skills/setup-docs-rag"
cd "${hooks_repo}" || exit 1
mkdir -p "${work}/node-bin"
cat >"${work}/node-bin/node" <<'NODE'
#!/usr/bin/env bash
echo "$*" >>"$FAKE_NODE_LOG"
exit 0
NODE
chmod +x "${work}/node-bin/node"
export FAKE_NODE_LOG="${work}/node.log"
nodebin="${work}/node-bin"
espera_log() {
  local archivo=$1 texto=$2 i
  for i in $(seq 1 100); do grep -q "$texto" "$archivo" 2>/dev/null && return 0; sleep 0.1; done
  return 1
}

# Sin RAG no hay línea RAG y ni el commit ni el merge lanzan node (Escenario 7).
: >"$FAKE_NODE_LOG"
check "sin .docs-rag, check-status no escribe línea RAG" bash -c "! .claude/skills/check-status/scripts/check-status.sh --gates 2>/dev/null | grep -q '^RAG del proyecto:'"
PATH="${nodebin}:${PATH}" git commit -q --allow-empty -m "fix: commit without rag"
git switch -q -c rag-branch
PATH="${nodebin}:${PATH}" git commit -q --allow-empty -m "feat: branch for the merge"
git switch -q -
PATH="${nodebin}:${PATH}" git merge -q --no-ff rag-branch -m "Merge branch rag-branch"
check "sin .docs-rag, el commit y el merge no lanzan node" test ! -s "$FAKE_NODE_LOG"

# Con RAG del proyecto: el commit y el merge lanzan node reindex con su disparador (Escenario 8).
mkdir -p .docs-rag
cat >.docs-rag/inventory.json <<'INV'
{
  "collection": "docs_v2_hooks",
  "updated": "hoy",
  "packages": {
    "project:hooks-repo": {
      "package": "hooks-repo",
      "ecosystem": "project",
      "status": "indexed",
      "chunks": 1,
      "files": {}
    }
  }
}
INV
check "con .docs-rag, check-status escribe línea RAG" bash -c ".claude/skills/check-status/scripts/check-status.sh --gates 2>/dev/null | grep -q '^RAG del proyecto: '"
: >"$FAKE_NODE_LOG"
printf '# Demo\n' >README.md
git add README.md
PATH="${nodebin}:${PATH}" git commit -q -m "docs: add the readme"
check "los hooks descartan la salida de node, que ya anota reindex en el log" bash -c "grep -q 'reindex --trigger commit </dev/null >/dev/null 2>&1 &' .git/hooks/post-commit && grep -q 'reindex --trigger merge </dev/null >/dev/null 2>&1 &' .git/hooks/post-merge"
check "post-commit lanza node reindex tras el commit" espera_log "$FAKE_NODE_LOG" 'reindex --trigger commit$'
: >"$FAKE_NODE_LOG"
git switch -q -c rag-merge-branch
PATH="${nodebin}:${PATH}" git commit -q --allow-empty -m "feat: branch for post-merge"
git switch -q -
PATH="${nodebin}:${PATH}" git merge -q --no-ff rag-merge-branch -m "Merge branch rag-merge-branch"
check "post-merge lanza node reindex tras el merge" espera_log "$FAKE_NODE_LOG" 'reindex --trigger merge$'

# Montado con --no-project: no hay paquete project que vigilar, el commit no lanza node (Escenario 7).
cat >.docs-rag/inventory.json <<'INV'
{
  "collection": "docs_v2_hooks",
  "updated": "hoy",
  "packages": {
    "npm:react": {
      "package": "react",
      "ecosystem": "npm",
      "status": "indexed",
      "chunks": 2
    }
  }
}
INV
: >"$FAKE_NODE_LOG"
PATH="${nodebin}:${PATH}" git commit -q --allow-empty -m "fix: no project package"
check "montado con --no-project, el commit no lanza node" test ! -s "$FAKE_NODE_LOG"

# Con node real: el reindexado de verdad decide sin conectar con Qdrant ni con Ollama. El inventario
# conoce el README tal cual está: nada que hacer, y esa decisión se toma antes de sondear ningún
# servicio, esté la máquina como esté (RF-14). El commit termina normal y el log dice por qué se
# saltó (RF-18). Los servicios apagados se prueban con dobles en tests/setup-docs-rag.test.mjs.
digest_readme=$(printf '# Demo\n' | shasum -a 256 | cut -d' ' -f1)
cat >.docs-rag/inventory.json <<INV
{
  "collection": "docs_v2_hooks",
  "updated": "hoy",
  "packages": {
    "project:hooks-repo": {
      "package": "hooks-repo",
      "ecosystem": "project",
      "status": "indexed",
      "chunks": 1,
      "files": {
        "README.md": "$digest_readme"
      }
    }
  }
}
INV
cat >.docs-rag/request.json <<'REQ'
{
  "packages": [
    {
      "package": "hooks-repo",
      "ecosystem": "project",
      "files": [],
      "version": "0",
      "runtime": false
    }
  ]
}
REQ
: >.docs-rag/reindex.log
git commit -q --allow-empty -m "fix: commit with nothing to do"
git commit -q --allow-empty -m "fix: another commit with nothing to do"
check "con nada pendiente, los dos commits terminan normal" test "$(git log --oneline | grep -c 'nothing to do')" -eq 2
check "el log dice que no había nada que reindexar" espera_log ".docs-rag/reindex.log" "saltado: sin cambios"
check "el reindexado no deja nada nuevo en git status" bash -c '! git status --porcelain | grep -q "\.docs-rag"'

# El inventario roto: la línea RAG lo dice, sin sondear nada (determinista con o sin servicios).
printf '{roto' >.docs-rag/inventory.json
check "con el inventario roto, la línea RAG lo dice" bash -c ".claude/skills/check-status/scripts/check-status.sh --gates 2>/dev/null | grep -q '^RAG del proyecto: no se pudo comprobar'"
sleep 1

cd "$package" || exit 1
unset GIT_CONFIG_GLOBAL GIT_CONFIG_NOSYSTEM


echo
if [[ $failures -eq 0 ]]; then
  echo "Todo bien."
else
  echo "${failures} comprobaciones fallidas."
  exit 1
fi
