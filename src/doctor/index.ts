import { muted, statusDot } from "../theme.js";
import { agentsCanWork } from "./agents.js";
import { leftoversAreGone, secretsArePrivate, settingsAreValid } from "./files.js";
import { historyIsReadable, noAbandonedRuns } from "./runs.js";
import type { Check, DoctorContext, Finding, FindingState } from "./types.js";

export interface Section {
  title: string;
  check: Check;
}

export const LOCAL_SECTIONS: Section[] = [
  { title: "Configuração", check: settingsAreValid },
  { title: "Credenciais", check: secretsArePrivate },
  { title: "Agentes", check: agentsCanWork },
  { title: "Histórico", check: historyIsReadable },
  { title: "Trabalhos", check: noAbandonedRuns },
  { title: "Sobras", check: leftoversAreGone },
];

export interface Diagnosis {
  title: string;
  findings: Finding[];
}

export const diagnose = (sections: Section[], context: DoctorContext): Promise<Diagnosis[]> =>
  Promise.all(
    sections.map(async ({ title, check }) => {
      const findings = await check(context).catch((err: Error): Finding[] => [{ state: "problem", title: `não consegui verificar: ${err.message}` }]);
      return { title, findings: findings.length ? findings : [{ state: "ok" as const, title: "em ordem" }] };
    }),
  );

const count = (all: Diagnosis[], state: FindingState): number => all.flatMap(({ findings }) => findings).filter((finding) => finding.state === state).length;

export const needsPerson = (all: Diagnosis[]): boolean => count(all, "problem") > 0;

const LABEL: Record<FindingState, string> = { ok: "", fixed: "consertado: ", fixable: "dá para consertar: ", problem: "" };
const plural = (n: number, one: string, many: string): string => `${n} ${n === 1 ? one : many}`;

function summary(all: Diagnosis[]): string {
  const [fixed, fixable, problem] = (["fixed", "fixable", "problem"] as const).map((state) => count(all, state));
  const parts = [
    ...(fixed ? [plural(fixed, "item consertado", "itens consertados")] : []),
    ...(fixable ? [`${plural(fixable, "item que o doctor conserta", "itens que o doctor conserta")} sem --dry-run`] : []),
    ...(problem ? [plural(problem, "item depende de você", "itens dependem de você")] : []),
  ];
  return parts.length ? `${parts.join(" · ")}.` : "Tudo em ordem.";
}

export function renderDiagnosis(all: Diagnosis[]): string {
  const lines = all.flatMap(({ title, findings }) =>
    findings.flatMap((finding, i) => [
      `${statusDot(finding.state === "problem" || finding.state === "fixable" ? "fail" : "ok")} ${(i ? "" : title).padEnd(14)} ${LABEL[finding.state]}${finding.title}`,
      ...(finding.next ? [muted(`${" ".repeat(17)}→ ${finding.next}`)] : []),
    ]),
  );
  return [...lines, "", summary(all)].join("\n");
}
