#!/usr/bin/env node
import "./select-org.js";
import { openInBrowser } from "./browser.js";
import { maskSecrets } from "./secrets.js";
import { mkdir, readFile, readdir, stat, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { loadAgent, loadAgents, loadSkill } from "./agents.js";
import { asSaved, RunFiles } from "./run-files.js";
import { SlowValue } from "./slow-value.js";
import { renderBoard, recentCommits } from "./board.js";
import { loadConfig, applyConfigToEnv, envWithoutConfig, reloadConfigEnv } from "./config.js";
import { assemblePrompt, buildBrief } from "./brief.js";
import { activeEpicSource, recordsOf } from "./epic-source.js";
import { JiraRestTracker, jiraConfigFromEnv } from "./jira.js";
import { TAGLINE } from "./ascii.js";
import { logoLines } from "./tui/logo.js";
import { includeUserBins } from "./path.js";
import { WINDOWS_NODE_IN_WSL, windowsNodeInWsl } from "./platform.js";
import { PROVIDERS, getProvider } from "./providers.js";
import { processStart } from "./children.js";
import { capturedCount, stopCaptured } from "./executor.js";
import type { LiveHub } from "./live.js";
import { writeRecord } from "./record-file.js";
import { cancelRunById, liveRunCount, ownerState, runAndRecord, shutdownRuns, waitClosed } from "./run.js";
import { accent, bold, dim, muted, padEndVisible, statusDot } from "./theme.js";
import { runOutcome, type AgentDef, type Provider, type RunRecord } from "./types.js";
import { COORDINATOR } from "./coordinator.js";
import { isStale } from "./stale-conversation.js";
import type { MaestroAction } from "./maestro.js";
import type { Scheduler } from "./scheduler.js";

import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { loadPriorities, priorityContext, setPriority, type Priorities } from "./priority.js";
import { machineContext, machineInfo, overload } from "./sysinfo.js";
import { configDir, currentOrg, listOrgs, orgRoles, orgRuns } from "./org.js";
import { inScope, NO_ORG, pullScope } from "./scope.js";
import { dispatchable, handsRefusal, unavailable } from "./dispatchable.js";
import { dismiss, hiddenContext, loadHidden, setHidden } from "./hidden.js";
import { loadLessons, memoryBlock } from "./rolememory.js";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";
const LOCAL_HARNESS = resolve(process.cwd(), "harness");
const PKG_HARNESS = resolve(dirname(fileURLToPath(import.meta.url)), "..", "harness");
const HARNESS_DIR = currentOrg() ? orgRoles(PKG_HARNESS) : resolve(process.env.HARNESS_DIR || (existsSync(LOCAL_HARNESS) ? LOCAL_HARNESS : PKG_HARNESS));
const RUNS_DIR = currentOrg() ? orgRuns() : resolve(process.env.HARNESS_RUNS_DIR ?? join(process.cwd(), ".harness", "runs"));
const QUESTIONS_PATH = join(RUNS_DIR, "..", "perguntas.json");
const HIDDEN_PATH = join(RUNS_DIR, "..", "ocultos.json");
const DISMISSED_PATH = join(RUNS_DIR, "..", "dispensados.json");
const PRIORITY_PATH = join(RUNS_DIR, "..", "prioridades.json");
const PENDING_DIR = join(RUNS_DIR, "..", "pendentes");

function usage(): string {
  return [
    ...logoLines(),
    ``,
    ` ${muted(TAGLINE)}`,
    ``,
    bold(`Comandos:`),
    `  agents                       lista os agentes declarativos de harness/agents/`,
    `  providers                    lista os provedores e a disponibilidade de cada um`,
    `  run <agente> "<tarefa>"      executa a tarefa direto no provedor do agente`,
    `  dispatch <agente> "<tarefa>" executa com o brief do office (aceite, evidência, parada)`,
    `  status                       últimos runs registrados em .harness/runs/`,
    `  board [--watch]              a segunda visão: épicos, subagentes, commits e progresso`,
    `  epics                        épicos em andamento associados a você, ao vivo no Jira`,
    `  protecao                     o que o guardião bloqueou, liberou e deixou com você`,
    `  scrum                        os cards que ficaram atrás do trabalho, pelas PRs e pelos runs (só lê)`,
    `  tracker                      status da integração com o tracker (Jira REST)`,
    `  tracker epic <KEY>           mostra o épico e as issues filhas no Jira`,
    `  connect                      conecta os provedores de IA e o quadro: instala, entra na conta e testa`,
    `  doctor [--dry-run]           busca atualizações, verifica configuração, agentes, conexões e histórico, e conserta o que for seguro`,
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
    `  mcp                          os servidores MCP desta máquina, com o estado medido (mcp login|logout <servidor>: entrar ou sair de um servidor remoto)`,
    `  logs [--filtro app=x] [--nivel error] [--desde 1h] [--texto "…"] [--limite 50] [--json]   logs do Grafana`,
    `  deps [--instalar]            as dependências desta máquina; ao abrir, o harness instala as que estão em deps.json`,
    `  orgs                         as organizações desta máquina; abra uma com --org <nome>`,
    `  boards                       os BoardProviders (Jira, GitHub Projects, …), o ativo e o estado de cada um`,
    `  items                        itens do board ativo, agrupados por status`,
    ``,
    `Opções: --dry-run (só mostra o prompt montado), --provider <id> (sobrepõe o do agente), --model <id>, --epic <KEY> (liga o run a um épico)`,
    `--org <nome> separa conexões, quadros, papéis e histórico por organização (ou HARNESS_ORG no ambiente)`,
    `Ambiente: HARNESS_DIR (default ./harness), HARNESS_AUTO_STEPS (passos que o Maestro dá sozinho por mensagem; padrão 5, 0 desliga), HARNESS_MAX_AGENTS (agentes ao mesmo tempo; padrão 4), HARNESS_COORDINATOR_TURNS (rodadas do coordenador por ordem; padrão 8), HARNESS_FALLBACK (0 não troca de provedor quando a cota acaba), OPENROUTER_API_KEY (provedor openrouter)`,
  ].join("\n");
}

async function failoverDeps(skip?: string[], continuing?: boolean): Promise<import("./failover.js").FailoverDeps> {
  await refreshCodexLimits(true);
  return { providers: Object.values(PROVIDERS), records: await readAllRuns(), now: Date.now(), skip, continuing };
}

type AgentEngine = Pick<AgentDef, "provider" | "model" | "effort">;

async function providerFor(agent: AgentEngine, skip?: string[], continuing?: boolean): Promise<{ provider: Provider; takeover: boolean } & Omit<AgentEngine, "provider">> {
  const { pickProvider } = await import("./failover.js");
  const own = getProvider(agent.provider);
  const provider = (await pickProvider(own, await failoverDeps(skip, continuing))) ?? own;
  const takeover = provider.id !== own.id;
  return takeover ? { provider, takeover } : { provider, takeover, model: agent.model, effort: agent.effort };
}

async function ownerOf(last: RunRecord): Promise<AgentEngine> {
  const agent = await loadAgent(join(HARNESS_DIR, "agents"), last.agent).catch(() => undefined);
  return agent && (last.takeover || last.provider === agent.provider) ? agent : last;
}

async function agentPlugins({ plugins, toolless }: Pick<AgentDef, "plugins" | "toolless">, provider: string): Promise<import("./institution.js").AgentPlugins> {
  return toolless ? { dirs: [], missing: [] } : (await import("./institution.js")).pluginsFor(plugins, provider);
}

async function refreshInstitution(): Promise<void> {
  const { institutionIsBehind, updateInstitution } = await import("./institution.js");
  if (await institutionIsBehind()) await updateInstitution();
}

const rulesAsText = async (dirs: string[]): Promise<string> => (await import("./plugin-rules.js")).pluginRules(dirs);

const switching = {
  pick: async (last: RunRecord) => providerFor(await ownerOf(last), undefined, true),
  brief: async (last: RunRecord, text: string) => {
    const agent = await loadAgent(join(HARNESS_DIR, "agents"), last.agent);
    const skills = await Promise.all(agent.skills.map((s) => loadSkill(join(HARNESS_DIR, "skills"), s)));
    const rules = await rulesAsText((await agentPlugins(agent, "")).dirs);
    return assemblePrompt(agent.prompt, skills, `${text}\n\n${rules ? `${rules}\n\n` : ""}${memoryBlock(await loadLessons(RUNS_DIR, agent.name))}`);
  },
};

async function execute(mode: "run" | "dispatch", agentName: string, task: string, opts: { dryRun: boolean; provider?: string; model?: string; epic?: string; quiet?: boolean; live?: LiveHub; onStart?: () => void; card?: string; cwd?: string; context?: string; prompt?: string; clean?: (text: string) => string; onRaw?: (text: string) => void }): Promise<RunRecord | undefined> {
  const agent = await loadAgent(join(HARNESS_DIR, "agents"), agentName);
  const skillTexts: string[] = [];
  for (const skill of agent.skills) skillTexts.push(await loadSkill(join(HARNESS_DIR, "skills"), skill));
  const body = mode === "dispatch" ? buildBrief(task) : task;
  const chosen = opts.provider || opts.model || opts.dryRun;
  const { provider, model, effort, takeover } = chosen ? { provider: getProvider(opts.provider ?? agent.provider), model: opts.model ?? agent.model, effort: opts.provider && opts.provider !== agent.provider ? undefined : agent.effort, takeover: false } : await providerFor(agent);
  const readsPlugins = provider.id === "claude-code";
  const plugins = await agentPlugins(agent, provider.id);
  if (readsPlugins && plugins.missing.length && !opts.quiet) console.error(`[harness] plugin(s) não instalado(s), seguindo sem: ${plugins.missing.join(", ")}`);
  const rules = readsPlugins ? "" : await rulesAsText(plugins.dirs);
  const request = opts.prompt ?? [body, opts.context].filter(Boolean).join("\n\n");
  const prompt = assemblePrompt(agent.prompt, skillTexts, [request, rules, memoryBlock(await loadLessons(RUNS_DIR, agent.name))].filter(Boolean).join("\n\n"));

  if (opts.dryRun) {
    console.log(`[dry-run] agente=${agent.name} provider=${provider.id} modelo=${model ?? "(default do provedor)"} esforço=${effort ?? "(default do provedor)"}\n`);
    console.log(prompt);
    return;
  }

  const refusal = mode === "dispatch" ? handsRefusal(agent.name, provider) : undefined;
  if (refusal) throw new Error(refusal);
  const availability = await provider.available(model);
  if (!availability.ok) throw new Error(`Provider ${provider.id} indisponível: ${availability.detail}`);

  const mcp = await mcpAccess(agent.mcp);
  const { startSpinner } = await import("./ascii.js");
  const stopSpinner = opts.quiet ? () => {} : startSpinner(`${agent.name} via ${provider.id} trabalhando…`);
  const record = await runAndRecord(RUNS_DIR, {
    agent: agent.name,
    provider,
    model,
    effort,
    mode,
    epic: opts.epic,
    card: opts.card,
    task,
    prompt,
    cwd: opts.cwd ?? process.cwd(),
    pluginDirs: readsPlugins ? plugins.dirs : undefined,
    mcp,
    takeover,
    toolless: agent.toolless,
    reach: agent.reach,
    live: opts.live,
    onStart: opts.onStart,
    clean: opts.clean,
    onRaw: opts.onRaw,
  });
  stopSpinner();
  if (record.epic && record.exitCode === 0) {
    const epic = record.epic;
    void (async () => {
      try {
        const { AiMemoryClient, epicPageBody } = await import("./aimemory.js");
        const client = new AiMemoryClient();
        if (await client.available()) await client.writePage(`harness/epicos/${epic}.md`, epicPageBody(epic, await readAllRuns()));
      } catch {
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

const runFiles = new RunFiles(RUNS_DIR);
const readAllRuns = async (): Promise<RunRecord[]> => runFiles.read();

let codexReadAt = 0;

async function refreshCodexLimits(now = false): Promise<void> {
  if (!now && Date.now() - codexReadAt < 30_000) return;
  codexReadAt = Date.now();
  const { readCodexLimits } = await import("./codex-limits.js");
  const { rememberLimits } = await import("./usage.js");
  rememberLimits("codex", await readCodexLimits().catch(() => undefined));
}

const EPICS_PATH = join(RUNS_DIR, "..", "epicos.json");
const boardsFile = async () => {
  const { readBoardsFile, userBoardsPath } = await import("./boards.js");
  if (currentOrg()) return readBoardsFile([join(HARNESS_DIR, "boards.json"), userBoardsPath()]);
  return readBoardsFile(process.env.HARNESS_DIR ? [join(HARNESS_DIR, "boards.json")] : [join(LOCAL_HARNESS, "boards.json"), userBoardsPath()]);
};
const boardsText = async () => (await boardsFile()).text;

const epicsKey = async (): Promise<string> => `${(await activeEpicSource())?.id ?? ""}\n${await boardsText()}`;

const openEpics = () =>
  new SlowValue(async () => {
    const source = await activeEpicSource();
    if (!source) throw new Error("nenhum quadro conectado");
    const of = await epicsKey();
    const read = await source.read(await boardsText());
    if (!read.boards?.some((b) => b.error)) {
      await mkdir(dirname(EPICS_PATH), { recursive: true });
      await writeRecord(EPICS_PATH, { at: Date.now(), of, ...read });
    }
    return read;
  }, 15_000);
let epicsRead = openEpics();
let epicsSeeded: Promise<void> | undefined;

async function seedEpics(): Promise<void> {
  const saved = await readFile(EPICS_PATH, "utf8").then((t) => JSON.parse(t) as { at: number; of: string; epics: import("./epics.js").EpicProgress[] }).catch(() => undefined);
  if (epicsRead.value || !Array.isArray(saved?.epics) || saved.of !== (await epicsKey())) return;
  Object.assign(epicsRead, { value: saved, at: saved.at });
}

async function forgetBoardReads(): Promise<void> {
  await reloadConfigEnv();
  epicsRead = openEpics();
  epicsSeeded = factsReader = deliveriesRead = undefined;
  childrenReads.clear();
}

const commitsRead = new SlowValue(() => recentCommits(process.cwd()), 10_000);
const mcpUsersRead = new SlowValue(async () => (await loadAgents(join(HARNESS_DIR, "agents"))).flatMap((a) => (a.mcp ? [{ agent: a.name, allow: a.mcp }] : [])), 10_000);

const JIRA_WAIT_MS = 15_000;

let factsReader: ReturnType<typeof import("./card-facts.js").cardFactsReader> | undefined;

async function loadCardFacts(data: import("./tui.js").TuiData): Promise<import("./card-facts.js").CardFacts> {
  const { cardFactsReader } = await import("./card-facts.js");
  if (!factsReader) {
    const tracker = new JiraRestTracker(jiraConfigFromEnv());
    const { org } = await quietPullConfig();
    factsReader = cardFactsReader({ org, search: tracker.configured().ok ? (jql) => tracker.search(jql) : undefined });
  }
  return factsReader((data.epics ?? []).flatMap((e) => [e.epic.key, ...(e.open ?? []).map((c) => c.key)]), data.questions ?? []);
}

async function guardianConfig(): Promise<import("./guard/guardian.js").GuardianConfig | undefined> {
  const text = await readFile(join(HARNESS_DIR, "guardiao.json"), "utf8").catch(() => "");
  return text.trim() ? (await import("./guard/guardian.js")).parseGuardian(JSON.parse(text)) : undefined;
}

async function scrumConfig(): Promise<import("./scrum.js").ScrumConfig | undefined> {
  const text = await readFile(join(HARNESS_DIR, "scrum.json"), "utf8").catch(() => "");
  return text.trim() ? (await import("./scrum.js")).parseScrum(JSON.parse(text)) : undefined;
}

async function readGaps(cfg: import("./scrum.js").ScrumConfig): Promise<import("./scrum.js").Gap[]> {
  const { findGaps } = await import("./scrum.js");
  const board = await loadBoardData({ jiraWaitMs: JIRA_WAIT_MS });
  if (!board.epics || board.unread?.length) throw new Error(board.unread?.[0] ?? "nenhum quadro conectado");
  const epics = board.epics.filter((e) => !board.hidden?.includes(e.epic.key));
  const writers = (await loadAgents(join(HARNESS_DIR, "agents"))).filter((a) => !a.readOnly && a.name !== "maestro" && a.name !== COORDINATOR && a.name !== cfg.agente).map((a) => a.name);
  return findGaps(cfg, { epics, facts: await loadCardFacts({ ...board, epics }), records: board.records, writers });
}

let deliveriesRead: Promise<SlowValue<import("./deliveries.js").Deliveries> | undefined> | undefined;

const pullConfig = async (): Promise<import("./revisor.js").RevisorConfig> => pullScope(await loadConfig(), await harnessJson("revisor.json"));
const quietPullConfig = async (): Promise<import("./revisor.js").RevisorConfig> => pullConfig().catch(async () => pullScope(await loadConfig(), {}));

async function openDeliveries(): Promise<SlowValue<import("./deliveries.js").Deliveries> | undefined> {
  const { deliveriesReader, epicsOf } = await import("./deliveries.js");
  const { KeyedReader } = await import("./card-facts.js");
  const { parseBoards } = await import("./boards.js");
  const { org, eu, linhaDoTempo } = await quietPullConfig();
  if (!org) return undefined;
  const epics = new KeyedReader((keys: string[]) => epicsOf(new JiraRestTracker(jiraConfigFromEnv()), keys), { batch: 50, ttlMs: 60 * 60_000 });
  const readEpics = async (keys: string[]) => new Map([...(await epics.get(keys, JIRA_WAIT_MS))].map(([key, { value }]) => [key, value]));
  return new SlowValue(async () => {
    const boards = parseBoards(await boardsText()).map((b) => b.projeto);
    const project = (await loadConfig()).jira?.project;
    const projects = boards.length || !project ? boards : [project];
    return deliveriesReader({ org, me: eu, also: linhaDoTempo, projects, epics: readEpics })();
  }, 60_000);
}

const childrenReads = new Map<string, SlowValue<import("./tracker.js").TrackerIssue[]>>();

async function loadBoardData(view?: { detailKey?: string; jiraWaitMs?: number; background?: boolean }): Promise<import("./tui.js").TuiData> {
  let epics: import("./epics.js").EpicProgress[] | undefined;
  let boards: import("./boards.js").BoardStatus[] | undefined;
  const unread: string[] = [];
  const source = await activeEpicSource();
  const connected = Boolean(source);
  if (connected) {
    if (view?.background) {
      await (epicsSeeded ??= seedEpics());
      epicsRead.peek();
    } else if (!epicsRead.value || Date.now() - epicsRead.at > 15_000) {
      const { within } = await import("./card-facts.js");
      const reading = epicsRead.refresh();
      const late = await (view?.jiraWaitMs ? within(reading, view.jiraWaitMs, "o quadro") : reading).then(() => epicsRead.error, (err: Error) => err.message);
      if (late) unread.push(`${late}${epicsRead.value ? `; os épicos acima são da leitura das ${new Date(epicsRead.at).toLocaleTimeString("pt-BR", { timeZone: "America/Sao_Paulo" })}` : ""}`);
    }
    ({ epics, boards } = { boards: undefined, ...epicsRead.value });
    if (epicsRead.error?.startsWith("boards.json")) boards = [{ projeto: "", nome: "boards.json", error: epicsRead.error }];
  }
  for (const b of boards ?? []) if (b.error && b.projeto) unread.push(`quadro ${b.nome}: ${b.error}`);
  const { TraceStore } = await import("./trace.js");
  const v2store = new TraceStore(join(RUNS_DIR, "..", "v2-runs"), join(RUNS_DIR, "..", "traces"));
  const allV2runs = await v2store.list();
  const { boardV2Runs } = await import("./tui/attention.js");
  const v2runs = boardV2Runs(allV2runs, Date.now());
  const data: import("./tui.js").TuiData = { records: recordsOf(source, await readAllRuns()), source: source?.label, commits: (view?.background ? commitsRead.peek() : await recentCommits(process.cwd()).catch(() => undefined)) ?? [], epics, boards, unread, v2runs, budgets: (await loadConfig()).budgets, flow: await loadFlow().catch(() => undefined) };
  await refreshCodexLimits();
  void (await import("./plan-limits.js")).refreshPlanLimits();
  data.linked = { org: (await quietPullConfig()).org, board: source?.place };
  data.waiting = liveTeam?.waiting();
  data.agents = (await import("./agent-rows.js")).agentRows(await loadAgents(join(HARNESS_DIR, "agents")).catch(() => []), data.records);
  data.providersOnPath = await (await import("./connections/catalog.js")).providersOnPath().catch(() => []);
  if (view?.background) data.models = (await modelCatalog()).peek([...data.providersOnPath, ...data.agents.map((a) => a.provider)]);
  const guardian = await guardianConfig().catch(() => undefined);
  data.guard = { agent: guardian?.ligado ? guardian.agente : undefined, entries: await (await import("./guard/log.js")).readGuardLog(30) };
  data.hidden = await loadHidden(HIDDEN_PATH);
  data.dismissed = await loadHidden(DISMISSED_PATH);
  if (view?.background) {
    const read = await (deliveriesRead ??= openDeliveries());
    data.deliveries = read ? { value: read.peek(), error: read.error } : { error: NO_ORG };
  }
  data.priorities = await loadPriorities(PRIORITY_PATH);
  if (connected) data.tracker = { at: epicsRead.at, loading: epicsRead.loading, error: epicsRead.error };
  if (!mcpUsersRead.value) await mcpUsersRead.refresh();
  data.mcpUsers = mcpUsersRead.peek() ?? [];
  data.questions = await (await import("./questions.js")).loadQuestions(QUESTIONS_PATH);
  data.ideias = (await import("./ideias.js")).parseIdeias(await readFile(join(HARNESS_DIR, "IDEIAS.md"), "utf8").catch(() => ""));
  if (view?.detailKey) {
    const { detailKey } = view;
    const read = childrenReads.get(detailKey) ?? new SlowValue(async () => (await source?.children(detailKey)) ?? [], 15_000);
    childrenReads.set(detailKey, read);
    if (connected) {
      if (view.background) read.peek();
      else if (Date.now() - read.at > 15_000) await read.refresh();
    }
    const children = read.value ?? [];
    const { epicEvents } = await import("./tui/detail-data.js");
    const keys = new Set([view.detailKey, ...children.map((c) => c.key)]);
    const epicV2 = allV2runs.filter((r) => keys.has(r.itemKey));
    const diff = epicV2.some((r) => r.state === "waiting_approval") ? await workDiff() : undefined;
    data.detail = { loading: read.loading && !read.value, children, v2runs: epicV2, diff, events: await epicEvents(v2store, epicV2) };
  }
  return data;
}

let diffCache: { at: number; diff: Promise<import("./tui/detail-data.js").WorkDiff> } | undefined;

async function workDiff(): Promise<import("./tui/detail-data.js").WorkDiff> {
  const { readWorkDiff } = await import("./tui/detail-data.js");
  if (!diffCache || Date.now() - diffCache.at > 3_000) diffCache = { at: Date.now(), diff: readWorkDiff(process.cwd()) };
  return diffCache.diff;
}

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

const machineNote = (): string => (process.env.HARNESS_HOLD === "0" ? "" : machineContext(machineInfo()));

const foldersContext = (dirs: Record<string, string>): string =>
  `\n\nPASTA EM QUE OS AGENTES RODAM: ${Object.entries(dirs).map(([key, dir]) => `${key} em ${dir}`).join("; ") || "nenhuma por épico"}. Os demais rodam em ${process.cwd()}, a não ser que o despacho diga pasta=.`;

const waitingContext = (waiting: { id: string; agent: string; epic?: string; card?: string; why: string }[]): string =>
  waiting.length ? `\n\nJÁ DESPACHADOS, ESPERANDO A VEZ (não despache de novo):\n${waiting.map((w) => `- ${w.id} · ${w.agent} · ${w.card ?? w.epic ?? "sem épico"} · ${w.why}`).join("\n")}` : "";

interface Team {
  dispatch(actions: MaestroAction[], viaCoordinator: boolean): Promise<string[]>;
  cancel(actions: import("./maestro.js").CancelAction[], by: string): string[];
  order(epic: string, message: string, root: string): Promise<void>;
  nudge(epic: string, message: string): boolean;
  waiting(): ReturnType<Scheduler["waiting"]>;
  reopen(): Promise<string[]>;
  prioritize(next: Priorities): void;
  close(): void;
  finish(first: RunRecord): Promise<RunRecord>;
  idle(): Promise<void>;
}

async function createTeam(opts: { live?: LiveHub; keepPending?: boolean; report: (event: { record: RunRecord; extra?: string }) => void }): Promise<Team> {
  const { cancelQueued, Scheduler, DEFAULT_MAX_AGENTS } = await import("./scheduler.js");
  const { Coordinators, DEFAULT_COORDINATOR_TURNS } = await import("./coordinator.js");
  const { agentDoneMessage, agentsContext, ASK_PROTOCOL, buildMaestroContext, coordinatorBrief, parseCancelActions, parseMaestroActions, runDispatches, stripActions, workdirFor } = await import("./maestro.js");
  const { loadQuestions, parseQuestions, questionsContext, stripQuestions, updateQuestions } = await import("./questions.js");
  const { continueRun } = await import("./tui/session-data.js");
  const { DEFAULT_RETRIES, withRetries } = await import("./retry.js");
  const { nextTry } = await import("./failover.js");
  const { closeOrphans, coordinatorRoot, interruptedRuns, MAX_AGE_MS, reopenMessage } = await import("./reopen.js");
  const { openPending, pendingMessage, takePending } = await import("./pending.js");
  const { blockedReason, buildChains } = await import("./tui/session-model.js");
  const pending = opts.keepPending ? openPending(PENDING_DIR) : undefined;
  const savePending = () => {
    if (!pending) return;
    const epics: import("./pending.js").Pending = {};
    const of = (epic: string) => (epics[epic] ??= { waiting: [], news: [] });
    for (const { epic, agent, card, task, resume } of scheduler.waiting()) if (epic && !resume) of(epic).waiting.push({ agent, card, task });
    for (const { epic, news } of coordinators.unread()) of(epic).news.push(...news);
    pending.save(epics);
  };
  const positive = (name: string, fallback: number) => (Number(process.env[name]) >= 1 ? Math.floor(Number(process.env[name])) : fallback);
  const clean = (text: string) => stripQuestions(stripActions(text));

  const saveRun = (record: RunRecord) => writeRecord(join(RUNS_DIR, `${record.id}.json`), record).catch(() => {});
  const cancel: Team["cancel"] = (actions, by) => cancelQueued(scheduler, actions, by, saveRun, (epic, note) => coordinators.leads(epic) && coordinators.news(epic, note, false));
  const resumeRun = (root: string, message: string, onStart = () => {}) =>
    new Promise<RunRecord>((resolve, reject) => {
      continueRun(RUNS_DIR, root, message, { getProvider, ...switching, pluginDirs: agentPluginDirs, mcp: agentMcp, reach: agentReach, live: opts.live, onDone: resolve, onFail: reject }).then(onStart, reject);
    });

  const retries = {
    max: process.env.HARNESS_RETRIES === "0" ? 0 : positive("HARNESS_RETRIES", DEFAULT_RETRIES),
    nextQuota: async (last: RunRecord) => nextTry(getProvider((await ownerOf(last)).provider), await failoverDeps()),
    mark: (last: RunRecord, retry: RunRecord["retry"]) => saveRun({ ...last, retry }),
    taken: async (last: RunRecord) => (await readAllRuns()).some((r) => r.continues === last.id || (r.id === last.id && runOutcome(r) === "cancelled")),
  };

  let priorities: Priorities = await loadPriorities(PRIORITY_PATH);
  setInterval(() => void scheduler.sweep().then(() => scheduler.poke()), 10_000).unref();

  const scheduler = new Scheduler({
    priority: (epic) => priorities[epic ?? ""] ?? 0,
    hold: () => (process.env.HARNESS_HOLD === "0" ? undefined : overload(machineInfo())),
    note: machineNote,
    max: positive("HARNESS_MAX_AGENTS", DEFAULT_MAX_AGENTS),
    cwd: process.cwd(),
    run: async ({ action, dir, resume }, context, onStart) => {
      const first = resume ? await resumeRun(resume, action.task, onStart) : await execute("dispatch", action.agent, action.task, { dryRun: false, epic: action.epic, card: action.card, cwd: dir, context, quiet: true, live: opts.live, onStart });
      return first && withRetries(first, { ...retries, resume: (_, message) => resumeRun(resume ?? first.id, message) });
    },
    onChange: () => savePending(),
    gone: async ({ action }) => unavailable((await loadAgents(join(HARNESS_DIR, "agents"))).find((a) => a.name === action.agent), getProvider),
    onSettled: ({ job, record, error, dropped, continues }) => {
      if (record && runOutcome(record) === "cancelled") return;
      const { agent, epic, card, task } = job.action;
      const extra = [
        `Parte do plano: ${job.id}${job.dir ? `, em ${job.dir}` : ""}.`,
        ...(job.resume ? ["Ele foi retomado depois de o harness reabrir."] : []),
        ...(dropped.length ? [`Por causa disso não começaram: ${dropped.map((d) => `${d.action.agent} (${d.id})`).join(", ")}.`] : []),
      ].join(" ");
      const startedAt = new Date().toISOString();
      const shown: RunRecord = record ?? { id: `${startedAt.replace(/[:.]/g, "-")}-${agent}`, agent, epic, card, task, provider: "", mode: "dispatch", startedAt, durationMs: 0, exitCode: 1, output: `não começou: ${error}` };
      if (!record) void loadAgents(join(HARNESS_DIR, "agents")).then((all) => saveRun({ ...shown, provider: all.find((a) => a.name === agent)?.provider ?? "" }), () => saveRun(shown));
      if (coordinators.leads(epic)) coordinators.news(epic!, agentDoneMessage(shown, extra), job.state === "failed");
      else if (!continues) opts.report({ record: shown, extra });
    },
  });

  const launch = async (actions: MaestroAction[]): Promise<string[]> => {
    const agents = (await loadAgents(join(HARNESS_DIR, "agents"))).filter((a) => a.name !== "maestro" && a.name !== COORDINATOR);
    const dirs = await loadWorkdirs();
    const missing = new Set<string>();
    for (const dir of new Set(actions.map((a) => workdirFor(a, dirs)))) if (dir && !(await stat(dir).catch(() => undefined))?.isDirectory()) missing.add(dir);
    return runDispatches(actions, agents.map((a) => a.name), (accepted) => {
      const usable = accepted.filter((a) => !missing.has(workdirFor(a, dirs) ?? ""));
      const births = scheduler.add(usable.map((action) => ({ action, dir: workdirFor(action, dirs), writes: !agents.find((a) => a.name === action.agent)?.readOnly })));
      return accepted.map((a) => births[usable.indexOf(a)] ?? Promise.reject(new Error(`a pasta ${workdirFor(a, dirs)}, pedida para ele, não existe`)));
    });
  };

  const coordinators = new Coordinators({
    maxTurns: positive("HARNESS_COORDINATOR_TURNS", DEFAULT_COORDINATOR_TURNS),
    active: (epic) => scheduler.active(epic),
    onChange: () => savePending(),
    report: (record) => opts.report({ record }),
    turn: async (epic, message, root, onStart) => {
      let raw = "";
      const onRaw = (text: string) => void (raw = text);
      const waiting = waitingContext(scheduler.waiting().filter((w) => w.epic === epic)) + priorityContext(priorities) + machineNote();
      const talk = (id: string, text: string, onStart = () => {}) =>
        new Promise<RunRecord>((resolve, reject) => {
          const brief = async (last: RunRecord, work: string) => switching.brief(last, coordinatorBrief(epic, work, await portrait()));
          continueRun(RUNS_DIR, id, text, { getProvider, ...switching, brief, restart: (last) => isStale(last, Date.now()), pluginDirs: agentPluginDirs, mcp: agentMcp, reach: agentReach, live: opts.live, clean, onRaw, onDone: resolve, onFail: reject }).then(onStart, reject);
        });
      const settle = (first: RunRecord, id: string) => withRetries(first, { ...retries, quotaOnly: true, resume: (_, text) => ((raw = ""), talk(id, `${text}\n\n${ASK_PROTOCOL}`)) });
      const portrait = async () => {
        const board = await loadBoardData({ jiraWaitMs: JIRA_WAIT_MS });
        const cards = await loadCardFacts(board);
        const team = await dispatchable((await loadAgents(join(HARNESS_DIR, "agents"))).filter((a) => a.name !== "maestro" && a.name !== COORDINATOR), getProvider);
        const dirs = await loadWorkdirs();
        const context =
          buildMaestroContext({ epics: board.epics?.filter((e) => e.epic.key === epic), records: board.records.filter((r) => r.epic === epic), v2runs: board.v2runs?.filter((r) => r.itemKey === epic), cards, board: board.source, org: (await quietPullConfig()).org, unread: board.unread }) +
          agentsContext(team.names, team.notes) + foldersContext(dirs) + waiting + questionsContext(await loadQuestions(QUESTIONS_PATH));
        return context;
      };
      const first = root
        ? await talk(root, `${message}${waiting}\n\n${ASK_PROTOCOL}`, onStart)
        : (await execute("run", COORDINATOR, message, { dryRun: false, epic, cwd: (await loadWorkdirs())[epic], prompt: coordinatorBrief(epic, message, await portrait()), quiet: true, live: opts.live, onStart, clean, onRaw }))!;
      const record = await settle(first, root ?? first.id);
      return { record, raw, root: root ?? first.id };
    },
    plan: async (epic, raw) => {
      const questions = parseQuestions(raw);
      if (questions.asked.length || questions.solved.length) await updateQuestions(QUESTIONS_PATH, { ...questions, asked: questions.asked.map((q) => ({ ...q, key: q.key ?? epic })) }).catch(() => {});
      const cancelled = cancel(parseCancelActions(raw).map((c) => ({ ...c, epic })), COORDINATOR);
      return [...cancelled, ...(await launch(parseMaestroActions(raw).map((a) => ({ ...a, epic }))))].filter((note) => note.startsWith("- ⚠"));
    },
  });

  return {
    async dispatch(actions, viaCoordinator) {
      if (!viaCoordinator) return launch(actions);
      const direct = actions.filter((a) => !a.epic);
      const byEpic = new Map<string, MaestroAction[]>();
      for (const a of actions) if (a.epic) byEpic.set(a.epic, [...(byEpic.get(a.epic) ?? []), a]);
      const orders = [...byEpic].map(async ([epic, list]) => {
        const text = list.map((a) => (a.agent === COORDINATOR ? a.task : `${a.agent}${a.card ? ` no ${a.card}` : ""}: ${a.task}`)).join("\n\n");
        try {
          await coordinators.order(epic, text);
          return `- ▶ passei ao coordenador do ${epic}: ${text.replace(/\s+/g, " ").slice(0, 160)}${text.length > 160 ? "…" : ""}`;
        } catch (err) {
          return `- ⚠ o coordenador do ${epic} não começou: ${(err as Error).message}`;
        }
      });
      return [...(await Promise.all(orders)), ...(direct.length ? await launch(direct) : [])];
    },
    cancel,
    order: (epic, message, root) => coordinators.order(epic, message, root),
    nudge: (epic, message) => coordinators.nudge(epic, message),
    async reopen() {
      const agents = await loadAgents(join(HARNESS_DIR, "agents"));
      const records = await readAllRuns();
      const source = await activeEpicSource();
      const found = interruptedRuns(recordsOf(source, records), Date.now()).filter(({ last }) => agents.some((a) => a.name === last.agent));
      const me = { pid: process.pid, start: processStart(process.pid) ?? "" };
      for (const item of found) {
        if (item.last.status === "running") await cancelRunById(RUNS_DIR, item.last.id);
        const saved = asSaved(item.last);
        item.last = { ...saved, status: saved.status === "running" ? "cancelled" : saved.status, retry: undefined, interrupted: true, resumer: me };
        await saveRun(item.last);
      }
      await closeOrphans(RUNS_DIR, records, found);
      const label = ({ last }: (typeof found)[number]) => `${last.agent} no ${last.card ?? last.epic}`;
      const workers = found.filter(({ last }) => last.agent !== COORDINATOR);
      for (const { last } of workers) {
        const root = coordinatorRoot(records, last.epic!);
        if (root) coordinators.adopt(last.epic!, root);
      }
      const births = scheduler.add(workers.map(({ root, last }) => {
        const talks = !blockedReason(last);
        return {
          action: { agent: last.agent, epic: last.epic, card: last.card, task: talks ? reopenMessage() : last.task },
          writes: !agents.find((a) => a.name === last.agent)?.readOnly,
          dir: last.cwd === process.cwd() ? undefined : last.cwd,
          resume: talks ? root : undefined,
        };
      }));
      for (const birth of births) birth.catch(() => {});
      const left = agents.some((a) => a.name === COORDINATOR) ? await takePending(PENDING_DIR, Date.now(), MAX_AGE_MS) : {};
      const leads = new Map(found.filter((f) => f.last.agent === COORDINATOR).map((f) => [f.last.epic!, f]));
      const woken = [...new Set([...leads.keys(), ...Object.keys(left).filter((epic) => source?.owns(epic) ?? true)])];
      for (const epic of woken) {
        const root = leads.get(epic)?.root ?? coordinatorRoot(records, epic);
        const last = buildChains(records).find((c) => c.id === root)?.runs.at(-1);
        const team = workers.filter((w) => w.last.epic === epic).map(label);
        const message = [reopenMessage(team), ...(left[epic] ? [pendingMessage(left[epic])] : [])].join("\n\n");
        void coordinators.order(epic, message, last && !blockedReason(last) ? root : undefined).catch(() => {});
      }
      return [...found.map(label), ...woken.filter((epic) => !leads.has(epic)).map((epic) => `${COORDINATOR} no ${epic}`)];
    },
    prioritize(next) {
      priorities = next;
      scheduler.poke();
    },
    close() {
      pending?.freeze();
      scheduler.close();
    },
    waiting: () => scheduler.waiting(),
    finish: (first) => withRetries(first, { ...retries, resume: (_, message) => resumeRun(first.id, message) }),
    async idle() {
      do {
        await coordinators.idle();
        await scheduler.idle();
      } while (coordinators.working);
    },
  };
}

let liveTeam: Team | undefined;

async function maestroAnswer(
  message: string,
  history: import("./tui.js").ChatEntry[],
  opts?: { live?: LiveHub; onEvents?: (events: import("./transcript.js").TranscriptEvent[]) => void; team?: Team },
): Promise<string> {
  const { agentsContext, askMaestro, buildMaestroContext, CTO_PROTOCOL, logMaestro, resolveTarget } = await import("./maestro.js");
  const agent = await loadAgent(join(HARNESS_DIR, "agents"), "maestro");
  const skillTexts: string[] = [];
  for (const skill of agent.skills) skillTexts.push(await loadSkill(join(HARNESS_DIR, "skills"), skill));
  let { provider, takeover, model, effort } = await providerFor(agent);
  const availability = await provider.available();
  if (!availability.ok) throw new Error(`Maestro indisponível: provedor ${provider.id} — ${availability.detail}`);
  const data = await loadBoardData({ jiraWaitMs: JIRA_WAIT_MS });
  const cards = await loadCardFacts(data);
  const hidden = (data.hidden ?? []).filter((key) => !data.records.some((r) => r.epic === key && r.status === "running" && !r.orphan));
  data.epics = data.epics?.filter((e) => !hidden.includes(e.epic.key));
  let context = buildMaestroContext({ epics: data.epics, records: data.records.filter((r) => !hidden.includes(r.epic ?? "")), v2runs: data.v2runs, cards, board: data.source, org: (await quietPullConfig()).org, unread: data.unread }) + hiddenContext(data.hidden ?? []);
  const agents = (await loadAgents(join(HARNESS_DIR, "agents"))).filter((a) => a.name !== agent.name);
  const hasCoordinator = agents.some((a) => a.name === COORDINATOR);
  const { names, notes: roster } = await dispatchable(agents, getProvider);
  context += agentsContext(names, roster);
  const dirs = await loadWorkdirs();
  context += foldersContext(dirs) + waitingContext(opts?.team?.waiting() ?? []) + priorityContext(data.priorities ?? {}) + machineNote();
  try {
    const { loadTeams, teamsContext } = await import("./teams.js");
    const { loadPreset } = await import("./preset.js");
    const teams = await loadTeams(join(HARNESS_DIR, "teams.json"));
    const preset = await loadPreset(HARNESS_DIR);
    context += teamsContext(teams, preset.epicTeamRules, (data.epics ?? []).map((e) => ({ key: e.epic.key, summary: e.epic.summary })));
  } catch {
  }
  try {
    const [{ allPlugins }, { pluginsContext }] = await Promise.all([import("./institution.js"), import("./plugins.js")]);
    context += pluginsContext(await allPlugins());
  } catch {
  }
  try {
    const { AiMemoryClient, memoryContext } = await import("./aimemory.js");
    context += await memoryContext(new AiMemoryClient(), (data.epics ?? []).map((e) => e.epic.key));
  } catch {
  }
  try {
    const { parseIdeias, ideiasContext } = await import("./ideias.js");
    const { readFile } = await import("node:fs/promises");
    context += ideiasContext(parseIdeias(await readFile(join(HARNESS_DIR, "IDEIAS.md"), "utf8").catch(() => "")));
  } catch {
  }
  const { loadQuestions, questionsContext, updateQuestions } = await import("./questions.js");
  context += questionsContext(await loadQuestions(QUESTIONS_PATH));
  const logPath = join(RUNS_DIR, "..", "maestro.jsonl");
  await logMaestro(logPath, { role: "user", text: message });
  const mcp = await mcpAccess(agent.mcp);
  const ask = () => askMaestro(message, history, context, { provider, takeover, model, effort, agentPrompt: agent.prompt, skills: skillTexts, onEvents: opts?.onEvents, protocol: hasCoordinator ? CTO_PROTOCOL : undefined, mcp });
  const { reply, actions, cancels, ideias, questions } = await ask().catch(async (err: Error) => {
    const { saysNoQuota } = await import("./retry.js");
    const refused = provider.id;
    if (saysNoQuota(err.message)) ({ provider, takeover } = await providerFor(agent, [refused]));
    if (provider.id === refused) throw err;
    return ask();
  });
  if (opts?.live?.closed) return reply;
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
      await writeFile(path, maskSecrets(md));
    } catch {
    }
  }
  const team = opts?.team ?? (await createTeam({ live: opts?.live, report: ({ record }) => console.log(`\n[${record.agent}${record.epic ? ` · ${record.epic}` : ""}]\n${record.output}`) }));
  notes.push(...team.cancel(cancels, "maestro"), ...(await team.dispatch(actions.map((a) => resolveTarget(a, data.epics)), hasCoordinator)));
  if (!opts?.team) await team.idle();
  const full = notes.length ? `${reply}\n\n${notes.join("\n")}`.trim() : reply;
  await logMaestro(logPath, { role: "maestro", text: full });
  return full;
}

let restarting = false;

async function harnessUpdate(): Promise<import("./doctor/updates.js").PendingUpdate | undefined> {
  const [{ pendingUpdate }, { hubPath }] = await Promise.all([import("./doctor/updates.js"), import("./mcp-hub.js")]);
  return pendingUpdate(dirname(PKG_HARNESS), { socketsDir: dirname(hubPath()), ownPanels: [process.pid] });
}

async function reopenPanel(): Promise<number> {
  const { prepareRelaunch, relaunch } = await import("./restart.js");
  console.log("[harness] reiniciando…");
  return relaunch(await prepareRelaunch(harnessUpdate, [process.execPath, process.argv[1]]));
}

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
        spawnSync(process.execPath, [process.argv[1], ...argv], { stdio: "inherit", cwd: process.cwd(), env: { ...envWithoutConfig(), [INSIDE_PANEL]: "1" } });
        await Promise.all([forgetBoardReads(), rereadMcpServers()]);
        return "comando interativo concluído — de volta ao board";
      },
    };
  }
  if (argv[0] === "restart") return { output: "reiniciando…", restart: (restarting = true) };
  const insidePanel = { ...process.env, [INSIDE_PANEL]: "1" };
  const result = await runCaptured(process.execPath, [process.argv[1], ...argv], { env: insidePanel });
  const output = result.exitCode === 0 ? result.output : `${result.output}\n⚠ saiu com código ${result.exitCode}`;
  if (argv[0] !== "doctor" || argv.includes("--dry-run")) return { output };
  const update = await harnessUpdate().catch(() => undefined);
  if (!update || update.blocked) return { output };
  const busy = liveRunCount();
  if (busy) return { output: `${output}\n${busy} agente(s) trabalhando: digite /restart para reiniciar já. Quem trabalha num épico volta sozinho.` };
  return { output, restart: (restarting = true) };
}

