import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { readFile, readdir } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { processAlive } from "../children.js";
import { onPath } from "../path.js";
import type { CaptureResult } from "../providers.js";
import { RunFiles } from "../run-files.js";
import { agentEnv } from "../secrets.js";
import { mend, type Check, type DoctorContext, type Finding } from "./types.js";

export const PACKAGE = "gaqno-development/gaqno-harness";
const REPOSITORY = `https://github.com/${PACKAGE}`;
const LOOKUP_TIMEOUT_MS = 15_000;
const UPDATE_TIMEOUT_MS = 180_000;
const MAX_OUTPUT = 32_000_000;
const VERSION = /\d+\.\d+\.\d+(?:-[\w.]+)?/;
const COMMIT = /^[0-9a-f]{40}/;
const PANEL_SOCKET = /^mcp-(\d+)\.sock$/;

export type Run = (command: string, args: string[], timeoutMs?: number, cwd?: string) => Promise<Pick<CaptureResult, "stdout" | "stderr" | "code">>;

export interface UpdateHost {
  run: Run;
  installed(command: string): Promise<boolean>;
}

const runOutsideAgents: Run = (command, args, timeout = LOOKUP_TIMEOUT_MS, cwd = process.cwd()) =>
  new Promise((resolve, reject) => {
    const child = execFile(command, args, { cwd, timeout, maxBuffer: MAX_OUTPUT, env: { ...agentEnv(), GIT_TERMINAL_PROMPT: "0" } }, (err, stdout, stderr) => {
      if (child.pid === undefined) reject(err);
      else resolve({ stdout, stderr, code: child.exitCode ?? 1 });
    });
    child.stdin?.end();
  });

const realHost: UpdateHost = {
  run: runOutsideAgents,
  installed: onPath,
};

interface Program {
  label: string;
  command: string;
  update: string[];
  registryName?: string;
}

const PROGRAMS: Program[] = [
  { label: "Claude Code", command: "claude", update: ["update"], registryName: "@anthropic-ai/claude-code" },
  { label: "Codex", command: "codex", update: ["update"], registryName: "@openai/codex" },
  { label: "OpenCode", command: "opencode", update: ["upgrade"] },
  { label: "Antigravity", command: "agy", update: ["update"] },
];

const lastLine = (text: string): string => text.trim().split("\n").at(-1) ?? "";

async function succeed(run: Run, command: string, args: string[], timeoutMs?: number, cwd?: string): Promise<string> {
  const { stdout, stderr, code } = await run(command, args, timeoutMs, cwd);
  if (code !== 0) throw new Error(lastLine(stderr) || lastLine(stdout) || `${command} saiu com ${code}`);
  return stdout.trim();
}

const versionOf = async (run: Run, command: string): Promise<string | undefined> => VERSION.exec((await run(command, ["--version"])).stdout)?.[0];

export function isNewer(candidate: string, current: string): boolean {
  const [a, b] = [candidate, current].map((version) => version.split("-")[0].split(".").map(Number));
  const at = a.findIndex((part, i) => part !== b[i]);
  return at >= 0 && a[at] > b[at];
}

async function previewProgram(run: Run, { label, command, registryName }: Program): Promise<Finding[]> {
  if (!registryName) return [];
  const [current, latest] = await Promise.all([versionOf(run, command), succeed(run, "npm", ["view", registryName, "version"])]);
  return current && isNewer(latest, current) ? [{ state: "fixable", title: `${label} ${current} → ${latest}` }] : [];
}

async function updateProgram(run: Run, { label, command, update }: Program): Promise<Finding[]> {
  const before = await versionOf(run, command);
  try {
    await succeed(run, command, update, UPDATE_TIMEOUT_MS);
  } catch (err) {
    return [{ state: "problem", title: `${label} não se atualizou: ${(err as Error).message}`, next: `rode à mão: ${[command, ...update].join(" ")}` }];
  }
  const after = await versionOf(run, command);
  return after && after !== before ? [{ state: "fixed", title: `${label} ${before ?? "?"} → ${after}` }] : [];
}

const working = ({ runsDir }: DoctorContext): number => new RunFiles(runsDir).read().filter(({ status, orphan }) => status === "running" && !orphan).length;

