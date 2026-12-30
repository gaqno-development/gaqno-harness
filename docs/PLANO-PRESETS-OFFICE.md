# Plano — Presets do Office no gaqno-harness

> Pedido do Gabriel (2026-12-30 20:25): "Coloque os mesmos presets do office,
> mudar os agentes, times, etc. Faça todo um planejamento primeiro."
> Este documento é o planejamento. **Nada aqui está construído** — a construção
> começa fase a fase, com TDD, depois da aprovação deste plano.
> Fonte canônica do elenco: `gaqno-modules/agents/ROSTER.md` (2026-12-07/09).

## 1. Objetivo

O harness nasce sabendo trabalhar como o escritório trabalha: os **mesmos
times, agentes nomeados, hierarquia e protocolos** da operação Gaqno,
adaptados de agentes Hermes (SOUL/MEMORY vivos) para **agentes declarativos
do harness** (frontmatter + prompt operacional + skills). Quem instala o
preset ganha o elenco inteiro pronto: Maestro no topo, um PO por frente,
funcionários executores, revisora Ponytail e os protocolos de despacho e
entrega como skills.

## 2. O mapeamento office → harness

| No office | No harness |
|---|---|
| Coordenador-geral (gerente de todos) | **Maestro** — o agente que já existe ganha o prompt do coordenador adaptado: gere épicos, despacha pros POs, cobra, escala |
| Gestor/PO de time (Clara, Pedro, Nina…) | Agente `provider: claude-code` — recebe o despacho do Maestro, quebra em tarefas, despacha pros funcionários do time, consolida a entrega |
| Funcionário (Rafa, Bia, Caio…) | Agente executor — provider mais barato por padrão (`codex` ou `openrouter` com modelo econômico): a regra de custo do office (mini pro mecânico, grande pro julgamento) vira o `provider`/`model` da camada |
| Time (ERP, CRM, PDV…) | **Pacote do preset**: conjunto de agentes + skills + o mapeamento pros épicos do board |
| `ELENCO.md` / `ROSTER.md` | `teams.json` do preset: times, líderes, membros, papéis — lido pelo Maestro e pelo board |
| Protocolos (`_protocolos/`, brief de despacho, relatório de entrega) | **Skills declarativas**: `despacho`, `entrega`, `ponytail`, `sdd`, `tdd` |
| Prestígio (10 pts por entrega verificada) | Derivado dos runs do harness (exit 0 = entrega verificada), comando `roster` — fase 4 |
| SOUL.md (persona, pensamentos, curiosidades, sonhos) | **Não migra.** É a camada privada/viva do agente Hermes; o preset carrega só papel + regras operacionais |
| MEMORY.md do time | **Não migra.** É histórico da operação; o conhecimento reutilizável vira skill, o resto fica no office |

## 3. O elenco do preset `office-gaqno`

Nomes e liderança idênticos ao ROSTER (fonte canônica). Pacotes instaláveis
separadamente — quem usa o harness escolhe o que faz sentido pra ele:

**Pacote `core`** — Maestro (coordenação) + Scrum Master (vigia do quadro,
cobra cartão parado) + Paula/Ponytail (revisão antes de construir).

**Pacote `produto`** — os times dos módulos vendáveis e sua base:
- **ERP** — PO Clara · Rafa (backend) · Bia (frontend) · Caio (testes)
- **CRM** — PO Pedro · Duda (backend) · Enzo (frontend) · Malu (dados)
- **PDV** — PO Nina · Guto (caixa/venda) · Íris (integração ERP) · João (testes)
- **UX & Design System** — PO André · Mel · Nilo · Otto · Téo · Uma · Vera
- **IA · Assistente** — PO Tomás · Elisa (runtime) · Hugo (JEV/qualidade)

**Pacote `operacao`** — **Infra & CI** (PO Sofia · Pietra · Rui · Sara · Ravi)
e **Testers** (PO Alice · Breno · Cíntia).

**Pacote `negocio`** — **Produto** (Lia · Renata · Vitor · Gael),
**Comercial** (Marina) + **Marketing** (Igor · Júlia · Kaique) e
**Stark Bank** (Marcos · Zeca · Aline · Bruno).

**Fora do preset: o time Muse Dash** (Davi, Fábio, Gabi, Heitor) — o Dash foi
apagado por ordem do Gabriel em 2026-12-23; o time não entra até ele mandar.

