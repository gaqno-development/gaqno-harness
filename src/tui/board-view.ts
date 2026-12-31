import { boardRows, groupRunsByEpic, sortRows, type BoardRow, type SortKey } from "../board.js";
import type { EpicProgress } from "../epics.js";
import { machineLine } from "../sysinfo.js";
import { accent, bold, dim, gradientText, muted, padEndVisible, progressBarColored, selected as selectedStyle, truncateVisible, visibleWidth } from "../theme.js";
import type { RunRecord } from "../types.js";
import { providerUsage, renderProviderSparks, renderProviderUsage } from "../usage.js";
import { fmtActivity, PULSE, SPINNER } from "./format.js";
import { chatLines } from "./panels.js";
import { anchorSelection, type TuiData, type TuiState } from "./state.js";

/** A lista navegável: épicos do tracker primeiro, depois os grupos locais que o tracker não tem. */
export function allEpicKeys(records: RunRecord[], epics?: EpicProgress[]): string[] {
  const fromTracker = (epics ?? []).map((e) => e.epic.key);
  const local = [...groupRunsByEpic(records).keys()].filter((k) => !fromTracker.includes(k));
  return [...fromTracker, ...local];
}

/** As chaves na ordem em que o board mostra: é a lista que o teclado navega. */
export function boardKeys(data: TuiData, state: TuiState): string[] {
  return sortRows(boardRows(data.records, data.epics), state.sortKey, state.sortDir).map((row) => row.key);
}

interface Column {
  id: SortKey;
  label: string;
  width: number;
  cell: (row: BoardRow, ctx: { now: number; pulse: string }) => string;
}

const KEY_WIDTH = 13;
const NAME_MIN = 22;
const SIDE_WIDTH = 38;

/** As colunas à direita do NOME, na ordem da tela. */
const COLUMNS: Column[] = [
  {
    id: "progress",
    label: "PROGRESSO",
    width: 17,
    cell: (row) => {
      const count = `${row.done}/${row.total}`;
      return `${progressBarColored(row.done, row.total, Math.max(4, Math.min(10, 15 - count.length)))} ${count}`;
    },
  },
  {
    id: "agents",
    label: "AGENTES",
    width: 24,
    cell: (row, { pulse }) =>
      [...row.agentsRunning.map((a) => `${a} ${accent(pulse)}`), ...row.agentsUsed.filter((a) => !row.agentsRunning.includes(a))].join(", ") || muted("—"),
  },
  {
    id: "cost",
    label: "CUSTO",
    width: 8,
    cell: (row) => (row.costUsd > 0 ? `$${row.costUsd.toFixed(row.costUsd >= 1000 ? 0 : 2)}` : muted("—")),
  },
  { id: "activity", label: "ATIV", width: 5, cell: (row, { now }) => muted(fmtActivity(row.lastActivity, now)) },
];

/** Quem sai primeiro quando falta largura: some a coluna inteira, nunca um pedaço dela. */
const HIDE_ORDER: SortKey[] = ["cost", "activity", "agents", "progress"];

/** As colunas que cabem na largura; a sobra é do NOME. */
function fitColumns(width: number): { columns: Column[]; nameWidth: number } {
  let columns = COLUMNS;
  const nameWidth = () => width - 2 - KEY_WIDTH - columns.reduce((sum, c) => sum + c.width, 0);
  for (const id of HIDE_ORDER) {
    if (nameWidth() >= NAME_MIN) break;
    columns = columns.filter((c) => c.id !== id);
  }
  return { columns, nameWidth: Math.max(0, nameWidth()) };
}

/** Uma célula: corta com um espaço de folga e completa até a largura da coluna. */
const cell = (text: string, width: number): string => padEndVisible(truncateVisible(text, Math.max(0, width - 1)), width);

/** Quebra o rodapé entre atalhos, nunca no meio de um. */
function wrapItems(items: string[], width: number): string[] {
  const lines: string[] = [];
  for (const item of items) {
    const last = lines[lines.length - 1];
    if (last !== undefined && visibleWidth(last) + 3 + visibleWidth(item) <= width) lines[lines.length - 1] = `${last} · ${item}`;
    else lines.push(item);
  }
  return lines;
}

const SHORT_HELP = ["Enter: abrir épico", "s: ordenar", "i: Maestro", ":: comando", "?: ajuda", "q: sair"];
const FULL_HELP = [
  "↑/↓ ou j/k: navegar",
  "Enter/→: abrir o épico (agentes ao vivo)",
  "s: ordenar por outra coluna",
  "S: inverter a ordem",
  "i: falar com o Maestro",
  ":: rodar um comando sem sair (roster, preset install, dispatch…)",
  "r: atualizar",
  "p: pausar",
  "q: sair",
];

/** Cabeçalho da tabela + 1 épico + indicador de rolagem: o mínimo que ainda é um board. */
const MIN_TABLE = 3;

/**
 * O board: masthead, conversa, tabela de épicos (com os painéis de provider e
 * commits) e rodapé. Com `height`, o quadro ocupa exatamente a tela: masthead e
 * rodapé ficam fixos, os painéis cedem lugar e a tabela rola atrás da seleção.
 */
