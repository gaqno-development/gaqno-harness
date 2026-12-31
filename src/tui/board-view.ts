import { boardRows, groupRunsByEpic, sortRows, type SortKey } from "../board.js";
import type { EpicProgress } from "../epics.js";
import { machineLine } from "../sysinfo.js";
import { accent, bold, dim, gradientText, muted, padEndVisible, progressBarColored, selected as selectedStyle, truncateVisible } from "../theme.js";
import type { RunRecord } from "../types.js";
import { providerUsage, renderProviderUsage } from "../usage.js";
import { fmtActivity, PULSE, SPINNER } from "./format.js";
import { chatLines } from "./panels.js";
import type { TuiData, TuiState } from "./state.js";

/** A lista navegável: épicos do tracker primeiro, depois os grupos locais que o tracker não tem. */
export function allEpicKeys(records: RunRecord[], epics?: EpicProgress[]): string[] {
  const fromTracker = (epics ?? []).map((e) => e.epic.key);
  const local = [...groupRunsByEpic(records).keys()].filter((k) => !fromTracker.includes(k));
  return [...fromTracker, ...local];
}

/** O board: a tabela de épicos com os painéis de provider e commits. */
export function renderBoardView(data: TuiData, state: TuiState, now: number, width = 100): string {
  const { records, commits, epics } = data;
  const spin = SPINNER[state.frame % SPINNER.length];
  const pulse = PULSE[state.frame % PULSE.length];
  const lines: string[] = [
    `${gradientText("◆ GAQNO HARNESS")} ${muted("· ÉPICOS")}${state.paused ? ` ${muted("· ⏸ pausado (p retoma)")}` : ""}`,
    machineLine(),
    ``,
    ...chatLines(state, spin),
  ];
  const usage = providerUsage(records, now);
  const providerLines: string[] = usage.size ? [muted(`PROVIDERS · JANELA DE 5H`), renderProviderUsage(usage, data.budgets)] : [];
  const commitLines: string[] = commits.length ? [muted(`COMMITS RECENTES`), ...commits.slice(0, 5).map((c) => `  ${dim(c)}`)] : [];
  const sideLines: string[] = [...providerLines, ...(providerLines.length && commitLines.length ? [``] : []), ...commitLines];
  const rows = sortRows(boardRows(records, epics), state.sortKey, state.sortDir);
  const tableLines: string[] = [];
  if (!rows.length) {
    tableLines.push("Nenhum épico ou run ainda. Despache com --epic <KEY> ou fale com o Maestro (i).");
  } else {
    const marker = (k: SortKey, label: string) => (state.sortKey === k ? `${label}${state.sortDir === -1 ? "▼" : "▲"}` : label);
    const header =
      `  ${padEndVisible(muted("ÉPICO"), 13)}` +
      `${padEndVisible(muted(marker("name", "NOME")), 36)}` +
      `${padEndVisible(muted(marker("progress", "PROGRESSO")), 17)}` +
      `${padEndVisible(muted(marker("agents", "AGENTES")), 24)}` +
      `${padEndVisible(muted(marker("cost", "CUSTO")), 8)}` +
      `${muted(marker("activity", "ATIV"))}`;
    tableLines.push(header);
    rows.forEach((row, i) => {
      const isSelected = i === state.selected;
      const cursor = isSelected ? "❯" : " ";
      const agentsCell = [
        ...row.agentsRunning.map((a) => `${a} ${accent(pulse)}`),
        ...row.agentsUsed.filter((a) => !row.agentsRunning.includes(a)),
      ].join(", ");
      const activity = fmtActivity(row.lastActivity, now);
      const text =
        `${cursor} ${padEndVisible(bold(row.key), 13)}` +
        `${padEndVisible(truncateVisible(row.name, 35), 36)}` +
        `${padEndVisible(`${progressBarColored(row.done, row.total, 10)} ${row.done}/${row.total}`, 17)}` +
        `${padEndVisible(truncateVisible(agentsCell || muted("—"), 23), 24)}` +
        `${padEndVisible(row.costUsd > 0 ? `$${row.costUsd.toFixed(2)}` : muted("—"), 8)}` +
        `${muted(activity)}`;
      tableLines.push(isSelected ? selectedStyle(text) : text);
    });
  }
  if (width >= 120 && sideLines.length) {
    // Diagramação em duas colunas: tabela à esquerda, painéis à direita.
    const sideWidth = 38;
    const leftWidth = width - sideWidth - 2;
    const total = Math.max(tableLines.length, sideLines.length);
    for (let i = 0; i < total; i++) {
      const left = tableLines[i] ?? "";
      const side = sideLines[i] ?? "";
      lines.push(side ? `${padEndVisible(left, leftWidth)}  ${side}` : left);
    }
  } else {
    if (providerLines.length) lines.push(...providerLines, ``);
    lines.push(...tableLines);
    if (commitLines.length) lines.push(``, ...commitLines);
  }
  lines.push(
    ``,
    dim(
      state.help
        ? "↑/↓ ou j/k: navegar · Enter/→: abrir o épico (agentes ao vivo) · s: ordenar por outra coluna · S: inverter a ordem · g: o que precisa de você (aprovação, empacado, falha) · i: falar com o Maestro · :: rodar um comando sem sair (roster, preset install, dispatch…) · r: atualizar · p: pausar · q: sair"
        : "Enter: abrir épico · s: ordenar · g: atenção · i: Maestro · :: comando · ?: ajuda · q: sair",
    ),
  );
  return lines.join("\n");
}