async function cancelRun(runId: string): Promise<string> {
  const target = (await readAllRuns()).find((r) => r.id === runId);
  const result = await cancelRunById(RUNS_DIR, runId);
  if (!target || result === "not-found") return `Run ${runId} não encontrado.`;
  if (result === "already-done") return `O run de ${target.agent} já tinha encerrado: nada foi cancelado.`;
  const what = `${target.agent} via ${target.provider}\nTarefa: ${target.task.slice(0, 90)}\nRun: ${runId}`;
  if (result === "wait-cancelled") return `⛔ ${what}\nEle esperava para tentar de novo e não volta mais sozinho.`;
  if (result === "orphan-cleaned") return `⛔ Run órfão fechado como cancelado (o processo dono não existe mais): ${what}`;
  const how = result === "requested" ? "O pedido foi pro outro processo do harness que é dono dele." : "Mandei parar; se não sair em alguns segundos, é encerrado à força.";
  return `⛔ Cancelando ${what}\n${how} O run aparece como cancelado quando o agente sair.\nPra retomar: despache de novo pelo Maestro (i) ou pela linha de comando (:).`;
}

let liveHub: LiveHub | undefined;

async function shutdown(): Promise<number> {
  liveTeam?.close();
  mcpHub?.close();
  liveHub?.close();
  const commands = capturedCount();
  const [runs] = await Promise.all([shutdownRuns(), stopCaptured()]);
  return runs + commands;
}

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

