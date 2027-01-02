import { missingEssentials } from "../../connections/catalog.js";
import type { ConnectionGroup, HealthState } from "../../connections/types.js";
import { accent, bold, danger, dim, muted, ok, padEndVisible, selected as selectedStyle, warn } from "../../theme.js";
import { SPINNER } from "../format.js";
import { compactLogoLines, LOGO_WIDTH, logoLines } from "../logo.js";
import { clip, oneLine, wrapCells, wrapItems } from "../text.js";
import { canTest, configureOf, essentialRows, nextStepOf, removalOf, selectedRow, shareOf, type ConnectRow, type ConnectState } from "./state.js";

export interface ScreenSize {
  width: number;
  height: number;
}

type Paint = (text: string) => string;

const GROUPS: { group: ConnectionGroup; title: string; note: string }[] = [
  { group: "agent", title: "AGENTES DE TERMINAL", note: "fazem o trabalho; sem cota, o próximo da lista assume" },
  { group: "model", title: "MODELOS PARA CONVERSA", note: "opcionais" },
  { group: "board", title: "QUADRO", note: "de onde vêm os épicos" },
  { group: "pulls", title: "PULL REQUESTS", note: "opcional; de uma organização só" },
  { group: "rules", title: "REGRAS DA INSTITUIÇÃO", note: "opcional; um marketplace de plugins, que vale para todos os agentes" },
  { group: "memory", title: "MEMÓRIA", note: "opcional" },
  { group: "tools", title: "FERRAMENTAS (MCP)", note: "em uso; as chaves ficam só nesta máquina" },
  { group: "catalog", title: "MAIS FERRAMENTAS", note: "opcionais, prontas para ligar com chave ou login no navegador" },
];

const STATES: Record<HealthState, { mark: string; word: string; paint: Paint }> = {
  ok: { mark: "●", word: "conectado", paint: ok },
  unverified: { mark: "◐", word: "instalado", paint: warn },
  login: { mark: "◐", word: "falta entrar", paint: warn },
  setup: { mark: "○", word: "falta configurar", paint: warn },
  install: { mark: "○", word: "não instalado", paint: muted },
  outdated: { mark: "○", word: "desatualizado", paint: warn },
  offline: { mark: "○", word: "fora do ar", paint: muted },
};
const LABEL_WIDTH = 13;
const MAX_LABEL_WIDTH = 22;
const WORD_WIDTH = 17;
const MIN_LOGO_HEIGHT = 30;
const PANEL_HEIGHT = 4;

function logo({ width, height }: ScreenSize): string[] {
  if (height < MIN_LOGO_HEIGHT) return [];
  return [``, ...(width > LOGO_WIDTH ? logoLines() : compactLogoLines()), ``];
}

function summary(state: ConnectState, spin: string, insidePanel: boolean): string {
  if (essentialRows(state).some((row) => !row.health)) return `${accent(spin)} ${muted("verificando as conexões…")}`;
  const missing = missingEssentials(state.rows);
  return missing.length ? warn(`Falta conectar ${missing.join(" e ")}.`) : ok(insidePanel ? "Pronto para trabalhar." : "Pronto para trabalhar. Aperte p para abrir o painel.");
}

const stateOf = ({ health, test }: ConnectRow): HealthState | undefined => (health?.state === "unverified" && test?.state === "ok" ? "ok" : health?.state);

function rowLine(row: ConnectRow, isSelected: boolean, spin: string, width: number, labelWidth: number): string {
  const { connection, health } = row;
  const state = stateOf(row);
  const { mark, word, paint } = state ? STATES[state] : { mark: spin, word: "verificando", paint: accent };
  const detail = health && health.state !== "install" ? oneLine(health.detail) : "";
  const cells = [mark, padEndVisible(clip(connection.label, labelWidth), labelWidth), padEndVisible(word, WORD_WIDTH), detail];
  if (isSelected) return selectedStyle(padEndVisible(clip(`❯ ${cells.join(" ")}`, width), width));
  const quiet = connection.group === "catalog" && health;
  const paints = quiet ? [muted, bold, muted, muted] : [paint, bold, paint, muted];
  return clip(`  ${cells.map((cell, i) => paints[i](cell)).join(" ")}`, width);
}

