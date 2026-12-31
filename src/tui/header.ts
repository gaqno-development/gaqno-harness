import { accent, faint, gradientText, muted, visibleWidth, warn } from "../theme.js";
import { machineInfo, machineText } from "../sysinfo.js";
import type { TuiData, TuiState } from "./state.js";
import { tabBar, tabList } from "./tabs.js";
import { spread } from "./text.js";

/** As letras do logo em três linhas de meio bloco, os mesmos glifos das barras de progresso. */
const GLYPHS: Record<string, [string, string, string]> = {
  G: ["█▀▀▀", "█ ▀█", "▀▀▀▀"],
  A: ["▄▀▀▄", "█▀▀█", "▀  ▀"],
  Q: ["█▀▀█", "█  █", "▀▀▀▄"],
  N: ["█▄ █", "█ ▀█", "▀  ▀"],
  O: ["█▀▀█", "█  █", "▀▀▀▀"],
  H: ["█  █", "█▀▀█", "▀  ▀"],
  R: ["█▀▀▄", "█▀▀▄", "▀  ▀"],
  E: ["█▀▀▀", "█▀▀ ", "▀▀▀▀"],
  S: ["█▀▀▀", "▀▀▀█", "▀▀▀▀"],
};

const word = (text: string, row: number): string => [...text].map((ch) => GLYPHS[ch][row]).join(" ");
/** GAQNO em destaque e HARNESS neutro: duas palavras, uma marca. */
export const LOGO_ROWS = [0, 1, 2].map((row) => ({ brand: word("GAQNO", row), name: word("HARNESS", row) }));

const MIN_WIDTH = 100;
const MIN_HEIGHT = 32;

/** O cabeçalho grande só entra onde não tira lugar do conteúdo. */
export const roomyHeader = (width: number, height: number): boolean => width >= MIN_WIDTH && height >= MIN_HEIGHT && Number.isFinite(height);

/**
 * O topo de toda aba, já com o respiro no fim: em tela grande, o logo com a
 * situação à direita e as abas embaixo; em tela pequena, uma linha só.
 */
export function header(view: TuiState["view"], data: Pick<TuiData, "records">, width: number, height: number, attention: number, notes = "", machine = true): string[] {
  if (!roomyHeader(width, height)) {
    const tabs = `${tabBar(view, width - visibleWidth(notes), attention)}${notes}`;
    if (!machine) return [tabs, ``];
    const info = machineInfo();
    const full = machineText(info);
    return [spread(tabs, visibleWidth(tabs) + visibleWidth(full) + 2 <= width ? full : machineText(info, true), width), ``];
  }
  const working = data.records.filter((r) => r.status === "running" && !r.orphan).length;
  const side = [
    machineText(),
    working ? `${accent("◐")} ${accent(`${working} ${working === 1 ? "agente trabalhando" : "agentes trabalhando"}`)}` : muted("nenhum agente trabalhando"),
    attention ? warn(`⚠ ${attention} ${attention === 1 ? "item pede" : "itens pedem"} a sua atenção`) : muted("nada pede a sua atenção"),
  ];
  return [
    ...LOGO_ROWS.map(({ brand, name }, i) => spread(` ${gradientText(brand)}   ${name}`, side[i], width)),
    ``,
    `${tabList(view, attention)}${notes}`,
    faint("─".repeat(width)),
  ];
}