let catalog: import("./provider-models.js").ModelCatalog | undefined;
const modelCatalog = async () => (catalog ??= new (await import("./provider-models.js")).ModelCatalog());

async function loadCompletion(): Promise<import("./tui/complete.js").CompletionSource> {
  const { execFile } = await import("node:child_process");
  const files = await new Promise<string[]>((done) =>
    execFile("git", ["ls-files", "-z", "--cached", "--others", "--exclude-standard"], { maxBuffer: 32_000_000, timeout: 5_000 }, (err, out) => done(err ? [] : out.split("\0").filter((f) => f && !f.startsWith(".harness/")))),
  );
  const agents = await loadAgents(join(HARNESS_DIR, "agents")).catch((): AgentDef[] => []);
  const models = (await modelCatalog()).peek(agents.map((a) => a.provider));
  return { files, agents: agents.map((a) => a.name), models: Object.fromEntries(agents.map((a) => [a.name, models[a.provider]])) };
}

async function loadFiles(run: RunRecord): Promise<import("./filetree.js").AgentFiles> {
  const { loadAgentFiles } = await import("./filetree.js");
  const { TranscriptReader } = await import("./transcript.js");
  const later = (await readAllRuns()).some((r) => r.cwd === run.cwd && r.startedAt > run.startedAt);
  return loadAgentFiles(run, new TranscriptReader(join(RUNS_DIR, `${run.id}.jsonl`)).read(), run.status === "running" || !later);
}

