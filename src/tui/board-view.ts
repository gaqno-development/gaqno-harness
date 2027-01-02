import { wrapItems } from "./text.js";
import { boardRows, groupRunsByEpic, sortRows, type BoardRow, type SortKey } from "../board.js";
import { priorityMark } from "../priority.js";
import { boardOf } from "../boards.js";
import type { EpicProgress } from "../epics.js";
import { accent, bold, dim, gradientText, muted, padEndVisible, progressBarColored, selected as selectedStyle, truncateVisible, visibleWidth, warn } from "../theme.js";
import type { RunRecord } from "../types.js";
import { latestLimits, providerUsage, renderProviderSparks, renderProviderUsage } from "../usage.js";
import { timelineLines } from "../deliveries.js";
import { approvalQueue, approvalTarget, attentionItems, type AttentionItem } from "./attention.js";
import { fmtActivity, fmtAge, PULSE, SPINNER } from "./format.js";
import { dockLines, workingLine } from "./dock.js";
import { epicPreview } from "./epic-preview.js";
import { header, roomyHeader } from "./header.js";
import { clip, oneLine, spread } from "./text.js";
import { anchorSelection, type TuiData, type TuiState } from "./state.js";

/** A lista navegável: épicos do tracker primeiro, depois os grupos locais que o tracker não tem. */
export function allEpicKeys(records: RunRecord[], epics?: EpicProgress[]): string[] {
  const fromTracker = (epics ?? []).map((e) => e.epic.key);
  const local = [...groupRunsByEpic(records).keys()].filter((k) => !fromTracker.includes(k));
  return [...fromTracker, ...local];
}

/** As linhas do quadro escolhido, na ordem da tela. */
function shownRows(data: TuiData, state: TuiState): BoardRow[] {
  const hidden = data.hidden ?? [];
  const rows = boardRows(data.records, data.epics).filter((row) => hidden.includes(row.key) === Boolean(state.showHidden));
  const rank = (row: BoardRow) => data.priorities?.[row.key] ?? 0;
  // A prioridade manda; a coluna escolhida ordena dentro de cada nível.
  return sortRows(state.board ? rows.filter((row) => boardOf(row.key) === state.board) : rows, state.sortKey, state.sortDir).sort((a, b) => rank(b) - rank(a));
}

/** De quando são os épicos, só quando isso importa: relendo depois de um tempo parado, ou sem resposta. */
function trackerNote({ tracker }: TuiData): string {
  if (!tracker) return "";
  const from = tracker.at ? `dados das ${new Date(tracker.at).toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" })}` : "";
  if (tracker.error) return warn(` · o quadro não respondeu${from ? `, ${from}` : ""}: ${oneLine(tracker.error)}${/respondeu 40[13]/.test(tracker.error) ? " · acesso recusado: rode gaqno-harness connect" : ""}`);
  return tracker.loading && Date.now() - tracker.at > 60_000 ? ` · ${accent(SPINNER[0])} ${muted(`lendo o quadro…${from ? ` ${from}` : ""}`)}` : "";
}

