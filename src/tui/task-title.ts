import type { RunRecord } from "../types.js";
import { oneLine } from "./text.js";

const NOTICE = /^\[aviso automático[^\]]*\]\s*/i;

/** O assunto de um despacho em uma linha: "OBJETIVO:" só ocupa o lugar dele. */
export const taskTitle = (task: string): string => oneLine(task).replace(NOTICE, "").replace(/^OBJETIVO:\s*/i, "");

/** O assunto do run. Numa retomada a mensagem é um aviso do harness; o trabalho está no run que ela continua. */
export function runTitle(run: RunRecord, records: RunRecord[]): string {
  let current = run;
  for (let hops = 0; hops < 50 && NOTICE.test(current.task) && current.continues; hops++) {
    const before = records.find((r) => r.id === current.continues);
    if (!before) break;
    current = before;
  }
  return taskTitle(current.task);
}