## 4. Como as peças se encaixam (técnico)

- **Formato**: `harness/presets/<preset>/` com `preset.json` (nome, pacotes,
  times, mapeamento de épicos), `agents/*.md` (um por agente, no formato
  atual de frontmatter) e `skills/<nome>/SKILL.md`.
- **`preset list` / `preset install <nome> [--pacote x]`**: copia agentes e
  skills pro diretório ativo do harness **sem sobrescrever** arquivo que o
  usuário já editou — conflito é reportado, nunca atropelado.
- **`teams.json` vivo**: o Maestro recebe no retrato, além dos épicos, o
  **time dono de cada épico** e despacha nomeando o PO (e o PO despacha pros
  funcionários no fan-out H5). O board mostra o time ao lado do épico.
- **Épico → time**: regra configurável no `preset.json` (palavra-chave no
  título/label do épico: "ERP" → time ERP; épicos do GitHub Projects da
  Gaqno já nascem com o épico-categoria certo). Sem match, o Maestro decide
  e o usuário corrige uma vez — a correção fica salva no config.
- **Providers por camada** (default do preset, tudo sobrescrevível no
  frontmatter): Maestro e POs = `claude-code`; funcionários = `codex` ou
  `openrouter`; revisora = `claude-code` com a skill `ponytail`.
- **Nada de segredo no preset**: prompts saneados (papel e regra operacional,
  nenhum dado interno da operação, nenhum nome de cliente/tenant).

## 5. Fases (todas com TDD: teste antes, suíte verde × falha reportada)

- **Fase 0 — Revisão Ponytail do plano** (portão pré-construção): a Paula
  revisa este plano e o formato de preset antes da primeira linha.
- **Fase 1 — Formato + pacote `core`**: parser de `preset.json`, `preset
  list/install` com proteção de conflito, Maestro com o prompt do
  coordenador, skills `despacho`/`entrega`/`ponytail`/`sdd`/`tdd`.
  *Aceite:* instalar num diretório limpo lista Maestro + Scrum + Paula;
  suíte verde; smoke de instalação registrado.
- **Fase 2 — Elenco completo**: pacotes `produto`, `operacao`, `negocio`
  (todos os agentes da §3) + `teams.json`. *Aceite:* `agents` mostra os
  4 pacotes com líder e membros; um teste por pacote confere nome × líder
  contra esta tabela.
- **Fase 3 — Maestro e board cientes dos times**: retrato do Maestro com o
  time de cada épico; dispatch do Maestro nomeia o PO do time; board exibe
  o time do épico; correção épico→time persistida. *Aceite:* smoke com
  board fake — perguntar "quem toca o épico X?" responde o PO certo.
- **Fase 4 — Prestígio**: `roster` derivado dos runs verificados (10 pts
  por entrega com exit 0, a regra do office), exibido no `agents` e no
  detalhe do agente. *Aceite:* runs fake sobem o placar certo.

## 6. Decisões do Gabriel (resolvidas em 2026-12-30 20:27–20:28)

1. **"Aplique"** — plano aprovado, construção liberada.
2. **Stark Bank NÃO entra.** E o preset não é o elenco da operação Gaqno:
   são **times de exemplo, genéricos** — UX, Marketing, Financeiro e pares
   (Produto, Engenharia, Dados, Comercial, Atendimento). Isso resolve
   também o item do repo público: prompt de time-exemplo é genérico por
   natureza, nada interno vaza. A **estrutura** do office permanece (é o
   valor do preset): Maestro no topo, lead por time, membros executores,
   skills de protocolo e prestígio. Os agentes são nomeados por papel
   (`ux-lead`, `marketing-conteudo`…), não pelas pessoas do office.
3. Providers por camada seguem o default do plano (lead = julgamento,
   membro = executor econômico), tudo sobrescrevível no frontmatter.

## 7. Fora de escopo

- Trazer MEMORY/SOUL vivos do office (o harness não vira o escritório; ele
  **opera** com os presets do escritório).
- O fan-out paralelo do gerente (H5) — frente própria, já no SDD; a Fase 3
  deste plano prepara o terreno (Maestro nomeando PO) sem construir o H5.
- Ressuscitar qualquer coisa do Muse Dash.
