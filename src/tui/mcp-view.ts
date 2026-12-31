import { DEP_MARK } from "../deps.js";
import { mcpStateLabel, type McpState } from "../mcp.js";
import { bold, danger, muted, ok, selected as selectedStyle, warn } from "../theme.js";
import { attentionItems } from "./attention.js";
import { dockLines } from "./dock.js";
import { SPINNER } from "./format.js";
import type { TuiData, TuiState } from "./state.js";
import { header } from "./header.js";
import { clip, fit, oneLine, wrapCells, wrapItems } from "./text.js";

const PAINT: Record<McpState, (t: string) => string> = { ok, checking: muted, missing: muted, auth: warn, failed: danger };

/** O que fazer em cada estado, para a tela não parar no diagnóstico. */
const FIX: Partial<Record<McpState, string>> = {
  missing: "Defina essas variáveis no ambiente em que você abre o harness e aperte r.",
  auth: "Aperte Enter: o login abre no navegador e vale para os agentes de qualquer provider.",
  failed: "Corrija o motivo acima e aperte Enter para reconectar.",
};

/** A aba MCP: cada servidor com o estado medido, e o escolhido aberto. */
export function renderMcpView(data: TuiData, state: TuiState, now: number, fullWidth = 100, height = Infinity): string {
  const width = Math.max(20, fullWidth - 1);
  const all = data.mcp ?? [];
  const at = Math.min(state.mcpSelected, Math.max(0, all.length - 1));
  const up = all.filter((s) => s.state === "ok").length;
  const head = header("mcp", data, width, height, attentionItems(data, now).length, "", false);
  const top = head.length;
  const lines = [...head, clip(`${bold("SERVIDORES MCP")} ${muted(data.mcp ? `${up} de ${all.length} conectados` : "procurando…")}`, width), ``];
  if (data.deps?.length) {
    const deps = [...data.deps].sort((a, b) => Number(a.state === "ok") - Number(b.state === "ok"));
    lines.splice(top, 0, ...wrapItems([`Dependências: ${DEP_MARK[deps[0].state]} ${oneLine(deps[0].name)}`, ...deps.slice(1).map((d) => `${DEP_MARK[d.state]} ${oneLine(d.name)}`)], width).slice(0, 2).map((l) => muted(clip(l, width))));
    const broken = deps.find((d) => d.state === "falta" || d.state === "problema");
    if (broken) lines.splice(top + 1, 0, warn(fit(`${oneLine(broken.name)}: ${oneLine(broken.detail)}`, width)));
  }
  const dock = dockLines(state, SPINNER[state.frame % SPINNER.length], width, wrapItems("↑/↓: escolher · Enter: entrar ou reconectar · r: medir todos · Tab: próxima aba · Esc: épicos".split(" · "), width), Math.max(2, height - lines.length - 3), 4);
  const body: string[] = [];
  let from = 0;
  let to = 0;
  all.forEach((s, i) => {
    const reads = s.tools.filter((t) => t.readOnly).length;
    const info = s.state === "ok" ? `${s.tools.length} ferramentas · ${((s.ms ?? 0) / 1000).toFixed(1)}s` : oneLine(s.detail);
    const row = clip(`${i === at ? "❯" : " "} ${PAINT[s.state](mcpStateLabel(s.state).padEnd(20))} ${bold(fit(oneLine(s.name), 20).padEnd(20))} ${muted(info)}`, width);
    if (i === at) from = body.length;
    body.push(i === at ? selectedStyle(row) : row);
    if (i !== at) return;
    const users = (data.mcpUsers ?? []).filter((u) => u.allow.some((a) => a.split("/")[0] === s.name)).map((u) => u.agent);
    const detail = [
      s.state === "ok" ? `${reads} só de leitura; as outras ${s.tools.length - reads} precisam ser liberadas pelo nome` : oneLine(s.detail),
      FIX[s.state],
      `declarado em ${s.source} · ${s.kind === "http" ? "servidor remoto" : "processo local"}`,
      `agentes com acesso pelo harness: ${users.join(", ") || `nenhum (use "mcp: ${s.name}" no arquivo do agente)`}`,
    ].filter((d): d is string => Boolean(d));
    for (const d of detail) for (const l of wrapCells(d, width - 6)) body.push(`     ${muted(l)}`);
    to = body.length;
  });
  if (data.mcp && !all.length) for (const l of wrapCells("Nenhum servidor declarado. Instale um plugin do marketplace que traga um, ou crie mcp.json no diretório do harness.", width)) body.push(muted(l));
  const room = Math.max(1, height - lines.length - dock.length);
  const start = to > room ? Math.min(from, to - room) : 0;
  lines.push(...body.slice(start, start + room));
  if (Number.isFinite(height)) while (lines.length + dock.length < height) lines.push(``);
  return [...lines, ...dock].join("\n");
}
