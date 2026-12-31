#!/usr/bin/env node
import { mkdir, readFile, readdir, stat, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { loadAgent, loadAgents, loadSkill } from "./agents.js";
import { renderBoard, recentCommits } from "./board.js";
import { applyConfigToEnv } from "./config.js";
import { assemblePrompt, buildBrief } from "./brief.js";
import { JiraRestTracker, jiraConfigFromEnv } from "./jira.js";
import { LOGO, TAGLINE } from "./ascii.js";
import { PROVIDERS, getProvider } from "./providers.js";
import { capturedCount, stopCaptured } from "./executor.js";
import type { LiveHub } from "./live.js";
import { cancelRunById, liveRunCount, ownerState, runAndRecord, shutdownRuns, waitClosed } from "./run.js";
import { accent, bold, dim, muted, padEndVisible, statusDot } from "./theme.js";
import { runOutcome, type RunRecord } from "./types.js";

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
/** As perguntas do Maestro que esperam o usuário. */
const QUESTIONS_PATH = join(RUNS_DIR, "..", "perguntas.json");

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
    `  stop <runId>                 cancela um run (mata o processo ou limpa o órfão)`,
    `  reject <runId>               rejeita um run parado no Approval Gate`,
    `  maestro "<mensagem>"         conversa com o Maestro (gere e acompanha todos os épicos; pode despachar)`,
    `  plugins                      os plugins (e mods) do Claude Code instalados nesta máquina`,
    `  plugins marketplace          o catálogo dos marketplaces do Claude Code (instalado × disponível)`,
    `  plugins install <n>@<m>      instala um plugin delegando pro CLI oficial do Claude Code`,
    `  ideias                       as ideias registradas da operação (IDEIAS.md)`,
    `  ideia "<título>" "<obs>"     registra uma ideia com a evidência`,
    `  memory "<busca>"             busca no BRAIN (ai-memory); memory read <path> lê uma página`,
    `  preset list                  os presets disponíveis (pacotes de times/agentes/skills)`,
    `  preset install <nome>        instala um preset no diretório do harness (nunca sobrescreve suas edições)`,
    `  roster                       o prestígio dos agentes, derivado dos runs (10 pts por entrega verificada)`,
    `  boards                       os BoardProviders (Jira, GitHub Projects, …), o ativo e o estado de cada um`,
    `  items                        itens do board ativo, agrupados por status`,
    ``,
    `Opções: --dry-run (só mostra o prompt montado), --provider <id> (sobrepõe o do agente), --model <id>, --epic <KEY> (liga o run a um épico)`,
    `Ambiente: HARNESS_DIR (default ./harness), HARNESS_AUTO_STEPS (passos que o Maestro dá sozinho por mensagem; padrão 5, 0 desliga), OPENROUTER_API_KEY (provedor openrouter)`,
  ].join("\n");
}

async function execute(mode: "run" | "dispatch", agentName: string, task: string, opts: { dryRun: boolean; provider?: string; model?: string; epic?: string; quiet?: boolean; live?: LiveHub; onStart?: () => void; card?: string; cwd?: string }): Promise<RunRecord | undefined> {
  const agent = await loadAgent(join(HARNESS_DIR, "agents"), agentName);
  const skillTexts: string[] = [];
  for (const skill of agent.skills) skillTexts.push(await loadSkill(join(HARNESS_DIR, "skills"), skill));
  const body = mode === "dispatch" ? buildBrief(task) : task;
  const prompt = assemblePrompt(agent.prompt, skillTexts, body);
  const provider = getProvider(opts.provider ?? agent.provider);
  const model = opts.model ?? agent.model;
  // Plugins do Claude Code que o agente declarou no frontmatter: resolve
  // pros diretórios instalados e carrega na sessão via --plugin-dir.
  let pluginDirs: string[] | undefined;
  if (agent.plugins?.length && provider.id === "claude-code") {
    const { discoverPlugins, resolvePluginDirs } = await import("./plugins.js");
    const resolved = resolvePluginDirs(await discoverPlugins(), agent.plugins);
    pluginDirs = resolved.dirs;
    if (resolved.missing.length && !opts.quiet) console.error(`[harness] plugin(s) não instalado(s), seguindo sem: ${resolved.missing.join(", ")}`);
  }

  if (opts.dryRun) {
    console.log(`[dry-run] agente=${agent.name} provider=${provider.id} modelo=${model ?? "(default do provedor)"}\n`);
    console.log(prompt);
    return;
  }

  const availability = await provider.available();
  if (!availability.ok) throw new Error(`Provider ${provider.id} indisponível: ${availability.detail}`);

  // quiet = chamado de dentro da TUI (despacho do Maestro): nada de spinner
  // nem print na tela — quem mostra o trabalho é o board, pelo run record.
  const { startSpinner } = await import("./ascii.js");
  const stopSpinner = opts.quiet ? () => {} : startSpinner(`${agent.name} via ${provider.id} trabalhando…`);
  const record = await runAndRecord(RUNS_DIR, {
    agent: agent.name,
    provider,
    model,
    mode,
    epic: opts.epic,
    card: opts.card,
    task,
    prompt,
    cwd: opts.cwd ?? process.cwd(),
    pluginDirs,
    live: opts.live,
    onStart: opts.onStart,
  });
  stopSpinner();
  // Entrega verificada de um épico vira página no BRAIN (ai-memory),
  // reconstruída dos records — em segundo plano, sem segurar ninguém.
  if (record.epic && record.exitCode === 0) {
    const epic = record.epic;
    void (async () => {
      try {
        const { AiMemoryClient, epicPageBody } = await import("./aimemory.js");
        const client = new AiMemoryClient();
        if (await client.available()) await client.writePage(`harness/epicos/${epic}.md`, epicPageBody(epic, await readAllRuns()));
      } catch {
        // o BRAIN é opcional
      }
    })();
  }
  if (!opts.quiet) {
    console.log(record.output);
    const cost = record.costUsd !== undefined ? ` · custo US$ ${record.costUsd.toFixed(4)}` : "";
    console.error(`\n[harness] ${agent.name} via ${provider.id} em ${(record.durationMs / 1000).toFixed(1)}s${cost} · record: .harness/runs/${record.id}.json`);
    if (record.exitCode !== 0) process.exitCode = record.exitCode;
  }
  return record;
}

