import type { Ideia } from "../ideias.js";
import { IDEIA_ABERTA } from "../ideias.js";
import { bold, muted, ok, selected as selectedStyle, accent } from "../theme.js";
import { attentionItems } from "./attention.js";
import { markdownLines } from "./markdown.js";
import { dockLines, workingLine } from "./dock.js";
import { SPINNER } from "./format.js";
import type { TuiData, TuiState } from "./state.js";
import { header } from "./header.js";
import { fit, oneLine, wrapItems } from "./text.js";

/** As ideias na ordem da tela: as que esperam decisão primeiro. `index` é a posição no arquivo. */
export function orderedIdeias(ideias: Ideia[] = []): { ideia: Ideia; index: number }[] {
  const all = ideias.map((ideia, index) => ({ ideia, index }));
  return [...all.filter((i) => IDEIA_ABERTA.has(i.ideia.estado)), ...all.filter((i) => !IDEIA_ABERTA.has(i.ideia.estado))];
}

/** A aba Ideias: a lista inteira em uma linha cada, e a escolhida aberta com a evidência. */
export function renderIdeas(data: TuiData, state: TuiState, now: number, fullWidth = 100, height = Infinity): string {
  const width = Math.max(20, fullWidth - 1);
  const list = orderedIdeias(data.ideias);
  const at = Math.min(state.ideiaSelected, Math.max(0, list.length - 1));
  const lines = [...header("ideias", data, width, height, attentionItems(data, now).length, "", false)];
  const dock = dockLines(state, SPINNER[state.frame % SPINNER.length], width, wrapItems("↑/↓: escolher · s: aprovar e mandar ao Maestro · n: descartar · f: já feita · u: reabrir · Tab: próxima aba · Esc: épicos".split(" · "), width), Math.max(2, height - lines.length - 4), 4, workingLine(data, now));
  const body: string[] = [];
  let from = 0;
  let to = 0;
  list.forEach(({ ideia }, i) => {
    const open = IDEIA_ABERTA.has(ideia.estado);
    if (i === 0 || open !== IDEIA_ABERTA.has(list[i - 1].ideia.estado)) {
      const count = list.filter((x) => IDEIA_ABERTA.has(x.ideia.estado) === open).length;
      body.push(...(i ? [``] : []), `${open ? accent("ESPERANDO A SUA DECISÃO") : bold("DECIDIDAS")} ${muted(`(${count})`)}`);
    }
    const mark = open ? "💡" : ideia.estado === "descartada" ? muted("✗ ") : ok("✓ ");
    const row = `${i === at ? "❯" : " "} ${mark} ${fit(oneLine(ideia.titulo), Math.max(10, width - 24))} ${muted(`· ${oneLine(ideia.estado)}`)}`;
    if (i === at) from = body.length;
    body.push(i === at ? selectedStyle(row) : row);
    if (i !== at) return;
    for (const l of markdownLines(oneLine(ideia.observacao) || "sem observação", Math.min(110, width - 6))) body.push(`     ${l}`);
    body.push(`     ${muted(`impacto ${oneLine(ideia.impacto ?? "a avaliar")} · esforço ${oneLine(ideia.esforco ?? "a avaliar")}`)}`);
    to = body.length;
  });
  if (!list.length) for (const l of markdownLines('Nenhuma ideia ainda. O Maestro registra sozinho quando percebe uma melhoria. Para registrar você mesmo: /ideia "título" "observação"', width)) body.push(muted(l));
  const room = Math.max(1, height - lines.length - dock.length);
  // A escolhida aparece inteira quando cabe; sem caber, vale o começo dela.
  const start = to > room ? Math.min(from, to - room) : 0;
  lines.push(...body.slice(start, start + room));
  if (Number.isFinite(height)) while (lines.length + dock.length < height) lines.push(``);
  return [...lines, ...dock].join("\n");
}
