import { homedir } from "node:os";
import type { AgentRow } from "../agent-rows.js";
import { nextEffort, nextModel, takesEffort, type ModelChoice } from "../model-choice.js";
import { accent, bold, danger, faint, muted, ok, padEndVisible, selected as selectedStyle, visibleWidth, warn } from "../theme.js";
import type { RunRecord } from "../types.js";
import { attentionItems } from "./attention.js";
import { dockLines } from "./dock.js";
import { fmtAge, SPINNER } from "./format.js";
import { header } from "./header.js";
import type { TuiData, TuiState } from "./state.js";
import { runTitle } from "./task-title.js";
import { clip, fit, oneLine, wrapCells, wrapItems } from "./text.js";

/** A troca de modelo, de esforço ou de provedor pedida por uma tecla. */
export interface ChoiceRequest {
  agent: AgentRow;
  choice: ModelChoice;
  /** O provedor novo; ausente quando só muda o modelo ou o esforço. */
  provider?: string;
}

export interface AgentsKeyResult {
  selected: number;
  request?: ChoiceRequest;
  notice?: string;
}

const clampIndex = (index: number, length: number): number => Math.max(0, Math.min(index, length - 1));
const STEPS: Record<string, number> = { j: 1, "\u001b[B": 1, k: -1, "\u001b[A": -1 };

/** O próximo provedor entre os que estão no PATH. O modelo volta ao padrão: o nome de um não vale no outro. */
function nextProvider(agent: AgentRow, onPath: string[]): Pick<AgentsKeyResult, "request" | "notice"> {
  const provider = onPath[(onPath.indexOf(agent.provider) + 1) % onPath.length];
  if (!provider) return { notice: "Nenhum provedor no PATH para trocar" };
  if (provider === agent.provider) return { notice: `Só o ${provider} está no PATH: ${agent.name} continua nele` };
  return { request: { agent, provider, choice: { effort: takesEffort(provider) ? agent.choice.effort : undefined } } };
}

/** As teclas da aba Agentes; undefined = a tecla não é dela. `onPath`: os provedores de CLI instalados. */
export function applyAgentsKey(rows: AgentRow[], selected: number, key: string, onPath: string[] = []): AgentsKeyResult | undefined {
  const at = clampIndex(selected, rows.length);
  if (key in STEPS) return { selected: clampIndex(at + STEPS[key], rows.length) };
  if (key !== "m" && key !== "e" && key !== "p") return undefined;
  const agent = rows[at];
  if (!agent) return { selected: at };
  if (key === "p") return { selected: at, ...nextProvider(agent, onPath) };
  const choice = (key === "m" ? nextModel : nextEffort)(agent.provider, agent.choice);
  if (choice) return { selected: at, request: { agent, choice } };
  return { selected: at, notice: key === "m" ? `Para o ${agent.provider}, digite /model ${agent.name} <modelo>` : `O ${agent.provider} não aceita esforço por aqui` };
}

const placeOf = (run: RunRecord): string => oneLine(run.card ?? run.epic ?? "trabalho sem épico");
const ageOf = (run: RunRecord, now: number): string => fmtAge(now - Date.parse(run.startedAt));

/** O que o agente faz agora, numa frase: a bolinha repete em cor o que o texto diz. */
function situation({ working, awaiting }: AgentRow, now: number): { dot: string; text: string } {
  if (working.length === 1) return { dot: ok("●"), text: `${placeOf(working[0])} · ${ageOf(working[0], now)}` };
  if (working.length) return { dot: ok("●"), text: `${working.length} trabalhos: ${[...new Set(working.map(placeOf))].join(", ")}` };
  if (awaiting.length) return { dot: warn("◐"), text: `aguarda o time: ${awaiting.join(", ")}` };
  return { dot: faint("○"), text: "livre" };
}

const resultsOf = ({ done, failed }: AgentRow): string => (done + failed ? `${done} ok${failed ? ` · ${failed} ${failed === 1 ? "falha" : "falhas"}` : ""}` : "nenhum");
const costOf = ({ costUsd }: AgentRow): string => (costUsd ? `US$ ${costUsd.toFixed(2)}` : "");

