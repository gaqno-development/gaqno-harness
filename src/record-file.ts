import { renameSync, writeFileSync } from "node:fs";
import { maskSecrets } from "./secrets.js";

export function replaceFile(path: string, text: string, mode?: number): void {
  const tmp = `${path}.${process.pid}.tmp`;
  writeFileSync(tmp, text, { mode });
  renameSync(tmp, path);
}

export async function writeRecord(path: string, record: object): Promise<void> {
  replaceFile(path, maskSecrets(JSON.stringify(record, null, 2)));
}