async function loadFlow(): Promise<import("./flow.js").FlowStage[] | undefined> {
  const text = await readFile(join(HARNESS_DIR, "fluxo.json"), "utf8").catch(() => undefined);
  if (text === undefined) return undefined;
  const { parseFlow } = await import("./flow.js");
  return parseFlow(text);
}

let sharedMemory: { at: number; ok: boolean } | undefined;

async function loadInfo(): Promise<string> {
  const { memoriaPage } = await import("./info.js");
  const agents = await loadAgents(join(HARNESS_DIR, "agents"));
  const records = await readAllRuns();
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
  const lessons = await Promise.all(agents.map(async (a) => ({ agent: a.name, lessons: await loadLessons(RUNS_DIR, a.name) })));
  return memoriaPage({ lessons, skills, agents, records, dirs: await loadWorkdirs(), shared: sharedMemory.ok, skillsPath });
}

async function loadWorkdirs(): Promise<Record<string, string>> {
  return JSON.parse(await readFile(join(HARNESS_DIR, "workdirs.json"), "utf8").catch(() => "{}")) as Record<string, string>;
}

async function agentPluginDirs(record: RunRecord): Promise<string[] | undefined> {
  const agent = await loadAgent(join(HARNESS_DIR, "agents"), record.agent).catch(() => undefined);
  return agent && (await agentPlugins(agent, "claude-code")).dirs;
}