async function readAllRuns(): Promise<RunRecord[]> {
  try {
    const files = (await readdir(RUNS_DIR)).filter((f) => f.endsWith(".json")).sort();
    const records: RunRecord[] = [];
    for (const f of files) records.push(JSON.parse(await readFile(join(RUNS_DIR, f), "utf8")) as RunRecord);
    for (const r of records) if (r.status === "running" && ownerState(r) === "dead") r.orphan = true;
    return records;
  } catch {
    return [];
  }
}

let epicsCache: { at: number; epics: import("./epics.js").EpicProgress[] } | undefined;
const childrenCache = new Map<string, { at: number; children: import("./tracker.js").TrackerIssue[] }>();

/** Dados do dashboard (board/TUI): runs locais + commits + épicos do tracker + detalhe do épico aberto. */
async function loadBoardData(view?: { detailKey?: string }): Promise<import("./tui.js").TuiData> {
  let epics: import("./epics.js").EpicProgress[] | undefined;
  const tracker = new JiraRestTracker(jiraConfigFromEnv());
  if (tracker.configured().ok) {
    try {
      const { fetchEpicsProgress } = await import("./epics.js");
      // A TUI recarrega a cada segundo; o tracker, não.
      if (!epicsCache || Date.now() - epicsCache.at > 15_000) epicsCache = { at: Date.now(), epics: await fetchEpicsProgress(tracker) };
      epics = epicsCache.epics;
    } catch {
      epics = undefined; // tracker fora do ar não derruba o quadro local
    }
  }
  const { TraceStore } = await import("./trace.js");
  const v2store = new TraceStore(join(RUNS_DIR, "..", "v2-runs"), join(RUNS_DIR, "..", "traces"));
  const allV2runs = await v2store.list();
  const { boardV2Runs } = await import("./tui/attention.js");
  const v2runs = boardV2Runs(allV2runs, Date.now());
  const { loadConfig } = await import("./config.js");
  const data: import("./tui.js").TuiData = { records: await readAllRuns(), commits: await recentCommits(process.cwd()).catch(() => [] as string[]), epics, v2runs, budgets: (await loadConfig()).budgets, flow: await loadFlow().catch(() => undefined) };
  data.questions = await (await import("./questions.js")).loadQuestions(QUESTIONS_PATH);
  data.ideias = (await import("./ideias.js")).parseIdeias(await readFile(join(HARNESS_DIR, "IDEIAS.md"), "utf8").catch(() => ""));
  if (view?.detailKey) {
    let children: import("./tracker.js").TrackerIssue[] = [];
    const cached = childrenCache.get(view.detailKey);
    if (cached && Date.now() - cached.at < 15_000) {
      children = cached.children;
    } else if (tracker.configured().ok) {
      children = await tracker.listEpicChildren(view.detailKey).catch(() => []);
      childrenCache.set(view.detailKey, { at: Date.now(), children });
    }
    const { epicEvents } = await import("./tui/detail-data.js");
    const keys = new Set([view.detailKey, ...children.map((c) => c.key)]);
    const epicV2 = allV2runs.filter((r) => keys.has(r.itemKey));
    const diff = epicV2.some((r) => r.state === "waiting_approval") ? await workDiff() : undefined;
    data.detail = { children, v2runs: epicV2, diff, events: await epicEvents(v2store, epicV2) };
  }
  return data;
}