export const programsAreCurrent = ({ run, installed }: UpdateHost = realHost): Check => async (context) => {
  const present = (await Promise.all(PROGRAMS.map(async (program) => ((await installed(program.command)) ? [program] : [])))).flat();
  const busy = working(context);
  const act = context.repair && !busy ? updateProgram : previewProgram;
  const findings = (await Promise.all(present.map((program) => act(run, program).catch((err: Error): Finding[] => [{ state: "problem", title: `${program.label}: não consegui buscar a versão nova (${err.message})` }])))).flat();
  if (!context.repair || !busy) return findings;
  return findings.map((finding) => (finding.state === "fixable" ? { state: "problem", title: finding.title, next: `${busy} agente(s) trabalhando: rode /doctor de novo quando terminarem` } : finding));
};

async function packagedCommit(root: string): Promise<string | undefined> {
  const text = await readFile(join(dirname(root), ".package-lock.json"), "utf8").catch(() => undefined);
  if (!text) return undefined;
  const { packages } = JSON.parse(text) as { packages?: Record<string, { resolved?: string }> };
  return COMMIT.exec(packages?.[`node_modules/${basename(root)}`]?.resolved?.split("#")[1] ?? "")?.[0];
}

async function panelsOpen(socketsDir: string, ignored: number[]): Promise<boolean> {
  const files = await readdir(socketsDir).catch(() => []);
  return files
    .flatMap((file) => PANEL_SOCKET.exec(file)?.[1] ?? [])
    .map(Number)
    .some((pid) => !ignored.includes(pid) && processAlive(pid));
}

export interface PendingUpdate {
  way: "npx" | "clone";
  blocked?: string;
  apply(): Promise<void>;
}

interface UpdateScope {
  socketsDir: string;
  ownPanels?: number[];
  host?: Pick<UpdateHost, "run">;
}

async function updateClone(run: Run, root: string): Promise<void> {
  await succeed(run, "git", ["-C", root, "pull", "--ff-only"], UPDATE_TIMEOUT_MS);
  await succeed(run, "npm", ["install", "--no-audit", "--no-fund"], UPDATE_TIMEOUT_MS, root);
  await succeed(run, "npm", ["run", "build"], UPDATE_TIMEOUT_MS, root);
}

async function pendingClone(root: string, latest: string, run: Run, { socketsDir, ownPanels = [] }: UpdateScope): Promise<PendingUpdate | undefined> {
  const git = (...args: string[]) => run("git", ["-C", root, ...args]);
  if ((await git("merge-base", "--is-ancestor", latest, "HEAD")).code === 0) return undefined;
  const [branch, changes] = [await git("symbolic-ref", "--short", "-q", "HEAD"), await git("status", "--porcelain")];
  const update = { way: "clone" as const, apply: () => updateClone(run, root) };
  if (branch.code !== 0 || changes.stdout.trim()) return { ...update, blocked: `${root} tem mudanças suas ou está num commit fixo: atualize esse checkout à mão` };
  if (await panelsOpen(socketsDir, ownPanels)) return { ...update, blocked: "feche os outros painéis abertos e rode o doctor de novo" };
  return update;
}

export async function pendingUpdate(root: string, scope: UpdateScope): Promise<PendingUpdate | undefined> {
  const { run } = scope.host ?? realHost;
  const isClone = existsSync(join(root, ".git"));
  const current = isClone ? undefined : await packagedCommit(root);
  if (!isClone && !current) return undefined;
  const latest = COMMIT.exec(await succeed(run, "git", ["ls-remote", REPOSITORY, "HEAD"]))?.[0];
  if (!latest) throw new Error("o repositório não respondeu a versão atual");
  if (isClone) return pendingClone(root, latest, run, scope);
  return current === latest ? undefined : { way: "npx", apply: async () => {} };
}

const NEW_VERSION = "há uma versão nova do harness";

export const harnessIsCurrent = (root: string, { host = realHost, openPanel }: { host?: Pick<UpdateHost, "run">; openPanel?: number } = {}): Check => async (context) => {
  const update = await pendingUpdate(root, { socketsDir: context.socketsDir, host, ownPanels: openPanel ? [openPanel] : [] });
  if (!update) return [];
  if (update.blocked) return [{ state: "problem", title: NEW_VERSION, next: update.blocked }];
  if (openPanel) return [{ state: context.repair ? "fixed" : "fixable", title: "versão nova do harness, que entra ao reiniciar o painel" }];
  if (update.way === "npx") return [{ state: "problem", title: NEW_VERSION, next: `feche e abra de novo com npx ${PACKAGE}: ele baixa a nova sozinho` }];
  return [await mend(context, "harness atualizado para a versão nova", NEW_VERSION, update.apply)];
};
