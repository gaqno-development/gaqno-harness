import { forgetConfig, loadConfig, rememberConfig } from "../config.js";
import { onPath } from "../path.js";
import { gh } from "../revisor.js";
import { chosenOrg } from "../scope.js";
import { chooseFrom } from "./choose.js";
import { ensureTool } from "./install.js";
import type { Connection, Step, Terminal } from "./types.js";

const LOGIN = ["auth", "login", "--hostname", "github.com", "--git-protocol", "https", "--web"];
/** O `gh` respondeu, mas a conta não serve. Outro erro é falta de rede. */
const NEEDS_LOGIN = /gh auth login|bad credentials|HTTP 401/i;

/** As organizações da conta e a própria conta, que também é dona de repositórios. */
async function owners(): Promise<string[]> {
  const [orgs, me] = await Promise.all([gh(["api", "user/orgs", "--paginate", "--jq", ".[].login"]), gh(["api", "user", "--jq", ".login"])]);
  return `${orgs}\n${me}`.split("\n").map((line) => line.trim()).filter(Boolean);
}

async function chooseOrg(terminal: Terminal): Promise<void> {
  const options = await owners();
  const current = chosenOrg(await loadConfig());
  terminal.say(`\nDe qual organização acompanhar as PRs? Só as dela aparecem.${current ? ` Enter mantém ${current}.` : ""}`);
  const org = await chooseFrom(terminal, "Organização", options);
  if (org) await rememberConfig({ org });
}

const pickOrg: Step = { label: "escolher a organização", run: chooseOrg };

const logIn: Step = {
  label: "entrar na conta",
  command: `gh ${LOGIN.join(" ")}`,
  async run(terminal) {
    if ((await terminal.run("gh", LOGIN)) !== 0) throw new Error("o login no GitHub não terminou");
    await chooseOrg(terminal);
  },
};

const installGh: Step = {
  label: "instalar e entrar na conta",
  command: "instalação do gh pelo gerenciador de pacotes, e gh auth login",
  async run(terminal) {
    await ensureTool(terminal, "gh");
    await logIn.run(terminal);
  },
};

const forgetOrg: Step = {
  label: "esquecer a organização",
  async run(terminal) {
    if (await terminal.confirm("Deixar de acompanhar as PRs desta organização")) await forgetConfig(["org"]);
  },
};

/** As PRs da linha do tempo e da aba Revisor, sempre de uma organização só. */
export const pullsConnection: Connection = {
  id: "pulls",
  label: "Pull requests",
  group: "pulls",
  configure: { ...pickOrg, label: "trocar a organização" },
  remove: forgetOrg,
  async check() {
    const { org: saved, ...config } = await loadConfig();
    const org = saved ?? chosenOrg(config);
    const linked = Boolean(saved);
    if (!(await onPath("gh"))) return { state: "install", detail: "falta o programa gh, do GitHub", linked };
    try {
      await gh(["api", "user", "--jq", ".login"]);
    } catch (err) {
      const { message } = err as Error;
      return NEEDS_LOGIN.test(message) ? { state: "login", detail: "o gh está sem conta", linked } : { state: "offline", detail: message, linked };
    }
    return org ? { state: "ok", detail: `só de ${org}`, linked } : { state: "setup", detail: "falta escolher a organização", linked };
  },
  nextStep: ({ state }) => ({ install: installGh, login: logIn, setup: pickOrg })[state as string],
};
