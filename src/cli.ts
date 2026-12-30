#!/usr/bin/env node
import { mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { loadAgent, loadAgents, loadSkill } from "./agents.js";
import { renderBoard, recentCommits } from "./board.js";
import { applyConfigToEnv } from "./config.js";
import { assemblePrompt, buildBrief } from "./brief.js";
import { JiraRestTracker, jiraConfigFromEnv } from "./jira.js";
import { LOGO, TAGLINE } from "./ascii.js";
import { PROVIDERS, getProvider } from "./providers.js";
import { runAndRecord } from "./run.js";
import { accent, bold, dim, muted, padEndVisible, statusDot } from "./theme.js";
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
    LOGO.split("\n").map((line) => accent(line)).join("\n"),
    ``,
    `  ${bold(TAGLINE)}`,
    ``,
    bold(`Comandos:`),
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
    `  improve <agente> "<tarefa>"  loop do Harness² (Google): propõe variantes do prompt, sonda, compõe e adota a vencedora (--k variantes)`,
    `  work <KEY|título>            pipeline v2: contexto → plano → execução → verificação → aprovação → commit (--agent, --verify, --max-attempts, --budget)`,
    `  runs                         runs v2 e seus estados (queued…done|failed)`,
    `  approve <runId>              aprova um run parado no Approval Gate e commita`,
    `  reject <runId>               rejeita um run parado no Approval Gate`,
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

  const { startSpinner } = await import("./ascii.js");
  const stopSpinner = startSpinner(`${agent.name} via ${provider.id} trabalhando…`);
  const record = await runAndRecord(RUNS_DIR, {
    agent: agent.name,
    provider,
    model,
    mode,
    epic: opts.epic,
    task,
    prompt,
    cwd: process.cwd(),
  });
  stopSpinner();
  console.log(record.output);
  const cost = record.costUsd !== undefined ? ` · custo US$ ${record.costUsd.toFixed(4)}` : "";
  console.error(`\n[harness] ${agent.name} via ${provider.id} em ${(record.durationMs / 1000).toFixed(1)}s${cost} · record: .harness/runs/${record.id}.json`);
  if (record.exitCode !== 0) process.exitCode = record.exitCode;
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
  const positional = rest.filter(
    (a, i) =>
      !a.startsWith("--") &&
      !["--provider", "--model", "--epic", "--k", "--agent", "--verify", "--max-attempts", "--budget", "--message"].includes(rest[i - 1]),
  );

  // Sem comando: a porta de entrada é o wizard — pendências na tela e
  // conexão dos faltantes pelo próprio harness.
  if (!cmd) {
    const { runConnectWizard } = await import("./connect.js");
    await runConnectWizard();
    return;
  }

  switch (cmd) {
    case "agents": {
      const agents = await loadAgents(join(HARNESS_DIR, "agents"));
      for (const a of agents) {
        console.log(`${bold(padEndVisible(a.name, 14))} ${muted("provider")} ${padEndVisible(a.provider, 12)} ${muted("modelo")} ${padEndVisible(a.model ?? "-", 22)} ${muted("skills")} ${a.skills.join(", ") || "-"}`);
      }
      if (!agents.length) console.log("Nenhum agente em harness/agents/.");
      break;
    }
    case "providers": {
      for (const p of Object.values(PROVIDERS)) {
        const a = await p.available();
        console.log(`${statusDot(a.ok ? "ok" : "fail")} ${bold(padEndVisible(p.id, 12))} ${a.ok ? "disponível" : "indisponível"} ${muted(`· ${a.detail}`)}`);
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
    case "improve": {
      const [agentName, ...taskParts] = positional;
      const task = taskParts.join(" ");
      if (!agentName || !task) throw new Error(`Uso: gaqno-harness improve <agente> "<tarefa>" [--k 2]`);
      const agent = await loadAgent(join(HARNESS_DIR, "agents"), agentName);
      const provider = getProvider(optValue("--provider") ?? agent.provider);
      const availability = await provider.available();
      if (!availability.ok) throw new Error(`Provider ${provider.id} indisponível: ${availability.detail}`);
      const { runImprove } = await import("./improve.js");
      const k = Number(optValue("--k") ?? 2);
      console.error(`[harness] improve: propondo ${k} variantes, sondando base + variantes e compondo…`);
      const result = await runImprove({
        agent,
        task,
        k,
        executor: provider,
        improver: provider,
        judge: provider,
        harnessDir: HARNESS_DIR,
        runsDir: RUNS_DIR,
        cwd: process.cwd(),
        epic: optValue("--epic"),
      });
      console.log(
        `improve concluído · variantes sondadas: ${result.variants} · escolha: ${result.choice === "base" ? "base (prompt atual venceu)" : `variante ${result.choice}`} · adotada no arquivo: ${result.adopted ? "sim (backup criado)" : "não"}`,
      );
      if (result.lesson) console.log(`lição registrada: ${result.lesson}`);
      break;
    }
    case "work": {
      const { TraceStore } = await import("./trace.js");
      const { runWork, defaultVerifyRunner } = await import("./loop.js");
      const { defaultCommit, JIRA_KEY } = await import("./commit.js");
      const { createInterface } = await import("node:readline");
      const store = new TraceStore(join(RUNS_DIR, "..", "v2-runs"), join(RUNS_DIR, "..", "traces"));
      const first = positional[0] ?? "";
      const restText = positional.slice(1).join(" ");
      const isKey = JIRA_KEY.test(first);
      const itemKey = isKey ? first : "LOCAL";
      const title = isKey ? restText || first : [first, restText].filter(Boolean).join(" ");
      if (!title) throw new Error(`Uso: gaqno-harness work <KEY|título> [--agent dev] [--verify "npm test"]`);

      // Context Loader: item do board vira contexto do Planner.
      let context = "";
      const tracker = new JiraRestTracker(jiraConfigFromEnv());
      if (isKey && tracker.configured().ok) {
        const issue = await tracker.getIssue(itemKey);
        const children = await tracker.listEpicChildren(itemKey).catch(() => []);
        context = `${issue.key} · ${issue.status} · ${issue.summary}\nFilhas: ${children.map((c) => `${c.key} [${c.status}]`).join(", ") || "nenhuma"}`;
        console.error(`[harness] contexto do board: ${issue.key} · ${issue.summary}`);
      }

      const agentName = optValue("--agent") ?? "dev";
      const agent = await loadAgent(join(HARNESS_DIR, "agents"), agentName);
      const skillTexts: string[] = [];
      for (const skill of agent.skills) skillTexts.push(await loadSkill(join(HARNESS_DIR, "skills"), skill));
      const provider = getProvider(optValue("--provider") ?? agent.provider);
      const availability = await provider.available();
      if (!availability.ok) throw new Error(`Provider ${provider.id} indisponível: ${availability.detail}`);

      const verifyCommands = rest.filter((a, i) => rest[i - 1] === "--verify");
      const effectiveVerify = verifyCommands.length
        ? verifyCommands
        : (await import("node:fs")).existsSync(join(process.cwd(), "package.json"))
          ? ["npm test"]
          : [];

      class DeferApproval extends Error {}
      const approve = async (run: import("./contract.js").HarnessRun) => {
        console.log(`\n── Approval Gate · ${run.itemKey} — ${run.title}`);
        for (const s of run.steps) console.log(`  ${s.status === "ok" ? "✓" : "✗"} ${s.id} · ${String((s.input as { title?: string })?.title ?? "")}`);
        for (const v of run.verifyResults ?? []) console.log(`  verificação: ${v.command} → exit ${v.code}`);
        console.log(`  tokens: ${run.usedTokens}${run.budgetTokens ? `/${run.budgetTokens}` : ""} · custo US$ ${run.usedCostUsd.toFixed(4)} · tentativas: ${run.attempt}/${run.maxAttempts}`);
        if (!process.stdout.isTTY) {
          console.log(`  Sem terminal interativo: o run fica em waiting_approval. Depois: gaqno-harness approve ${run.runId} (ou reject)`);
          throw new DeferApproval();
        }
        const answer = await new Promise<string>((resolve) => {
          const rl = createInterface({ input: process.stdin, output: process.stdout });
          rl.question("[a] aprovar · [e] editar a mensagem do commit · [r] rejeitar: ", (a) => {
            rl.close();
            resolve(a.trim().toLowerCase());
          });
        });
        if (answer === "r") return { decision: "reject" as const };
        if (answer === "e") {
          const message = await new Promise<string>((resolve) => {
            const rl = createInterface({ input: process.stdin, output: process.stdout });
            rl.question("Mensagem do commit: ", (a) => {
              rl.close();
              resolve(a.trim());
            });
          });
          return { decision: "approve" as const, commitMessage: message || undefined };
        }
        return { decision: "approve" as const };
      };

      try {
        const run = await runWork(
          { itemKey, title, maxAttempts: Number(optValue("--max-attempts") ?? 3), budgetTokens: Number(optValue("--budget") ?? 0) },
          {
            planner: provider,
            executor: provider,
            agentPrompt: agent.prompt,
            skills: skillTexts,
            store,
            cwd: process.cwd(),
            verifyCommands: effectiveVerify,
            runVerify: defaultVerifyRunner,
            approve,
            commit: (r, s) => defaultCommit(r, s, { cwd: process.cwd(), tracker: tracker.configured().ok ? tracker : null }),
            context,
          },
        );
        console.log(`\n[harness] run ${run.runId} → ${run.state}${run.diff ? ` · ${run.diff}` : ""} · tokens ${run.usedTokens} · US$ ${run.usedCostUsd.toFixed(4)}`);
        if (run.state === "failed") process.exitCode = 1;
      } catch (err) {
        if (err instanceof DeferApproval) {
          console.log("[harness] run salvo em waiting_approval (snapshot em .harness/v2-runs/).");
        } else {
          throw err;
        }
      }
      break;
    }
    case "runs": {
      const { TraceStore } = await import("./trace.js");
      const store = new TraceStore(join(RUNS_DIR, "..", "v2-runs"), join(RUNS_DIR, "..", "traces"));
      const runs = await store.list();
      if (!runs.length) console.log("Nenhum run v2 ainda. Rode: gaqno-harness work <KEY|título>");
      for (const r of runs.slice(0, 15)) {
        const dot = r.state === "done" ? statusDot("ok") : r.state === "failed" ? statusDot("fail") : statusDot("running");
        console.log(`${dot} ${bold(padEndVisible(r.state, 17))} ${muted(r.runId)} · ${r.itemKey} · ${r.title.slice(0, 48)} ${muted(`· tokens ${r.usedTokens} · US$ ${r.usedCostUsd.toFixed(4)}`)}`);
      }
      break;
    }
    case "approve":
    case "reject": {
      const { TraceStore } = await import("./trace.js");
      const { resumeApproval } = await import("./loop.js");
      const { defaultCommit } = await import("./commit.js");
      const runId = positional[0];
      if (!runId) throw new Error(`Uso: gaqno-harness ${cmd} <runId>`);
      const store = new TraceStore(join(RUNS_DIR, "..", "v2-runs"), join(RUNS_DIR, "..", "traces"));
      const tracker = new JiraRestTracker(jiraConfigFromEnv());
      const run = await resumeApproval(
        runId,
        { decision: cmd === "approve" ? "approve" : "reject", commitMessage: optValue("--message") },
        { store, commit: (r, s) => defaultCommit(r, s, { cwd: process.cwd(), tracker: tracker.configured().ok ? tracker : null }) },
      );
      if (!run) throw new Error(`Run ${runId} não está em waiting_approval (ou não existe).`);
      console.log(`[harness] run ${run.runId} → ${run.state}${run.diff ? ` · ${run.diff}` : ""}`);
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
        const dot = r.status === "running" ? statusDot("running") : statusDot(r.exitCode === 0 ? "ok" : "fail");
        console.log(`${dot} ${muted(r.startedAt)} · ${bold(r.agent)} ${muted(`via ${r.provider} (${r.mode})`)} · ${(r.durationMs / 1000).toFixed(1)}s${cost} ${muted(`· exit ${r.exitCode} ·`)} ${dim(r.task.slice(0, 60))}`);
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
