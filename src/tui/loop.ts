import { MAX_PRIORITY, PRIORITY_NAME } from "../priority.js";
import { emitKeypressEvents } from "node:readline";
import { truncateVisible } from "../theme.js";
import type { LiveHub } from "../live.js";
import { agentDoneMessage, DEFAULT_AUTO_STEPS } from "../maestro.js";
import { runOutcome, type RunRecord } from "../types.js";
import { bannerLines, decorateScreen, initialLiveUi, liveKey, type LiveScreen } from "./live-ui.js";
import { boardKeys } from "./board-view.js";
import { measurePanel } from "./panels.js";
import { applyDetailKey, detailUi, type RunDecision } from "./detail-state.js";
import { detailScroll } from "./detail-view.js";
import { attentionItems, attentionScroll, cancelTargets } from "./attention.js";
import type { CompletionSource } from "./complete.js";
import { renderTui } from "./render.js";
import { animateLines, clockFrame, STEP_MS } from "./animate.js";
import type { AgentFiles } from "../filetree.js";
import { selectedAgent } from "./detail-view.js";
import { enqueueTurn } from "./state.js";
import type { LogFilter, LogsConfig, LogsPage } from "../logs.js";
import type { DepStatus } from "../deps.js";
import type { Pull, RevisorPage } from "../revisor.js";
import type { McpStatus } from "../mcp.js";
import { initialLogsUi } from "./logs-view.js";
import { choiceLabel } from "../model-choice.js";
import type { ChoiceRequest } from "./agents-view.js";
import { isInfoView, type InfoView } from "./tabs.js";
import type { SessionsData } from "./session-data.js";
import { sessionKeyContext } from "./session-view.js";
import { anchorSelection, applyKey, initialTuiState, normalizeKey, type ChatEntry, type TuiData, type TuiState } from "./state.js";

/** Os índices das linhas que mudaram entre dois frames — o redraw escreve só elas. */
export function diffLines(prev: string[], next: string[]): number[] {
  const changed: number[] = [];
  for (let i = 0; i < Math.max(prev.length, next.length); i++) {
    if (prev[i] !== next[i]) changed.push(i);
  }
  return changed;
}

/**
 * Prepara o frame pro redraw no lugar: trunca cada linha na largura
 * do terminal e fecha com ESC[K (apaga até o fim da linha). Sem o
 * ESC[K, quando a linha nova é mais curta que a do frame anterior, o
 * resto da antiga fica vazando na tela — foi o que o print do Gabriel
 * mostrou ("desenvolvimentoto", cabeçalhos sobrepostos). Tab e outros
 * controles saem: moveriam o cursor sem entrar na conta da largura. Escape
 * só passa se for cor: o resto viria da saída de um agente.
 */