let diffCache: { at: number; diff: Promise<import("./tui/detail-data.js").WorkDiff> } | undefined;

/** O diff do diretório de trabalho pra aba [2]; o quadro recarrega a cada 1s e o git não precisa. */
async function workDiff(): Promise<import("./tui/detail-data.js").WorkDiff> {
  const { readWorkDiff } = await import("./tui/detail-data.js");
  if (!diffCache || Date.now() - diffCache.at > 3_000) diffCache = { at: Date.now(), diff: readWorkDiff(process.cwd()) };
  return diffCache.diff;
}

/** Aprova ou rejeita um run parado no gate: o caminho único dos comandos approve/reject e da aba [2] da TUI. */
async function decide(request: import("./tui.js").RunDecision & { commitMessage?: string }): Promise<string> {
  const { TraceStore } = await import("./trace.js");
  const { defaultCommit } = await import("./commit.js");
  const { decideRun } = await import("./tui/detail-data.js");
  const store = new TraceStore(join(RUNS_DIR, "..", "v2-runs"), join(RUNS_DIR, "..", "traces"));
  const tracker = new JiraRestTracker(jiraConfigFromEnv());
  try {
    return await decideRun(request, { store, commit: (r, s) => defaultCommit(r, s, { cwd: process.cwd(), tracker: tracker.configured().ok ? tracker : null }) });
  } finally {
    diffCache = undefined;
  }
}

/**
 * O Maestro da TUI e do comando `maestro`: monta o retrato vivo,
 * conversa pelo provedor do agente maestro e EXECUTA os despachos
 * que ele emitir (pelo caminho normal, registrados como runs).
 */
async function maestroAnswer(
  message: string,
  history: import("./tui.js").ChatEntry[],
  opts?: { background?: boolean; live?: LiveHub; onEvents?: (events: import("./transcript.js").TranscriptEvent[]) => void; onDone?: (record: RunRecord) => void },
): Promise<string> {
  const { agentsContext, askMaestro, buildMaestroContext, logMaestro, resolveTarget, runDispatches, workdirFor } = await import("./maestro.js");
  const agent = await loadAgent(join(HARNESS_DIR, "agents"), "maestro");
  const skillTexts: string[] = [];
  for (const skill of agent.skills) skillTexts.push(await loadSkill(join(HARNESS_DIR, "skills"), skill));
  const provider = getProvider(agent.provider);
  const availability = await provider.available();
  if (!availability.ok) throw new Error(`Maestro indisponível: provedor ${provider.id} — ${availability.detail}`);
  const data = await loadBoardData();
  let context = buildMaestroContext({ epics: data.epics, records: data.records, v2runs: data.v2runs });
  const names = (await loadAgents(join(HARNESS_DIR, "agents"))).map((a) => a.name).filter((name) => name !== agent.name);
  context += agentsContext(names);
  const dirs = await loadWorkdirs();
  context += `\n\nPASTA EM QUE OS AGENTES RODAM: ${Object.entries(dirs).map(([key, dir]) => `${key} em ${dir}`).join("; ") || "nenhuma por épico"}. Os demais rodam em ${process.cwd()}.`;
  try {
    const { loadTeams, teamsContext } = await import("./teams.js");
    const { loadPreset } = await import("./preset.js");
    const teams = await loadTeams(join(HARNESS_DIR, "teams.json"));
    const preset = await loadPreset(HARNESS_DIR);
    context += teamsContext(teams, preset.epicTeamRules, (data.epics ?? []).map((e) => ({ key: e.epic.key, summary: e.epic.summary })));
  } catch {
    // sem preset instalado, o Maestro trabalha só com o board
  }
  try {
    const { discoverPlugins, pluginsContext } = await import("./plugins.js");
    context += pluginsContext(await discoverPlugins());
  } catch {
    // sem plugins do Claude Code, o retrato segue sem o bloco
  }
  try {
    const { AiMemoryClient, memoryContext } = await import("./aimemory.js");
    context += await memoryContext(new AiMemoryClient(), (data.epics ?? []).map((e) => e.epic.key));
  } catch {
    // sem o BRAIN (ai-memory), o Maestro trabalha com a memória local
  }
  try {
    const { parseIdeias, ideiasContext } = await import("./ideias.js");
    const { readFile } = await import("node:fs/promises");
    context += ideiasContext(parseIdeias(await readFile(join(HARNESS_DIR, "IDEIAS.md"), "utf8").catch(() => "")));
  } catch {
    // sem IDEIAS.md, nada a pesar
  }
  const { loadQuestions, questionsContext, updateQuestions } = await import("./questions.js");
  context += questionsContext(await loadQuestions(QUESTIONS_PATH));
  const logPath = join(RUNS_DIR, "..", "maestro.jsonl");
  await logMaestro(logPath, { role: "user", text: message });
  const { reply, actions, ideias, questions } = await askMaestro(message, history, context, { provider, agentPrompt: agent.prompt, skills: skillTexts, onEvents: opts?.onEvents });
  if (opts?.live?.closed) return reply; // a TUI fechou enquanto o Maestro pensava: despacho sem tela não sai
  const notes: string[] = questions.asked.map((q) => `- ❓ ${q.text} (responda aqui, ou com s/n na aba Atenção)`);
  if (questions.asked.length || questions.solved.length) await updateQuestions(QUESTIONS_PATH, questions).catch(() => {});
  if (ideias.length) {
    try {
      const { appendIdeia } = await import("./ideias.js");
      const { readFile, writeFile } = await import("node:fs/promises");
      const path = join(HARNESS_DIR, "IDEIAS.md");
      let md = await readFile(path, "utf8").catch(() => "");
      for (const ideia of ideias.slice(0, 3)) {
        md = appendIdeia(md, ideia);
        notes.push(`- 💡 ideia registrada: ${ideia.titulo}`);
      }
      await writeFile(path, md);
    } catch {
      // registrar ideia nunca quebra a conversa
    }
  }
  notes.push(
    ...(await runDispatches(actions.map((a) => resolveTarget(a, data.epics)), names, async (action) => {
      const cwd = workdirFor(action, dirs);
      if (cwd && !(await stat(cwd).catch(() => undefined))?.isDirectory()) throw new Error(`a pasta ${cwd}, pedida para o card, não existe`);
      const run = (onStart?: () => void) => execute("dispatch", action.agent, action.task, { dryRun: false, epic: action.epic, card: action.card, cwd, quiet: true, live: opts?.live, onStart });
      // Na TUI o despacho não segura a conversa: basta o agente nascer, e o
      // record mostra o resto. Fora dela, a resposta espera o fim do trabalho.
      if (!opts?.background) return void (await run());
      return new Promise<void>((resolve, reject) => void run(resolve).then((record) => (resolve(), record && opts.onDone?.(record)), reject));
    })),
  );
  const full = notes.length ? `${reply}\n\n${notes.join("\n")}`.trim() : reply;
  await logMaestro(logPath, { role: "maestro", text: full });
  return full;
}