interface Column {
  label: string;
  max: number;
  text: (row: AgentRow) => string;
  paint?: (text: string, row: AgentRow) => string;
}

const SITUATION_MIN = 20;
const GAP = 2;
/** As colunas depois da situação. Em tela estreita, saem da última para a primeira. */
const COLUMNS: Column[] = [
  { label: "MODELO", max: 22, text: ({ choice }) => oneLine(choice.model ?? "padrão"), paint: (text, { choice }) => (choice.model ? accent : muted)(text) },
  { label: "ESFORÇO", max: 7, text: ({ choice }) => choice.effort ?? "padrão", paint: (text, { choice }) => (choice.effort ? accent : muted)(text) },
  { label: "PROVEDOR", max: 12, text: ({ provider }) => provider, paint: muted },
  { label: "RESULTADOS", max: 20, text: resultsOf, paint: (text, { done, failed }) => (failed > done ? danger : muted)(text) },
  { label: "CUSTO", max: 11, text: costOf, paint: muted },
];

/** A tabela: uma linha de cabeçalho e uma por agente, com as colunas do tamanho do conteúdo. */
function table(rows: AgentRow[], at: number, now: number, width: number): string[] {
  const widest = (label: string, max: number, texts: string[]) => Math.min(max, Math.max(label.length, ...texts.map(visibleWidth)));
  const nameWidth = widest("AGENTE", 18, rows.map((row) => oneLine(row.name)));
  const sized = COLUMNS.map((column) => ({ ...column, width: widest(column.label, column.max, rows.map(column.text)) }));
  const left = 4 + nameWidth + GAP;
  const used = () => sized.reduce((sum, column) => sum + GAP + column.width, 0);
  while (sized.length && left + SITUATION_MIN + used() > width) sized.pop();
  const room = Math.max(1, width - left - used());
  const situationWidth = Math.min(room, widest("AGORA", room, rows.map((row) => situation(row, now).text)));
  const line = (mark: string, name: string, doing: string, cells: string[]) => clip([`${mark}${padEndVisible(name, nameWidth)}`, padEndVisible(doing, situationWidth), ...cells].join(" ".repeat(GAP)), width);
  return [
    muted(line("    ", "AGENTE", "AGORA", sized.map((c) => c.label.padEnd(c.width)))),
    ...rows.map((row, i) => {
      const { dot, text } = situation(row, now);
      const free = !row.working.length && !row.awaiting.length;
      const cells = sized.map((c) => padEndVisible((c.paint ?? String)(fit(c.text(row), c.width), row), c.width));
      const drawn = line(`${i === at ? "❯" : " "} ${dot} `, bold(fit(oneLine(row.name), nameWidth)), (free ? muted : String)(fit(text, situationWidth)), cells);
      return i === at ? selectedStyle(drawn) : drawn;
    }),
  ];
}

const LABEL_WIDTH = 13;
const MAX_TEXT = 110;
const homePath = (path: string): string => (path.startsWith(`${homedir()}/`) ? `~${path.slice(homedir().length)}` : path);

const PARAGRAPH_LINES = 2;

/** Texto corrido em poucas linhas; o que não coube vira reticências. */
function paragraph(text: string, width: number): string[] {
  const lines = wrapCells(oneLine(text), width);
  if (lines.length <= PARAGRAPH_LINES) return lines;
  return [...lines.slice(0, PARAGRAPH_LINES - 1), fit(lines.slice(PARAGRAPH_LINES - 1).join(" "), width)];
}

