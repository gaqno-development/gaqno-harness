#!/usr/bin/env bash
# Abre o gaqno-harness numa máquina nova: instala o Node se faltar e vai direto às conexões.
#   curl -fsSL https://raw.githubusercontent.com/gaqno-development/gaqno-harness/master/install.sh | bash
set -o pipefail

NODE_MAJOR=22
NVM_VERSION=v0.40.3
PACKAGE=github:gaqno-development/gaqno-harness

fail() {
  printf '✗ %s\n' "$1" >&2
  exit 1
}

require_tools() {
  local missing=() tool
  for tool in curl git; do
    command -v "$tool" >/dev/null || missing+=("$tool")
  done
  [ ${#missing[@]} -eq 0 ] || fail "falta ${missing[*]}. No Ubuntu: sudo apt update && sudo apt install -y ${missing[*]}"
}

# No WSL, o Node do Windows aparece no PATH em /mnt: ele não serve aqui.
has_node() {
  local node
  node="$(command -v node)" || return 1
  case "$node" in /mnt/*) return 1 ;; esac
  [ "$("$node" -p 'process.versions.node.split(".")[0]')" -ge "$NODE_MAJOR" ] 2>/dev/null
}

load_nvm() {
  export NVM_DIR="${NVM_DIR:-$HOME/.nvm}"
  [ -s "$NVM_DIR/nvm.sh" ] && . "$NVM_DIR/nvm.sh"
}

confirm() {
  local answer
  printf '%s [s/N]: ' "$1" >/dev/tty
  read -r answer </dev/tty
  [[ "$answer" =~ ^[sS] ]]
}

install_node() {
  confirm "Falta o Node $NODE_MAJOR. Instalar agora com o nvm, só para o seu usuário?" || fail "sem o Node $NODE_MAJOR o harness não abre"
  if ! load_nvm; then
    curl -fsSL "https://raw.githubusercontent.com/nvm-sh/nvm/$NVM_VERSION/install.sh" | bash || fail "o nvm não foi instalado"
    load_nvm || fail "o nvm não carregou de $NVM_DIR"
  fi
  nvm install "$NODE_MAJOR" && has_node || fail "o Node $NODE_MAJOR não foi instalado"
}

# Dentro de uma função, o bash lê o arquivo inteiro antes de começar: download cortado não roda pela metade.
main() {
  [ "$(uname -s)" = Linux ] || [ "$(uname -s)" = Darwin ] || fail "rode dentro do Linux, do macOS ou do WSL"
  : 2>/dev/null </dev/tty || fail "abra num terminal interativo"
  require_tools
  has_node || { load_nvm && has_node; } || install_node
  printf '✓ Node %s\n' "$(node --version)"
  npx --yes "$PACKAGE" connect </dev/tty
}

main
