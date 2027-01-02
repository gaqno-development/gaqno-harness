import { stageOf, verdicts, type Pull, type RevisorPage, type ReviewState } from "../revisor.js";
import { accent, bold, danger, faint, muted, ok, selected as selectedStyle, visibleWidth, warn } from "../theme.js";
import { attentionItems } from "./attention.js";
import { dockLines, workingLine } from "./dock.js";
import { SPINNER } from "./format.js";
import type { TuiData, TuiState } from "./state.js";
import { header } from "./header.js";
import { clip, fit, oneLine, wrapCells, wrapItems } from "./text.js";

export interface RevisorData {
  page?: RevisorPage;
  reviewers: string[];
  loading: boolean;
  auto?: string;
}

export const revisorPulls = (data?: RevisorData): Pull[] => (data?.page ? [...data.page.forMe, ...data.page.mine, ...data.page.forOthers] : []);

const VERDICT: Partial<Record<ReviewState, string>> = { APPROVED: "✅", CHANGES_REQUESTED: "🔴", COMMENTED: "💬" };
const WORD: Partial<Record<ReviewState, string>> = { APPROVED: "aprovou", CHANGES_REQUESTED: "pediu mudança", COMMENTED: "comentou" };
const STAGE = { mudancas: danger("mudanças pedidas"), checks: danger("checks falharam"), aguarda: warn("aguarda review"), aprovada: ok("aprovada"), encerrada: "" };
const CHECKS = { ok: ok("✓ checks"), falhou: danger("✗ checks"), rodando: warn("… checks"), sem: "" };
const fmtAge = (ms: number): string => (ms < 3_600_000 ? `${Math.max(0, Math.floor(ms / 60_000))} min` : ms < 172_800_000 ? `${Math.floor(ms / 3_600_000)} h` : `${Math.floor(ms / 86_400_000)} d`);
const name = (p: Pull): string => oneLine(`${p.repo.split("/")[1]}#${p.number}`);
const stamp = (at: number): string => new Date(at).toLocaleString("pt-BR", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" });

const HOUR_MS = 3_600_000;
const freshness = (age: number): string => (age <= 3 * HOUR_MS ? "🟢" : age <= 24 * HOUR_MS ? "🟡" : "🔴");

function pulseOf({ who, at }: RevisorPage["alive"][number], page: RevisorPage, now: number): string {
  const ours = who === page.me;
  const idle = ours && !page.forMe.length;
  const label = ours ? `${oneLine(who)} (nós)` : oneLine(who);
  const last = at === undefined ? "sem review recente" : `há ${fmtAge(now - at)}`;
  if (idle) return `🟢 ${label} ${muted(`em dia, nada na fila${at === undefined ? "" : ` · último ${last}`}`)}`;
  return `${at === undefined ? "⚪" : freshness(now - at)} ${label} ${muted(last)}`;
}

export function renderRevisor(data: TuiData, state: TuiState, now: number, fullWidth = 100, height = Infinity): string {
  const width = Math.max(20, fullWidth - 1);
  const { page, reviewers = [], loading, auto } = data.revisor ?? { loading: true };
  const pulls = revisorPulls(data.revisor);
  const at = Math.min(state.revisorSelected, Math.max(0, pulls.length - 1));
  const lines = [...header("revisor", data, width, height, attentionItems(data, now).length, "", false)];
  if (page && !page.error) {
    lines.push(clip(page.alive.map((reviewer) => pulseOf(reviewer, page, now)).join("  "), width));
    const day = page.recent.filter((r) => now - r.review.at < 86_400_000);
    const count = (s: ReviewState) => day.filter((r) => r.review.state === s).length;
    lines.push(clip(muted(`últimas 24 h: ${day.length} reviews · ✅ ${count("APPROVED")} · 🔴 ${count("CHANGES_REQUESTED")} · 💬 ${count("COMMENTED")} · lido às ${new Date(page.at).toLocaleTimeString("pt-BR", { hour12: false })}${loading ? " · relendo…" : ""}`), width), ``);
  } else if (!page) lines.push(`${accent(SPINNER[state.frame % SPINNER.length])} ${muted("consultando o GitHub…")}`, ``);
  if (auto) lines.splice(lines.length - 1, 0, clip(`${bold("Revisão automática:")} ${oneLine(auto)} ${muted("· a liga e pausa")}`, width));
  const hints = wrapItems("↑/↓: escolher · v: o agente revisa · m: mandar ao Maestro · Enter: abrir no navegador · r: reler · Tab: próxima aba".split(" · "), width);
  const dock = dockLines(state, SPINNER[state.frame % SPINNER.length], width, hints, Math.max(2, height - lines.length - 3), 4, workingLine(data, now));

  const body: string[] = [];
  let from = 0;
  let to = 0;
  let index = 0;
  const section = (title: string, list: Pull[], empty: string, tail: (p: Pull) => string) => {
    body.push(`${bold(title)} ${muted(`(${list.length})`)}`);
    if (!list.length) body.push(`  ${muted(fit(empty, width - 2))}`);
    for (const p of list) {
      const chosen = index++ === at;
      if (chosen) from = body.length;
      const end = tail(p);
      const head = `${chosen ? "❯" : " "} ${accent(fit(name(p), 26).padEnd(26))} `;
      const room = width - visibleWidth(head) - visibleWidth(end) - 2;
      const row = room >= 12 ? `${head}${fit(oneLine(p.title), room).padEnd(room)}  ${end}` : clip(`${head}${end}`, width);
      body.push(chosen ? selectedStyle(clip(row, width)) : clip(row, width));
      if (!chosen) continue;
      const votes = [...verdicts(p)].map(([who, v]) => `${VERDICT[v] ?? "·"} ${oneLine(who)}`).join("  ");
      const detail = [oneLine(p.title), `${oneLine(p.author)} → ${oneLine(p.base)} · ${p.head.slice(0, 7)} · aberta em ${stamp(p.createdAt)} · atualizada em ${stamp(p.updatedAt)}`, votes || "ninguém revisou ainda", p.requested.length ? `review pedido a ${p.requested.map(oneLine).join(", ")}` : ""];
      for (const d of detail.filter(Boolean)) for (const l of wrapCells(d, width - 6)) body.push(`     ${muted(l)}`);
      to = body.length;
    }
    body.push(``);
  };
  if (page?.error) for (const l of wrapCells(`Não consegui ler o GitHub: ${oneLine(page.error)}. Confira com: gh auth status`, width)) body.push(warn(l));
  else if (page) {
    section("ESPERANDO O NOSSO REVIEW", page.forMe, "fila vazia", (p) => `${CHECKS[p.checks]} ${muted(`${oneLine(p.author)} · há ${fmtAge(now - p.createdAt)}`)}`);
    section("NOSSAS PRS", page.mine, "nenhuma PR recente", (p) => {
      const v = verdicts(p);
      const people = (reviewers.length ? reviewers : [...v.keys()]).map((who) => VERDICT[v.get(who)!] ?? "⏳").join("");
      const stage = stageOf(p, reviewers);
      return `${stage === "encerrada" ? muted(p.state) : p.state === "rascunho" ? muted("rascunho") : STAGE[stage]} ${muted(`→ ${oneLine(p.base)}`)} ${people} ${stage === "encerrada" ? "" : CHECKS[p.checks]}`.trimEnd();
    });
    if (reviewers.length) section("NA FILA DOS REVISORES", page.forOthers, "nenhuma PR de terceiros", (p) => muted(`${p.requested.filter((r) => reviewers.includes(r)).map(oneLine).join(", ")} · há ${fmtAge(now - p.createdAt)}`));
    body.push(bold("ÚLTIMOS REVIEWS"));
    for (const { pull, review } of page.recent.slice(0, 10)) body.push(clip(`  ${faint(stamp(review.at))} ${VERDICT[review.state] ?? "·"} ${oneLine(review.who)} ${WORD[review.state] ?? oneLine(review.state.toLowerCase())} ${accent(name(pull))} ${muted(review.sha.slice(0, 7))}`, width));
    if (!page.recent.length) body.push(muted("  nenhum review recente"));
  }
  const room = Math.max(1, height - lines.length - dock.length);
  const start = to > room ? Math.min(from, to - room) : 0;
  lines.push(...body.slice(start, start + room));
  if (Number.isFinite(height)) while (lines.length + dock.length < height) lines.push(``);
  return [...lines, ...dock].join("\n");
}
