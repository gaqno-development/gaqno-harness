import { bold, muted, statusDot } from "../theme.js";
import { missingEssentials, type CheckedConnection } from "./catalog.js";
import { isUsable } from "./types.js";

/** O estado das conexões em texto, para pipe e log. */
export function connectionReport(checked: CheckedConnection[]): string {
  const lines = checked.map(({ connection, health }) => `  ${statusDot(isUsable(health) ? "ok" : "fail")} ${bold(connection.label.padEnd(12))} ${isUsable(health) ? "conectado" : "pendente"} ${muted(`· ${health?.detail ?? ""}`)}`);
  const missing = missingEssentials(checked);
  return [...lines, ``, missing.length ? `  Falta conectar ${missing.join(" e ")}. Num terminal interativo, rode: gaqno-harness connect` : `  Pronto para trabalhar.`].join("\n");
}