/**
 * A linha de comando da TUI (`:`): roda o comando do harness sem sair
 * do dashboard. Comandos comuns executam como processo filho com a
 * saída capturada; o `connect` (wizard interativo) recebe o terminal.
 */
async function tuiCommand(line: string): Promise<import("./tui.js").CommandResult> {
  const { parseCommandLine, isInteractiveCommand, runCaptured } = await import("./executor.js");
  const argv = parseCommandLine(line);
  if (!argv.length) return { output: "" };
  if (argv[0] === "board") return { output: "Você já está no board — é esta tela. Esc volta pra ele." };
  if (isInteractiveCommand(argv)) {
    return {
      interactive: true,
      run: async () => {
        const { spawnSync } = await import("node:child_process");
        spawnSync(process.execPath, [process.argv[1], ...argv], { stdio: "inherit", cwd: process.cwd(), env: process.env });
        return "comando interativo concluído — de volta ao board";
      },
    };
  }
  const result = await runCaptured(process.execPath, [process.argv[1], ...argv]);
  return { output: result.exitCode === 0 ? result.output : `${result.output}\n⚠ saiu com código ${result.exitCode}` };
}

/** A tecla x do detalhe, depois do sim: cancela exatamente o run que a pergunta nomeou. */
async function cancelRun(runId: string): Promise<string> {
  const target = (await readAllRuns()).find((r) => r.id === runId);
  const result = await cancelRunById(RUNS_DIR, runId);
  if (!target || result === "not-found") return `Run ${runId} não encontrado.`;
  if (result === "already-done") return `O run de ${target.agent} já tinha encerrado: nada foi cancelado.`;
  const what = `${target.agent} via ${target.provider}\nTarefa: ${target.task.slice(0, 90)}\nRun: ${runId}`;
  if (result === "orphan-cleaned") return `⛔ Run órfão fechado como cancelado (o processo dono não existe mais): ${what}`;
  const how = result === "requested" ? "O pedido foi pro outro processo do harness que é dono dele." : "Mandei parar; se não sair em alguns segundos, é encerrado à força.";
  return `⛔ Cancelando ${what}\n${how} O run aparece como cancelado quando o agente sair.\nPra retomar: despache de novo pelo Maestro (i) ou pela linha de comando (:).`;
}

/** O canal vivo da TUI aberta neste processo, se houver uma. */
let liveHub: LiveHub | undefined;

/** Nenhum agente sobrevive ao harness: nega os pedidos pendentes e encerra os deste processo e os dos comandos que a TUI abriu. */
async function shutdown(): Promise<number> {
  liveHub?.close();
  const commands = capturedCount();
  const [runs] = await Promise.all([shutdownRuns(), stopCaptured()]);
  return runs + commands;
}

