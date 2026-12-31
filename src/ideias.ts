/**
 * IDEIAS do harness: o caderno de ideias da operação, no mesmo espírito
 * dos IDEIAS.md dos times do escritório — observação com evidência,
 * impacto, esforço e estado. Mora em `IDEIAS.md` no diretório do
 * harness; o Maestro lê as abertas e pode registrar novas pela conversa.
 */
export interface Ideia {
  titulo: string;
  observacao: string;
  impacto?: string;
  esforco?: string;
  estado: string;
}

const HEADER = (date: string) => `# Ideias do harness\n> dono: Maestro · atualizado: ${date}\n`;

export function parseIdeias(md: string): Ideia[] {
  const entries: Ideia[] = [];
  for (const block of md.split(/^## /m).slice(1)) {
    const lines = block.split("\n");
    const titulo = lines[0]?.trim();
    if (!titulo) continue;
    const field = (label: string) => {
      const line = lines.find((l) => l.trim().startsWith(`- ${label}:`));
      return line ? line.split(":").slice(1).join(":").trim() : undefined;
    };
    const meta = lines.find((l) => l.trim().startsWith("- impacto:"));
    const fromMeta = (label: string) => {
      const match = meta ? new RegExp(`${label}:\\s*([^·]+)`).exec(meta) : null;
      return match ? match[1].trim() : undefined;
    };
    entries.push({
      titulo,
      observacao: field("observação") ?? "",
      impacto: fromMeta("impacto"),
      esforco: fromMeta("esforço"),
      estado: field("estado") ?? "nova",
    });
  }
  return entries;
}

export function appendIdeia(md: string, ideia: Omit<Ideia, "estado"> & { estado?: string }, now = new Date()): string {
  const date = now.toISOString().slice(0, 10);
  const base = md.trim() ? md.replace(/atualizado: \d{4}-\d{2}-\d{2}/, `atualizado: ${date}`) : HEADER(date);
  const block = [
    "",
    `## ${ideia.titulo}`,
    `- observação: ${ideia.observacao}`,
    `- impacto: ${ideia.impacto ?? "a avaliar"} · esforço: ${ideia.esforco ?? "a avaliar"}`,
    `- estado: ${ideia.estado ?? "nova"}`,
    "",
  ].join("\n");
  return base.endsWith("\n") ? base + block : base + "\n" + block;
}

const OPEN_STATES = new Set(["nova", "em análise"]);

export function renderIdeias(entries: Ideia[]): string {
  if (!entries.length) return "Nenhuma ideia registrada. Registre com: gaqno-harness ideia \"<título>\" \"<observação>\"";
  return entries
    .map((e) => `${OPEN_STATES.has(e.estado) ? "●" : "○"} ${e.titulo} [${e.estado}]${e.observacao ? ` — ${e.observacao}` : ""} (impacto ${e.impacto ?? "?"}, esforço ${e.esforco ?? "?"})`)
    .join("\n");
}

/** O bloco que o Maestro recebe: as ideias abertas, pra ele pesar antes de despachar. */
export function ideiasContext(entries: Ideia[]): string {
  const open = entries.filter((e) => OPEN_STATES.has(e.estado));
  if (!open.length) return "";
  return `\n\nIDEIAS ABERTAS DO HARNESS (${open.length}): ${open.map((e) => e.titulo).join("; ")}.`;
}
