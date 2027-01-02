import { existsSync } from "node:fs";
import { link, mkdir, readFile, unlink, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

/** Os quadros do Jira que o harness acompanha (`boards.json` no diretório do harness). */
export interface JiraBoard {
  projeto: string;
  /** Como o quadro aparece na tela; sem ele, a chave do projeto. */
  nome?: string;
  /** `epicos`: cada linha é um épico com as filhas. `cards`: o projeto não usa épico, e cada linha é um card. */
  tipo?: "epicos" | "cards";
  /** Filtro próprio, no lugar do padrão (os abertos com você). O projeto continua valendo. */
  jql?: string;
}

/** Um quadro na tela, com o motivo quando ele não pôde ser lido. */
export interface BoardStatus {
  projeto: string;
  nome: string;
  /** A JQL usada na leitura; ausente só quando o quadro nem chegou a ser lido (boards.json inválido). */
  jql?: string;
  error?: string;
}

/** Lê e confere o arquivo; vazio significa o comportamento sem quadros: todos os seus épicos em andamento. */
export function parseBoards(text: string): JiraBoard[] {
  if (!text.trim()) return [];
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    throw new Error("boards.json não é um JSON válido");
  }
  if (!Array.isArray(raw)) throw new Error('boards.json espera uma lista: [{ "projeto": "ABC" }]');
  const seen = new Set<string>();
  return raw.map((item: JiraBoard) => {
    if (!/^[A-Z][A-Z0-9_]*$/.test(item?.projeto ?? "")) throw new Error(`boards.json: "projeto" inválido (${JSON.stringify(item?.projeto)}); use a chave do Jira, como ABC`);
    if (item.tipo && item.tipo !== "epicos" && item.tipo !== "cards") throw new Error(`boards.json: "tipo" de ${item.projeto} deve ser "epicos" ou "cards"`);
    if (seen.has(item.projeto)) throw new Error(`boards.json: ${item.projeto} aparece duas vezes`);
    seen.add(item.projeto);
    return item;
  });
}

export function boardJql(board: JiraBoard): string {
  const mine =
    board.jql ??
    (board.tipo === "cards"
      ? "issuetype not in subTaskIssueTypes() AND statusCategory != Done AND assignee = currentUser()"
      : 'issuetype = Epic AND statusCategory = "In Progress" AND assignee = currentUser()');
  return `project = "${board.projeto}" AND (${mine}) ORDER BY updated DESC`;
}

/** O quadro de um épico ou card sai da chave: vale também para o run local que o Jira não devolveu. */
export const boardOf = (key: string): string => key.slice(0, Math.max(0, key.lastIndexOf("-")));

/** Onde o boards.json mora por usuário: fora do cache do npx, que some a cada versão. */
export const userBoardsPath = (env: NodeJS.ProcessEnv = process.env): string =>
  join(env.XDG_CONFIG_HOME || join(homedir(), ".config"), "gaqno-harness", "boards.json");

/**
 * O texto do boards.json e de onde ele veio. `harnessDir` (o HARNESS_DIR do ambiente) manda;
 * senão vale o arquivo do usuário. Se ele ainda não existe, o primeiro legado encontrado é
 * copiado para lá (o original fica), gravado inteiro de uma vez e sem nunca substituir um que já exista.
 */
export async function readBoardsFile(opts: { harnessDir?: string; userPath: string; legacy: string[] }): Promise<{ text: string; path: string }> {
  if (opts.harnessDir) {
    const path = join(opts.harnessDir, "boards.json");
    return { text: await readFile(path, "utf8").catch(() => ""), path };
  }
  const path = opts.userPath;
  if (!existsSync(path)) {
    const from = opts.legacy.find((p) => existsSync(p));
    if (from) {
      const legacy = await readFile(from);
      const tmp = `${path}.${process.pid}.${Date.now()}.tmp`;
      try {
        await mkdir(dirname(path), { recursive: true });
        await writeFile(tmp, legacy);
        // link no lugar de rename: tão atômico quanto, e falha (EEXIST) em vez de sobrescrever quem gravou antes.
        await link(tmp, path).catch((err: NodeJS.ErrnoException) => { if (err.code !== "EEXIST") throw err; });
      } catch (err) {
        // Sem poder gravar a config (pasta sem permissão, disco sem hardlink...), o legado ainda serve.
        process.stderr.write(`aviso: boards.json não foi copiado para ${path} (${(err as NodeJS.ErrnoException).code ?? (err as Error).message}); lendo ${from}\n`);
        return { text: legacy.toString("utf8"), path: from };
      } finally {
        await unlink(tmp).catch(() => {});
      }
    }
  }
  return { text: await readFile(path, "utf8").catch(() => ""), path };
}