/** Ctrl+C, kill ou terminal fechado: encerra os agentes em ordem. O segundo sinal sai na hora (o SIGKILL dos agentes ainda roda). */
function stopAgentsOnSignals(): void {
  let asked = false;
  for (const [name, code] of [["SIGINT", 130], ["SIGTERM", 143], ["SIGHUP", 129]] as const) {
    process.on(name, () => {
      if (asked) process.exit(code);
      asked = true;
      void shutdown().finally(() => process.exit(code));
    });
  }
}

/** O que a conversa sugere: agentes do harness e arquivos do projeto (os ignorados pelo git ficam fora). */
async function loadCompletion(): Promise<import("./tui/complete.js").CompletionSource> {
  const { execFile } = await import("node:child_process");
  const files = await new Promise<string[]>((done) =>
    execFile("git", ["ls-files", "-z", "--cached", "--others", "--exclude-standard"], { maxBuffer: 32_000_000, timeout: 5_000 }, (err, out) => done(err ? [] : out.split("\0").filter((f) => f && !f.startsWith(".harness/")))),
  );
  const agents = await loadAgents(join(HARNESS_DIR, "agents")).then((list) => list.map((a) => a.name), () => []);
  return { files, agents };
}

/** Os arquivos do run para a árvore do épico; sem commit só entra se ninguém trabalhou na pasta depois dele. */
async function loadFiles(run: RunRecord): Promise<import("./filetree.js").AgentFiles> {
  const { loadAgentFiles } = await import("./filetree.js");
  const { TranscriptReader } = await import("./transcript.js");
  const later = (await readAllRuns()).some((r) => r.cwd === run.cwd && r.startedAt > run.startedAt);
  return loadAgentFiles(run, new TranscriptReader(join(RUNS_DIR, `${run.id}.jsonl`)).read(), run.status === "running" || !later);
}

/** As etapas do time para o diagrama; sem o arquivo, o diagrama segue a ordem em que os agentes apareceram. */
async function loadFlow(): Promise<import("./flow.js").FlowStage[] | undefined> {
  const text = await readFile(join(HARNESS_DIR, "fluxo.json"), "utf8").catch(() => undefined);
  if (text === undefined) return undefined;
  const { parseFlow } = await import("./flow.js");
  return parseFlow(text);
}

let sharedMemory: { at: number; ok: boolean } | undefined;

/** O texto das abas Ideias, Memória e Agentes da TUI. */
async function loadInfo(view: import("./tui/tabs.js").InfoView): Promise<string> {
  const { agentesPage, memoriaPage } = await import("./info.js");
  const agentsPath = join(HARNESS_DIR, "agents");
  const agents = await loadAgents(agentsPath);
  const records = await readAllRuns();
  if (view === "agentes") return agentesPage(agents, records, agentsPath);
  const skillsPath = join(HARNESS_DIR, "skills");
  const names = (await readdir(skillsPath, { withFileTypes: true }).catch(() => [])).filter((e) => e.isDirectory()).map((e) => e.name).sort();
  const skills = await Promise.all(
    names.map(async (name) => {
      const lines = (await loadSkill(skillsPath, name).catch(() => "")).split("\n").map((l) => l.trim()).filter((l) => l && !l.startsWith("#") && !l.startsWith("---"));
      return { name, summary: `${(lines[0] ?? "vazia").slice(0, 160)} (${lines.length} linhas)` };
    }),
  );
  if (!sharedMemory || Date.now() - sharedMemory.at > 60_000) {
    const { AiMemoryClient } = await import("./aimemory.js");
    sharedMemory = { at: Date.now(), ok: await new AiMemoryClient().available() };
  }
  return memoriaPage({ skills, agents, records, dirs: await loadWorkdirs(), shared: sharedMemory.ok, skillsPath });
}

/** Onde cada épico ou card é trabalhado; sem o arquivo, todos rodam na pasta em que o harness abriu. */
async function loadWorkdirs(): Promise<Record<string, string>> {
  return JSON.parse(await readFile(join(HARNESS_DIR, "workdirs.json"), "utf8").catch(() => "{}")) as Record<string, string>;
}

/** Os plugins que o agente do run declara, para a continuação carregar os mesmos. */
async function agentPluginDirs(record: RunRecord): Promise<string[] | undefined> {
  const agent = await loadAgent(join(HARNESS_DIR, "agents"), record.agent).catch(() => undefined);
  if (!agent?.plugins?.length) return undefined;
  const { discoverPlugins, resolvePluginDirs } = await import("./plugins.js");
  return resolvePluginDirs(await discoverPlugins(), agent.plugins).dirs;
}