export function frameLines(content: string, cols: number): string {
  return content
    .split("\n")
    .map((line) => truncateVisible(line.replace(/\t/g, "  ").replace(/[\x00-\x1a\x1c-\x1f\x7f]/g, "").replace(/\x1b(?!\[[0-9;]*m)/g, ""), cols) + "\x1b[K")
    .join("\n");
}

/**
 * Corte de segurança de TODA view: nunca mais linhas que a tela, senão o
 * terminal rola e o redraw por diferença (posição absoluta) erra a linha.
 * A última linha, o rodapé, sempre fica.
 */
export function fitRows(lines: string[], rows: number): string[] {
  return lines.length <= rows ? lines : [...lines.slice(0, rows - 1), lines[lines.length - 1]];
}

// Tela alternativa, sem cursor e sem quebra automática: se o terminal medir
// um caractere mais largo que nós, a sobra some em vez de virar linha nova.
// O bracketed paste marca começo e fim da colagem: um Enter colado não envia.
const ENTER_SCREEN = "\x1b[?1049h\x1b[?25l\x1b[?7l\x1b[?2004h";
const LEAVE_SCREEN = "\x1b[?2004l\x1b[?7h\x1b[?25h\x1b[?1049l";

/** Loop da TUI: só roda com TTY de verdade; quem chama decide o fallback. */
export type CommandResult = { output: string } | { interactive: true; run: () => Promise<string> };

export async function runTui(
  load: (view: { detailKey?: string; background?: boolean }) => Promise<TuiData>,
  opts?: {
    /** `shown`: turno automático, com o texto curto que a conversa mostra no lugar da mensagem. */
    onMaestro?: (message: string, history: ChatEntry[], shown?: string) => Promise<string>;
    /** Avisa quando termina um agente que o Maestro despachou. */
    onAgentDone?: (listener: (record: RunRecord, extra?: string) => void) => void;
    /** O texto das abas Ideias, Memória e Agentes. */
    /** O usuário respondeu uma pergunta do Maestro. */
    onAnswered?: (id: string) => Promise<void>;
    onIdeia?: (decision: { index: number; titulo: string; estado: string }) => Promise<void>;
    /** Retoma quem o último fechamento interrompeu; resolve com o que dizer na tela. */
    onOpen?: () => Promise<string | undefined>;
    /** Tira um épico da lista ou devolve; resolve com a lista de ocultos. */
    /** Religa um servidor MCP; `onPage` avisa que o login abriu no navegador. */
    onMcp?: (name: string, onPage: () => void) => Promise<McpStatus>;
    /** Grava a prioridade de um épico; resolve com todas. */
    onPriority?: (key: string, level: number) => Promise<Record<string, number>>;
    /** Grava o modelo e o esforço de um agente. */
    onModel?: (request: ChoiceRequest) => Promise<void>;
    onHide?: (key: string, hidden: boolean) => Promise<string[]>;
    onDismiss?: (ids: string[]) => Promise<string[]>;
    /** Os arquivos em que um agente mexeu, para a árvore do épico. */
    loadFiles?: (run: RunRecord) => Promise<AgentFiles>;
    /** Logs do Grafana com os filtros da aba, e os valores que cada filtro oferece. */
    loadLogs?: (filter: LogFilter) => Promise<{ page: LogsPage; options: Record<string, string[]> }>;
    logsConfig?: LogsConfig;
    /** Mede os servidores MCP, avisando a cada resultado. */
    loadMcp?: (onUpdate: (all: McpStatus[]) => void) => Promise<unknown>;
    /** PRs e reviews da aba Revisor. */
    loadRevisor?: () => Promise<{ page: RevisorPage; reviewers: string[] }>;
    /** Põe o agente para revisar a PR; devolve o que aconteceu com o despacho. */
    onReview?: (pull: Pull) => Promise<string>;
    onBrowse?: (url: string) => void;
    /** Revisão automática: avisa o que está fazendo; devolve as rédeas, ou nada se não foi configurada. */
    autoReview?: (onUpdate: (text: string) => void) => Promise<{ toggle: () => Promise<void>; stop: () => void } | undefined>;
    /** Cobrança dos cards parados: avisa o que fez; nada, se não foi configurada. */
    scrum?: (onUpdate: (text: string) => void) => Promise<{ stop: () => void } | undefined>;
    /** Confere e instala as dependências, avisando a cada passo. */
    loadDeps?: (onUpdate: (all: DepStatus[]) => void) => Promise<unknown>;
    loadInfo?: (view: InfoView) => Promise<string>;
    /** Passos que o Maestro dá sozinho por mensagem do usuário; 0 desliga. */
    autoSteps?: number;
    onCommand?: (line: string) => Promise<CommandResult>;
    onCancel?: (runId: string) => Promise<string>;
    /** Aprova ou rejeita o run confirmado na aba [2] do detalhe. */
    onDecide?: (decision: RunDecision) => Promise<string>;
    /** Quantos agentes morrem se a TUI sair agora. */
    liveRuns?: () => number;
    /** Permissões e mensagens dos agentes que rodam neste processo. */
    live?: LiveHub;
    /** Leitura local da view de sessão, chamada a cada meio segundo com ela na tela. */
    loadSessions?: (open: string) => SessionsData;
    /** Arquivos e agentes que o autocompletar sugere. */
    loadCompletion?: () => Promise<CompletionSource>;
    /** Continua a conversa de um run terminado; resolve quando o run nasceu. */
    onSessionMessage?: (runId: string, message: string) => Promise<void>;
  },
): Promise<void> {
  let state: TuiState = { ...initialTuiState(), logs: initialLogsUi(opts?.logsConfig), view: "session" }; // a conversa é a entrada; Tab leva ao board
  const stdin = process.stdin;
  process.stdout.write(ENTER_SCREEN);
  const { splashFrames } = await import("../ascii.js");
  let data = await splashFrames("carregando…", () => load({ background: true }), 150);
  stdin.setRawMode?.(true);
  stdin.resume();
  emitKeypressEvents(stdin);

  let lastFrame: string[] | null = null;
  let forceFull = true;
  let lastViewKey = "";
  let liveUi = initialLiveUi();
  const hub = opts?.live;
  const liveScreen = (h: LiveHub): LiveScreen => ({ hub: h, state, records: data.records, size: { width: process.stdout.columns || 120, height: process.stdout.rows || 24 } });
  // O que sobra para a tela depois dos avisos do canal vivo, que ficam no topo.
  const screenSize = () => ({ cols: process.stdout.columns || 120, rows: (process.stdout.rows || 24) - (hub ? bannerLines(liveUi, liveScreen(hub)).length : 0) });
  // Com o terminal emprestado a um comando, ou já devolvido na saída, um tick atrasado não pode desenhar por cima.
  let suspended = false;
  const draw = () => {
    if (suspended) return;
    state = { ...anchorSelection(state, boardKeys(data, state)), frame: state.frame + 1 };
    const cols = process.stdout.columns || 120; // 0 (PTY sem tamanho) também cai no padrão — senão toda linha trunca pra ""
    const { rows } = screenSize();
    state = measurePanel(data, state, Date.now(), cols, rows);
    const view = fitRows(renderTui(data, state, Date.now(), cols, rows).split("\n"), rows).join("\n");
    const lines = frameLines(hub ? decorateScreen(view, liveUi, liveScreen(hub)) : view, cols).split("\n");
    for (const [i, line] of animateLines(lines, clockFrame(Date.now()))) lines[i] = line;
    const viewKey = `${state.view}:${state.detailKey ?? ""}:${liveUi.permission.open}:${Boolean(hub?.pending().length)}`;
    if (forceFull || !lastFrame || viewKey !== lastViewKey) {
      // Trocar de aba escreve por cima e limpa a sobra: apagar tudo antes fazia a tela piscar.
      process.stdout.write(`${forceFull ? "\x1b[2J" : ""}\x1b[H${lines.join("\n")}\x1b[J`);
      forceFull = false;
    } else {
      // Redraw por diferença: só as linhas que mudaram são reescritas —
      // sem flicker e com uma fração dos bytes a cada segundo.
      let out = "";
      for (const i of diffLines(lastFrame, lines)) {
        out += `\x1b[${i + 1};1H` + (lines[i] ?? "\x1b[K");
      }
      if (out) process.stdout.write(out);
    }
    lastFrame = lines;
    lastViewKey = viewKey;
  };
  const reload = async () => {
    // Um tick ruim (spawn que falha, tracker que cai) nunca derruba a
    // TUI: mantém o último quadro bom e tenta de novo no próximo tick.
    try {
      const loaded = await load({ detailKey: state.view === "detail" || state.view === "thinking" ? state.detailKey : undefined, background: true });
      data = { ...loaded, sessions: data.sessions, completion: data.completion, info: data.info, files: data.files, logs: data.logs, mcp: data.mcp, revisor: data.revisor, deps: data.deps, permissions: data.permissions };
    } catch {
      // quadro anterior preservado
    }
  };
  const refreshSessions = () => {
    if (opts?.loadSessions) data = { ...data, sessions: { ...opts.loadSessions(state.session.open), live: hub?.sessions().map((s) => s.runId) } };
  };
  /** Muda quando alguma conversa ganhou linha ou algum run mudou de estado. */
  const sessionStamp = (): string => {
    const s = data.sessions;
    return s ? [s.main.length, ...Object.entries(s.transcripts).map(([id, events]) => `${id}:${events.length}`), ...s.records.map((r) => `${r.status}${r.updatedAt ?? ""}`)].join("|") : "";
  };
  let drawnSessions = "";
  // Relido quando um @ ou / é digitado: arquivo novo entra sem reabrir a TUI, e a tecla não espera o disco.
  let completionAt = 0;
  const refreshCompletion = async () => {
    if (!opts?.loadCompletion || Date.now() - completionAt < 3_000) return;
    completionAt = Date.now();
    const completion = await opts.loadCompletion().catch(() => undefined);
    if (completion) data = { ...data, completion };
    draw();
  };
  const refreshInfo = async () => {
    const view = state.view;
    if (!opts?.loadInfo || !isInfoView(view)) return;
    const text = await opts.loadInfo(view).catch((err) => `⚠ ${(err as Error).message}`);
    data = { ...data, info: { ...data.info, [view]: text } };
  };
  // Logs: uma leitura por vez vale; a que ficou para trás (o filtro mudou no meio) é descartada.
  let logsRead = 0;
  let logsAt = 0;
  const refreshLogs = async () => {
    if (!opts?.loadLogs || !opts.logsConfig) return;
    const id = ++logsRead;
    logsAt = Date.now();
    data = { ...data, logs: { config: opts.logsConfig, options: data.logs?.options ?? {}, page: data.logs?.page, loading: true } };
    const read = await opts.loadLogs(state.logs.filter).catch((err) => ({ page: { lines: [], at: Date.now(), query: "", error: (err as Error).message }, options: {} }));
    if (id !== logsRead) return;
    data = { ...data, logs: { config: opts.logsConfig, options: { ...data.logs?.options, ...read.options }, page: read.page, loading: false } };
    draw();
  };
  const logsTimer = setInterval(() => {
    // Linha aberta segura a lista: ela não pode andar enquanto é lida.
    if (state.view === "logs" && !state.paused && !state.logs.open && !data.logs?.loading && Date.now() - logsAt >= 15_000) void refreshLogs();
  }, 1_000);
  let revisorAt = 0;
  const refreshRevisor = async () => {
    if (!opts?.loadRevisor || (data.revisor?.loading && Date.now() - revisorAt < 60_000)) return;
    revisorAt = Date.now();
    data = { ...data, revisor: { reviewers: data.revisor?.reviewers ?? [], page: data.revisor?.page, auto: data.revisor?.auto, loading: true } };
    const read = await opts.loadRevisor().catch((err) => ({ reviewers: [], page: { at: Date.now(), me: "", error: (err as Error).message, forMe: [], mine: [], forOthers: [], recent: [], alive: [] } }));
    // Uma leitura que falhou não apaga a lista que estava na tela.
    const keep = read.page.error && data.revisor?.page && !data.revisor.page.error;
    if (keep) state = { ...state, notice: `não reli o GitHub: ${read.page.error}` };
    data = { ...data, revisor: keep ? { ...data.revisor!, loading: false } : { ...read, auto: data.revisor?.auto, loading: false } };
    draw();
  };
  const revisorTimer = setInterval(() => {
    if (state.view === "revisor" && !state.paused && Date.now() - revisorAt >= 120_000) void refreshRevisor();
  }, 5_000);
  let auto: { toggle: () => Promise<void>; stop: () => void } | undefined;
  void opts?.autoReview?.((text) => {
    data = { ...data, revisor: { ...(data.revisor ?? { reviewers: [], loading: false }), auto: text } };
    if (state.view === "revisor") draw();
  }).then((started) => void (auto = started), (err) => void (state = { ...state, notice: `revisão automática desligada: ${(err as Error).message}` }));
  let scrum: { stop: () => void } | undefined;
  void opts?.scrum?.((text) => void (state = { ...state, notice: text })).then((started) => void (scrum = started), (err) => void (state = { ...state, notice: `cobrança de cards desligada: ${(err as Error).message}` }));
  void opts?.onOpen?.().then((text) => text && (state = { ...state, notice: text }), (err) => (state = { ...state, notice: `não retomei os agentes interrompidos: ${(err as Error).message}` }));
  void opts?.loadDeps?.((deps) => {
    data = { ...data, deps };
    const doing = deps.find((d) => d.state === "instalando");
    if (doing) state = { ...state, notice: `instalando ${doing.name}…` };
  }).catch(() => {});
  let measuring = false;
  const measureMcp = async () => {
    if (!opts?.loadMcp || measuring) return;
    measuring = true;
    await opts.loadMcp((all) => {
      data = { ...data, mcp: all };
      draw();
    }).catch((err) => (state = { ...state, notice: `não medi os servidores: ${(err as Error).message}` }));
    measuring = false;
  };
  const connectMcp = async () => {
    const target = data.mcp?.[Math.min(state.mcpSelected, data.mcp.length - 1)];
    if (!target || !opts?.onMcp || target.state === "checking") return;
    const { name } = target;
    const put = (status: McpStatus) => {
      data = { ...data, mcp: data.mcp?.map((s) => (s.name === name ? status : s)) };
      draw();
    };
    put({ ...target, state: "checking", detail: "conectando…" });
    try {
      const status = await opts.onMcp(name, () => put({ ...target, state: "checking", detail: "conclua o login no navegador" }));
      state = { ...state, notice: status.state === "ok" ? `${name} conectado, com ${status.tools.length} ferramentas.` : `${name}: ${status.detail}` };
      put(status);
    } catch (err) {
      state = { ...state, notice: `${name}: ${(err as Error).message}` };
      put(target);
    }
  };
  const changeModel = async (request: ChoiceRequest) => {
    const { agent, choice, provider = agent.provider } = request;
    try {
      await opts?.onModel?.(request);
      data = { ...data, agents: data.agents?.map((row) => (row.name === agent.name ? { ...row, choice, provider } : row)) };
      state = { ...state, notice: `${agent.name}: ${provider === agent.provider ? "" : `${provider} · `}${choiceLabel(choice)}. Vale a partir da próxima conversa dele.` };
    } catch (err) {
      state = { ...state, notice: `não gravei o modelo de ${agent.name}: ${(err as Error).message}` };
    }
  };
  const onResize = () => {
    forceFull = true;
    draw();
  };
  process.stdout.on("resize", onResize);
  const timer = setInterval(async () => {
    if (!state.paused && state.mode !== "input" && state.mode !== "command") await Promise.all([reload(), refreshInfo()]);
    draw();
  }, 1_000);
  // Entre um redesenho e outro só as marcas em movimento andam.
  const animationTimer =
    process.env.HARNESS_ANIMATION === "0"
      ? undefined
      : setInterval(() => {
          if (suspended || !lastFrame) return;
          let out = "";
          for (const [i, line] of animateLines(lastFrame, clockFrame(Date.now()))) {
            lastFrame[i] = line;
            out += `\x1b[${i + 1};1H${line}`;
          }
          if (out) process.stdout.write(out);
        }, STEP_MS);
  const sessionTimer = setInterval(() => {
    if (state.view !== "session") return;
    refreshSessions();
    const seen = sessionStamp();
    // O relógio de 1 s já redesenha; aqui só o que chegou de novo vale um quadro.
    if (seen !== drawnSessions) draw();
    drawnSessions = seen;
  }, 500);

  const asked = new Map<string, string>();
  const syncPermissions = () => {
    const pending = hub?.pending() ?? [];
    for (const key of asked.keys()) if (!pending.some((p) => p.key === key)) asked.delete(key);
    for (const p of pending) if (!asked.has(p.key)) asked.set(p.key, new Date().toISOString());
    data = { ...data, permissions: pending.map((p) => ({ key: p.key, runId: p.runId, agent: p.agent, epic: p.epic, toolName: p.toolName, description: p.description, since: asked.get(p.key)! })) };
  };
  const offLive = hub?.onChange(() => {
    syncPermissions();
    draw();
  });
  const decide = async (decision: RunDecision) => {
    const epicKey = state.detailKey;
    const notice = opts?.onDecide
      ? await opts.onDecide(decision).catch((err) => `⚠ ${(err as Error).message}`)
      : "Aprovação não está ligada neste contexto.";
    await reload();
    // Quem saiu do épico durante o commit recebe o resultado na conversa.
    if (state.detailKey === epicKey) state = { ...state, detailUi: { ...detailUi(state), busy: undefined, notice } };
    else state = { ...state, detailUi: state.detailUi?.key === epicKey ? undefined : state.detailUi, chat: [...state.chat, { role: "maestro", text: notice }] };
  };

  /** Um turno com o Maestro. Com `shown`, quem fala é o harness: a conversa mostra o texto curto. */
  const talk = async (message: string, shown?: string) => {
    if (shown) state = { ...state, chat: [...state.chat, { role: "user", text: shown }] };
    state = { ...state, maestroPending: state.maestroPending + 1 };
    // A fala nova vai à parte: na conversa também, o Maestro a leria duas vezes.
    const answer = opts?.onMaestro
      ? opts.onMaestro(message, state.chat.slice(0, -1), shown).catch((err) => `⚠ ${(err as Error).message}`)
      : "O Maestro não está ligado neste contexto.";
    refreshSessions();
    draw();
    const reply = await answer;
    refreshSessions();
    // Só sai da espera do board; quem já está digitando em outro lugar não perde o modo.
    state = { ...state, maestroPending: state.maestroPending - 1, mode: state.mode === "thinking" ? "nav" : state.mode, chat: [...state.chat, { role: "maestro", text: reply }] };
    await reload();
  };
  // Agente terminou: o Maestro recebe o resultado e dá o próximo passo, um de
  // cada vez e com limite, para a entrega andar sem gastar sem dono.
  const autoSteps = Number.isFinite(opts?.autoSteps) ? Math.max(0, opts!.autoSteps!) : DEFAULT_AUTO_STEPS;
  let autoLeft = autoSteps;
  /** Tira as falas da fila, uma de cada vez, enquanto o Maestro estiver livre. */
  const drain = async () => {
    while (!state.quit && !state.maestroPending && state.queue.length) {
      const [turn, ...queue] = state.queue;
      state = { ...state, queue };
      if (turn.auto && autoLeft <= 0) {
        state = { ...state, chat: [...state.chat, { role: "maestro", text: `${turn.shown}. Parei depois de ${autoSteps} passos automáticos: responda "continue" para eu seguir.` }] };
        continue;
      }
      if (turn.auto) autoLeft--;
      else {
        autoLeft = autoSteps;
        state = { ...state, chat: [...state.chat, { role: "user", text: turn.text }] };
      }
      await talk(turn.text, turn.shown);
    }
    draw();
  };
  opts?.onAgentDone?.((record, extra) => {
    if (runOutcome(record) === "cancelled" || autoSteps === 0) return;
    const shown = `↻ ${record.agent} ${runOutcome(record) === "ok" ? "terminou" : "falhou"} no ${record.card ?? record.epic ?? "trabalho sem épico"}`;
    state = { ...state, queue: enqueueTurn(state.queue, { text: agentDoneMessage(record, extra), shown, auto: true }) };
    void drain().catch(() => {});
  });

  // A árvore de arquivos do agente escolhido no épico: relida a cada 2 s, e na hora em que a escolha muda.
  let filesAt = { id: "", at: 0 };
  const refreshFiles = async () => {
    const run = state.view === "detail" ? selectedAgent(data, state) : undefined;
    if (!opts?.loadFiles || !run || (filesAt.id === run.id && Date.now() - filesAt.at < 2_000)) return;
    filesAt = { id: run.id, at: Date.now() };
    const files = await opts.loadFiles(run).catch(() => ({ runId: run.id, root: run.cwd ?? "", files: [] }));
    if (filesAt.id !== run.id) return; // a escolha mudou durante a leitura
    data = { ...data, files };
    draw();
  };
  const filesTimer = setInterval(() => void refreshFiles(), 1_000);

  await new Promise<void>((resolve) => {
    stdin.on("keypress", async (_str, key: { sequence?: string; name?: string; ctrl?: boolean }) => {
      const seq = normalizeKey(key.sequence ?? "", key);
      const taken = hub && liveKey(liveUi, seq, liveScreen(hub));
      if (taken) {
        liveUi = taken;
        draw();
        return;
      }
      liveUi = seq === "\u0003" ? initialLiveUi() : { ...liveUi, notice: undefined }; // o cartão não pode cobrir a pergunta de saída
      const size = screenSize();
      const detail = applyDetailKey(state, seq, data, state.view === "detail" ? detailScroll(data, state, Date.now(), size.cols, size.rows) : { max: 0, page: 1 });
      if (detail) {
        state = detail.state;
        if (state.view === "session") refreshSessions();
        draw();
        void refreshFiles();
        if (detail.decide) {
          await decide(detail.decide);
          draw();
        }
        return;
      }
      const inSession = state.view === "session";
      const before = state.session.open;
      const queue = attentionItems(data, Date.now());
      const wanted = queue[Math.min(state.attentionSelected, queue.length - 1)];
      if (hub && state.view === "attention" && state.mode === "nav" && !state.confirm && (seq === "\r" || seq === "\u001b[C") && wanted?.kind === "permission") {
        liveUi = { ...liveUi, permission: { open: true, scroll: 0, key: wanted.id } };
        draw();
        return;
      }
      const result = applyKey(state, seq, boardKeys(data, state), {
        attentionKeys: queue.map((item) => item.epicKey),
        attentionApprovals: queue.map((item) => (item.kind === "approval" ? item.id : undefined)),
        attentionQuestions: queue.map((item) => (item.kind === "question" ? data.questions?.find((q) => q.id === item.id) : undefined)),
        attentionFailures: queue.map((item) => (item.kind === "failure" ? item : undefined)),
        attentionScroll: state.view === "attention" ? attentionScroll(data, state, Date.now(), size.cols, size.rows) : undefined,
        ideias: data.ideias,
        logs: data.logs,
        mcpCount: data.mcp?.length,
        agents: data.agents,
        providersOnPath: data.providersOnPath,
        revisor: data.revisor,
        boards: data.boards?.filter((b) => b.projeto).map((b) => b.projeto),
        cancelTargets: cancelTargets(data.records, state.detailKey, Date.now()),
        liveRuns: opts?.liveRuns?.(),
        session: inSession ? sessionKeyContext(data, state, Date.now(), size.cols, size.rows) : undefined,
      });
      const filterBefore = state.logs.filter;
      state = result.state;
      if (state.view === "logs" && (result.remeasure || state.logs.filter !== filterBefore || !data.logs)) void refreshLogs();
      if (state.view === "revisor" && (result.remeasure || !data.revisor?.page)) void refreshRevisor();
      if (result.toggleAuto) void auto?.toggle().catch((err) => void (state = { ...state, notice: (err as Error).message }));
      if (result.browse) opts?.onBrowse?.(result.browse);
      if (result.review) {
        const note = (await opts?.onReview?.(result.review).catch((err) => `⚠ ${(err as Error).message}`)) ?? "O revisor não está ligado neste contexto.";
        state = { ...state, notice: note.replace(/\*\*/g, "").split("\n")[0] };
        await reload();
      }
      if (result.connect) void connectMcp();
      if (result.modelChoice) await changeModel(result.modelChoice);
      if (state.view === "mcp" && (result.remeasure || !data.mcp)) void measureMcp();
      if (state.view === "session" && (seq === "@" || seq === "/")) void refreshCompletion();
      if (isInfoView(state.view) && !data.info?.[state.view]) void refreshInfo().then(draw);
      if (state.view === "session" && (!inSession || state.session.open !== before)) refreshSessions();
      if (result.answered) {
        const { answered } = result;
        data = { ...data, questions: data.questions?.filter((q) => q.id !== answered) };
        void opts?.onAnswered?.(answered).catch(() => {});
      }
      if (result.rank && opts?.onPriority) {
        const { key: epic, step } = result.rank;
        const level = Math.max(-MAX_PRIORITY, Math.min(MAX_PRIORITY, (data.priorities?.[epic] ?? 0) + step));
        try {
          data = { ...data, priorities: await opts.onPriority(epic, level) };
          state = { ...state, notice: `${epic}: prioridade ${PRIORITY_NAME[level]}. ${level > 0 ? "Entra antes na próxima vaga." : level < 0 ? "Só entra quando não houver outro esperando." : "Entra pela ordem de chegada."}` };
        } catch (err) {
          state = { ...state, notice: `não gravei: ${(err as Error).message}` };
        }
      }
      if (result.dismiss && opts?.onDismiss) {
        try {
          data = { ...data, dismissed: await opts.onDismiss(result.dismiss) };
        } catch (err) {
          state = { ...state, notice: `não gravei: ${(err as Error).message}` };
        }
      }
      if (result.hide && opts?.onHide) {
        try {
          data = { ...data, hidden: await opts.onHide(result.hide.key, result.hide.hidden) };
        } catch (err) {
          state = { ...state, notice: `não gravei: ${(err as Error).message}` };
        }
      }
      if (result.ideia) {
        const failure = await opts?.onIdeia?.(result.ideia).then(() => undefined, (err) => (err as Error).message);
        if (failure) state = { ...state, notice: `não gravei: ${failure}` };
        await reload();
      }
      if (state.edit.paste !== undefined && !state.quit) return; // redesenha uma vez, no fim da colagem
      if (result.submit) {
        autoLeft = autoSteps;
        await talk(result.submit);
        await drain();
      } else if (result.session) {
        const { runId, message, live } = result.session;
        draw();
        const failure = live
          ? (hub?.send(live, message) ? undefined : "o agente acabou de encerrar; Enter de novo continua a conversa")
          : opts?.onSessionMessage
          ? await opts.onSessionMessage(runId, message).then(() => undefined, (err) => (err as Error).message)
          : "a continuação não está ligada neste contexto";
        refreshSessions();
        // Falhou: o texto volta pro input (se a pessoa não começou outro) e o motivo aparece.
        const restore = failure && !state.input && state.view === "session" && state.session.open === runId;
        state = { ...state, input: restore ? message : state.input, edit: restore ? {} : state.edit, session: { ...state.session, sending: undefined, notice: failure ? `não enviado · ${failure}` : undefined } };
      } else if (result.command) {
        const line = result.command;
        draw();
        let output = "Comandos não estão ligados neste contexto.";
        if (opts?.onCommand) {
          const res = await opts.onCommand(line).catch((err) => ({ output: `⚠ ${(err as Error).message}` }) as CommandResult);
          if ("interactive" in res) {
            // O comando precisa do terminal de verdade: suspende a TUI, roda, retoma.
            suspended = true;
            process.stdout.write(LEAVE_SCREEN);
            stdin.setRawMode?.(false);
            output = await res.run().catch((err) => `⚠ ${(err as Error).message}`);
            process.stdout.write(ENTER_SCREEN);
            stdin.setRawMode?.(true);
            forceFull = true;
            suspended = false;
          } else {
            output = res.output;
          }
        }
        if (state.mode === "executing") {
          state = { ...state, mode: "nav", view: "console", output: { title: `> ${line}`, lines: output.split("\n") } };
        } else {
          // O usuário escapou durante a execução: nada de arrancar ele
          // pra cá — o resultado vive no board/runs; só um aviso no chat.
          state = { ...state, chat: [...state.chat, { role: "maestro", text: `⌘ ${line} concluiu em segundo plano — o resultado está no board.` }] };
        }
        await reload();
      } else if (result.cancel) {
        const message = opts?.onCancel
          ? await opts.onCancel(result.cancel).catch((err) => `⚠ ${(err as Error).message}`)
          : "Cancelamento não está ligado neste contexto.";
        if (state.view === "session") state = { ...state, session: { ...state.session, notice: message.split("\n")[0] } };
        else state = { ...state, view: "console", output: { title: "⛔ cancelar run", lines: message.split("\n") } };
        await reload();
      } else if (result.refresh) {
        draw(); // a tela muda na hora; os dados chegam em seguida
        await reload();
      }
      if (state.quit) resolve();
      else draw();
    });
    draw();
  });

  suspended = true;
  clearInterval(timer);
  clearInterval(animationTimer);
  offLive?.();
  clearInterval(sessionTimer);
  clearInterval(filesTimer);
  clearInterval(logsTimer);
  clearInterval(revisorTimer);
  auto?.stop();
  scrum?.stop();
  process.stdout.off("resize", onResize);
  stdin.setRawMode?.(false);
  stdin.pause(); // solta o teclado: com o stdin aberto, o processo não encerra depois do q
  process.stdout.write(LEAVE_SCREEN);
}
