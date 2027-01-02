import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { cp, mkdir, mkdtemp, readFile, rename, rm, writeFile } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { AiMemoryClient, aiMemoryBinary } from "./aimemory.js";
import { memoryDataDir } from "./connections/memory-server.js";
import { discoverPlugins, installPlugin } from "./plugins.js";

/** `deps.json` no diretório do harness: o que ele pode instalar sozinho ao abrir. Só o que está escrito aqui é instalado. */
export interface DepsConfig {
  /** Plugins do Claude Code (nome@marketplace). */
  plugins?: string[];
  aiMemory?: boolean;
}

export interface DepStatus {
  name: string;
  state: "ok" | "falta" | "instalando" | "problema";
  detail: string;
}

export interface DepsHost {
  which(cmd: string): Promise<boolean>;
  plugins(): Promise<string[]>;
  installPlugin(spec: string): Promise<{ ok: boolean; detail: string }>;
  memoryReady(): Promise<boolean>;
  memoryBinary(): Promise<boolean>;
  installMemory(): Promise<string>;
}

/** Versão fixa e conferida: o arquivo baixado só é usado se o sha256 bater. */
const AI_MEMORY = { version: "3.8.4", platforms: { "linux-x64": { file: "ai-memory-linux-x86_64.tar.gz", sha256: "9c48ab632bf1525ff3dd9dbcfd4317542c17767c140389cf85a2715c1886fcb2" } } as Record<string, { file: string; sha256: string }> };

const succeeds = (cmd: string, args: string[]): Promise<boolean> =>
  new Promise((resolve) => {
    const child = spawn(cmd, args, { stdio: "ignore", timeout: 20_000 });
    child.on("error", () => resolve(false));
    child.on("close", (code) => resolve(code === 0));
  });

export function verifySha(data: Uint8Array, expected: string): void {
  const got = createHash("sha256").update(data).digest("hex");
  if (got !== expected) throw new Error(`o arquivo baixado não confere (sha256 ${got.slice(0, 12)}…): nada foi instalado`);
}

/** Baixa o pacote, confere, abre numa pasta temporária e entrega o caminho do programa. */
async function withPackage(use: (binary: string) => Promise<void>): Promise<void> {
  const build = AI_MEMORY.platforms[`${process.platform}-${process.arch}`];
  if (!build) throw new Error(`sem instalação automática para ${process.platform}-${process.arch}: baixe em github.com/akitaonrails/ai-memory/releases`);
  const res = await fetch(`https://github.com/akitaonrails/ai-memory/releases/download/v${AI_MEMORY.version}/${build.file}`, { signal: AbortSignal.timeout(120_000) });
  if (!res.ok) throw new Error(`o download respondeu ${res.status}`);
  const data = new Uint8Array(await res.arrayBuffer());
  verifySha(data, build.sha256);
  const dir = await mkdtemp(join(tmpdir(), "ai-memory-"));
  try {
    await writeFile(join(dir, "pacote.tar.gz"), data);
    if (!(await succeeds("tar", ["-xzf", join(dir, "pacote.tar.gz"), "-C", dir]))) throw new Error("não consegui abrir o pacote");
    await use(await findBinary(dir));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

/** O `ai-memory setup` liga os agentes com os arquivos que vêm no pacote, e os procura nesta pasta. */
const copyHooks = (binary: string, hooks = join(memoryDataDir(), "hooks")): Promise<void> => cp(join(dirname(binary), "hooks"), hooks, { recursive: true });

/** Para quem já tem o programa, mas não os arquivos dos agentes. */
export const installAiMemoryHooks = (hooks?: string): Promise<void> => withPackage((binary) => copyHooks(binary, hooks));

export async function installAiMemory(target = join(homedir(), ".local", "bin", "ai-memory"), hooks?: string): Promise<string> {
  await withPackage(async (binary) => {
    await mkdir(dirname(target), { recursive: true });
    // Grava ao lado e troca de uma vez: quem estiver usando o atual não vê um arquivo pela metade.
    await writeFile(`${target}.novo`, await readFile(binary), { mode: 0o755 });
    await rename(`${target}.novo`, target);
    await copyHooks(binary, hooks);
  });
  return `versão ${AI_MEMORY.version} em ${target}`;
}

async function findBinary(dir: string): Promise<string> {
  const { readdir } = await import("node:fs/promises");
  const hit = (await readdir(dir, { recursive: true, withFileTypes: true })).find((e) => e.isFile() && e.name === "ai-memory");
  if (!hit) throw new Error("o pacote não traz o programa ai-memory");
  return join(hit.parentPath ?? (hit as unknown as { path: string }).path, hit.name);
}

export const realHost = (): DepsHost => ({
  which: (cmd) => succeeds(cmd, ["--version"]),
  plugins: async () => (await discoverPlugins()).flatMap((p) => [p.name, `${p.name}@${p.marketplace}`]),
  installPlugin,
  memoryReady: () => new AiMemoryClient().available(),
  memoryBinary: async () => Boolean(await aiMemoryBinary()),
  installMemory: installAiMemory,
});

/** Confere as dependências e instala as autorizadas, avisando a cada passo. Uma que falha não impede as outras. */
export async function ensureDeps(cfg: DepsConfig, install: boolean, onUpdate: (all: DepStatus[]) => void = () => {}, host: DepsHost = realHost()): Promise<DepStatus[]> {
  const all = new Map<string, DepStatus>();
  const set = (name: string, state: DepStatus["state"], detail: string) => {
    all.set(name, { name, state, detail });
    onUpdate([...all.values()]);
  };
  const attempt = async (name: string, work: () => Promise<string>) => {
    set(name, "instalando", "instalando…");
    await work().then((detail) => set(name, "ok", detail), (err: Error) => set(name, "problema", err.message));
  };
  await Promise.all(
    [["claude", "o provider claude-code depende dele"], ["gh", "as abas Revisor e commits dependem dele"]].map(async ([cmd, why]) => ((await host.which(cmd)) ? set(cmd, "ok", "instalado") : set(cmd, "falta", `não instalado: ${why}`))),
  );
  if (await host.memoryReady()) set("ai-memory", "ok", "conectado");
  else if (await host.memoryBinary()) set("ai-memory", "problema", "instalado, mas o servidor não respondeu ou recusou o acesso");
  else if (install && cfg.aiMemory) await attempt("ai-memory", () => host.installMemory());
  else set("ai-memory", "falta", 'não instalado: ponha "aiMemory": true em deps.json para instalar ao abrir');
  const installed = cfg.plugins?.length ? await host.plugins() : [];
  for (const spec of cfg.plugins ?? []) {
    if (installed.includes(spec)) set(spec, "ok", "instalado");
    else if (install)
      await attempt(spec, async () => {
        const r = await host.installPlugin(spec);
        if (!r.ok) throw new Error(r.detail);
        return "instalado agora; vale para os próximos agentes";
      });
    else set(spec, "falta", "plugin não instalado");
  }
  return [...all.values()];
}

export const DEP_MARK: Record<DepStatus["state"], string> = { ok: "✓", falta: "○", instalando: "…", problema: "!" };
export const renderDeps = (all: DepStatus[]): string => all.map((d) => `${DEP_MARK[d.state]} ${d.name.padEnd(34)} ${d.detail}`).join("\n");
