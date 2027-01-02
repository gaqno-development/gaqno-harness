export type FindingState = "ok" | "fixed" | "fixable" | "problem";

export interface Finding {
  state: FindingState;
  title: string;
  next?: string;
}

export interface DoctorContext {
  harnessDir: string;
  packagedDir: string;
  runsDir: string;
  configDir: string;
  socketsDir: string;
  repair: boolean;
  now: number;
}

export type Check = (context: DoctorContext) => Promise<Finding[]>;

export async function mend({ repair }: DoctorContext, done: string, pending: string, work: () => Promise<unknown>): Promise<Finding> {
  if (!repair) return { state: "fixable", title: pending };
  try {
    await work();
    return { state: "fixed", title: done };
  } catch (err) {
    return { state: "problem", title: pending, next: (err as Error).message };
  }
}
