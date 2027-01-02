import type { Terminal } from "./types.js";

const MAX_SHOWN = 20;

/** Lista numerada: um número escolhe, um texto filtra, vazio desiste. */
export async function chooseFrom(terminal: Terminal, title: string, options: string[]): Promise<string | undefined> {
  let shown = options;
  for (;;) {
    shown.slice(0, MAX_SHOWN).forEach((option, i) => terminal.say(`  ${i + 1}. ${option}`));
    if (shown.length > MAX_SHOWN) terminal.say(`  … mais ${shown.length - MAX_SHOWN}: digite parte do nome para filtrar`);
    const answer = await terminal.ask(`${title} (número, parte do nome, Enter desiste): `);
    if (!answer) return undefined;
    const picked = /^\d+$/.test(answer) ? shown[Number(answer) - 1] : options.find((option) => option === answer);
    if (picked) return picked;
    const found = options.filter((option) => option.toLowerCase().includes(answer.toLowerCase()));
    if (found.length === 1) return found[0];
    if (!found.length) terminal.say(`  nada com "${answer}"`);
    shown = found.length ? found : options;
  }
}