export function renderBoardView(data: TuiData, state: TuiState, now: number, width = 100, height = Infinity): string {
  const { records, commits, epics } = data;
  const spin = SPINNER[state.frame % SPINNER.length];
  const pulse = PULSE[state.frame % PULSE.length];
  // A última coluna do terminal fica livre: o ESC[K do redraw apagaria o que estivesse nela.
  const inner = Math.max(1, width - 1);
  const rows = sortRows(boardRows(records, epics), state.sortKey, state.sortDir);
  const selected = anchorSelection(state, rows.map((row) => row.key)).selected;

  // Diagramação em duas colunas: tabela à esquerda, painéis à direita.
  const usage = providerUsage(records, now);
  const twoColumns = width >= 120 && usage.size + commits.length > 0;
  const tableWidth = twoColumns ? inner - SIDE_WIDTH - 2 : inner;
  const { columns, nameWidth } = fitColumns(tableWidth);
  let providerLines: string[] = usage.size
    ? [muted(`PROVIDERS · JANELA DE 5H`), ...renderProviderUsage(usage, data.budgets, twoColumns ? SIDE_WIDTH : inner).split("\n")]
    : [];
  let commitLines: string[] = commits.length ? [muted(`COMMITS RECENTES`), ...commits.slice(0, 5).map((c) => `  ${dim(c)}`)] : [];

  const arrow = state.sortDir === -1 ? "▼" : "▲";
  const marker = (id: SortKey, label: string) => muted(state.sortKey === id ? `${label}${arrow}` : label);
  const hiddenSort = COLUMNS.find((c) => c.id === state.sortKey && !columns.includes(c));

  const brand =
    `${gradientText("◆ GAQNO HARNESS")} ${muted("· ÉPICOS")}` +
    `${hiddenSort ? muted(` · por ${hiddenSort.label}${arrow}`) : ""}` +
    `${state.paused ? ` ${muted("· ⏸ pausado (p retoma)")}` : ""}`;
  const withMachine = `${brand} ${muted("·")} ${machineLine()}`;
  const masthead = [visibleWidth(withMachine) <= inner ? withMachine : brand, renderProviderSparks(records, now, data.budgets, inner)];

  let footer = wrapItems(state.help ? FULL_HELP : SHORT_HELP, inner);
  const allChat = chatLines(state, spin).filter(Boolean);
  if (masthead.length + footer.length + MIN_TABLE + Math.min(1, allChat.length) > height) footer = footer.slice(-1);
  const room = height - masthead.length - footer.length;
  const chat = allChat.slice(-Math.max(1, Math.min(allChat.length, room - MIN_TABLE)));
  const gap = room - chat.length - 3 >= MIN_TABLE * 2 ? [``] : [];
  const budget = Math.max(1, room - chat.length - gap.length * 3);

  if (!twoColumns) {
    // Faltou altura: saem os commits, depois o painel de providers (o masthead já resume o consumo).
    const table = rows.length + 1;
    const providers = providerLines.length && providerLines.length + 1;
    if (table + providers + commitLines.length + 1 > budget) commitLines = [];
    if (table + providers > budget) providerLines = [];
  }
  const panelsHeight = twoColumns ? 0 : (providerLines.length && providerLines.length + 1) + (commitLines.length && commitLines.length + 1);

  const tableLines: string[] = [];
  if (!rows.length) {
    tableLines.push("Nenhum épico ou run ainda. Despache com --epic <KEY> ou fale com o Maestro (i).");
  } else {
    const tableHeight = budget - panelsHeight;
    const scrolls = rows.length + 1 > tableHeight;
    const showIndicator = scrolls && tableHeight >= MIN_TABLE;
    const visible = scrolls ? Math.max(1, tableHeight - (showIndicator ? 2 : 1)) : rows.length;
    const first = Math.max(0, Math.min(selected - Math.floor(visible / 2), rows.length - visible));
    if (tableHeight > 1) {
      tableLines.push(`  ${cell(muted("ÉPICO"), KEY_WIDTH)}${cell(marker("name", "NOME"), nameWidth)}${columns.map((c) => padEndVisible(marker(c.id, c.label), c.width)).join("")}`);
    }
    rows.slice(first, first + visible).forEach((row, i) => {
      const isSelected = first + i === selected;
      const text =
        `${isSelected ? "❯" : " "} ${cell(bold(row.key), KEY_WIDTH)}${cell(row.name, nameWidth)}` +
        columns.map((c) => (c.id === "activity" ? c.cell(row, { now, pulse }) : cell(c.cell(row, { now, pulse }), c.width))).join("");
      tableLines.push(isSelected ? selectedStyle(text) : text);
    });
    if (showIndicator) tableLines.push(muted(`  ↑ ${first} acima · ↓ ${rows.length - first - visible} abaixo`));
  }

  const body: string[] = [];
  if (twoColumns) {
    const sideLines = [...providerLines, ...(providerLines.length && commitLines.length ? [``] : []), ...commitLines];
    const total = Math.min(budget, Math.max(tableLines.length, sideLines.length));
    for (let i = 0; i < total; i++) {
      const left = tableLines[i] ?? "";
      body.push(sideLines[i] ? `${padEndVisible(left, tableWidth)}  ${sideLines[i]}` : left);
    }
  } else {
    if (providerLines.length) body.push(...providerLines, ``);
    body.push(...tableLines);
    if (commitLines.length) body.push(``, ...commitLines);
  }
  if (Number.isFinite(budget)) while (body.length < budget) body.push(``);

  return [...masthead, ...gap, ...chat, ...gap, ...body, ...gap, ...footer.map(dim)].map((line) => truncateVisible(line, inner)).join("\n");
}
