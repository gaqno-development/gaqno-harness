import { machineLine } from "../sysinfo.js";
import { accent, bold, dim, muted } from "../theme.js";
import { runOutcome, type RunRecord } from "../types.js";
import { elapsed, heartbeatLabel } from "./format.js";
import { inputLines } from "./input.js";
import { scrollWindow, wrapText } from "./scroll.js";
import { inputEditor, type TuiData, type TuiState } from "./state.js";

/** Linhas de thinking que a tela guarda (V12). */
const THINKING_WINDOW = 500;

/** O resumo da conversa (uma linha por fala) e o input, que ficam no topo do board e do detalhe. O input é sempre a última linha não vazia: o corte de altura do board conta com isso. */
export function chatLines(state: TuiState, spin: string, width = 100): string[] {
  const lines: string[] = [];
  for (const entry of state.chat.slice(-4)) {
    const user = entry.role === "user";
    const room = Math.max(10, width - (user ? 7 : 13)); // "Você · " e "🎼 Maestro · ", mais o "…"
    const [first, ...rest] = wrapText(entry.text.replace(/\s+/g, " ").trim(), room - 1);
    lines.push(`${user ? bold("Você") : `${accent("🎼")} ${bold("Maestro")}`} ${muted("·")} ${first}${rest.length ? "…" : ""}`);
  }
  if (state.mode === "input") {
    lines.push(dim("conversa com a IA · Enter envia · ↑ histórico · Esc cancela"));
    lines.push(...inputLines(`${accent("🎼")} ${bold("Maestro")} ${muted(">")} `, inputEditor(state), width - 1));
  } else if (state.mode === "thinking") lines.push(`${accent(spin)} ${muted("Maestro pensando… (Esc devolve a navegação)")}`);
  else if (state.mode === "command") {
    lines.push(dim("comando exato, nenhuma IA interpreta · Enter roda · ↑ histórico · Esc cancela"));
    lines.push(...inputLines(`${accent(":")} `, inputEditor(state), width));
  } else if (state.mode === "executing") lines.push(`${accent(spin)} ${muted("executando comando… (Esc devolve a navegação)")}`);
  else if (!state.chat.length) lines.push(dim("🎼 Maestro · aperte i e converse: ele gere e acompanha todos os épicos"));
  if (lines.length) lines.push(``);
  return lines;
}

/** A ajuda, por assunto. Tecla nova entra aqui. */
export const HELP_SECTIONS: { title: string; items: [keys: string, text: string][] }[] = [
  {
    title: "FALAR COM O HARNESS",
    items: [
      [":", "determinístico: roda exatamente o comando digitado (roster, status, dispatch, approve…). Nenhuma IA interpreta a linha."],
      ["i", "conversacional: o Maestro (IA) lê o board, responde e pode despachar agentes. Gasta token."],
    ],
  },
  {
    title: "CONVERSA (a tela de entrada)",
    items: [
      ["Tab", "alterna com o board"],
      ["↓ / ↑", "ir para a lista de agentes e subagentes / voltar"],
      ["Enter", "abrir o agente da lista; no texto, enviar"],
      ["x", "na lista: cancelar o agente (pede confirmação)"],
      ["/", "comando do harness, sem IA (Tab completa)"],
      ["@", "citar um arquivo do projeto"],
      ["Esc", "voltar para o main"],
    ],
  },
  {
    title: "BOARD",
    items: [
      ["↑/↓ j/k", "navegar entre os épicos"],
      ["Enter →", "abrir o épico, com os agentes ao vivo"],
      ["g", "o que precisa de você: aprovação, empacado, falha (de qualquer tela)"],
      ["Ctrl+P", "ver o pedido de permissão de um agente (aparece no topo; de qualquer tela)"],
      ["s / S", "ordenar por outra coluna / inverter a ordem"],
      ["r / p", "atualizar agora / pausar a atualização"],
      ["q", "sair (Ctrl+C sai de qualquer tela)"],
    ],
  },
  {
    title: "ÉPICO",
    items: [
      ["t", "thinking do agente, ao vivo"],
      ["1/2/3", "abas: árvore, aprovação e diff, log"],
      ["a / r", "na aba 2: aprovar / rejeitar com motivo (pede confirmação)"],
      ["m", "falar com o agente enquanto ele trabalha (Claude Code)"],
      ["x", "cancelar um run rodando (pergunta qual e confirma)"],
      ["← Esc", "voltar"],
    ],
  },
  {
    title: "TEXTO LONGO (console, thinking e esta ajuda)",
    items: [
      ["↑/↓", "uma linha"],
      ["PgUp/PgDn", "uma página"],
      ["Home/End", "começo / fim (no thinking, End volta a seguir o texto novo)"],
    ],
  },
  {
    title: "AO DIGITAR",
    items: [
      ["↑/↓", "histórico, separado para comando e Maestro"],
      ["Home/End", "começo / fim da linha (ou Ctrl+A / Ctrl+E)"],
      ["Ctrl+U", "apagar até o começo"],
      ["Ctrl+W", "apagar a palavra anterior"],
      ["colar", "várias linhas entram como texto; só o Enter digitado envia"],
    ],
  },
];

interface Panel {
  head: string[];
  body: string[];
  foot: string;
  follow: boolean;
}

