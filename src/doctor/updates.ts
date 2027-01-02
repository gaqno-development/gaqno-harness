import { existsSync } from "node:fs";
import { readFile, readdir } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { processAlive } from "../children.js";
import { onPath } from "../path.js";
import { spawnCapture, type CaptureResult } from "../providers.js";
import { RunFiles } from "../run-files.js";
import { agentEnv } from "../secrets.js";
import { mend, type Check, type DoctorContext, type Finding } from "./types.js";

const REPOSITORY = "https://github.com/gaqno-development/gaqno-harness";
const LOOKUP_TIMEOUT_MS = 15_000;
const UPDATE_TIMEOUT_MS = 180_000;
const VERSION = /\d+\.\d+\.\d+(?:-[\w.]+)?/;
const COMMIT = /^[0-9a-f]{40}/;
const PANEL_SOCKET = /^mcp-(\d+)\.sock$/;

export type Run = (command: string, args: string[], timeoutMs?: number, cwd?: string) => Promise<Pick<CaptureResult, "stdout" | "stderr" | "code">>;

export interface UpdateHost {
  run: Run;
  installed(command: string): Promise<boolean>;
}

const realHost: UpdateHost = {
  run: (command, args, timeoutMs = LOOKUP_TIMEOUT_MS, cwd = process.cwd()) => spawnCapture(command, args, cwd, timeoutMs, undefined, { ...agentEnv(), GIT_TERMINAL_PROMPT: "0" }),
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

async function panelsOpen(socketsDir: string): Promise<boolean> {
  const files = await readdir(socketsDir).catch(() => []);
  return files.flatMap((file) => PANEL_SOCKET.exec(file)?.[1] ?? []).some((pid) => processAlive(Number(pid)));
}

async function updateClone(run: Run, root: string): Promise<void> {
  await succeed(run, "git", ["-C", root, "pull", "--ff-only"], UPDATE_TIMEOUT_MS);
  await succeed(run, "npm", ["install", "--no-audit", "--no-fund"], UPDATE_TIMEOUT_MS, root);
  await succeed(run, "npm", ["run", "build"], UPDATE_TIMEOUT_MS, root);
}

async function cloneIsCurrent(run: Run, root: string, latest: string, context: DoctorContext): Promise<Finding[]> {
  const git = (...args: string[]) => run("git", ["-C", root, ...args]);
  if ((await git("merge-base", "--is-ancestor", latest, "HEAD")).code === 0) return [];
  const title = "há uma versão nova do harness";
  const [branch, changes] = [await git("symbolic-ref", "--short", "-q", "HEAD"), await git("status", "--porcelain")];
  if (branch.code !== 0 || changes.stdout.trim()) return [{ state: "problem", title, next: `${root} tem mudanças suas ou está num commit fixo: atualize esse checkout à mão` }];
  if (await panelsOpen(context.socketsDir)) return [{ state: "problem", title, next: "feche os painéis abertos e rode no terminal: gaqno-harness doctor" }];
  return [await mend(context, "harness atualizado para a versão nova", title, () => updateClone(run, root))];
}

export const harnessIsCurrent = (root: string, { run }: Pick<UpdateHost, "run"> = realHost): Check => async (context) => {
  const isClone = existsSync(join(root, ".git"));
  const current = isClone ? undefined : await packagedCommit(root);
  if (!isClone && !current) return [];
  const latest = COMMIT.exec(await succeed(run, "git", ["ls-remote", REPOSITORY, "HEAD"]))?.[0];
  if (!latest) throw new Error("o repositório não respondeu a versão atual");
  if (isClone) return cloneIsCurrent(run, root, latest, context);
  return current === latest ? [] : [{ state: "problem", title: "há uma versão nova do harness", next: "feche e abra de novo com npx gaqno-development/gaqno-harness: ele baixa a nova sozinho" }];
};