/** Os quadros com a contagem de abertos, e o motivo de quem não pôde ser lido. */
function boardsLine(data: TuiData, state: TuiState): string | undefined {
  const hidden = data.hidden ?? [];
  const away = hidden.length ? (state.showHidden ? accent(bold(`[Ocultos ${hidden.length}]`)) + muted(" h devolve à lista · H volta") : muted(` · Ocultos ${hidden.length} (H mostra)`)) : "";
  if (state.showHidden) return away || muted("Nenhum épico oculto · H volta");
  if (!data.boards?.length) return (away + trackerNote(data)).replace(/^((?:\x1b\[[0-9;]*m)*) · /, "$1") || undefined;
  const epics = (data.epics ?? []).filter((e) => !hidden.includes(e.epic.key));
  const tab = (id: string | undefined, text: string) => (state.board === id ? accent(bold(`[${text}]`)) : muted(` ${text} `));
  const broken = data.boards.find((b) => b.error);
  return (
    tab(undefined, `Todos ${epics.length}`) +
    data.boards.filter((b) => b.projeto).map((b) => tab(b.projeto, `${oneLine(b.nome)} ${b.error ? "⚠" : epics.filter((e) => boardOf(e.epic.key) === b.projeto).length}`)).join("") +
    away +
    trackerNote(data) +
    (broken ? warn(` · não li ${oneLine(broken.nome)}: ${oneLine(broken.error!)}`) : "")
  );
}

/** As chaves na ordem em que o board mostra: é a lista que o teclado navega. */
export function boardKeys(data: TuiData, state: TuiState): string[] {
  return shownRows(data, state).map((row) => row.key);
}

const priorityTag = (n = 0): string => (n ? `${(n > 0 ? warn : muted)(priorityMark(n))} ` : "");

interface Column {
  id: SortKey;
  label: string;
  width: number;
  cell: (row: BoardRow, ctx: { now: number; pulse: string }) => string;
}

const KEY_WIDTH = 13;
const NAME_MIN = 22;
/** A coluna lateral cresce com a tela, até onde o nome dos épicos ainda cabe inteiro. */
const sideWidthFor = (width: number): number => Math.max(38, Math.min(56, Math.floor(width * 0.24)));

/** As colunas à direita do NOME, na ordem da tela. */
const COLUMNS: Column[] = [
  {
    id: "progress",
    label: "PROGRESSO",
    width: 17,
    cell: (row) => {
      if (!row.total && row.status) return muted(row.status); // card sem filhas: o andamento é o próprio status
      const count = `${row.done}/${row.total}`;
      return `${progressBarColored(row.done, row.total, Math.max(4, Math.min(10, 15 - count.length)))} ${count}`;
    },
  },
  {
    id: "agents",
    label: "AGENTES",
    width: 24,
    cell: (row, { pulse }) => {
      const rest = row.agentsUsed.filter((a) => !row.agentsRunning.includes(a));
      if (!row.agentsRunning.length) return muted(rest.join(", ") || "—");
      // Quem trabalha aparece pelo nome; quem já terminou vira um número.
      return `${row.agentsRunning.map((a) => `${accent(pulse)} ${a}`).join(" ")}${rest.length ? muted(` +${rest.length}`) : ""}`;
    },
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
const cell = (text: string, width: number): string => padEndVisible(clip(text, Math.max(0, width - 1)), width);


const SHORT_HELP = ["Tab: próxima aba", "Enter: abrir", "c: cobrar", "i: conversa com o Maestro", "/: menu", ": comando exato", "g: atenção", "a/n: aprovar/recusar", "+/-: prioridade", "h: tirar da lista", "s: ordenar", "?: ajuda", "q: sair"];

/** Cabeçalho da tabela + 1 épico + indicador de rolagem: o mínimo que ainda é um board. */
const MIN_TABLE = 3;
/** O que a prévia do épico ocupa embaixo da tabela, com o respiro. */
const PREVIEW_ROOM = 13;
/** Sem limite de altura (saída fora da tela), a linha do tempo para aqui. */
const TIMELINE_MAX = 40;
/** Quantos itens da fila de atenção o board mostra; o resto fica na aba Atenção (g). */
const ATTENTION_MAX = 4;
/** Quantas aprovações a fila fixa do topo mostra; o resto fica na aba Atenção (g). */
const APPROVAL_MAX = 5;

/** A fila fixa do topo: todo run esperando aprovação, de qualquer épico, com o que a e n decidem marcado. */
function approvalLines(queue: AttentionItem[], target: AttentionItem | undefined, now: number, width: number): string[] {
  if (!queue.length) return [];
  const rest = queue.length - APPROVAL_MAX;
  return [
    clip(`${accent("ESPERANDO A SUA APROVAÇÃO")} ${muted(`(${queue.length}) · a: aprovar · n: recusar · vale o ❯ (o do épico escolhido, senão o mais antigo)`)}`, width),
    ...queue.slice(0, APPROVAL_MAX).map((i) => {
      const row = `${i === target ? "❯" : " "} ${cell(bold(i.epicKey ?? ""), KEY_WIDTH)}${cell(i.card ?? "—", KEY_WIDTH)}${cell(i.agent ?? "—", 14)}${cell(fmtAge(now - Date.parse(i.since)), 10)}${oneLine(i.title)}`;
      return clip(i === target ? selectedStyle(row) : row, width);
    }),
    ...(rest > 0 ? [muted(`  +${rest} na aba Atenção (g)`)] : []),
  ];
}

/**
 * O board: masthead, conversa, tabela de épicos (com os painéis de provider e
 * commits) e rodapé. Com `height`, o quadro ocupa exatamente a tela: masthead e
 * rodapé ficam fixos, os painéis cedem lugar e a tabela rola atrás da seleção.
 */
export function renderBoardView(data: TuiData, state: TuiState, now: number, width = 100, height = Infinity): string {
  const { records, commits } = data;
  const spin = SPINNER[state.frame % SPINNER.length];
  const pulse = PULSE[state.frame % PULSE.length];
  // A última coluna do terminal fica livre: o ESC[K do redraw apagaria o que estivesse nela.
  const inner = Math.max(1, width - 1);
  const rows = shownRows(data, state);
  const selected = anchorSelection(state, rows.map((row) => row.key)).selected;

  // Diagramação em duas colunas: tabela à esquerda, painéis à direita.
  const usage = providerUsage(records, now);
  const limits = latestLimits(records, now);
  const attention = attentionItems(data, now);
  const twoColumns = width >= 120 && attention.length + usage.size + limits.size + commits.length + (data.deliveries?.value?.list.length ?? 0) > 0;
  const panelWidth = twoColumns ? sideWidthFor(width) : inner;
  const tableWidth = twoColumns ? inner - panelWidth - 2 : inner;
  const { columns, nameWidth } = fitColumns(tableWidth);
  // O consumo aparece uma vez só: no painel, ou numa linha do topo quando a tela não tem lugar para ele.
  const summarized = !twoColumns && height < 32;
  let providerLines: string[] = !summarized && usage.size + limits.size
    ? [muted(`PROVIDERS · JANELA DE 5H`), ...renderProviderUsage(usage, data.budgets, panelWidth, limits, now).split("\n")]
    : [];
  const attentionWidth = panelWidth - 2 - KEY_WIDTH;
  let attentionLines: string[] = attention.length
    ? [
        clip(`${warn("PEDE A SUA ATENÇÃO")} ${muted(`(${attention.length}) · g abre`)}`, panelWidth),
        ...attention.slice(0, ATTENTION_MAX).map((i) => `  ${cell(bold(i.epicKey ?? "(sem épico)"), KEY_WIDTH)}${clip(oneLine(i.title), attentionWidth)}`),
      ]
    : [];
  let commitLines: string[] = commits.length ? [muted(`COMMITS RECENTES`), ...commits.slice(0, 5).map((c) => `  ${dim(clip(c, panelWidth - 2))}`)] : [];

  const arrow = state.sortDir === -1 ? "▼" : "▲";
  const marker = (id: SortKey, label: string) => muted(state.sortKey === id ? `${label}${arrow}` : label);
  const hiddenSort = COLUMNS.find((c) => c.id === state.sortKey && !columns.includes(c));

  const notes =
    `${hiddenSort ? muted(` · por ${hiddenSort.label}${arrow}`) : ""}` +
    `${state.paused ? ` ${muted("· ⏸ pausado (p retoma)")}` : ""}`;
  const top = header("board", data, inner, height, attention.length, notes);
  const masthead = roomyHeader(inner, height) ? top : top.slice(0, 1); // na tela pequena, o respiro é o `gap`
  if (summarized) masthead.push(renderProviderSparks(records, now, data.budgets, inner));
  const quadros = boardsLine(data, state);
  if (quadros && height >= 16) masthead.push(clip(quadros, inner));
  const approvals = approvalQueue(attention);
  masthead.push(...approvalLines(approvals, approvalTarget(approvals, rows[selected]?.key), now, inner));

  // A tabela tem um mínimo garantido; o pé (conversa, campo e atalhos) usa o que passar disso.
  const reserved = Math.max(MIN_TABLE, Math.min(rows.length + 1, Math.floor(Math.min(height, 200) / 3)));
  const dock = dockLines(state, spin, inner, wrapItems(data.boards?.length ? [...SHORT_HELP.slice(0, 2), "b: quadro", ...SHORT_HELP.slice(2)] : SHORT_HELP, inner), Math.max(1, height - masthead.length - reserved), Math.max(3, Math.min(10, Math.floor(height / 3))), workingLine(data, now));
  const room = height - masthead.length - dock.length;
  const gap = room - 1 >= MIN_TABLE * 2 ? [``] : [];
  const budget = Math.max(1, room - gap.length);

  const block = (lines: string[]) => lines.length && lines.length + 1;
  if (!twoColumns) {
    // Faltou altura: saem os commits, depois o painel de providers e, por último, a fila de atenção.
    const table = rows.length + 1;
    const providers = block(providerLines);
    const waiting = block(attentionLines);
    if (table + waiting + providers + commitLines.length + 1 > budget) commitLines = [];
    if (table + waiting + providers > budget) providerLines = [];
    if (table + waiting > budget) attentionLines = [];
  }
  const others = block(attentionLines) + block(providerLines) + block(commitLines);
  // A linha do tempo fica com a sobra da coluna; empilhada, só entra depois da tabela e da prévia do épico.
  const spare = twoColumns ? budget - others : budget - others - rows.length - 1 - PREVIEW_ROOM - 1;
  const timeline = timelineLines(data.deliveries?.value, now, panelWidth, Number.isFinite(spare) ? spare : TIMELINE_MAX, data.deliveries?.error);
  const panelsHeight = twoColumns ? 0 : others + block(timeline);

  const tableLines: string[] = [];
  if (!rows.length) {
    if (state.showHidden) tableLines.push("Nenhum épico oculto. H volta para a lista.");
    else if (state.board) tableLines.push("Nada aberto com você neste quadro. b mostra o próximo.");
    else if (data.tracker?.loading) tableLines.push(`${accent(spin)} ${muted("lendo os épicos do quadro…")}`);
    else if (data.source) tableLines.push(...wrapItems([`Nada aberto em: ${data.source}.`, "Para escolher o projeto: /connect, linha Quadro, tecla m."], tableWidth));
    else tableLines.push("Nenhum épico ou run ainda. Despache com --epic <KEY> ou fale com o Maestro (i).");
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
        `${isSelected ? "❯" : " "} ${cell(bold(row.key), KEY_WIDTH)}${cell(`${priorityTag(data.priorities?.[row.key])}${row.name}`, nameWidth)}` +
        columns.map((c) => (c.id === "activity" ? c.cell(row, { now, pulse }) : cell(c.cell(row, { now, pulse }), c.width))).join("");
      tableLines.push(isSelected ? selectedStyle(text) : text);
    });
    if (showIndicator) tableLines.push(muted(`  ↑ ${first} acima · ↓ ${rows.length - first - visible} abaixo`));
    // Sobrou tela embaixo da lista: o épico escolhido se explica sem precisar abrir.
    if (!scrolls && Number.isFinite(tableHeight)) {
      const preview = epicPreview(data, rows[selected].key, now, tableWidth, Math.min(12, tableHeight - tableLines.length - 1));
      if (preview.length) tableLines.push(``, ...preview);
    }
  }

  const body: string[] = [];
  if (twoColumns) {
    const sideLines = [attentionLines, providerLines, timeline, commitLines].filter((lines) => lines.length).flatMap((lines, i) => (i ? [``, ...lines] : lines));
    const total = Math.min(budget, Math.max(tableLines.length, sideLines.length));
    for (let i = 0; i < total; i++) {
      const left = tableLines[i] ?? "";
      body.push(sideLines[i] ? `${padEndVisible(left, tableWidth)}  ${sideLines[i]}` : left);
    }
  } else {
    for (const lines of [attentionLines, providerLines, timeline]) if (lines.length) body.push(...lines, ``);
    body.push(...tableLines);
    if (commitLines.length) body.push(``, ...commitLines);
  }
  if (Number.isFinite(budget)) while (body.length < budget) body.push(``);

  return [...masthead, ...gap, ...body, ...dock].map((line) => truncateVisible(line, inner)).join("\n");
}
