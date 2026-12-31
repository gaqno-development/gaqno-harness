import { renameSync, writeFileSync } from "node:fs";
import { maskSecrets } from "./secrets.js";

/**
 * Grava o arquivo inteiro ou nada: troca de uma vez, para o harness morto
 * no meio da gravação não deixar um registro vazio. Síncrono, então duas
 * gravações nunca se cruzam nem trocam de ordem.
 */
export function replaceFile(path: string, text: string, mode?: number): void {
  const tmp = `${path}.${process.pid}.tmp`;
  writeFileSync(tmp, text, { mode });
  renameSync(tmp, path);
}

/** Grava um registro, sem credencial. */
export async function writeRecord(path: string, record: object): Promise<void> {
  replaceFile(path, maskSecrets(JSON.stringify(record, null, 2)));
}
