import { cpus, freemem, loadavg, totalmem } from "node:os";
import { muted, usageBar } from "./theme.js";

/**
 * Recursos da máquina e do processo: leitura via node:os e /proc
 * (Linux), sem dependência. O que não dá pra medir volta ausente,
 * nunca estimado.
 */
export interface MachineInfo {
  cores: number;
  load1: number;
  totalGb: number;
  usedGb: number;
}

export function machineInfo(): MachineInfo {
  const total = totalmem();
  return {
    cores: cpus().length,
    load1: loadavg()[0],
    totalGb: total / 1e9,
    usedGb: (total - freemem()) / 1e9,
  };
}

export function ramBar(usedGb: number, totalGb: number, width = 12): string {
  return usageBar(usedGb, totalGb, width);
}

/** A máquina em uma linha curta, para o canto do cabeçalho. */
export function machineText(info: MachineInfo = machineInfo()): string {
  return muted(`CPU ${info.load1.toFixed(1)}/${info.cores} · RAM ${info.usedGb.toFixed(1)}/${info.totalGb.toFixed(1)} GB`);
}

export function machineLine(info: MachineInfo = machineInfo()): string {
  return muted(`CPU ${info.load1.toFixed(2)}/${info.cores} núcleos · RAM `) + `${ramBar(info.usedGb, info.totalGb)} ${info.usedGb.toFixed(1)}/${info.totalGb.toFixed(1)} GB`;
}

/** VmHWM (pico residente, kB) do /proc/<pid>/status. */
export function parseVmHwmKb(statusText: string): number | undefined {
  const match = /^VmHWM:\s+(\d+)\s+kB/m.exec(statusText);
  return match ? Number(match[1]) : undefined;
}

/** utime+stime (campos 14 e 15, em ticks) do /proc/<pid>/stat. O comm pode ter espaços/parênteses: corta no último ')'. */
export function parseCpuTicks(statText: string): number | undefined {
  const close = statText.lastIndexOf(")");
  if (close === -1) return undefined;
  const fields = statText.slice(close + 2).split(" ");
  const utime = Number(fields[11]);
  const stime = Number(fields[12]);
  return Number.isFinite(utime + stime) ? utime + stime : undefined;
}

/** Agregado de recursos de um conjunto de runs (épico, agente, seleção). */
export function sumResources(records: { durationMs: number; cpuMs?: number; peakMemMb?: number; costUsd?: number }[]) {
  return {
    wallMs: records.reduce((s, r) => s + r.durationMs, 0),
    cpuMs: records.reduce((s, r) => s + (r.cpuMs ?? 0), 0),
    hasCpu: records.some((r) => r.cpuMs !== undefined),
    peakMemMb: records.reduce((max, r) => Math.max(max, r.peakMemMb ?? 0), 0),
    hasMem: records.some((r) => r.peakMemMb !== undefined),
    costUsd: records.reduce((s, r) => s + (r.costUsd ?? 0), 0),
  };
}

export function resourcesLabel(records: { durationMs: number; cpuMs?: number; peakMemMb?: number; costUsd?: number }[]): string {
  const sum = sumResources(records);
  const parts = [`${(sum.wallMs / 1000).toFixed(0)}s parede`];
  if (sum.hasCpu) parts.push(`CPU ${(sum.cpuMs / 1000).toFixed(1)}s`);
  if (sum.hasMem) parts.push(`RAM pico ${sum.peakMemMb.toFixed(0)} MB`);
  parts.push(`US$ ${sum.costUsd.toFixed(4)}`);
  return parts.join(" · ");
}
