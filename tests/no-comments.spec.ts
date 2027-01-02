import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import ts from "typescript";
import { expect, it } from "vitest";
import { assemblePrompt } from "../src/brief.js";

const ROOT = join(import.meta.dirname, "..");

function commentsIn(file: string): string[] {
  const text = readFileSync(join(ROOT, file), "utf8");
  if (file.endsWith(".sh")) return text.split("\n").slice(1).filter((line) => /^\s*#/.test(line));
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);
  const found = new Map<number, string>();
  const visit = (node: ts.Node): void => {
    const ranges = [...(ts.getLeadingCommentRanges(text, node.getFullStart()) ?? []), ...(ts.getTrailingCommentRanges(text, node.getEnd()) ?? [])];
    for (const { pos, end } of ranges) found.set(pos, `${file}: ${text.slice(pos, end).slice(0, 60)}`);
    node.getChildren(source).forEach(visit);
  };
  visit(source);
  return [...found.values()];
}

it("o código não tem comentário", () => {
  const files = execFileSync("git", ["ls-files", "*.ts", "*.js", "*.mjs", "*.sh"], { cwd: ROOT, encoding: "utf8" }).trim().split("\n");
  expect(files.length).toBeGreaterThan(100);
  expect(files.flatMap(commentsIn)).toEqual([]);
}, 60_000);

it("todo agente recebe o padrão, no despacho e na conversa", () => {
  expect(assemblePrompt("papel", [], "tarefa")).toContain("NUNCA escreva comentário no código");
});