interface SharedServers {
  pool: import("./mcp.js").McpPool;
  path?: string;
  close: () => void;
}

let mcpHub: SharedServers | undefined;
let openingHub: Promise<SharedServers> | undefined;
const sharedServers = (): Promise<SharedServers> => (openingHub ??= openMcpHub());

async function openMcpHub(): Promise<SharedServers> {
  const { discoverMcp, McpPool } = await import("./mcp.js");
  const { openHub } = await import("./mcp-hub.js");
  const pool = new McpPool(await discoverMcp({ harnessDir: HARNESS_DIR }));
  const hub = await openHub(pool).catch(() => undefined);
  return (mcpHub = { pool, path: hub?.path, close: () => (hub?.close(), pool.close()) });
}

async function mcpInUse(defs: import("./mcp.js").McpServerDef[]): Promise<import("./mcp.js").McpServerDef[]> {
  const agents = await loadAgents(join(HARNESS_DIR, "agents")).catch((): AgentDef[] => []);
  return (await import("./mcp-catalog.js")).serversInUse(defs, agents.flatMap((agent) => agent.mcp ?? []));
}

async function rereadMcpServers(): Promise<void> {
  if (!mcpHub) return;
  const { discoverMcp } = await import("./mcp.js");
  mcpHub.pool.replace(await discoverMcp({ harnessDir: HARNESS_DIR }));
}

