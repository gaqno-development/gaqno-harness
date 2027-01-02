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

# O comando que instala pacotes neste sistema, sem sudo para quem já é root.
install_command() {
  local sudo=sudo
  [ "$(id -u)" -eq 0 ] && sudo=
  if command -v apt-get >/dev/null; then echo "$sudo apt-get update && $sudo apt-get install -y $*"
  elif command -v dnf >/dev/null; then echo "$sudo dnf install -y $*"
  elif command -v pacman >/dev/null; then echo "$sudo pacman -S --noconfirm $*"
  elif command -v brew >/dev/null; then echo "brew install $*"
  else return 1
  fi
}

require_tools() {
  local missing=() tool command
  for tool in curl git; do
    command -v "$tool" >/dev/null || missing+=("$tool")
  done
  [ ${#missing[@]} -eq 0 ] && return
  command="$(install_command "${missing[@]}")" || fail "falta ${missing[*]}: instale pelo gerenciador de pacotes do sistema"
  confirm "Falta ${missing[*]}. Rodar: $command?" || fail "sem ${missing[*]} não dá para continuar"
  bash -c "$command" </dev/tty || fail "não consegui instalar ${missing[*]}"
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

# O Node do nvm só vale nos próximos terminais se o shell carregar o nvm e a versão padrão servir.
keep_nvm_node() {
  local rc="$HOME/.bashrc" default
  case "${SHELL:-}" in */zsh) rc="$HOME/.zshrc" ;; esac
  if ! grep -qs 'nvm\.sh' "$HOME/.bashrc" "$HOME/.bash_profile" "$HOME/.profile" "$HOME/.zshrc"; then
    printf '\nexport NVM_DIR="%s"\n[ -s "$NVM_DIR/nvm.sh" ] && . "$NVM_DIR/nvm.sh"\n' "$NVM_DIR" >>"$rc"
  fi
  default="$(nvm version default)"
  default="${default#v}"
  [ "${default%%.*}" -ge "$NODE_MAJOR" ] 2>/dev/null || nvm alias default "$NODE_MAJOR" >/dev/null
}

# Dentro de uma função, o bash lê o arquivo inteiro antes de começar: download cortado não roda pela metade.
main() {
  [ "$(uname -s)" = Linux ] || [ "$(uname -s)" = Darwin ] || fail "rode dentro do Linux, do macOS ou do WSL"
  : 2>/dev/null </dev/tty || fail "abra num terminal interativo"
  require_tools
  local from_nvm=
  has_node || {
    from_nvm=1
    { load_nvm && has_node; } || install_node
    keep_nvm_node
  }
  printf '✓ Node %s\n' "$(node --version)"
  npx --yes "$PACKAGE" connect </dev/tty
  local code=$?
  [ -z "$from_nvm" ] || printf '\nDa próxima vez, abra um terminal novo (este ainda não enxerga o Node) e rode:\n  npx gaqno-development/gaqno-harness\n'
  return $code
}

main
