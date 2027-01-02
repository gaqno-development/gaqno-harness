const WSL_FOLDER = /\\\\wsl(\.localhost|\$)\\/i;

/**
 * O Node do Windows chamado de dentro do WSL: instala e procura programas no
 * sistema errado e perde a pasta atual, que o cmd troca pela do Windows.
 */
export function windowsNodeInWsl(platform: NodeJS.Platform = process.platform, env: NodeJS.ProcessEnv = process.env, cwd = process.cwd()): boolean {
  return platform === "win32" && [cwd, env.INIT_CWD, env.PATH ?? env.Path].some((value) => WSL_FOLDER.test(value ?? ""));
}

export const WINDOWS_NODE_IN_WSL = [
  "Este terminal é do WSL, mas o Node que abriu o harness é o do Windows.",
  "Instale o Node dentro do WSL, abra um terminal novo e rode de novo:",
  "  curl -fsSL https://raw.githubusercontent.com/nvm-sh/nvm/v0.40.3/install.sh | bash",
  "  nvm install 22",
  "Para conferir: `which node` não pode começar com /mnt/c.",
].join("\n");