async function mcpAccess(allow: string[] = []): Promise<import("./mcp.js").McpAccess | undefined> {
  const { discoverMcp, McpGateway, onlyCentral } = await import("./mcp.js");
  const only = await onlyCentral(HARNESS_DIR);
  if (!allow.length) return only ? { only, open: () => new McpGateway([], []) } : undefined;
  const hub = await sharedServers();
  const { defs } = hub.pool;
  await new McpGateway(hub.pool, allow).ready();
  const used = new Set(allow.map((a) => a.split("/")[0]));
  const vars = new Set(["HARNESS_DIR", "HARNESS_ORG", "DOCKER_HOST", "XDG_RUNTIME_DIR", "XDG_CONFIG_HOME", "HARNESS_MCP_TOKENS", ...defs.filter((d) => used.has(d.name)).flatMap((d) => d.vars)]);
  return {
    only,
    gateway: { command: process.execPath, args: [hub.path ? join(dirname(fileURLToPath(import.meta.url)), "mcp-serve.js") : fileURLToPath(import.meta.url), "mcp", "serve", "--allow", allow.join(","), "--harness", resolve(HARNESS_DIR), ...(hub.path ? ["--central", hub.path] : [])], vars: [...vars].filter((v) => process.env[v] !== undefined) },
    open: () => new McpGateway(hub.pool, allow),
  };
}

async function agentMcp(record: RunRecord): Promise<import("./mcp.js").McpAccess | undefined> {
  return mcpAccess((await loadAgent(join(HARNESS_DIR, "agents"), record.agent).catch(() => undefined))?.mcp);
}

const agentReach = async (record: RunRecord): Promise<import("./types.js").Reach | undefined> => (await loadAgent(join(HARNESS_DIR, "agents"), record.agent).catch(() => undefined))?.reach;

const harnessJson = async <T>(file: string): Promise<T> => {
  const text = await readFile(join(HARNESS_DIR, file), "utf8").catch(() => "{}");
  try {
    return JSON.parse(text) as T;
  } catch {
    throw new Error(`${file} não é um JSON válido`);
  }
};

async function openLogs(): Promise<{ reader: import("./logs.js").LogReader; close: () => void }> {
  const { DEFAULT_LOGS, LogReader } = await import("./logs.js");
  const { discoverMcp, McpGateway } = await import("./mcp.js");
  const config = { ...DEFAULT_LOGS, ...(JSON.parse(await readFile(join(HARNESS_DIR, "logs.json"), "utf8").catch(() => "{}")) as object) };
  const gateway = new McpGateway(mcpHub?.pool ?? (await discoverMcp({ harnessDir: HARNESS_DIR })), []);
  return { reader: new LogReader(() => gateway.client(config.servidor), config), close: () => gateway.close() };
}

async function printConnections(): Promise<void> {
  const { checkAll, CONNECTIONS } = await import("./connections/catalog.js");
  const { mcpConnections } = await import("./connections/mcp-servers.js");
  const { connectionReport } = await import("./connections/report.js");
  console.log(connectionReport(await checkAll([...CONNECTIONS, ...(await mcpConnections(HARNESS_DIR)).filter(({ group }) => group !== "catalog")])));
}

async function runDoctor(repair: boolean): Promise<void> {
  const [{ diagnose, LOCAL_SECTIONS, needsPerson, renderDiagnosis }, { connectionsAnswer, dependenciesAreInstalled }, { checkAll }, { ensureDeps }, { hubPath }, { memoryAnswers }, { harnessIsCurrent, programsAreCurrent }, { institutionIsCurrent }] = await Promise.all([
    import("./doctor/index.js"),
    import("./doctor/environment.js"),
    import("./connections/catalog.js"),
    import("./deps.js"),
    import("./mcp-hub.js"),
    import("./doctor/memory.js"),
    import("./doctor/updates.js"),
    import("./doctor/institution.js"),
  ]);
  const sections = [
    ...LOCAL_SECTIONS,
    ...(currentOrg() ? [] : [{ title: "Memória", check: memoryAnswers() }]),
    { title: "Conexões", check: connectionsAnswer(checkAll) },
    { title: "Dependências", check: dependenciesAreInstalled(() => harnessJson("deps.json"), ensureDeps) },
  ];
  const updates = [
    { title: "Regras", check: institutionIsCurrent },
    { title: "Programas", check: programsAreCurrent() },
    { title: "Harness", check: harnessIsCurrent(dirname(PKG_HARNESS), { openPanel: process.env[INSIDE_PANEL] === "1" ? process.ppid : undefined }) },
  ];
  const context = { harnessDir: HARNESS_DIR, packagedDir: PKG_HARNESS, runsDir: RUNS_DIR, configDir: configDir(), socketsDir: dirname(hubPath()), repair, now: Date.now() };
  const all = [...(await diagnose(sections, context)), ...(await diagnose(updates, context))];
  console.log(renderDiagnosis(all));
  if (needsPerson(all)) process.exitCode = 1;
}