/** O agente escolhido: o papel, o trabalho de agora e a configuração, um assunto por linha. */
function details(row: AgentRow, data: TuiData, now: number, width: number): string[] {
  const room = Math.max(10, Math.min(MAX_TEXT, width - LABEL_WIDTH));
  const field = (label: string, lines: string[]) => lines.map((line, i) => `${muted((i ? "" : label).padEnd(LABEL_WIDTH))}${line}`);
  const title = ` ${oneLine(row.name)} `;
  const working = row.working.map((run) => clip(`${bold(placeOf(run))} ${muted(`${ageOf(run, now)} ·`)} ${runTitle(run, data.records)}`, room));
  const waiting = row.awaiting.map((epic) => clip(`aguarda o time do ${epic}`, room));
  const servers = [...new Set(row.mcp.map((entry) => entry.split("/")[0]))];
  const list = (items: string[]) => (items.length ? paragraph(items.join(", "), room) : []);
  return [
    `${faint("──")}${accent(title)}${faint("─".repeat(Math.max(0, width - 2 - visibleWidth(title))))}`,
    ...field("papel", paragraph(row.about, room)),
    ...field("agora", working.length || waiting.length ? [...working, ...waiting] : [muted("livre")]),
    ...field("modelo", [clip(`${oneLine(row.choice.model ?? "padrão")} ${muted(`no ${row.provider} · esforço ${row.choice.effort ?? "padrão"}${row.readOnly ? " · só lê, não altera arquivos" : ""}`)}`, room)]),
    ...field("resultados", [clip([resultsOf(row), costOf(row) && `${costOf(row)} equivalentes`].filter(Boolean).join(" · "), room)]),
    ...field("regras", list(row.skills)),
    ...field("ferramentas", list(servers)),
    ...field("arquivo", [muted(clip(homePath(row.file), room))]),
  ];
}

function summary(rows: AgentRow[]): string {
  const working = rows.filter((row) => row.working.length).length;
  const waiting = rows.filter((row) => !row.working.length && row.awaiting.length).length;
  return [`${rows.length} no time`, `${working} trabalhando`, ...(waiting ? [`${waiting} aguardando`] : []), `${rows.length - working - waiting} livres`].join(" · ");
}

/** A lista rola para manter o escolhido à vista; o cabeçalho das colunas fica. */
function windowed([head, ...rows]: string[], at: number, height: number): { lines: string[]; position: string } {
  const room = Math.max(1, height - 1);
  const start = Math.max(0, Math.min(at - Math.floor(room / 2), rows.length - room));
  return { lines: [head, ...rows.slice(start, start + room)], position: rows.length > room ? ` · ${start + 1} a ${Math.min(rows.length, start + room)} na tela` : "" };
}

/** Abaixo disto a tabela mostra pouco demais para escolher. */
const TABLE_MIN = 5;

/** A aba Agentes: a tabela do time em cima e o escolhido embaixo, em lugar fixo. */
export function renderAgentsView(data: TuiData, state: TuiState, now: number, fullWidth = 100, height = Infinity): string {
  const width = Math.max(20, fullWidth - 1);
  const rows = data.agents ?? [];
  const at = clampIndex(state.agentSelected, rows.length);
  const lines = [...header("agentes", data, width, height, attentionItems(data, now).length, "", false)];
  const hints = wrapItems("↑/↓: escolher · m: trocar o modelo · e: trocar o esforço · p: trocar o provedor (valem na próxima conversa) · Tab: próxima aba · Esc: épicos".split(" · "), width);
  const dock = dockLines(state, SPINNER[state.frame % SPINNER.length], width, hints, Math.max(2, height - lines.length - 5), 4);
  const room = Math.max(1, height - lines.length - dock.length - 2);
  if (!rows.length) lines.push(muted(clip(data.agents ? "Nenhum agente em harness/agents." : "carregando…", width)));
  else {
    const all = table(rows, at, now, width);
    const open = details(rows[at], data, now, width);
    const shown = open.slice(0, Math.max(0, room - 1 - Math.min(all.length, Math.max(TABLE_MIN, Math.floor(room / 2)))));
    const list = windowed(all, at, Math.min(all.length, room - (shown.length ? shown.length + 1 : 0)));
    lines.push(clip(`${bold("AGENTES")} ${muted(summary(rows) + list.position)}`, width), ``, ...list.lines);
    if (shown.length) lines.push(``, ...shown);
  }
  if (Number.isFinite(height)) while (lines.length + dock.length < height) lines.push(``);
  return [...lines, ...dock].join("\n");
}