function groupLines(state: ConnectState, spin: string, width: number): string[] {
  return GROUPS.flatMap(({ group, title, note }) => {
    const rows = state.rows.filter((row) => row.connection.group === group);
    if (!rows.length) return [];
    const labelWidth = Math.min(MAX_LABEL_WIDTH, Math.max(LABEL_WIDTH, ...rows.map((row) => row.connection.label.length)));
    return [clip(`${accent(title)} ${muted(`· ${note}`)}`, width), ...rows.map((row) => rowLine(row, row === selectedRow(state), spin, width, labelWidth)), ``];
  });
}

interface Note {
  text: string;
  paint: Paint;
}

function testNote({ connection, test }: ConnectRow, spin: string): Note | undefined {
  if (!test) return undefined;
  if (test.state === "running") return { text: `${spin} perguntando algo ao ${connection.label}…`, paint: accent };
  return test.state === "ok" ? { text: `✓ ${connection.label} ${test.detail}`, paint: ok } : { text: `✗ ${connection.label} não respondeu: ${oneLine(test.detail)}`, paint: danger };
}

function panelLines(state: ConnectState, spin: string, width: number): string[] {
  const row = selectedRow(state);
  const command = nextStepOf(row)?.command;
  const notes: (Note | undefined | "" | false)[] = [
    row.health?.state === "offline" && { text: oneLine(row.health.detail), paint: muted },
    command && { text: `Enter vai rodar: ${command}`, paint: muted },
    testNote(row, spin),
    state.error && { text: `✗ ${oneLine(state.error)}`, paint: danger },
  ];
  const lines = notes.flatMap((note) => (note ? wrapCells(note.text, width).map(note.paint) : []));
  return Array.from({ length: PANEL_HEIGHT }, (_, i) => lines[i] ?? "");
}

function hints(state: ConnectState, insidePanel: boolean): string[] {
  const row = selectedRow(state);
  const step = nextStepOf(row);
  const configure = configureOf(row);
  const removal = removalOf(row);
  const share = shareOf(row);
  return [
    "↑/↓: escolher",
    ...(step ? [`Enter: ${step.label}`] : []),
    ...(canTest(row) ? [`${step ? "t" : "Enter"}: testar a resposta`] : []),
    ...(configure ? [`m: ${configure.label}`] : []),
    ...(share ? [`a: ${share.label}`] : []),
    ...(removal ? [`x: ${removal.label}`] : []),
    ...(state.add ? [`n: ${state.add.label}`] : []),
    "r: verificar de novo",
    ...(insidePanel ? ["Esc: voltar ao painel"] : ["p: abrir o painel", "Esc: sair"]),
  ];
}

export function renderConnect(state: ConnectState, frame: number, size: ScreenSize, insidePanel = false): string {
  const width = Math.max(20, size.width - 2);
  const spin = SPINNER[frame % SPINNER.length];
  const head = [...logo(size), ...wrapItems([bold("CONEXÕES"), summary(state, spin, insidePanel)], width).map((line) => clip(line, width)), ``];
  const foot = [...panelLines(state, spin, width), ...wrapItems(hints(state, insidePanel), width).map(dim)];
  const body = groupLines(state, spin, width);
  const room = Math.max(1, size.height - head.length - foot.length);
  const at = body.findIndex((line) => line.includes("❯"));
  const start = Math.max(0, Math.min(at - Math.floor(room / 2), body.length - room));
  return [...head, ...body.slice(start, start + room), ...foot].map((line) => ` ${line}`).join("\n");
}

