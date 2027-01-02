import { loadConfig } from "../config.js";
import { linkInstitution, readInstitution, unlinkInstitution, type Institution } from "../institution.js";
import { knownMarketplaces } from "../plugins.js";
import { chooseFrom } from "./choose.js";
import type { Connection, Step, Terminal } from "./types.js";

const ANOTHER = "outro repositório";

const inventory = ({ name, plugins }: Institution): string => `${name} · ${plugins.length} plugin(s), ${plugins.reduce((sum, { components }) => sum + components.skills.length, 0)} skill(s)`;

async function askAddress(terminal: Terminal): Promise<string | undefined> {
  const known = await knownMarketplaces();
  const picked = Object.keys(known).length ? await chooseFrom(terminal, "Marketplace", [...Object.keys(known), ANOTHER]) : ANOTHER;
  if (picked !== ANOTHER) return picked && known[picked];
  return terminal.ask("Repositório do marketplace (org/repositório ou endereço git, Enter desiste): ");
}

async function link(terminal: Terminal, address: string): Promise<void> {
  terminal.say(`Lendo ${address}…`);
  const institution = await linkInstitution(address);
  terminal.say(`✓ ${inventory(institution)}`);
  if (institution.external.length) terminal.say(`Ficaram de fora, porque não estão neste repositório: ${institution.external.join(", ")}`);
}

const choose = (label: string): Step => ({
  label,
  async run(terminal) {
    terminal.say("As skills, os agentes e os servidores MCP desse marketplace passam a valer para todos os agentes desta instância, em qualquer provedor.");
    terminal.say("No Claude Code, os hooks dele também rodam nesta máquina: ligue só o da sua instituição.");
    const address = await askAddress(terminal);
    if (address) await link(terminal, address);
  },
});

const readAgain: Step = {
  label: "baixar de novo",
  run: async (terminal) => link(terminal, (await loadConfig()).marketplace!),
};

const unlink: Step = {
  label: "desligar as regras",
  async run(terminal) {
    if (await terminal.confirm("Desligar este marketplace e apagar a cópia dele nesta máquina")) await unlinkInstitution();
  },
};

export const institutionConnection: Connection = {
  id: "institution",
  label: "Marketplace",
  group: "rules",
  configure: choose("trocar o marketplace"),
  remove: unlink,
  async check() {
    if (!(await loadConfig()).marketplace) return { state: "setup", detail: "nenhum ligado", linked: false };
    try {
      const institution = await readInstitution();
      return institution ? { state: "ok", detail: inventory(institution), linked: true } : { state: "offline", detail: "a cópia local sumiu", linked: true };
    } catch (err) {
      return { state: "offline", detail: (err as Error).message, linked: true };
    }
  },
  nextStep: ({ state }) => ({ setup: choose("ligar o marketplace"), offline: readAgain })[state as string],
};