function helpPanel(width: number): Panel {
  const body = HELP_SECTIONS.flatMap(({ title, items }) => [
    bold(title),
    ...items.flatMap(([keys, text]) => wrapText(text, width - 13).map((line, i) => `  ${i ? " ".repeat(10) : accent(keys.padEnd(10))} ${line}`)),
    ``,
  ]);
  return { head: [`${accent("◆")} ${bold("GAQNO HARNESS")} ${muted("· AJUDA")}`, ``], body: body.slice(0, -1), foot: "↑/↓ PgUp/PgDn rolam · Esc fecha", follow: false };
}

/** O console: a saída do comando que rodou sem sair da TUI. */
function consolePanel(state: TuiState, width: number): Panel {
  const output = state.output ?? { title: "", lines: [] };
  return {
    head: [`${accent("◆")} ${bold("GAQNO HARNESS")} ${muted("· CONSOLE")}`, ``, bold(wrapText(output.title.replace(/\s+/g, " "), width)[0]), ``],
    body: wrapText(output.lines.join("\n"), width),
    foot: "↑/↓ PgUp/PgDn Home/End rolam · Esc volta pro board",
    follow: false,
  };
}

/** O run da tela de thinking: o que está sendo lido (rolagem pausada), senão o que roda agora, senão o último. */
function thinkingRun(data: TuiData, state: TuiState): RunRecord | undefined {
  const runs = data.records.filter((r) => r.epic === state.detailKey);
  return runs.find((r) => r.id === state.frozen?.runId) ?? runs.find((r) => r.status === "running") ?? runs[runs.length - 1];
}

const thinkingText = (run: RunRecord): string => (run.thinking || run.output).split("\n").slice(-THINKING_WINDOW).join("\n");

/** A tela do thinking: o raciocínio do agente mais recente do épico, ao vivo. */
function thinkingPanel(data: TuiData, state: TuiState, now: number, width: number): Panel {
  const run = thinkingRun(data, state);
  const head: string[] = [`${accent("◆")} ${bold("GAQNO HARNESS")} ${muted("· THINKING")}`, machineLine(), ``];
  const foot = "↑/↓ PgUp/PgDn rolam · End segue o fim · Esc volta pro épico";
  if (!run) return { head, body: [muted("nenhum run neste épico ainda, sem thinking pra mostrar")], foot, follow: true };
  const running = run.status === "running";
  const status = running ? accent(`rodando há ${elapsed(run, now)}`) : runOutcome(run) === "cancelled" ? "⛔ cancelado" : run.exitCode === 0 ? "concluído" : `exit ${run.exitCode}`;
  head.push(`${bold(run.agent)} ${muted(`via ${run.provider} · ${status}`)}`);
  if (running) head.push(heartbeatLabel(run, now));
  head.push(muted(wrapText(run.task.replace(/\s+/g, " "), width)[0]), ``);
  if (run.activity) head.push(`🔧 ${muted("agora:")} ${wrapText(run.activity.replace(/\s+/g, " "), width - 10)[0]}`, ``);
  if (!run.thinking) {
    const why = running && run.activity ? "o thinking chega quando o modelo raciocina em texto; por enquanto, a atividade é o sinal ao vivo" : "este provider não expôs thinking neste run";
    head.push(...wrapText(run.output ? `${why}. A saída dele:` : why, width).map(muted), ``);
  }
  return { head, body: wrapText(state.frozen?.text ?? thinkingText(run), width), foot, follow: true };
}

/** O painel de tela cheia do estado atual, se houver um. */
function currentPanel(data: TuiData, state: TuiState, now: number, width: number): Panel | undefined {
  if (state.help) return helpPanel(width);
  if (state.view === "console") return consolePanel(state, width);
  if (state.view === "thinking" && state.detailKey) return thinkingPanel(data, state, now, width);
  return undefined;
}

/** Linhas do corpo: a altura menos o cabeçalho, a linha de posição, o rodapé e um respiro. */
const pageSize = (panel: Panel, height: number): number => Math.max(3, height - panel.head.length - 3);

/**
 * Mede o painel antes do desenho e guarda no estado o que a próxima tecla
 * precisa (página e limite da rolagem). Pausar o thinking congela o texto:
 * o run continua gravando, mas quem está lendo não perde o lugar.
 */
export function measurePanel(data: TuiData, state: TuiState, now: number, width = 100, height = Infinity): TuiState {
  let next = state;
  if (state.view === "thinking") {
    const run = thinkingRun(data, state);
    if (state.scroll.top === undefined) next = { ...state, frozen: undefined };
    else if (!state.frozen && run) next = { ...state, frozen: { runId: run.id, text: thinkingText(run) } };
  }
  const panel = currentPanel(data, next, now, width);
  if (!panel) return next;
  return { ...next, scroll: scrollWindow(panel.body, next.scroll, pageSize(panel, height), panel.follow).scroll };
}

/** Desenha o painel de tela cheia (ajuda, console, thinking), ou undefined quando a tela é o board ou o épico. */
export function renderPanel(data: TuiData, state: TuiState, now: number, width = 100, height = Infinity): string | undefined {
  const panel = currentPanel(data, state, now, width);
  if (!panel) return undefined;
  const { visible, paused, position } = scrollWindow(panel.body, state.scroll, pageSize(panel, height), panel.follow);
  const mode = !panel.follow || !position ? "" : paused ? " · pausado, End volta ao fim" : " · seguindo o fim";
  return [...panel.head, ...visible, ``, muted(position + mode), dim(panel.foot)].join("\n");
}
