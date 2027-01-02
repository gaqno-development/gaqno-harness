import { accent, faint, muted, visibleWidth, warn } from "../theme.js";
import { machineInfo, machineText } from "../sysinfo.js";
import { guardWarning } from "./guard-view.js";
import { linkedLabel, orgLabel } from "./brand.js";
import { logoLines } from "./logo.js";
import type { TuiData, TuiState } from "./state.js";
import { tabBar, tabList } from "./tabs.js";
import { clip, spread } from "./text.js";

const MIN_WIDTH = 100;
const MIN_HEIGHT = 32;

export const roomyHeader = (width: number, height: number): boolean => width >= MIN_WIDTH && height >= MIN_HEIGHT && Number.isFinite(height);

export function header(view: TuiState["view"], data: Pick<TuiData, "records" | "linked" | "guard">, width: number, height: number, attention: number, notes = "", machine = true): string[] {
  const alert = guardWarning(data.guard);
  const places = data.linked ? clip(linkedLabel(data.linked), alert ? width - visibleWidth(alert) - 2 : width) : "";
  const linked = alert ? spread(alert, places, width) : places;
  if (!roomyHeader(width, height)) {
    const tabs = `${tabBar(view, width - visibleWidth(notes), attention)}${notes}`;
    if (!machine) return [tabs, linked];
    const info = machineInfo();
    const full = machineText(info);
    return [spread(tabs, visibleWidth(tabs) + visibleWidth(full) + 2 <= width ? full : machineText(info, true), width), linked];
  }
  const working = data.records.filter((r) => r.status === "running" && !r.orphan).length;
  const side = [
    machineText(),
    working ? `${accent("◐")} ${accent(`${working} ${working === 1 ? "agente trabalhando" : "agentes trabalhando"}`)}` : muted("nenhum agente trabalhando"),
    attention ? warn(`⚠ ${attention} ${attention === 1 ? "item pede" : "itens pedem"} a sua atenção`) : muted("nada pede a sua atenção"),
  ];
  return [
    ...logoLines().map((line, i) => spread(line, side[i], width)),
    spread(alert, places, width),
    spread(`${tabList(view, attention)}${notes}`, orgLabel(), width),
    faint("─".repeat(width)),
  ];
}
