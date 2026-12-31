import { basename } from "node:path";
import type { AgentFile, AgentFiles } from "../filetree.js";
import { accent, bold, danger, muted, ok, visibleWidth, warn } from "../theme.js";
import { SPINNER } from "./format.js";
import { clip, fit, oneLine, spread } from "./text.js";

interface Dir {
  dirs: Map<string, Dir>;
  files: AgentFile[];
}

const MARK = { new: ok("A"), changed: warn("M"), deleted: danger("D"), read: muted("·") };

/** A árvore de arquivos do agente: pastas de um filho só viram uma linha; o arquivo em uso pisca. */
export function fileTreeLines(data: AgentFiles | undefined, agent: string, frame: number, width: number, max = Infinity): string[] {
  if (!data) return [bold("ARQUIVOS"), muted("  lendo…")];
  const changed = data.files.filter((f) => f.kind !== "read").length;
  const title = `${bold("ARQUIVOS")} ${muted(fit(`${oneLine(agent)} · ${basename(data.root)}`, Math.max(4, width - 10)))}`;
  if (!data.files.length) return [title, muted("  nenhum arquivo ainda")];
  const summary = muted(`${changed} ${changed === 1 ? "alterado" : "alterados"} · ${data.files.length - changed} só ${data.files.length - changed === 1 ? "lido" : "lidos"}`);

  const draw = (files: AgentFile[]): string[] => {
    const root: Dir = { dirs: new Map(), files: [] };
    for (const file of files) {
      const parts = file.path.split("/");
      parts.pop();
      let at = root;
      for (const part of parts) {
        if (!at.dirs.has(part)) at.dirs.set(part, { dirs: new Map(), files: [] });
        at = at.dirs.get(part)!;
      }
      at.files.push(file);
    }
    const lines: string[] = [];
    const walk = (dir: Dir, indent: string) => {
      for (const [name, child] of [...dir.dirs].sort(([a], [b]) => a.localeCompare(b))) {
        let label = name;
        let at = child;
        while (!at.files.length && at.dirs.size === 1) {
          const [[next, only]] = at.dirs;
          label += `/${next}`;
          at = only;
        }
        const room = width - indent.length - 3;
        // Caminho longo perde o começo: o fim é o que diz onde o arquivo está.
        const shown = visibleWidth(label) > room ? `…${[...oneLine(label)].slice(-Math.max(1, room - 1)).join("")}` : oneLine(label);
        lines.push(`${indent}${muted("▾")} ${muted(`${shown}/`)}`);
        walk(at, `${indent}  `);
      }
      for (const file of dir.files.sort((a, b) => a.path.localeCompare(b.path))) {
        const name = oneLine(basename(file.path));
        const counts = file.added === undefined ? "" : `${ok(`+${file.added}`)} ${danger(`-${file.removed}`)}`;
        const mark = file.active ? accent(SPINNER[frame % SPINNER.length]) : MARK[file.kind];
        const text = file.active ? accent(bold(name)) : file.kind === "read" ? muted(name) : name;
        const right = `${counts}${file.active ? `${counts ? " " : ""}${accent("agora")}` : ""}`;
        lines.push(right ? spread(`${indent}${mark} ${text}`, right, width) : clip(`${indent}${mark} ${text}`, width));
      }
    };
    walk(root, "");
    return lines;
  };

  // Faltou altura: saem os lidos mais antigos, depois os alterados mais antigos; o arquivo em uso fica.
  const room = Math.max(1, max - 3);
  const keep = [...data.files].sort((a, b) => Number(b.active ?? false) - Number(a.active ?? false) || Number(b.kind !== "read") - Number(a.kind !== "read") || data.files.indexOf(b) - data.files.indexOf(a));
  let lines = draw(keep);
  const total = keep.length;
  while (lines.length > room && keep.length > 1) {
    keep.pop();
    lines = draw(keep);
  }
  return [title, summary, ...lines, ...(keep.length < total ? [muted(`… +${total - keep.length} arquivos`)] : [])].map((l) => clip(l, width));
}
