const SEPARATORS = new Set([";", "&", "|", "\n", "(", ")", "`", "{", "}"]);
const WRAPPERS = new Set(["sudo", "env", "command", "nohup", "time", "exec", "xargs", "timeout", "nice", "then", "do", "else", "!"]);
const SHELLS = new Set(["bash", "sh", "zsh"]);
const ASSIGNMENT = /^[A-Za-z_]\w*=/;
const WRAPPER_OPTION = /^[-\d]/;
const MAX_DEPTH = 4;

function split(text: string): { commands: string[][]; nested: string[] } {
  const commands: string[][] = [[]];
  const nested: string[] = [];
  let word: string | undefined;
  let quote = "";
  const endWord = () => {
    if (word !== undefined) commands.at(-1)!.push(word);
    word = undefined;
  };
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quote) {
      if (c === quote) quote = "";
      else if (c === "\\" && quote === '"') word += text[++i] ?? "";
      else {
        if (quote === '"' && (c === "`" || (c === "$" && text[i + 1] === "("))) nested.push(text.slice(i + 1));
        word += c;
      }
    } else if (c === "'" || c === '"') {
      quote = c;
      word ??= "";
    } else if (c === "\\") {
      if (text[i + 1] !== "\n") word = (word ?? "") + (text[i + 1] ?? "");
      i++;
    } else if (SEPARATORS.has(c)) {
      endWord();
      commands.push([]);
    } else if (/\s/.test(c)) endWord();
    else word = (word ?? "") + c;
  }
  endWord();
  return { commands, nested };
}

const programOf = (words: string[]): string[] => {
  const start = words.findIndex((word) => !ASSIGNMENT.test(word) && !WRAPPERS.has(word) && !WRAPPER_OPTION.test(word));
  return start < 0 ? [] : [words[start].split("/").at(-1)!, ...words.slice(start + 1)];
};

export function commandsIn(text: string, depth = 0): string[][] {
  if (depth > MAX_DEPTH) return [];
  const { commands, nested } = split(text);
  const direct = commands.map(programOf).filter((words) => words.length);
  const inner = direct.flatMap(([program, ...args]) => {
    if (program === "eval") return [args.join(" ")];
    const at = SHELLS.has(program) ? args.findIndex((arg) => /^-\w*c$/.test(arg)) : -1;
    return at >= 0 && args[at + 1] ? [args[at + 1]] : [];
  });
  return [...direct, ...[...inner, ...nested].flatMap((code) => commandsIn(code, depth + 1))];
}
