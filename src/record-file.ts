import { renameSync, writeFileSync } from "node:fs";

/**
 * Grava o registro inteiro ou nada: troca o arquivo de uma vez, para o
 * harness morto no meio da gravação não deixar um registro vazio. Síncrono
 * por dentro, então duas gravações nunca se cruzam nem trocam de ordem.
 */
export async function writeRecord(path: string, record: object, mode?: number): Promise<void> {
  const tmp = `${path}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify(record, null, 2), { mode });
  renameSync(tmp, path);
}
