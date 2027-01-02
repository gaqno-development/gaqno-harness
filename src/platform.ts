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
  "Se você já rodou o instalador, este terminal é de antes dele. Abra um novo ou rode:",
  "  source ~/.nvm/nvm.sh && npx gaqno-development/gaqno-harness",
  "Se ainda não rodou, ele instala o Node e abre as conexões:",
  "  curl -fsSL https://raw.githubusercontent.com/gaqno-development/gaqno-harness/master/install.sh | bash",
].join("\n");