const INSIDE_PANEL = "HARNESS_INSIDE_PANEL";

async function connectThenOpen(): Promise<void> {
  const { runConnect } = await import("./tui/connect/app.js");
  const { addServer, mcpConnections } = await import("./connections/mcp-servers.js");
  const insidePanel = process.env[INSIDE_PANEL] === "1";
  const tools = { add: addServer(HARNESS_DIR), list: () => mcpConnections(HARNESS_DIR) };
  if ((await runConnect({ insidePanel, tools })) === "panel" && !insidePanel) await openDashboard();
}

async function openDashboard(): Promise<void> {
  if (process.stdout.isTTY) {
    const { runTui } = await import("./tui.js");
    const { LiveHub } = await import("./live.js");
    const { SessionStore, continueRun, withMaestroTranscript } = await import("./tui/session-data.js");
    const { openTranscript } = await import("./transcript.js");
    const live = (liveHub = new LiveHub());
    const mainPath = join(RUNS_DIR, "..", "maestro", `${new Date().toISOString().replace(/[:.]/g, "-")}-${process.pid}.jsonl`);
    const mainLog = openTranscript(mainPath);
    const store = new SessionStore(RUNS_DIR, mainPath);
    let agentDone: (record: RunRecord, extra?: string) => void = () => {};
    const team = (liveTeam = await createTeam({ live, keepPending: true, report: ({ record, extra }) => agentDone(record, extra) }));
    const { pool } = await sharedServers();
    const logs = await openLogs();
    await runTui(loadBoardData, {
      onOpen: async () => {
        const { RESTART_NOTE } = await import("./restart.js");
        const note = process.env[RESTART_NOTE];
        delete process.env[RESTART_NOTE];
        void refreshInstitution().catch(() => undefined);
        const back = process.env.HARNESS_RESUME === "0" ? [] : await team.reopen();
        const returned = back.length ? `↻ ${back.length} interrompido(s) no último fechamento voltaram: ${back.join(", ")}` : undefined;
        return [note, returned].filter(Boolean).join(" · ") || undefined;
      },
      logsConfig: logs.reader.config,
      loadLogs: async (filter) => {
        const [page, ...values] = await Promise.all([logs.reader.read(filter), ...logs.reader.config.filtros.map((l) => logs.reader.options(l, filter).catch(() => undefined))]);
        const options = Object.fromEntries(logs.reader.config.filtros.flatMap((l, i) => (values[i] ? [[l, values[i]]] : [])));
        return { page, options };
      },
      loadRevisor: async () => {
        const { readRevisor } = await import("./revisor.js");
        const cfg = await pullConfig();
        return { page: await readRevisor(cfg), reviewers: cfg.revisores ?? [] };
      },
      onReview: async (pull) => {
        const { reviewTask } = await import("./revisor.js");
        const agent = (await pullConfig()).agente ?? "revisor";
        return (await team.dispatch([{ agent, task: reviewTask(pull) }], false)).join("\n");
      },
      autoReview: async (onUpdate) => {
        const scope = await pullConfig();
        const cfg = scope.auto;
        if (!cfg?.ligado) return undefined;
        const { AutoReviewer, autoReviewTask, parsePending, pullName, pullStatus, runJson } = await import("./autoreview.js");
        if (!Array.isArray(cfg.descobrir) || !cfg.descobrir.length) throw new Error('falta "descobrir" em revisor.json');
        await loadAgent(join(HARNESS_DIR, "agents"), cfg.agente);
        const home = (path: string) => path.replace(/^~(?=\/)/, homedir());
        const reviewer = new AutoReviewer({
          cfg,
          discover: async () => parsePending(await runJson(cfg.descobrir.map(home))).filter((p) => !scope.org || inScope(p.repo, scope)),
          status: pullStatus,
          run: async (p) => {
            const first = await execute("dispatch", cfg.agente, autoReviewTask(p), { dryRun: false, card: pullName(p), cwd: cfg.pasta && home(cfg.pasta), quiet: true, live });
            return first && team.finish(first);
          },
          quotaAt: async () => {
            const { nextTry } = await import("./failover.js");
            return nextTry(getProvider((await loadAgent(join(HARNESS_DIR, "agents"), cfg.agente)).provider), await failoverDeps());
          },
          askPerson: async (p) => void (await (await import("./questions.js")).updateQuestions(QUESTIONS_PATH, { asked: [{ text: `O revisor tentou duas vezes e não publicou o review de ${pullName(p)}. Ele segue tentando, cada vez mais espaçado. Você olha essa PR?` }] })),
          closing: () => live.closed,
          statePath: join(RUNS_DIR, "..", "revisor-auto.json"),
          onUpdate,
        });
        reviewer.start();
        return reviewer;
      },
      guardian: async (onUpdate) => {
        const cfg = await guardianConfig();
        if (!cfg?.ligado) return undefined;
        const { Guardian } = await import("./guard/guardian.js");
        await loadAgent(join(HARNESS_DIR, "agents"), cfg.agente);
        const guardian = new Guardian({ cfg, hub: live, run: (task) => execute("run", cfg.agente, task, { dryRun: false, quiet: true }), onUpdate });
        guardian.start();
        return guardian;
      },
      scrum: async (onUpdate) => {
        const cfg = await scrumConfig();
        if (!cfg?.ligado) return undefined;
        const { ScrumMaster } = await import("./scrum.js");
        await loadAgent(join(HARNESS_DIR, "agents"), cfg.agente);
        const master = new ScrumMaster({
          cfg,
          gaps: () => readGaps(cfg),
          nudge: (epic, message) => team.nudge(epic, message),
          run: (task) => execute("dispatch", cfg.agente, task, { dryRun: false, quiet: true, live }),
          closing: () => live.closed,
          statePath: join(RUNS_DIR, "..", "scrum.json"),
          onUpdate,
        });
        master.start();
        return master;
      },
      onBrowse: (url) => {
        if (!url.startsWith("https://github.com/")) return;
        const child = spawn(process.platform === "darwin" ? "open" : "xdg-open", [url], { stdio: "ignore", detached: true });
        child.on("error", () => {});
        child.unref();
      },
      loadDeps: async (onUpdate) => (await import("./deps.js")).ensureDeps(await harnessJson("deps.json"), true, onUpdate),
      loadMcp: async (onUpdate) => {
        const { discoverMcp, probeAll } = await import("./mcp.js");
        pool.replace(await discoverMcp({ harnessDir: HARNESS_DIR }));
        return probeAll(await mcpInUse(pool.defs), onUpdate, undefined, pool);
      },
      onMcp: async (name, onPage) => {
        const def = pool.defs.find((d) => d.name === name);
        if (!def) throw new Error(`${name} não está mais declarado`);
        const { probe } = await import("./mcp.js");
        pool.drop(name);
        let status = await probe(def, undefined, pool);
        if (status.state === "auth" && def.url) {
          const { signIn } = await import("./mcp-oauth.js");
          await signIn(def, (page) => (openInBrowser(page), onPage()));
          status = await probe(def, undefined, pool);
        }
        return status;
      },
      onMaestro: (message, history, shown) => withMaestroTranscript(mainLog, shown ?? message, (onEvents) => maestroAnswer(message, history, { live, onEvents, team }), shown !== undefined),
      onAgentDone: (listener) => void (agentDone = listener),
      loadInfo,
      loadFiles,
      onAnswered: async (id) => void (await (await import("./questions.js")).updateQuestions(QUESTIONS_PATH, { solved: [id] })),
      onPriority: async (key, level) => {
        const next = await setPriority(PRIORITY_PATH, key, level);
        team.prioritize(next);
        return next;
      },
      onModel: async ({ agent, choice, provider }) => (await import("./model-choice.js")).saveChoice(agent.file, choice, provider),
      onHide: (key, hidden) => setHidden(HIDDEN_PATH, key, hidden),
      onDismiss: (ids) => dismiss(DISMISSED_PATH, ids),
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
      onSessionMessage: async (id, message) => {
        const first = (await readAllRuns()).find((r) => r.id === id);
        if (first?.agent === COORDINATOR && first.epic) return team.order(first.epic, message, id);
        return continueRun(RUNS_DIR, id, message, { getProvider, ...switching, pluginDirs: agentPluginDirs, mcp: agentMcp, reach: agentReach, live });
      },
    });
    logs.close();
    const stopped = await shutdown();
    if (stopped) console.log(`[harness] ${stopped} agente(s) interrompido(s) na saída. Quem trabalhava num épico volta quando você abrir de novo.`);
    process.exit(restarting ? await reopenPanel() : 0);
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
      !["--provider", "--model", "--epic", "--k", "--agent", "--verify", "--max-attempts", "--budget", "--message", "--allow", "--harness", "--nivel", "--desde", "--texto", "--limite", "--filtro"].includes(rest[i - 1]),
  );

  if (!cmd) {
    const { readyLocally } = await import("./connections/catalog.js");
    if (!process.stdin.isTTY) return printConnections();
    if (await readyLocally()) return openDashboard();
    return connectThenOpen();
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
    case "model": {
      const { choiceLabel, DEFAULT_WORD, parseChoice, saveChoice } = await import("./model-choice.js");
      const [name, ...wanted] = rest;
      const agents = name ? [await loadAgent(join(HARNESS_DIR, "agents"), name)] : await loadAgents(join(HARNESS_DIR, "agents"));
      const rows = (await import("./agent-rows.js")).agentRows(agents, []);
      if (!wanted.length) {
        for (const a of rows) console.log(`${bold(padEndVisible(a.name, 14))} ${padEndVisible(choiceLabel(a.choice), 34)} ${muted(a.provider)}`);
        const suggested = name ? await (await modelCatalog()).of(rows[0].provider) : [];
        if (suggested.length) console.log(`modelos do ${rows[0].provider}: ${suggested.join(", ")}`);
        console.log(muted(`Trocar: harness model <agente> <modelo|${DEFAULT_WORD}> [esforço|${DEFAULT_WORD}]`));
        break;
      }
      const choice = parseChoice(rows[0].provider, rows[0].choice, wanted);
      await saveChoice(rows[0].file, choice);
      console.log(`${rows[0].name}: ${choiceLabel(choice)}. Vale a partir da próxima conversa dele.`);
      break;
    }
    case "providers": {
      const { latestLimits, limitsText } = await import("./usage.js");
      await Promise.all([refreshCodexLimits(), (await import("./plan-limits.js")).refreshPlanLimits()]);
      const now = Date.now();
      const limits = latestLimits(await readAllRuns(), now);
      for (const p of Object.values(PROVIDERS)) {
        const a = await p.available();
        const plan = a.ok ? limitsText(limits.get(p.id), now) : "";
        console.log(`${statusDot(a.ok ? "ok" : "fail")} ${bold(padEndVisible(p.id, 12))} ${a.ok ? "disponível" : "indisponível"} ${muted(`· ${a.detail}`)}${plan ? ` · ${plan}` : ""}`);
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
    case "protecao": {
      const { readGuardLog, renderGuardLog } = await import("./guard/log.js");
      const cfg = await guardianConfig();
      console.log(renderGuardLog(await readGuardLog(20), cfg?.ligado ? cfg.agente : undefined));
      break;
    }
    case "scrum": {
      const cfg = await scrumConfig();
      if (!cfg) throw new Error("Sem scrum.json no diretório do harness: veja o exemplo no README.");
      const gaps = await readGaps(cfg);
      for (const g of gaps) console.log(`${bold(g.key)} ${muted(g.epic)}  ${g.status} → ${accent(g.to)}\n  ${g.why}`);
      console.log(gaps.length ? `\n${gaps.length} card(s) atrás do trabalho. Este comando só lê; quem cobra é a tela aberta.` : "O quadro acompanha o trabalho.");
      break;
    }
    case "epics": {
      const source = await activeEpicSource();
      if (!source) throw new Error("Nenhum quadro conectado. Rode: gaqno-harness connect");
      const { renderEpics } = await import("./epics.js");
      const boards = await boardsFile();
      console.error(muted(`quadros: ${boards.path}`));
      const read = await source.read(boards.text);
      console.log(renderEpics(read.epics));
      for (const b of read.boards ?? []) if (b.error) console.error(`⚠ não li o quadro ${b.nome}: ${b.error}`);
      if (read.boards?.some((b) => b.error)) process.exitCode = 1;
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
          { itemKey, title, agent: agentName, maxAttempts: Number(optValue("--max-attempts") ?? 3), budgetTokens: Number(optValue("--budget") ?? 0) },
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
        const closed = await waitClosed(RUNS_DIR, runId, 10_000);
        console.log(closed ? `⛔ Run ${runId} cancelado.` : `Pedido feito, mas o dono do run ${runId} ainda não respondeu. Confira com: gaqno-harness status`);
        if (!closed) process.exitCode = 1;
        break;
      }
      console.log(
        result === "wait-cancelled"
          ? `⛔ Run ${runId} esperava para tentar de novo e não volta mais.`
          : result === "orphan-cleaned"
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
    case "deps": {
      const { ensureDeps, renderDeps } = await import("./deps.js");
      console.log(renderDeps(await ensureDeps(await harnessJson("deps.json"), rest.includes("--instalar"))));
      break;
    }
    case "mcp": {
      const { discoverMcp, McpGateway, probe, probeAll, renderMcp, serveGateway } = await import("./mcp.js");
      const defs = await discoverMcp({ harnessDir: optValue("--harness") ?? HARNESS_DIR });
      if (rest[0] === "serve") {
        const allow = (optValue("--allow") ?? "").split(",").filter(Boolean);
        if (!allow.length) throw new Error("Uso: gaqno-harness mcp serve --allow servidor,servidor/ferramenta");
        const central = optValue("--central");
        if (central && (await (await import("./mcp-relay.js")).relay(central, allow))) process.exit(0);
        await serveGateway(new McpGateway(defs, allow));
        process.exit(0);
      }
      if (rest[0] === "login" || rest[0] === "logout") {
        const def = defs.find((d) => d.name === rest[1]);
        if (!def?.url) throw new Error(`Uso: gaqno-harness mcp ${rest[0]} <servidor remoto>. Remotos: ${defs.filter((d) => d.url).map((d) => d.name).join(", ") || "nenhum"}`);
        const { logout, signIn } = await import("./mcp-oauth.js");
        if (rest[0] === "logout") await logout(def.url);
        else await signIn(def, (page) => (openInBrowser(page), console.log(`Conclua o login no navegador. Se ele não abriu, use este endereço:\n${page}`)));
        console.log(rest[0] === "logout" ? `Login de ${def.name} esquecido nesta máquina.` : renderMcp([await probe(def)]));
        break;
      }
      console.log(renderMcp(await probeAll(await mcpInUse(defs))));
      break;
    }
    case "logs": {
      const { formatLogLine } = await import("./logs.js");
      const { reader, close } = await openLogs();
      const pairs = rest.filter((_, i) => rest[i - 1] === "--filtro").map((p) => [p.slice(0, p.indexOf("=")), p.slice(p.indexOf("=") + 1)] as const);
      if (pairs.some(([k, v]) => !/^[A-Za-z_]\w*$/.test(k) || !v)) throw new Error("--filtro espera label=valor");
      const since = optValue("--desde") ?? "1h";
      if (!/^\d+[smhd]$/.test(since)) throw new Error("--desde espera um período como 15m, 1h ou 2d");
      const page = await reader.read({ labels: { ...reader.config.inicial, ...Object.fromEntries(pairs) }, level: optValue("--nivel"), text: optValue("--texto"), since }, Math.min(100, Number(optValue("--limite")) || 50));
      close();
      if (page.error) throw new Error(`não consegui ler os logs: ${page.error}`);
      const { sanitizeTerminal } = await import("./tui/text.js");
      for (const l of [...page.lines].reverse()) console.log(rest.includes("--json") ? JSON.stringify(l) : sanitizeTerminal(formatLogLine(l, reader.config.filtros)).replace(/\n/g, " "));
      console.error(`[harness] ${page.lines.length} linhas · ${page.query} · últimos ${since}`);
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
        console.log(pluginsMod.renderPlugins(await (await import("./institution.js")).allPlugins()));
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
      await writeFile(path, maskSecrets(appendIdeia(md, { titulo, observacao: observacao ?? "" })));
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
    case "orgs": {
      const orgs = await listOrgs();
      if (!orgs.length) console.log("Nenhuma organização separada. Crie uma com: gaqno-harness --org <nome>");
      for (const { name, config } of orgs) {
        const { jira, github, org } = await loadConfig(config);
        const board = jira ? `Jira ${jira.project ?? jira.baseUrl}` : github ? `GitHub Projects ${github.owner}` : "sem quadro";
        console.log(`${name === currentOrg() ? "●" : "○"} ${name} · ${board} · ${org ? `PRs de ${org}` : "sem organização de PRs"}`);
      }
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
    case "doctor": {
      await runDoctor(!rest.includes("--dry-run"));
      break;
    }
    case "connect": {
      if (!process.stdin.isTTY) return printConnections();
      await connectThenOpen();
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
      const runs = (await readAllRuns()).reverse();
      if (!runs.length) console.log("Nenhum run registrado ainda.");
      for (const r of runs.slice(0, 10)) {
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

if (windowsNodeInWsl()) {
  console.error(WINDOWS_NODE_IN_WSL);
  process.exit(1);
}
includeUserBins();
stopAgentsOnSignals();
applyConfigToEnv()
  .then(() => main())
  .then(() => mcpHub?.close())
  .catch((err: Error) => {
    console.error(`[harness] erro: ${err.message}`);
    process.exit(1);
  });
