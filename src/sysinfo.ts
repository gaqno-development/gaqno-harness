import { cpus, freemem, loadavg, totalmem } from "node:os";
import { danger, muted, ok, usageBar, warn } from "./theme.js";

/**
 * Recursos da máquina e do processo: leitura via node:os e /proc
 * (Linux), sem dependência. O que não dá pra medir volta ausente,
 * nunca estimado.
 */
export interface MachineInfo {
  cores: number;
  load1: number;
  /** Uso de todos os núcleos somados, de 0 a 1; ausente até haver duas leituras. */
  cpu?: number;
  totalGb: number;
  usedGb: number;
}

interface CpuTimes {
  busy: number;
  total: number;
}

const cpuTimes = (): CpuTimes =>
  cpus().reduce(
    (sum, { times }) => {
      const total = times.user + times.nice + times.sys + times.idle + times.irq;
      return { busy: sum.busy + total - times.idle, total: sum.total + total };
    },
    { busy: 0, total: 0 },
  );

/** Quanto da CPU foi usado entre duas leituras dos contadores do sistema. */
export function cpuRatio(before: CpuTimes, after: CpuTimes): number | undefined {
  const total = after.total - before.total;
  return total > 0 ? Math.max(0, Math.min(1, (after.busy - before.busy) / total)) : undefined;
}

/** A tela redesenha várias vezes por segundo: janela menor que isto daria um número que pula. */
const CPU_WINDOW_MS = 1000;
let cpuSample = { at: Date.now(), times: cpuTimes(), ratio: undefined as number | undefined };

function cpuUsage(): number | undefined {
  const at = Date.now();
  if (at - cpuSample.at >= CPU_WINDOW_MS) {
    const times = cpuTimes();
    cpuSample = { at, times, ratio: cpuRatio(cpuSample.times, times) };
  }
  return cpuSample.ratio;
}

export function machineInfo(): MachineInfo {
  const total = totalmem();
  return {
    cores: cpus().length,
    load1: loadavg()[0],
    cpu: cpuUsage(),
    totalGb: total / 1e9,
    usedGb: (total - freemem()) / 1e9,
  };
}

export function ramBar(usedGb: number, totalGb: number, width = 12): string {
  return usageBar(usedGb, totalGb, width);
}

/** Mesma régua de cor da barra; a largura é fixa para o cabeçalho não andar. */
function percent(ratio: number | undefined): string {
  if (ratio === undefined) return muted("  --");
  return (ratio >= 0.9 ? danger : ratio >= 0.7 ? warn : ok)(`${Math.round(ratio * 100)}%`.padStart(4));
}

/** A máquina no canto do cabeçalho: barra e porcentagem; `short` deixa só as porcentagens. */
export function machineText(info: MachineInfo = machineInfo(), short = false): string {
  const ram = info.totalGb > 0 ? info.usedGb / info.totalGb : undefined;
  const meter = (label: string, ratio: number | undefined) => `${muted(label)} ${short ? "" : `${usageBar(ratio ?? 0, 1, 8)} `}${percent(ratio)}`;
  return `${meter("CPU", info.cpu)}  ${meter("RAM", ram)}${short ? "" : muted(` ${info.usedGb.toFixed(1)}/${info.totalGb.toFixed(1)} GB`)}`;
}

export function machineLine(info: MachineInfo = machineInfo()): string {
  if (info.cpu !== undefined) return machineText(info);
  // Comando que imprime e sai não tem duas leituras: vale a carga média do sistema.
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
