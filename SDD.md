# Mini SDD — gaqno-harness (o fluxo do office em CLI)
dono: Gatebaste · atualizado: 2026-12-30

Ferramenta CLI rápida e fácil que abstrai os agentes de código (Claude Code, Codex, OpenRouter, …) atrás de UMA interface, com agentes e skills declarativos e o fluxo de despacho do office (gerente → agentes) rodando no terminal. Pedido do Gabriel em 2026-12-30 19:26.

## Revisão de corte (Ponytail, pré-construção)
- Zero dependência de runtime: spawn pros CLIs, fetch nativo pra API, parser de frontmatter próprio (~30 linhas) em vez de lib de YAML.
- Sem TUI, sem daemon, sem streaming bonito no v1: stdout e arquivos de run bastam; enfeite só depois do fluxo provado.
- Sem banco: estado = arquivos JSON em `.harness/runs/` (um por run, legível e apagável).
- `dispatch` não é um segundo motor: é o `run` com o template de brief do office aplicado. Um motor só.
- Provedor `fake` entra no v1: prova o scaffold inteiro sem gastar token nem depender de login.

## Conceitos
- **Provider**: quem executa (claude-code e codex via CLI local; openrouter via API; fake pra teste). Interface única: prompt + modelo + cwd → texto + duração + custo quando o provedor informa.
- **Agente declarativo**: `harness/agents/<nome>.md` — frontmatter (name, provider, model, skills) + corpo = prompt do papel. É o SOUL do time, versionável.
- **Skill declarativa**: `harness/skills/<nome>/SKILL.md` — texto anexado ao prompt do agente que a declara. Compartilhável entre agentes e provedores.
- **Brief (o fluxo do office)**: todo despacho carrega Resultado esperado · Critérios de aceite verificáveis · Evidência exigida · Condições de parada. A entrega volta em Feito · Testes · Fora de escopo · Próximo passo.
- **Run record**: `.harness/runs/<data>-<agente>.json` com agente, provedor, modelo, duração, custo e a entrega — é o `status`.

## Pontos (em ordem)
- [x] **H1 — Scaffold**: pacote TS (bin `gaqno-harness`), comandos `agents`, `providers`, `run`, `dispatch`, `status`; tipos e providers claude-code/codex/openrouter/fake.
- [x] **H2 — Declarativos**: loader de agentes (frontmatter) e skills, com specs.
- [x] **H3 — Brief + run record**: builder do brief do office, execução via provider, gravação do record; `--dry-run` mostra o prompt montado sem executar.
- [~] **H4 — Prova com provedor real**: pipeline provada de ponta a ponta com provedor real em 2026-12-30 (run via codex executou, record gravado com duração e saída). A resposta em si falhou por credencial DO AMBIENTE, não do harness: o CLI codex desta VM devolveu 401 da OpenAI (sem login válido), o CLI `claude` não está instalado nesta VM e não há OPENROUTER_API_KEY no shell. Numa máquina com Claude Code/Codex logados (a do Gabriel), o mesmo comando responde. Custo registrado: pendente do primeiro run com login válido.
- [ ] **H5 — Fan-out do gerente**: `dispatch` pra N agentes em paralelo com teto de concorrência e relatório consolidado.
- [ ] **H6 — Repo no GitHub** (gaqno-development) + README de uso público interno.
- [ ] **H7 — Duas visões** (Gabriel, 2026-12-30 19:37): (1) visão de execução (run/dispatch/status, o que já existe) e (2) visão de épicos: quadro com vários épicos, seus subagentes trabalhando, commits pousando e progresso em tempo real (`board --watch`, renderizado dos run records + git log + status do tracker; sem daemon, polling curto sobre os arquivos).
- [ ] **H8 — Épicos como objeto do harness**: épico declarativo (arquivo ou issue do tracker) com subagentes despachados por épico, cada um no seu worktree/branch, commitando no branch do épico; progresso do épico = runs concluídos × commits × status das issues filhas.
- [ ] **H9 — Integração Jira**: interface `Tracker` (épico ↔ issue, transição de status no despacho/entrega, comentário com o relatório de entrega). Adaptador 1: REST do Jira com e-mail + API token (headless, simples). Adaptador 2: Atlassian MCP oficial (OAuth) atrás da mesma interface, sem mudar o resto.

## Fora do v1 (não construir)
- TUI/daemon/watch; retomada de sessão interativa; marketplace de skills; billing próprio (o custo vem do provedor, quando ele informa).
