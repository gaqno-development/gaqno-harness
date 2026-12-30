#!/usr/bin/env node
import { mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { loadAgent, loadAgents, loadSkill } from "./agents.js";
import { renderBoard, recentCommits } from "./board.js";
import { applyConfigToEnv } from "./config.js";
import { assemblePrompt, buildBrief } from "./brief.js";
import { JiraRestTracker, jiraConfigFromEnv } from "./jira.js";
import { PROVIDERS, getProvider } from "./providers.js";
import type { RunRecord } from "./types.js";

// Ordem dos declarativos: HARNESS_DIR > ./harness do projeto atual > o
// harness/ que vem no pacote (é o que faz o npx funcionar em qualquer
// máquina, sem projeto local: os agentes de exemplo respondem).
import { existsSync } from "node:fs";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";
const LOCAL_HARNESS = resolve(process.cwd(), "harness");
const PKG_HARNESS = resolve(dirname(fileURLToPath(import.meta.url)), "..", "harness");
const HARNESS_DIR = resolve(process.env.HARNESS_DIR ?? (existsSync(LOCAL_HARNESS) ? LOCAL_HARNESS : PKG_HARNESS));
const RUNS_DIR = resolve(process.env.HARNESS_RUNS_DIR ?? join(process.cwd(), ".harness", "runs"));

function usage(): string {
  return [
    `gaqno-harness — o fluxo do office em CLI`,
    ``,
    `Comandos:`,
    `  agents                       lista os agentes declarativos de harness/agents/`,
    `  providers                    lista os provedores e a disponibilidade de cada um`,
    `  run <agente> "<tarefa>"      executa a tarefa direto no provedor do agente`,
    `  dispatch <agente> "<tarefa>" executa com o brief do office (aceite, evidência, parada)`,
    `  status                       últimos runs registrados em .harness/runs/`,
    `  board [--watch]              a segunda visão: épicos, subagentes, commits e progresso`,
    `  epics                        épicos em andamento associados a você, ao vivo no Jira`,
    `  tracker                      status da integração com o tracker (Jira REST)`,
    `  tracker epic <KEY>           mostra o épico e as issues filhas no Jira`,
    `  connect                      wizard de conexão: valida e salva OpenRouter e Jira`,
    ``,
    `Opções: --dry-run (só mostra o prompt montado), --provider <id> (sobrepõe o do agente), --model <id>, --epic <KEY> (liga o run a um épico)`,
    `Ambiente: HARNESS_DIR (default ./harness), OPENROUTER_API_KEY (provedor openrouter)`,
  ].join("\n");
}

async function execute(mode: "run" | "dispatch", agentName: string, task: string, opts: { dryRun: boolean; provider?: string; model?: string; epic?: string }) {
  const agent = await loadAgent(join(HARNESS_DIR, "agents"), agentName);
  const skillTexts: string[] = [];
  for (const skill of agent.skills) skillTexts.push(await loadSkill(join(HARNESS_DIR, "skills"), skill));
  const body = mode === "dispatch" ? buildBrief(task) : task;
  const prompt = assemblePrompt(agent.prompt, skillTexts, body);
  const provider = getProvider(opts.provider ?? agent.provider);
  const model = opts.model ?? agent.model;

  if (opts.dryRun) {
    console.log(`[dry-run] agente=${agent.name} provider=${provider.id} modelo=${model ?? "(default do provedor)"}\n`);
    console.log(prompt);
    return;
  }

  const availability = await provider.available();
  if (!availability.ok) throw new Error(`Provider ${provider.id} indisponível: ${availability.detail}`);

  const startedAt = new Date();
  const record: RunRecord = {
    id: `${startedAt.toISOString().replace(/[:.]/g, "-")}-${agent.name}`,
    agent: agent.name,
    provider: provider.id,
    model,
    mode,
    epic: opts.epic,
    task,
    startedAt: startedAt.toISOString(),
    durationMs: 0,
    exitCode: 0,
    output: "",
    status: "running",
  };
  await mkdir(RUNS_DIR, { recursive: true });
  const recordPath = join(RUNS_DIR, `${record.id}.json`);
  // O record nasce "running" pra o board/TUI mostrarem progresso ao vivo;
  // o mesmo arquivo é regravado como "done" quando o provedor volta.
  await writeFile(recordPath, JSON.stringify(record, null, 2));
  const result = await provider.run({ prompt, model, cwd: process.cwd() });
  Object.assign(record, {
    durationMs: result.durationMs,
    exitCode: result.exitCode,
    costUsd: result.costUsd,
    output: result.text,
    status: "done" as const,
  });
  await writeFile(recordPath, JSON.stringify(record, null, 2));
  console.log(result.text);
  const cost = result.costUsd !== undefined ? ` · custo US$ ${result.costUsd.toFixed(4)}` : "";
  console.error(`\n[harness] ${agent.name} via ${provider.id} em ${(result.durationMs / 1000).toFixed(1)}s${cost} · record: .harness/runs/${record.id}.json`);
  if (result.exitCode !== 0) process.exitCode = result.exitCode;
}

async function readAllRuns(): Promise<RunRecord[]> {
  try {
    const files = (await readdir(RUNS_DIR)).filter((f) => f.endsWith(".json")).sort();
    const records: RunRecord[] = [];
    for (const f of files) records.push(JSON.parse(await readFile(join(RUNS_DIR, f), "utf8")) as RunRecord);
    return records;
  } catch {
    return [];
  }
}

async function main() {
  const [cmd, ...rest] = process.argv.slice(2);
  const dryRun = rest.includes("--dry-run");
  const optValue = (flag: string) => {
    const i = rest.indexOf(flag);
    return i >= 0 ? rest[i + 1] : undefined;
  };
  const positional = rest.filter((a, i) => !a.startsWith("--") && rest[i - 1] !== "--provider" && rest[i - 1] !== "--model" && rest[i - 1] !== "--epic");

  switch (cmd) {
    case "agents": {
      const agents = await loadAgents(join(HARNESS_DIR, "agents"));
      for (const a of agents) console.log(`${a.name} · provider=${a.provider} · modelo=${a.model ?? "-"} · skills=${a.skills.join(", ") || "-"}`);
      if (!agents.length) console.log("Nenhum agente em harness/agents/.");
      break;
    }
    case "providers": {
      for (const p of Object.values(PROVIDERS)) {
        const a = await p.available();
        console.log(`${p.id} · ${a.ok ? "disponível" : "indisponível"} · ${a.detail}`);
      }
      break;
    }
    case "run":
    case "dispatch": {
      const [agentName, ...taskParts] = positional;
      const task = taskParts.join(" ");
      if (!agentName || !task) throw new Error(`Uso: gaqno-harness ${cmd} <agente> "<tarefa>"`);
      await execute(cmd, agentName, task, { dryRun, provider: optValue("--provider"), model: optValue("--model"), epic: optValue("--epic") });
      break;
    }
    case "board": {
      const load = async () => {
        let epics: import("./epics.js").EpicProgress[] | undefined;
        const tracker = new JiraRestTracker(jiraConfigFromEnv());
        if (tracker.configured().ok) {
          try {
            const { fetchEpicsProgress } = await import("./epics.js");
            epics = await fetchEpicsProgress(tracker);
          } catch {
            epics = undefined; // tracker fora do ar não derruba o quadro local
          }
        }
        return { records: await readAllRuns(), commits: await recentCommits(process.cwd()), epics };
      };
      if (rest.includes("--watch")) {
        const draw = async () => {
          const data = await load();
          console.clear();
          console.log(renderBoard(data.records, data.commits, data.epics));
        };
        await draw();
        setInterval(draw, 3_000);
      } else if (process.stdout.isTTY) {
        const { runTui } = await import("./tui.js");
        await runTui(load);
      } else {
        const data = await load();
        console.log(renderBoard(data.records, data.commits, data.epics));
      }
      break;
    }
    case "epics": {
      const tracker = new JiraRestTracker(jiraConfigFromEnv());
      if (!tracker.configured().ok) throw new Error(`Jira não configurado: ${tracker.configured().detail}. Rode: gaqno-harness connect`);
      const { fetchEpicsProgress, renderEpics } = await import("./epics.js");
      console.log(renderEpics(await fetchEpicsProgress(tracker)));
      break;
    }
    case "connect": {
      const { runConnectWizard } = await import("./connect.js");
      await runConnectWizard();
      break;
    }
    case "tracker": {
      const tracker = new JiraRestTracker(jiraConfigFromEnv());
      if (positional[0] === "epic" && positional[1]) {
        const epic = await tracker.getIssue(positional[1]);
        console.log(`${epic.key} · ${epic.type} · ${epic.status} · ${epic.summary}`);
        for (const child of await tracker.listEpicChildren(positional[1])) {
          console.log(`  ${child.key} · ${child.status} · ${child.summary}`);
        }
      } else {
        const c = tracker.configured();
        console.log(`tracker jira-rest · ${c.ok ? "configurado" : "não configurado"} · ${c.detail}`);
      }
      break;
    }
    case "status": {
      let files: string[] = [];
      try {
        files = (await readdir(RUNS_DIR)).filter((f) => f.endsWith(".json")).sort().reverse();
      } catch {
        console.log("Nenhum run registrado ainda.");
        break;
      }
      for (const f of files.slice(0, 10)) {
        const r = JSON.parse(await readFile(join(RUNS_DIR, f), "utf8")) as RunRecord;
        const cost = r.costUsd !== undefined ? ` · US$ ${r.costUsd.toFixed(4)}` : "";
        console.log(`${r.startedAt} · ${r.agent} via ${r.provider} (${r.mode}) · ${(r.durationMs / 1000).toFixed(1)}s${cost} · exit ${r.exitCode} · ${r.task.slice(0, 60)}`);
      }
      break;
    }
    default:
      console.log(usage());
      if (cmd && cmd !== "--help" && cmd !== "-h") process.exitCode = 1;
  }
}

applyConfigToEnv()
  .then(() => main())
  .catch((err: Error) => {
    console.error(`[harness] erro: ${err.message}`);
    process.exit(1);
  });