/** O destino de quem abre o harness: o dashboard TUI (ou o board estático sem TTY). */
async function openDashboard(): Promise<void> {
  if (process.stdout.isTTY) {
    const { runTui } = await import("./tui.js");
    const { LiveHub } = await import("./live.js");
    const { SessionStore, continueRun, withMaestroTranscript } = await import("./tui/session-data.js");
    const { openTranscript } = await import("./transcript.js");
    const live = (liveHub = new LiveHub());
    // Uma transcrição do main por abertura da TUI: é o que o Maestro também lembra da conversa.
    const mainPath = join(RUNS_DIR, "..", "maestro", `${new Date().toISOString().replace(/[:.]/g, "-")}-${process.pid}.jsonl`);
    const mainLog = openTranscript(mainPath);
    const store = new SessionStore(RUNS_DIR, mainPath);
    let agentDone: (record: RunRecord) => void = () => {};
    await runTui(loadBoardData, {
      onMaestro: (message, history, shown) => withMaestroTranscript(mainLog, shown ?? message, (onEvents) => maestroAnswer(message, history, { background: true, live, onEvents, onDone: (record) => agentDone(record) }), shown !== undefined),
      onAgentDone: (listener) => void (agentDone = listener),
      loadInfo,
      loadFiles,
      onAnswered: async (id) => void (await (await import("./questions.js")).updateQuestions(QUESTIONS_PATH, { solved: [id] })),
      onIdeia: async ({ index, titulo, estado }) => {
        const { setIdeiaEstado } = await import("./ideias.js");
        const path = join(HARNESS_DIR, "IDEIAS.md");
        await writeFile(path, setIdeiaEstado(await readFile(path, "utf8"), index, titulo, estado));
      },
      autoSteps: Number(process.env.HARNESS_AUTO_STEPS ?? NaN),
      onCommand: tuiCommand,
      onCancel: cancelRun,
      onDecide: decide,
      liveRuns: () => liveRunCount() + capturedCount(),
      live,
      loadCompletion,
      loadSessions: (open) => store.load(open),
      onSessionMessage: (id, message) => continueRun(RUNS_DIR, id, message, { getProvider, pluginDirs: agentPluginDirs, live }),
    });
    const stopped = await shutdown();
    if (stopped) console.log(`[harness] ${stopped} agente(s) cancelado(s) na saída.`);
  } else {
    const data = await loadBoardData();
    console.log(renderBoard(data.records, data.commits, data.epics));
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

  // Sem comando: wizard primeiro (só o ESSENCIAL — uma IA + o board),
  // depois cai no dashboard TUI. Pendência opcional (outra IA) não
  // segura a entrada: vira uma linha de aviso.
  if (!cmd) {
    const { connectionStatus, essentialsOk, runConnectWizard } = await import("./connect.js");
    const { withSplash } = await import("./ascii.js");
    const { loadConfig } = await import("./config.js");
    const items = await withSplash("verificando conexões…", async () => connectionStatus(await loadConfig()));
    if (!essentialsOk(items) && !process.stdin.isTTY) {
      const { renderStatus } = await import("./connect.js");
      console.log(renderStatus(items));
      console.log("\nFalta o essencial (uma IA + o board). Num terminal interativo, rode: gaqno-harness connect");
      return;
    }
    if (!essentialsOk(items)) {
      await runConnectWizard();
    } else {
      const optional = items.filter((i) => !i.ok);
      console.log(
        optional.length
          ? `Conexões essenciais ok. Opcionais pendentes: ${optional.map((i) => i.label).join(", ")} — resolva com: gaqno-harness connect`
          : "Tudo conectado.",
      );
    }
    await openDashboard();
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
      if (rest.includes("--watch")) {
        const draw = async () => {
          const data = await loadBoardData();
          console.clear();
          console.log(renderBoard(data.records, data.commits, data.epics));
        };
        await draw();
        setInterval(draw, 3_000);
      } else {
        await openDashboard();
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

      // Context Loader: o item do BOARD ATIVO (Jira, GitHub Projects…)
      // vira contexto do Planner.
      let context = "";
      const tracker = new JiraRestTracker(jiraConfigFromEnv());
      const { createBoardProvider, STATUS_LABEL } = await import("./boardprovider.js");
      const { loadConfig } = await import("./config.js");
      const boardProvider = createBoardProvider(await loadConfig());
      if (boardProvider && (isKey || /^#\d+$/.test(first))) {
        const item = await boardProvider.getItem(itemKey === "LOCAL" ? first : itemKey).catch(() => null);
        if (item) {
          context = `${item.key} · ${STATUS_LABEL[item.status]} · ${item.title}${item.url ? ` · ${item.url}` : ""}`;
          console.error(`[harness] contexto do board (${boardProvider.label}): ${item.key} · ${item.title}`);
          if (boardProvider.id === "jira" && isKey) {
            const children = await tracker.listEpicChildren(itemKey).catch(() => []);
            if (children.length) context += `\nFilhas: ${children.map((c) => `${c.key} [${c.status}]`).join(", ")}`;
          }
        }
      }

      const agentName = optValue("--agent") ?? "dev";
      const agent = await loadAgent(join(HARNESS_DIR, "agents"), agentName);
      const skillTexts: string[] = [];
      for (const skill of agent.skills) skillTexts.push(await loadSkill(join(HARNESS_DIR, "skills"), skill));
      // Item rejeitado no gate: o motivo do humano entra no plano e em cada passo da nova tentativa.
      const { lastRejection } = await import("./tui/detail-data.js");
      const rejection = isKey ? await lastRejection(store, itemKey) : undefined;
      if (rejection) {
        const note = `A entrega anterior deste item foi REJEITADA pelo humano. Motivo: ${rejection}\nCorrija isso nesta tentativa.`;
        context += `\n${note}`;
        skillTexts.push(note);
        console.error(`[harness] motivo da última rejeição incluído no brief: ${rejection}`);
      }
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
    case "stop": {
      const runId = rest[0];
      if (!runId) {
        console.error('Uso: gaqno-harness stop <runId> — o id aparece no board/TUI (ou "runs" pros v2).');
        process.exitCode = 1;
        break;
      }
      const result = await cancelRunById(RUNS_DIR, runId);
      if (result === "requested") {
        // O dono é outro processo: só afirma que cancelou depois de o record fechar.
        const closed = await waitClosed(RUNS_DIR, runId, 10_000);
        console.log(closed ? `⛔ Run ${runId} cancelado.` : `Pedido feito, mas o dono do run ${runId} ainda não respondeu. Confira com: gaqno-harness status`);
        if (!closed) process.exitCode = 1;
        break;
      }
      console.log(
        result === "orphan-cleaned"
            ? `⛔ Run ${runId} era órfão — record limpo como cancelado.`
            : result === "already-done"
              ? `O run ${runId} já estava encerrado.`
              : `Run ${runId} não encontrado.`,
      );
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
      const runId = positional[0];
      if (!runId) throw new Error(`Uso: gaqno-harness ${cmd} <runId>`);
      console.log(`[harness] ${await decide({ runId, decision: cmd, commitMessage: optValue("--message") })}`);
      break;
    }
    case "plugins": {
      const pluginsMod = await import("./plugins.js");
      if (rest[0] === "marketplace") {
        console.log(pluginsMod.renderMarketplaces(await pluginsMod.discoverMarketplaces()));
      } else if (rest[0] === "install") {
        if (!rest[1]) throw new Error("Uso: gaqno-harness plugins install <nome>@<marketplace>");
        const result = await pluginsMod.installPlugin(rest[1]);
        console.log(result.ok ? `✓ ${result.detail}` : `✗ ${result.detail}`);
        if (!result.ok) process.exitCode = 1;
      } else {
        console.log(pluginsMod.renderPlugins(await pluginsMod.discoverPlugins()));
      }
      break;
    }
    case "ideias": {
      const { parseIdeias, renderIdeias } = await import("./ideias.js");
      const { readFile } = await import("node:fs/promises");
      console.log(renderIdeias(parseIdeias(await readFile(join(HARNESS_DIR, "IDEIAS.md"), "utf8").catch(() => ""))));
      break;
    }
    case "ideia": {
      const [titulo, observacao] = rest;
      if (!titulo) throw new Error("Uso: gaqno-harness ideia \"<título>\" \"<observação com a evidência>\"");
      const { appendIdeia } = await import("./ideias.js");
      const { readFile, writeFile } = await import("node:fs/promises");
      const path = join(HARNESS_DIR, "IDEIAS.md");
      const md = await readFile(path, "utf8").catch(() => "");
      await writeFile(path, appendIdeia(md, { titulo, observacao: observacao ?? "" }));
      console.log(`💡 ideia registrada em ${path}: ${titulo}`);
      break;
    }
    case "memory": {
      const { AiMemoryClient } = await import("./aimemory.js");
      const client = new AiMemoryClient();
      if (!(await client.available())) {
        console.log("O BRAIN (ai-memory) não está acessível nesta máquina — o harness segue com a memória local (.harness/).");
        break;
      }
      if (rest[0] === "read" && rest[1]) {
        console.log((await client.readPage(rest[1])) || "(página vazia ou inexistente)");
      } else {
        const query = rest.join(" ");
        if (!query) throw new Error("Uso: gaqno-harness memory \"<busca>\" · memory read <caminho>");
        console.log((await client.search(query, 4000)) || "(nada encontrado)");
      }
      break;
    }
    case "preset": {
      const { listPresets, loadPreset, installPreset, bundledPresetsDir } = await import("./preset.js");
      const presetsDir = bundledPresetsDir();
      const sub = positional[0] ?? "list";
      if (sub === "list") {
        for (const name of await listPresets(presetsDir)) {
          const preset = await loadPreset(join(presetsDir, name));
          console.log(`${bold(name)} — ${preset.description}`);
        }
      } else if (sub === "install") {
        const name = positional[1];
        if (!name) throw new Error("Uso: gaqno-harness preset install <nome>");
        const available = await listPresets(presetsDir);
        if (!available.includes(name)) throw new Error(`Preset "${name}" não encontrado (disponíveis: ${available.join(", ") || "nenhum"})`);
        const result = await installPreset(join(presetsDir, name), HARNESS_DIR);
        console.log(`✓ preset ${name}: ${result.installed.length} arquivo(s) instalado(s) em ${HARNESS_DIR}`);
        if (result.skipped.length) console.log(`  ${result.skipped.length} já existia(m) e foram preservados: ${result.skipped.slice(0, 5).join(", ")}${result.skipped.length > 5 ? "…" : ""}`);
      } else {
        throw new Error(`Subcomando desconhecido: preset ${sub} (use list | install)`);
      }
      break;
    }
    case "roster": {
      const { prestigeFromRuns, renderRoster } = await import("./roster.js");
      console.log(renderRoster(prestigeFromRuns(await readAllRuns())));
      break;
    }
    case "maestro": {
      const message = positional.join(" ");
      if (!message) throw new Error(`Uso: gaqno-harness maestro "<mensagem>"`);
      console.log(await maestroAnswer(message, []));
      break;
    }
    case "boards": {
      const { loadConfig } = await import("./config.js");
      const { JiraBoardProvider, createBoardProvider } = await import("./boardprovider.js");
      const { GitHubBoardProvider } = await import("./github.js");
      const cfg = await loadConfig();
      const active = createBoardProvider(cfg);
      console.log(bold("BOARD PROVIDERS") + muted(" · o ativo é o que o wizard (connect) salvou"));
      const candidates: { id: string; label: string; status: () => Promise<{ ok: boolean; detail: string }> }[] = [];
      const jiraCfg = jiraConfigFromEnv();
      candidates.push({
        id: "jira",
        label: "Jira",
        status: async () => (jiraCfg ? new JiraBoardProvider(new JiraRestTracker(jiraCfg)).authStatus() : { ok: false, detail: "não configurado" }),
      });
      candidates.push({
        id: "github",
        label: "GitHub Projects",
        status: async () =>
          cfg.github ? new GitHubBoardProvider({ ...cfg.github, token: process.env.GH_TOKEN ?? cfg.github.token }).authStatus() : { ok: false, detail: "não configurado" },
      });
      for (const c of candidates) {
        const s = await c.status().catch((err) => ({ ok: false, detail: (err as Error).message }));
        const marker = active?.id === c.id ? accent(" ● ativo") : "";
        console.log(`  ${statusDot(s.ok ? "ok" : "fail")} ${bold(c.label)}${marker} ${muted(`· ${s.detail}`)}`);
      }
      console.log(`  ${statusDot("fail")} ${bold("Linear")} ${muted("· em breve")}`);
      break;
    }
    case "items": {
      const { loadConfig } = await import("./config.js");
      const { createBoardProvider, groupItemsByStatus, STATUS_LABEL } = await import("./boardprovider.js");
      const provider = createBoardProvider(await loadConfig());
      if (!provider) throw new Error("Nenhum board ativo. Rode: gaqno-harness connect (e escolha Jira, GitHub Projects, …)");
      const boards = await provider.listBoards();
      for (const b of boards) console.log(muted(`board: ${b.title}`));
      const items = await provider.listItems(boards[0]?.id ?? "");
      if (!items.length) console.log("Nenhum item no board ativo.");
      for (const [status, group] of groupItemsByStatus(items)) {
        console.log(`\n${bold(STATUS_LABEL[status].toUpperCase())} (${group.length})`);
        for (const item of group) console.log(`  ${accent(item.key.padEnd(10))} ${item.title}${item.url ? muted(` · ${item.url}`) : ""}`);
      }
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
        const outcome = runOutcome(r);
        const dot = outcome === "cancelled" ? "⛔" : statusDot(outcome === "running" ? "running" : outcome === "ok" ? "ok" : "fail");
        console.log(`${dot} ${muted(r.startedAt)} · ${bold(r.agent)} ${muted(`via ${r.provider} (${r.mode})`)} · ${(r.durationMs / 1000).toFixed(1)}s${cost} ${muted(`· exit ${r.exitCode} ·`)} ${dim(r.task.slice(0, 60))}`);
      }
      break;
    }
    default:
      console.log(usage());
      if (cmd && cmd !== "--help" && cmd !== "-h") process.exitCode = 1;
  }
}

stopAgentsOnSignals();
applyConfigToEnv()
  .then(() => main())
  .catch((err: Error) => {
    console.error(`[harness] erro: ${err.message}`);
    process.exit(1);
  });
