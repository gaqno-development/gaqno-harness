import { flowNodes, type FlowNode, type FlowStage } from "../flow.js";
import { accent, bold, danger, muted, ok, padEndVisible, visibleWidth, warn } from "../theme.js";
import type { RunRecord } from "../types.js";
import { elapsed, retryLabel, SPINNER } from "./format.js";
import { glow } from "./glow.js";
import { clip, oneLine } from "./text.js";

type Paint = (text: string) => string;

interface Step {
  name: string;
  stage?: string;
  repeats: string;
  note: string;
  mark: string;
  paint: Paint;
  state: FlowNode["state"];
}

interface Box {
  step: Step;
  width: number;
  rows: string[];
}

export interface FlowScene {
  title: string;
  runs: RunRecord[];
  stages?: FlowStage[];
  maestroBusy: boolean;
  now: number;
  frame: number;
}

const MAESTRO = "maestro";
const PAINT: Record<FlowNode["state"], Paint> = { idle: muted, running: accent, ok, failed: danger, cancelled: muted, redo: warn };
const MARK = { idle: "○", running: "◐", ok: "✓", failed: "✗", cancelled: "⊘", redo: "↻" };
const NOTE = { idle: "aguarda", ok: "em", failed: "falhou", cancelled: "cancelado", redo: "refazer" };
const ARROW = "──▶";
const TURN = "╰─▶";
const INLINE_ARROW = " ─▶ ";
const SCREEN_SHARE = 3;

const spinner = (frame: number) => SPINNER[frame % SPINNER.length];

function maestroStep({ maestroBusy, runs, frame }: FlowScene): Step {
  const state = maestroBusy ? "running" : runs.length ? "ok" : "idle";
  const note = { running: "decidindo", ok: "despachou", idle: NOTE.idle }[state];
  return { name: MAESTRO, repeats: "", note, state, paint: PAINT[state], mark: maestroBusy ? spinner(frame) : MARK[state] };
}

function agentStep(node: FlowNode, { now, frame }: FlowScene): Step {
  const { agent, stage, state, last, runs, working } = node;
  const base = { name: oneLine(agent), stage, state, repeats: runs > 1 ? ` ×${runs}` : "" };
  if (!last || state === "idle") return { ...base, note: NOTE.idle, mark: MARK.idle, paint: PAINT.idle };
  if (state === "running") return { ...base, note: working > 1 ? `${working} ao mesmo tempo` : `há ${elapsed(last, now)}`, mark: spinner(frame), paint: PAINT.running };
  const retry = state === "failed" ? retryLabel(last, now) : undefined;
  if (retry) return { ...base, note: retry, mark: MARK.redo, paint: PAINT.redo };
  return { ...base, note: `${NOTE[state]}${state === "ok" ? " " : " · "}${elapsed(last, now)}`, mark: MARK[state], paint: PAINT[state] };
}

function flowSteps(scene: FlowScene): Step[] {
  const agents = flowNodes(scene.runs, scene.stages).filter((n) => n.agent !== MAESTRO);
  return [maestroStep(scene), ...agents.map((n) => agentStep(n, scene))];
}

function border(step: Step, text: string, frame: number): string {
  return step.state === "running" ? glow(text, frame) : step.paint(text);
}

function connector(text: string, target: Step, frame: number): string {
  if (target.state === "running") return glow(text, frame);
  return target.state === "ok" ? ok(text) : muted(text);
}

function boxOf(step: Step, frame: number): Box {
  const title = `${step.paint(step.mark)} ${bold(step.name)}${muted(step.repeats)}`;
  const inner = Math.max(visibleWidth(title), visibleWidth(step.note));
  const edge = "─".repeat(inner + 2);
  const row = (text: string) => `${step.paint("│")} ${padEndVisible(text, inner)} ${step.paint("│")}`;
  return { step, width: inner + 4, rows: [border(step, `╭${edge}╮`, frame), row(title), row(muted(step.note)), border(step, `╰${edge}╯`, frame)] };
}

function shelves(boxes: Box[], width: number): Box[][] {
  const out: Box[][] = [[]];
  let used = 0;
  for (const box of boxes) {
    const shelf = out.at(-1)!;
    const needed = used + ARROW.length + box.width;
    if (shelf.length && needed > width) {
      out.push([box]);
      used = TURN.length + box.width;
    } else {
      shelf.push(box);
      used = shelf.length === 1 ? box.width : needed;
    }
  }
  return out;
}

function stageLabels(shelf: Box[], indent: number): string {
  let label = "";
  let at = indent;
  shelf.forEach(({ step, width }, i) => {
    if (step.stage && step.stage !== shelf[i - 1]?.step.stage && visibleWidth(label) <= at) label = `${padEndVisible(label, at)}${muted(oneLine(step.stage).toUpperCase())}`;
    at += width + ARROW.length;
  });
  return label;
}

function shelfRows(shelf: Box[], first: boolean, frame: number): string[] {
  return [0, 1, 2, 3].map((row) =>
    shelf
      .map((box, i) => {
        const link = i ? ARROW : first ? "" : TURN;
        return `${row === 1 ? connector(link, box.step, frame) : " ".repeat(link.length)}${box.rows[row]}`;
      })
      .join(""),
  );
}

function boxedFlow(steps: Step[], frame: number, width: number, labelled: boolean): string[] {
  return shelves(steps.map((step) => boxOf(step, frame)), width).flatMap((shelf, i) => {
    const label = labelled ? stageLabels(shelf, i ? TURN.length : 0) : "";
    return [...(label ? [label] : []), ...shelfRows(shelf, i === 0, frame)].map((line) => clip(line, width));
  });
}

function inlineFlow(steps: Step[], frame: number, width: number): string[] {
  const text = steps.map((step, i) => `${i ? connector(INLINE_ARROW, step, frame) : ""}${step.paint(step.mark)} ${step.state === "idle" ? muted(step.name) : step.name}`);
  return [clip(`  ${text.join("")}`, width)];
}

export function flowLines(scene: FlowScene, width: number, height: number): string[] {
  const steps = flowSteps(scene);
  const room = Math.floor(height / SCREEN_SHARE) - 2;
  const options = [boxedFlow(steps, scene.frame, width, true), boxedFlow(steps, scene.frame, width, false)];
  const body = options.find((lines) => lines.length <= room) ?? inlineFlow(steps, scene.frame, width);
  return [`${bold("FLUXO")} ${muted(scene.title)}`, ...body, ``];
}
