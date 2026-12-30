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
- [x] **H6 — Repo no GitHub + npx** (2026-12-30): repo público **gaqno-development/gaqno-harness** criado e pushado; `prepare: tsc` + fallback pros declarativos do pacote fazem `npx github:gaqno-development/gaqno-harness <cmd>` funcionar em qualquer máquina. Prova de diretório limpo (/tmp): `agents` listou os agentes do pacote em ~16s e `dispatch --epic GAQ-1` + `board` fecharam o ciclo via npx.
- [~] **H7 — Duas visões** (Gabriel, 2026-12-30 19:37): (1) visão de execução (run/dispatch/status) ✅ e (2) visão de épicos ✅ `board`: **TUI interativa** (2026-12-30, foco pedido pelo Gabriel: interface do terminal, atalhos, progresso) — modo raw sem dependência, atalhos ↑/↓/j/k, Enter expande, r atualiza, p pausa, ? ajuda, q sai; barra de progresso por épico (runs ok × total), custo, spinner + tempo decorrido pros runs "running" (o record nasce running e é regravado done — progresso ao vivo de verdade); commits recentes no rodapé. `--watch` mantém o redesenho simples de 3s; sem TTY, imprime o quadro uma vez. Prova: suíte 14/14 + sessão PTY real (script) com j/Enter/?/q respondendo e o quadro renderizado. Falta: status das issues filhas no quadro (depende do H9 ao vivo).
- [~] **H8 — Épicos como objeto do harness**: ligação run ↔ épico ✅ (`--epic <KEY>` no run/dispatch, gravada no record e no board). Falta: subagente por worktree/branch do épico, commitando no branch (vem com o fan-out H5).
- [~] **H9 — Integração Jira**: interface `Tracker` ✅ + adaptador REST ✅ (getIssue, filhas do épico via JQL parent/Epic Link, transition por nome de status, comment em ADF; config só por ambiente JIRA_BASE_URL/JIRA_EMAIL/JIRA_API_TOKEN, nada gravado). Testes com fetch stubado ✅. **Prova ao vivo pendente das credenciais do Gabriel** (site Atlassian + token). Adaptador 2 (Atlassian MCP) atrás da mesma interface, depois.

- [x] **H10 — Integração Harness² (Google Research)** (Gabriel, 2026-12-30 19:49): o método Propose–Probe–Compose do framework de recursive harnessing (Apache-2.0) nativo no CLI como `improve <agente> "<tarefa>" [--k n]`: o improver propõe K variantes do prompt do agente, a mesma tarefa roda na base e nas variantes (runs registrados), o juiz compõe a vencedora contra os critérios do brief, a lição vai pra `harness/lessons.md` e o prompt vencedor é adotado no arquivo do agente com backup. Execução unificada em `runAndRecord`. O framework Python em si (benchmarks LAB/JobBench/WorkBuddy) não é embutido: o que integra é o loop, sobre os nossos declarativos.
- [x] **H11 — Recursos e arte do terminal** (Gabriel, 2026-12-30 19:50): CPU/RAM da máquina no cabeçalho do board/TUI (node:os); consumo por épico (tempo de parede, CPU e pico de RAM agregados dos runs, custo); CPU/RAM por run medidos via /proc do processo filho (VmHWM amostrado + utime/stime) nos provedores de CLI — provedor via API não mede local e o campo fica ausente, nunca estimado. Tela de loading com logo ASCII GAQNO + spinner enquanto o board carrega (só em TTY), e spinner de operação no stderr durante run/dispatch.
- [x] **H12 — Conexão fácil com as IAs + correções da captura do Gabriel** (2026-12-30 19:59): provedor **ollama** novo (IA local: /api/tags e /api/chat, custo zero, OLLAMA_HOST/OLLAMA_MODEL) + agente de exemplo `local`; o wizard `connect` agora cobre os 4 provedores de IA — Claude Code e Codex detectados com orientação de install/login (o login é do próprio CLI), OpenRouter validado por chave, Ollama detectado com escolha do modelo padrão salva na config (0600). Correções da captura dele (Windows): o logo virou **ASCII puro** (box-drawing renderizava como blocos sólidos na fonte dele) e a TUI trunca linhas na largura do terminal + clear total no primeiro quadro pós-loading (resíduo de quadro no meio da tela).
- [x] **H13 — Sem comando = wizard com pendências** (Gabriel, 2026-12-30 20:02): rodar o harness sem comando abre o wizard: checagem real das 5 integrações sob a tela de loading, lista de pendências (conectado × pendente, com o motivo) e resolução guiada SÓ das faltantes, executada pelo próprio harness quando dá — oferece e roda `npm i -g` pros CLIs ausentes, oferece e roda `ollama pull llama3.1` quando o servidor está no ar sem modelo, valida chave do OpenRouter e credenciais do Jira com chamada real; fecha re-checando e mostrando o estado final. `connect` é o mesmo fluxo.

## Harness v2 (blueprint do Gabriel, 2026-12-30 20:04 — `docs/HARNESS-V2.md`)

- [x] **V1 — Contrato + Trace Store + Control Plane**: tipos canônicos do blueprint (`contract.ts`), Trace Store JSONL + snapshot por run (resume/replay), máquina de estados queued → planning → running → verifying → waiting_approval → done|failed, circuit breakers (maxAttempts, budgetTokens — tokens agora fluem dos provedores: usage do Claude Code e do OpenRouter).
- [x] **V2 — Pipeline `work`**: Context Loader (item do Jira vira contexto do Planner) → Planner (JSON de tarefas + critérios, com fallback) → Runner → Verifier (comandos reais; falha realimenta a próxima tentativa) → Approval Gate HITL ([a]/[e]/[r] no TTY; sem TTY o run estaciona em waiting_approval e retoma com `approve`/`reject <runId>`) → Committer idempotente (git commit + comentário no Jira, chaves runId:stepId no trace). Comandos: `work`, `runs`, `approve`, `reject`. Prova: suíte 39/39 + smoke ponta a ponta com o fake (gate → approve → done).
- [ ] **V3 — BoardProvider**: generalizar o Tracker atual (Jira) na interface do blueprint e somar GitHub Projects (GraphQL Projects v2); modelo canônico de item.
- [ ] **V4 — TUI kanban** do blueprint (colunas TODO/DOING/REVIEW, drawer de detalhe, command palette) sobre o board atual.

## Fora do v1 (não construir)
- TUI/daemon/watch; retomada de sessão interativa; marketplace de skills; billing próprio (o custo vem do provedor, quando ele informa).
