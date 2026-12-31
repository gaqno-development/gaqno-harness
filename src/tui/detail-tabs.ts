import { wrapItems } from "./text.js";
import { commitMessageOf, JIRA_KEY } from "../commit.js";
import type { HarnessRun, TraceEvent } from "../contract.js";
import { accent, bold, danger, dim, muted, ok, statusDot, warn } from "../theme.js";
import { selectedRun, waitingRuns, type DetailUi } from "./detail-state.js";
import { fmtDuration } from "./format.js";
import type { TuiData } from "./state.js";

/** Texto de fora (diff, saída de hook, título) sem escape nem controle: conteúdo de arquivo não comanda o terminal. */
export function plain(text: string): string {
  return text
    .replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, "")
    .replace(/\t/g, "  ")
    .replace(/[\x00-\x09\x0b-\x1f\x7f-\x9f]/g, "");
}
const oneLine = (text: string) => plain(text).replace(/\n+/g, " ");

export function tabsLine(ui: DetailUi, waiting: number): string {
  const label = (tab: number, text: string) => (ui.tab === tab ? accent(bold(`[${tab}] ${text}`)) : muted(`[${tab}] ${text}`));
  return [label(1, "Árvore"), label(2, "Approval/Diff") + (waiting ? ` ${warn(`(${waiting})`)}` : ""), label(3, "Log/Trace")].join("  ");
}

function diffLine(raw: string): string {
  const line = plain(raw);
  if (/^(diff |index |--- |\+\+\+ )/.test(line)) return muted(line);
  if (line.startsWith("@@")) return accent(line);
  if (line.startsWith("+")) return ok(line);
  if (line.startsWith("-")) return danger(line);
  return line;
}

/** Aba [2]: tudo que o humano precisa ver antes de aprovar. */
export function approvalBody(data: TuiData, ui: DetailUi): string[] {
  const lines: string[] = [];
  if (ui.busy) lines.push(warn(`decisão em andamento no run ${ui.busy}…`), ``);
  if (ui.notice) lines.push(...plain(ui.notice).split("\n").map((l) => warn(l)), ``);
  const waiting = waitingRuns(data);
  const run = selectedRun(ui, waiting);
  if (!run) return [...lines, muted("Nenhum run aguardando aprovação neste épico.")];

  for (const r of waiting) {
    const text = `${r.itemKey} · ${oneLine(r.title)}`;
    lines.push(r === run ? `${accent("❯")} ${bold(text)} ${muted(`· ${r.runId}`)}` : `  ${text}`);
  }
  lines.push(``, bold("PASSOS"));
  for (const s of run.steps) {
    const title = oneLine(String((s.input as { title?: string })?.title ?? ""));
    lines.push(`  ${s.status === "ok" ? "✓" : s.status === "error" ? "✗" : "…"} ${s.id} ${title}${s.durationMs ? ` ${muted(`· ${fmtDuration(s.durationMs)}`)}` : ""}`);
  }
  lines.push(bold("VERIFICAÇÕES"));
  for (const v of run.verifyResults ?? []) lines.push(`  ${statusDot(v.code === 0 ? "ok" : "fail")} ${oneLine(v.command)} → exit ${v.code}`);
  if (!run.verifyResults?.length) lines.push(`  ${warn("⚠ nenhuma verificação rodou neste run")}`);
  lines.push(
    `${bold("CONSUMO")} tokens ${run.usedTokens}${run.budgetTokens ? `/${run.budgetTokens}` : ""} · US$ ${run.usedCostUsd.toFixed(4)} · tentativa ${run.attempt}/${run.maxAttempts}`,
    `${bold("COMMIT")} ${oneLine(commitMessageOf(run))}`,
  );
  const diff = data.detail?.diff;
  if (!diff) return [...lines, ``, muted("carregando o diff…")];
  lines.push(`${bold("DIRETÓRIO")} ${plain(diff.cwd)}`, ``);
  if (diff.error) return [...lines, warn(plain(diff.error))];
  if (!diff.stat.length) return [...lines, muted("nada mudou no diretório de trabalho: aprovar não faz commit")];
  return [...lines, bold("ARQUIVOS"), ...diff.stat.map(plain), ``, bold("DIFF"), ...diff.lines.map(diffLine)];
}

/** Aba [3]: os eventos do Trace Store, com os mais recentes no fim. */
export function logBody(events: TraceEvent[] | undefined, runs: HarnessRun[]): string[] {
  if (!events?.length) return [muted("Nenhum evento no Trace Store para os runs v2 deste épico.")];
  const titles = new Map(runs.map((r) => [r.runId, oneLine(r.title).slice(0, 24)]));
  return events.flatMap((e) => {
    const at = new Date(e.ts).toLocaleString("pt-BR", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit" });
    const [first, ...rest] = plain(e.detail).split("\n");
    const paint = e.type === "breaker" ? danger : e.type === "commit" ? ok : e.type === "approval" ? warn : accent;
    const from = runs.length > 1 ? muted(`${titles.get(e.runId) ?? e.runId} · `) : "";
    return [`${muted(at)} ${paint(e.type.padEnd(8))} ${from}${first}`, ...rest.map((l) => `    ${l}`)];
  });
}

/** Rodapé do detalhe: a pergunta aberta (que nunca rola pra fora da tela) ou as teclas da aba. */
export function detailFooter(data: TuiData, ui: DetailUi, width: number): string[] {
  const { prompt } = ui;
  if (prompt) {
    const who = `${prompt.run.itemKey} · ${oneLine(prompt.run.title)}`;
    if (prompt.stage === "reason") {
      const label = "Motivo da rejeição > ";
      // Mostra o fim do texto: o começo sai pela esquerda, e o cursor segue visível.
      return [warn(`Rejeitar ${who}`), `${label}${[...prompt.reason].slice(-Math.max(10, width - label.length - 1)).join("")}▌`, dim("Enter: continuar · Esc: desistir")];
    }
    const effect =
      prompt.action === "approve"
        ? `${JIRA_KEY.test(prompt.run.itemKey) ? `comenta em ${prompt.run.itemKey} no tracker e ` : ""}faz commit em ${plain(data.detail?.diff?.cwd ?? "(diretório atual)")}`
        : `encerra o run como failed. Motivo: ${prompt.reason.trim()}`;
    return [warn(`${prompt.action === "approve" ? "Aprovar" : "Rejeitar"} ${who}`), effect, bold("s: confirmar · qualquer outra tecla: desistir")];
  }
  const common = "g: atenção · q: sair";
  if (ui.tab === 1) return wrapItems(`↑/↓: escolher agente · Enter: conversa dele · PgUp/PgDn: rolar · 1/2/3: abas · Esc: voltar · c: cobrar · t: thinking · x: cancelar run · r: atualizar · ${common}`.split(" · "), width).map((l) => dim(l));
  if (ui.tab === 3) return [dim(`↑/↓ PgUp/PgDn: rolar · 1/2/3: abas · ←/Esc: voltar · r: atualizar · ${common}`)];
  const waiting = waitingRuns(data).length;
  if (!waiting) return [dim(`1/2/3: abas · ←/Esc: voltar · r: atualizar · ${common}`)];
  const move = waiting > 1 ? "↑/↓: trocar de run · j/k PgUp/PgDn: rolar" : "↑/↓ PgUp/PgDn: rolar";
  return [dim(`a: aprovar · r: rejeitar (nesta aba não atualiza) · ${move} · 1/2/3: abas · ←/Esc: voltar`)];
}
