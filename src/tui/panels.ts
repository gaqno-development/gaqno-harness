import { machineLine } from "../sysinfo.js";
import { accent, bold, dim, muted, warn } from "../theme.js";
import { elapsed, fmtDuration, heartbeat } from "./format.js";
import type { TuiData, TuiState } from "./state.js";

export function chatLines(state: TuiState, spin: string): string[] {
  const lines: string[] = [];
  for (const entry of state.chat.slice(-4)) {
    const who = entry.role === "user" ? bold("Você") : `${accent("🎼")} ${bold("Maestro")}`;
    const text = entry.text.length > 300 ? `${entry.text.slice(0, 300)}…` : entry.text;
    lines.push(`${who} ${muted("·")} ${text.split("\n").join(" ")}`);
  }
  if (state.mode === "input") lines.push(`${accent("🎼")} ${bold("Maestro")} ${muted(">")} ${state.input}▌`);
  else if (state.mode === "thinking") lines.push(`${accent(spin)} ${muted("Maestro pensando…")}`);
  else if (state.mode === "command") lines.push(`${accent(">")} ${state.input}▌`);
  else if (state.mode === "executing") lines.push(`${accent(spin)} ${muted("executando comando…")}`);
  else if (!state.chat.length) lines.push(dim("🎼 Maestro · aperte i e converse: ele gere e acompanha todos os épicos"));
  if (lines.length) lines.push(``);
  return lines;
}

/** O painel console: a saída do comando que rodou sem sair da TUI. */
export function renderConsole(state: TuiState): string {
  const output = state.output ?? { title: "", lines: [] };
  const lines = [
    `${accent("◆")} ${bold("GAQNO HARNESS")} ${muted("· CONSOLE")}`,
    ``,
    bold(output.title),
    ``,
    ...output.lines.slice(0, 30),
    ...(output.lines.length > 30 ? [muted(`… +${output.lines.length - 30} linhas`)] : []),
    ``,
    dim("Esc: voltar pro board"),
  ];
  return lines.join("\n");
}

/** A tela do thinking: o raciocínio do agente mais recente do épico, ao vivo. */
export function renderThinking(data: TuiData, state: TuiState, now: number): string {
  const key = state.detailKey ?? "";
  const runs = data.records.filter((r) => r.epic === key);
  const run = runs.find((r) => r.status === "running") ?? runs[runs.length - 1];
  const lines: string[] = [`${accent("◆")} ${bold("GAQNO HARNESS")} ${muted("· THINKING")}`, machineLine(), ``];
  if (!run) {
    lines.push(muted(`nenhum run neste épico ainda — sem thinking pra mostrar`));
  } else {
    const status = run.status === "running" ? accent(`rodando há ${elapsed(run, now)}`) : run.exitCode === 0 ? "concluído" : `exit ${run.exitCode}`;
    lines.push(`${bold(run.agent)} ${muted(`via ${run.provider} · ${status}`)}`);
    if (run.status === "running") {
      const hb = heartbeat(run, now);
      lines.push(hb.stale ? warn(`⚠ sem sinal há ${fmtDuration(hb.ageMs)} — pode estar empacado (uma ferramenta longa também fica quieta; confira o processo)`) : muted(`último sinal há ${fmtDuration(hb.ageMs)}`));
    }
    lines.push(muted(run.task.slice(0, 100)), ``);
    if (run.activity) lines.push(`🔧 ${muted("agora:")} ${run.activity}`, ``);
    if (run.thinking) {
      const thinkingLines = run.thinking.split("\n");
      lines.push(...thinkingLines.slice(0, 34));
      if (thinkingLines.length > 34) lines.push(muted(`… +${thinkingLines.length - 34} linhas de thinking`));
      if (run.status === "running") lines.push(``, muted("thinking parcial — atualiza ao vivo conforme o provider streama"));
    } else if (run.activity) {
      lines.push(muted("o thinking chega quando o modelo raciocina em texto — por enquanto, a atividade dele é o sinal ao vivo"));
    } else if (run.output) {
      lines.push(muted("este provider não expôs thinking neste run — a última mensagem dele:"), ``, ...run.output.split("\n").slice(-12));
    } else {
      lines.push(muted("este provider não expôs thinking neste run"));
    }
  }
  lines.push(``, dim("←/Esc: voltar pro épico"));
  return lines.join("\n");
}
