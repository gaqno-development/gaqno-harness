# gaqno-harness

O fluxo do office em CLI: uma abstração sobre Claude Code, Codex e OpenRouter com agentes e skills declarativos. Despacho no formato da operação (resultado, critérios de aceite, evidência, parada), provedor trocável por uma linha, custo registrado por run.

## Máquina nova (Linux, macOS ou WSL)

```bash
curl -fsSL https://raw.githubusercontent.com/gaqno-development/gaqno-harness/master/install.sh | bash
```

Instala `git` e o Node 22 (com o nvm) se faltarem, com a sua confirmação, e abre as conexões. Lá, **Enter** instala o provedor escolhido com o que ele precisa e abre o login, **m** ajusta, **x** remove o que está guardado, **t** testa e **p** abre o painel. O BRAIN também é instalado por ali. No WSL, rode no terminal do Linux: o Node do Windows não serve.

## Rodar de qualquer máquina (npx)

```bash
npx github:gaqno-development/gaqno-harness
```

**Sem comando, ele abre o wizard e cai no dashboard**: checa as conexões (Claude Code, Codex, OpenRouter, Ollama e o board), mostra as pendências e conecta as faltantes pelo próprio harness (instala CLI via npm, baixa modelo do Ollama, valida chave e board). Com o essencial conectado (uma IA + o board), ele abre direto o **dashboard TUI**; pendência opcional vira só uma linha de aviso. Com uma CLI de IA instalada e o Jira configurado, essa checagem nem roda: a tela abre em menos de um segundo com a última leitura dos épicos, guardada em `.harness/epicos.json`, e o Jira atualiza em segundo plano (`⠧ lendo o Jira… dados das 14:02`). Se ele não responder, o quadro diz e mantém os dados anteriores.

**O board é uma escolha sua** (`connect` pergunta; `boards` mostra o estado; `items` lista o board ativo): **Jira** (REST) ou **GitHub Projects** (GraphQL Projects v2), sobre o mesmo modelo canônico de item (backlog · a fazer · em andamento · em revisão · concluído). Linear entra na próxima rodada.

A aba Épicos lê só o quadro escolhido. No GitHub Projects, cada item aberto é uma linha e as sub-issues são as filhas; o token precisa do escopo `read:project`. O que você conectou vale mais que `JIRA_*` e `OPENROUTER_API_KEY` definidos no shell.

```bash
npx github:gaqno-development/gaqno-harness agents
npx github:gaqno-development/gaqno-harness board
npx github:gaqno-development/gaqno-harness dispatch dev "sua tarefa" --epic PRJ-123
```

Sem projeto local, os agentes e skills de exemplo que vêm no pacote respondem. Com um `harness/` no diretório atual (ou `HARNESS_DIR` apontado), ele usa os seus declarativos.

## Uso (clone)

```bash
npm install
npm run build

node dist/cli.js agents          # lista os agentes de harness/agents/
node dist/cli.js providers       # disponibilidade de cada provedor
node dist/cli.js run dev "corrigir o teste X"            # execução direta
node dist/cli.js dispatch dev "corrigir o teste X"       # com o brief do office
node dist/cli.js dispatch dev "corrigir o teste X" --dry-run   # só o prompt montado
node dist/cli.js status          # últimos runs (custo, duração, saída)
node dist/cli.js board           # a segunda visão: TUI de épicos, subagentes, commits
node dist/cli.js board --watch   # idem, redesenho simples a cada 3s (sem interação)
```

Na TUI: **↑/↓** ou **j/k** navegam entre épicos · **Enter** expande/recolhe os runs do épico · **r** atualiza na hora · **p** pausa a atualização · **?** mostra a ajuda · **q** sai. Cada épico tem barra de progresso (runs ok × total) e custo acumulado; runs em execução aparecem com spinner e tempo decorrido, porque o record nasce `running` e é regravado `done` quando o provedor volta.
node dist/cli.js dispatch dev "tarefa" --epic PRJ-123   # run ligado a um épico
node dist/cli.js tracker         # status da integração com o Jira
node dist/cli.js tracker epic PRJ-123   # épico e issues filhas, ao vivo no Jira
node dist/cli.js epics           # épicos em andamento associados a você, ao vivo no Jira
node dist/cli.js scrum           # cards que ficaram atrás do trabalho, com a prova (só lê)
node dist/cli.js connect         # conexões: instala, entra na conta, testa e escolhe modelo de cada provedor
node dist/cli.js improve dev "tarefa" --k 2   # loop de melhoria do prompt (Harness²)
```

O board abre com tela de loading (logo ASCII + spinner), mostra CPU/RAM da máquina no cabeçalho e o consumo por épico (tempo de parede, CPU e pico de RAM dos processos dos provedores, medidos via /proc no Linux, mais o custo). Durante `run`/`dispatch`, um spinner roda no stderr enquanto o provedor trabalha.

## Tudo dentro da TUI

O dashboard é a casa: você não sai do programa pra rodar comando nenhum. Aperte **`:`** e digite qualquer comando do harness (`roster`, `preset install exemplos`, `agents`, `dispatch dev "tarefa" --epic X`, `work`, `approve <runId>`…) — ele roda ali mesmo e a saída abre no painel console; `Esc` volta pro board. O `connect` é a única exceção de forma: por ser uma tela própria, ele assume o terminal com a TUI suspensa e devolve ao terminar. A tecla **`i`** continua sendo a conversa com o Maestro.

**Tab** alterna entre o board e as **sessões**: em cima, a transcrição aberta (mensagens, ferramentas, thinking) acompanhando ao vivo; embaixo, o input e a lista com o `main` (Maestro), os agentes e os subagentes deles. **↓** com o input vazio desce para a lista, **Enter** abre, **Esc** volta ao main, **PgUp/PgDn** rolam. Escrever num agente terminado continua a conversa dele (Claude Code); em execução, a tela avisa que ainda não aceita mensagem. A transcrição fica em `.harness/runs/<id>.jsonl`, com permissão 0600.

## Proteção

Duas camadas cuidam do que os agentes fazem:

1. **Regras fixas, sempre ligadas**, conferidas antes de cada comando dos agentes do Claude Code. Bloqueiam push forçado, pular hooks do git, apagar repositório e apagar pastas inteiras do sistema. Param e esperam você em merge, push na branch principal, mudança em cluster ou infraestrutura, publicação de pacote, apagar dados do banco e arquivos de credencial.
2. **Guardião**, um agente que julga os outros pedidos de permissão: libera a rotina, nega o que foge da tarefa e deixa com você o que é decisão sua. Sem resposta clara dele, o pedido fica com você. Ligue com `guardiao.json` no diretório do harness:

```json
{ "ligado": true, "agente": "guardiao" }
```

A aba **Guardião** mostra ao vivo a análise dele nos últimos julgamentos e as decisões, com o motivo de cada uma. `/protecao` mostra as decisões no terminal.

`ferramentas: nao` no cabeçalho de um agente do Claude Code faz dele só um juiz: sem ferramentas, plugins nem MCP. O guardião vem assim, o que também deixa cada julgamento bem mais barato.

As regras leem o texto do comando: um script que faça o mesmo por dentro não é reconhecido. Codex, OpenCode e Antigravity não passam por elas; neles vale a proteção do próprio programa.

## Quando algo não funciona

`/doctor` na conversa, ou `gaqno-harness doctor` no terminal, busca atualizações, verifica tudo e conserta o que é seguro:

- **conserta sozinho**: permissão das credenciais, skill que sumiu e existe no pacote, trabalho sem processo há mais de um dia, registro ilegível (vai para `quarentena`, sem apagar), temporários de processos fechados, memória instalada que não responde (inclusive com a porta ocupada por outro programa) e dependências de `deps.json`;
- **atualiza**: Claude Code, Codex, OpenCode e Antigravity, pelo atualizador de cada um, se nenhum agente estiver trabalhando; e o próprio harness, pelo `npx` ou num clone limpo. De dentro do painel, ele fecha, atualiza e **reabre sozinho**; com agente trabalhando, espera você digitar `/restart`;
- **mostra e diz o que fazer**: JSON inválido, agente com cabeçalho errado, provedor que não está pronto e conexão que caiu.

`doctor --dry-run` só mostra, sem instalar nada; nesse modo, a versão nova do OpenCode e do Antigravity não é conferida. A saída é 1 enquanto houver algo que dependa de você.

## Regras da instituição

Em `/connect`, **Regras da instituição** liga um marketplace de plugins do Claude Code (`org/repositório`). Ele vale só para esta instância; com `--org`, cada organização tem o seu. O harness guarda uma cópia própria e funciona mesmo sem o Claude Code instalado.

O que o marketplace traz passa a valer para **todos os agentes, em qualquer provedor**:

| No marketplace | Claude Code | Codex, OpenCode e demais |
|---|---|---|
| Skills e agentes | como plugin | como arquivos: o pedido leva a lista com a descrição, e o agente lê os que o trabalho pede |
| Servidores MCP | pelo `mcp:` do agente | pelo `mcp:` do agente |
| Hooks e comandos | como plugin | não se aplicam |

As regras se atualizam ao abrir o painel e no `/doctor`. Plugin que o seu Claude Code já tem ativo não entra duas vezes. Agente com `ferramentas: nao` não recebe as regras. Os hooks rodam nesta máquina: ligue só o marketplace da sua instituição.

## Várias organizações na mesma máquina

O topo da tela mostra a organização das PRs e o quadro vinculados. Falta algum? Ele diz "sem organização" ou "sem quadro", e o `/connect` resolve.

`--org <nome>` abre o harness com conexões, quadros, papéis e histórico só daquela organização:

```bash
npx github:gaqno-development/gaqno-harness --org acme
npx github:gaqno-development/gaqno-harness orgs
```

Tudo fica em `~/.config/gaqno-harness/orgs/<nome>/`, e o nome aparece no topo da tela. Na primeira vez, as conexões abrem vazias. Os papéis do pacote são copiados para `harness/` dentro dessa pasta, onde você os edita; atualizar o harness só acrescenta os que faltam. `HARNESS_DIR`, `HARNESS_RUNS_DIR` e o `./harness` da pasta atual são ignorados, e a memória é a local, sem o ai-memory. Sem `--org`, nada muda. O login de cada programa (Claude Code, Codex, `gh`) continua sendo o da máquina.

## Vários quadros do Jira

Ao conectar o Jira, o `connect` pergunta qual projeto acompanhar: a aba Épicos mostra os épicos abertos dele, ou os cards, se ele não usa épico. Trabalho guardado de outro projeto sai da tela. Sem projeto escolhido, aparecem os épicos em andamento atribuídos a você. Para acompanhar mais de um projeto, crie `boards.json` em `~/.config/gaqno-harness/`, que vale em qualquer pasta, ou em `./harness/`, que vale só naquela pasta e vem antes (com `HARNESS_DIR`, só o de lá é lido):

```json
[
  { "projeto": "ABC", "nome": "Produto" },
  { "projeto": "SUP", "nome": "Chamados", "tipo": "cards" }
]
```

- `tipo`: `epicos` (padrão) lista épicos com as filhas; `cards` serve para projeto sem épico, e cada card aberto com você vira uma linha.
- `jql`: troca o filtro padrão. O projeto continua valendo.
- Na tela, **`b`** passa por Todos e por cada quadro. Um quadro que não pôde ser lido aparece com o motivo, e os outros seguem.

## Agente que não conclui

Cada rodada de um agente tem 30 minutos. Quem é cortado pelo prazo, ou cai com erro, é retomado sozinho **na mesma conversa**, 1 minuto depois, até 5 vezes (`HARNESS_RETRIES`; `0` desliga). A tela mostra `↻ retoma em 42s (2/5)`. Só depois disso a falha chega ao coordenador e à aba Atenção. Não há nova tentativa quando falta o modelo no Ollama, para quem foi cancelado, nem quando você mesmo continua a conversa.

**Acabou a cota do provedor.** O trabalho passa para outro provedor conectado que tenha cota e mexa na máquina (Claude Code, Codex, OpenCode e Antigravity, nesta ordem; OpenRouter e Ollama só conversam, então não assumem). Quem assume recebe o papel do agente, a tarefa, o que já foi respondido e o caminho das transcrições. Quando a cota volta, a próxima rodada retorna ao provedor do agente, na conversa original. Com todos sem cota, a tela mostra `↻ retoma em 1h 20m` e o agente volta sozinho quando o primeiro renovar; `x` cancela a espera. Se faltam mais de 6 horas, a falha sobe para você. Vale para o time, os coordenadores e o Maestro. No lugar de outro provedor, o Codex roda com `--sandbox workspace-write`. `HARNESS_FALLBACK=0` desliga a troca, e fica só a espera.

## Aba Atenção

O item escolhido com `↑`/`↓` abre com o texto inteiro embaixo da linha: a pergunta, o pedido de permissão ou o motivo da falha. Texto maior que a tela rola com `PgUp`/`PgDn`, e a linha `linhas 1-9 de 40` diz onde você está.

Numa falha, `r` pede ao Maestro para refazer o trabalho, com outro agente se o problema for dele; `d` dispensa a falha e `D` dispensa todas. Ela também sai sozinha quando o mesmo agente conclui depois no mesmo card, ou depois de 24 horas. Dispensar só muda a tela: o registro fica.

## Fechar e abrir de novo

Sair interrompe os agentes, mas quem trabalhava num épico **volta sozinho** quando o harness abre: cada um retoma a própria conversa, com o coordenador do épico no comando. Vale também se a janela foi fechada à força ou se a cota tinha acabado. Quem ainda **esperava a vez** e as notícias que o coordenador não tinha lido ficam em `.harness/pendentes/`: na volta, ele recebe a lista e despacha de novo o que ainda valer. Não volta quem você cancelou, quem já foi substituído por outro run no mesmo card, nem trabalho de mais de 24 horas. `HARNESS_RESUME=0` desliga.

**Prioridade.** Na lista de épicos, `+` e `-` sobem ou baixam a importância (urgente, alta, normal, baixa, mínima). Ela ordena a lista e decide quem entra na próxima vaga; quem já está trabalhando não é interrompido.

**Carga da máquina.** Quando o disco trava mais da metade do último minuto, a fila de CPU passa de 70% dele ou a memória passa de 90%, novos agentes esperam até aliviar (sempre pode haver um trabalhando). O Maestro, os coordenadores e os agentes que começam são avisados para planejar menos coisa em paralelo. `HARNESS_HOLD=0` desliga.

## Tirar um épico da lista

Na aba Épicos, **`h`** tira o épico escolhido da lista e **`H`** mostra os ocultos, onde `h` devolve. Só a tela muda: nada é apagado no tracker, os agentes em andamento seguem, e o Maestro deixa de cobrar o épico por conta própria. A lista fica em `.harness/ocultos.json`.

## Servidores MCP e logs

O harness lê os servidores MCP dos plugins do Claude Code instalados (`.mcp.json`) e os oferece a **qualquer provider**. A aba **MCP** e o comando `mcp` conectam em cada um e mostram o estado medido.

No arquivo do agente, `mcp:` libera o acesso:

```
mcp: grafana, banco/execute_sql
```

- `servidor` libera só as ferramentas que ele declara como leitura; o resto precisa ser citado como `servidor/ferramenta`.
- Claude Code e Codex recebem um servidor único (`mcp serve`); OpenRouter e Ollama chamam as ferramentas pelo próprio harness. A linha de comando leva nomes de variável, nunca credencial. Com OpenRouter, o resultado da ferramenta é enviado ao modelo remoto.
- **Central.** Com o harness aberto, há uma conexão por servidor, dividida por todos os agentes através de um canal local (socket só do seu usuário). Servidor parado há 15 minutos é desligado e volta no próximo uso. Sem o harness aberto, cada agente abre os servidores que declarou.
- **Chaves e servidores novos.** O `connect` lista todos os servidores em **Ferramentas (MCP)**. `Enter` ou `m` pede as chaves do escolhido, `t` abre o servidor e testa, `x` esquece as chaves e `n` adiciona um servidor por endereço ou comando. A definição guarda só o nome da chave (`${NOME}`); o valor fica em `~/.config/gaqno-harness/config.json`, legível só por você, separado por servidor e por organização. Os servidores adicionados ali ficam em `~/.config/gaqno-harness/mcp.json`, e valem antes dos demais. Uma chave guardada tem prioridade sobre a do ambiente e a que veio escrita na definição.
- **De fábrica.** O `connect` já traz, em **Mais ferramentas**, os servidores mais usados. Nenhum deles vem ligado a uma organização:
  - Login no navegador: `atlassian`, `sentry`, `motion`, `expo`, `canva`, `apollo`, `hubpost`, `wispr-flow`.
  - Chave: `grafana`, `postgres` (só leitura), `keycloak` (só leitura), `elevenlabs` e `mcp-atlassian`, que aproveita a chave do quadro do Jira. Se faltar o `uv`, o `connect` instala.
  - Google (`gmail`, `google-drive`, `google-docs`, `google-sheets`, `google-slides`, `google-calendar`): pede uma vez o ID e a chave de um cliente OAuth seu, e depois abre o navegador para cada um.
  - Sem chave: `chrome-devtools` e `codegraph`.

  Para ter dois ambientes, aperte `n`, dê um nome (`postgres-teste`) e escreva `postgres` no lugar do comando. Um servidor declarado por você ou por um plugin com o mesmo nome vale no lugar do de fábrica. A aba MCP mostra só os que você ligou ou que algum agente cita.
- **Login e reconexão.** Na aba MCP, `Enter` reconecta o servidor escolhido e, se ele pedir login (OAuth), abre o navegador. No terminal: `mcp login <servidor>` e `mcp logout <servidor>`. O token fica em `~/.config/gaqno-harness/mcp-tokens.json`, legível só por você, e se renova sozinho.
- **Credenciais.** As que o `connect` salvou servem ao harness e não entram no ambiente dos agentes. Transcrições, registros, memória e conversas são gravados com `***` no lugar das credenciais conhecidas (ambiente, configuração, servidores MCP) e dos formatos comuns de token. O histórico que o próprio CLI do provider guarda fica fora do alcance do harness.
- `"soCentral": true` no `mcp.json` impede o Claude Code dos agentes de subir os servidores dele: vale só o que o campo `mcp:` do agente liberou. Sem isso, cada rodada abre de novo todos os servidores globais.
- `mcp.json` no diretório do harness declara servidores próprios em `mcpServers`. Com `"usarClaudeCode": true`, o harness também usa os do `~/.claude.json`, com as credenciais que estão lá.

A aba **Logs** e o comando `logs` consultam o Loki pelo servidor `grafana`:

```bash
node dist/cli.js logs --filtro app=api --nivel error --desde 1h --texto "timeout"
```

`logs.json` ajusta os filtros: `{ "filtros": ["namespace", "app"], "inicial": { "namespace": "dev" }, "opcoes": { "namespace": ["dev", "prod"] } }`.

## Revisor

A aba **Revisor** só lê o GitHub, pelo `gh`, e mostra o que espera o seu review, as suas PRs com checks e votos, a fila dos revisores do time e os últimos reviews. A bolinha ao lado de cada revisor mede há quanto tempo ele publicou; a sua só sai do verde se houver PR esperando você. Ela e a linha do tempo mostram **uma organização só**, escolhida no `connect`, linha **Pull requests** (`gh`, login e organização). Sem escolha, nada é buscado. `revisor.json` no diretório do harness ajusta o resto, e também pode dizer a organização; se a escolhida no `connect` for outra, o arquivo é ignorado:

```json
{ "org": "minha-org", "eu": "minha-conta", "revisores": ["ana", "bia"], "agente": "revisor" }
```

- **`v`** põe o agente `revisor` para ler a PR e devolver achados, veredito e o texto do review. O pedido diz para não publicar nada.
- **`m`** manda a PR ao Maestro (corrigir o que pediram, investigar o check que falhou), **Enter** abre no navegador, **`r`** relê. Com a aba aberta, ela relê a cada 2 minutos.

### Revisão automática

Com `auto` em `revisor.json` e a TUI aberta, o agente pega sozinho as PRs que pedem o seu review e **publica o parecer pela conta do `gh`**. Sem essa chave, nada é publicado sozinho.

```json
{ "auto": { "ligado": true, "agente": "revisor-pr", "descobrir": ["python3", "~/scripts/pendentes.py"], "horario": "09:00-19:30", "fuso": "America/Sao_Paulo", "sempre": ["ana"], "intervaloMin": 10, "pasta": "~/coding" } }
```

- `descobrir` imprime `[{ "repo": "org/api", "number": 1, "sha": "<40 dígitos>", "event_key": "..." }]`; os outros campos seguem para o agente.
- Uma PR por vez, só com os checks terminados e no horário (seg a sex). `sempre` lista autores atendidos a qualquer hora.
- **Não para.** Sem parecer publicado, ele tenta de novo em 30 min, 1 h, 2 h, 4 h e depois a cada 6 h; na segunda falha, também pergunta a você na aba Atenção. Só para se você cancelar a revisão ou pausar. Com duas janelas abertas, só uma revisa.
- **Segue o provedor que tiver limite de uso.** Acabou no meio, outro continua de onde parou. Sem limite em nenhum, ele espera sem gastar tentativa. Fora do Claude Code, os plugins do agente vão como arquivos para ler.
- No Codex em área restrita, publicar pede acesso: `rede: sim` e `pastas: ~/.cache/revisor` no cabeçalho do agente. Quem não declara continua sem rede.
- **`a`** na aba Revisor pausa e religa.

## Cobrança de cards

Com `scrum.json` no diretório do harness e a TUI aberta, o harness confere se o quadro acompanha o trabalho. A conferência só lê o Jira, as PRs e os runs, sem gastar modelo:

```json
{ "ligado": true, "agente": "scrum", "intervaloMin": 15,
  "projetos": { "ABC": { "ordem": ["A fazer", "Fazendo", "Em review", "Pronto", "No ar"], "trabalho": "Fazendo", "pr": "Em review", "mesclada": "Pronto" } } }
```

- `trabalho`, `pr` e `mesclada` dizem até onde cada prova leva o card: alguém que escreve já trabalhou nele, há PR aberta ou em rascunho, todas as PRs foram mescladas. Sem uma delas, aquela prova não conta.
- São três passos, um por intervalo: nota o atraso, **cobra o coordenador** que está trabalhando (sem acordar quem está parado) e, se nada mudou, põe o `agente` para conferir e mover. Sem coordenador em atividade, vai direto ao agente, com até 10 cards por rodada.
- Só aponta para a frente, e a mesma situação é tratada uma vez; PR nova recomeça a contagem. Leitura que falhou não vira cobrança. Coluna fora de `ordem`, projeto fora da lista e épico oculto ficam de fora.
- `gaqno-harness scrum` lista os cards atrasados e a prova de cada um, sem cobrar ninguém.

## Uma instância por épico, uma memória por papel

Cada épico tem o próprio coordenador e o próprio time, com conversas separadas: um não enxerga o assunto do outro. As instâncias do mesmo papel dividem uma memória em `.harness/memoria/<papel>.md`. Quando uma aprende algo que serve às outras, emite `[[memoria: <uma frase>]]`; as novas já nascem lendo isso e as que estão em conversa recebem o que mudou na rodada seguinte. O arquivo é seu: edite ou apague linhas. A aba Agentes lista cada instância e a aba Memória, o que cada papel aprendeu.

## Dependências ao abrir

O dashboard confere `claude`, `gh`, `ai-memory` e os plugins de `deps.json`, e instala só o que estiver escrito lá:

```json
{ "plugins": ["nome@marketplace"], "aiMemory": true }
```

O `ai-memory` vem numa versão fixa, e o arquivo só é usado se o sha256 conferir. Se outro programa já ocupa a porta dele (o OpenCode usa a mesma por padrão), o `connect` escolhe a próxima livre. Para usar um servidor que já existe, escreva `server_url` e `bearer_token_file` no `config.toml` do ai-memory: o `connect` não liga outro. O estado aparece no topo da aba MCP e em `deps`; `deps --instalar` instala pelo terminal.

## Presets de times

O harness traz um preset no molde de um escritório de verdade (Maestro no topo, um lead por time, membros executores, protocolos como skills), com **times de exemplo** genéricos — UX, Marketing, Financeiro, Produto, Engenharia, Dados, Comercial e Atendimento:

```bash
node dist/cli.js preset list
node dist/cli.js preset install exemplos   # 39 arquivos; nunca sobrescreve o que você já editou
node dist/cli.js roster                    # prestígio: 10 pts por entrega verificada (run com exit 0)
```

Instalado, o Maestro passa a saber **qual time é dono de cada épico** (regra épico→time do preset) e despacha nomeando o lead certo.

## O que a tela mostra sem você pedir

- **Conversa vazia**: o que espera a sua resposta e o que terminou nas últimas 24 horas, uma linha por card, com o veredito.
- **Épicos**: embaixo da lista, o épico sob o cursor com nome inteiro, datas, quem trabalha nele e as últimas entregas. Some quando a tela é baixa.
- **PRs abertas e mescladas**: abaixo do limite de uso, os últimos 7 dias em linha do tempo, com as PRs de cada dia juntas por épico e a hora da última; `◇` está aberta, `○` foi para staging e `●` para main. Usa o `gh`, a organização escolhida no `connect` (ou a `org` de `revisor.json`) e os projetos acompanhados. Cada PR aberta mostra os revisores: ✅ aprovou, 🔴 pediu mudanças, 💬 comentou, ⏳ ainda não respondeu; `(antigo)` é voto de um commit anterior. `linhaDoTempo` em `revisor.json` acrescenta repositórios de fora da organização (`["dono/nome"]`).
- **Movimento**: só anda o que está acontecendo de verdade. `HARNESS_ANIMATION=0` deixa as marcas paradas, útil em conexão lenta ou para quem prefere tela quieta.

## O Maestro e o detalhe do épico

No dashboard, **Enter** abre o épico: filhas com status, **início, atualizado, prazo e ETA** (projetada pelo ritmo das filhas — sem ritmo, sem ETA) e os **agentes trabalhando em tempo real**, com os passos dos runs v2. Por cima do board mora o **Maestro**, o regente que gere e acompanha todos os épicos:

```bash
# no dashboard: aperte i e converse (Enter envia, Esc volta)
node dist/cli.js maestro "como está o PROJX-2464? o que está atrasado?"
```

A cada mensagem, o Maestro recebe o retrato vivo do board (épicos, progresso, ETA, quem está trabalhando agora, runs recentes) e responde com os dados reais. Quando a ação certa é despachar, ele emite a linha de dispatch e o harness **executa pelo caminho normal**, registrado como run; a conversa fica logada em `.harness/maestro.jsonl`.

Para tirar da fila um despacho que ainda espera a vez, o Maestro ou o coordenador emite `[[cancelar: id=<id do despacho>, epico=<KEY do épico>, motivo=<por quê>]]`. Sai o despacho e tudo o que depende dele por `depois=`; cada um fica registrado no épico como cancelado, com quem cancelou e o motivo, e some de JÁ DESPACHADOS. Run que já está rodando não é cancelado assim (use `x` na TUI ou `stop <runId>`), e id inexistente ou de outro épico é recusado com mensagem.

Embaixo de cada card aberto, o retrato traz a **última movimentação** (Jira, run ou PR), os **PRs** e o **impedimento** registrado, cada um com a origem. "Não registrado" é ausência confirmada; "não consultado" é leitura que falhou. Os PRs dependem da organização em `revisor.json`. O parecer do revisor (aprovado, mudanças, bloqueado) aparece no run dele.

## Pipeline v2 (`work`)

O Harness v2 (blueprint em `docs/HARNESS-V2.md`) roda o item ponta a ponta com controle de estado e aprovação humana:

```bash
node dist/cli.js work PROJX-123 "Título do item" --verify "npm test" --max-attempts 3 --budget 200000
node dist/cli.js runs              # runs v2 e seus estados
node dist/cli.js approve <runId>   # retoma um run parado no Approval Gate
node dist/cli.js reject <runId>
```

Fluxo: **Context Loader** (o item do Jira vira contexto) → **Planner** (tarefas + critérios de aceite em JSON) → **Runner** (provedor executa) → **Verifier** (comandos reais de teste/lint; falhou, a saída realimenta a próxima tentativa até o teto) → **Approval Gate** (resumo com passos, verificações, tokens e custo; `[a]` aprova, `[e]` edita a mensagem do commit, `[r]` rejeita; sem terminal, o run estaciona em `waiting_approval` com snapshot) → **Committer idempotente** (git commit + comentário da entrega no Jira, com chave `runId:stepId` no trace pra nunca repetir). Cada transição grava evento no Trace Store (`.harness/traces/<runId>.jsonl`) e o snapshot em `.harness/v2-runs/` permite resume e replay. Circuit breakers: `maxAttempts`, `budgetTokens` e o timeout do provedor.

**Aprovar sem sair da TUI:** no detalhe do épico, `1`/`2`/`3` trocam entre Árvore, Approval/Diff (com a quantidade aguardando) e Log/Trace. Na aba `2` você vê passos, verificações, custo e o diff do diretório de trabalho; `a` aprova e `r` rejeita com um motivo, sempre com `s` para confirmar. O motivo fica no trace e entra no brief do próximo `work` do mesmo item do Jira. Se o git recusar o commit (um hook, por exemplo), o run continua em `waiting_approval` e nada é comentado no Jira. Arquivos em `.harness/` nunca entram no commit.

## Improve (método Harness², Google Research)

`improve` roda o loop Propose–Probe–Compose do [Harness²](https://github.com/google-research/harness2) (Apache-2.0) sobre os agentes declarativos: um improver propõe K variantes do prompt do agente, a mesma tarefa roda na base e em cada variante, um juiz escolhe a vencedora contra os critérios do brief, a lição é registrada em `harness/lessons.md` e o prompt vencedor substitui o do agente (o original fica em backup `.bak-<data>` ao lado). Os pesos do modelo nunca mudam: quem evolui é o harness.

## Jira (REST)

O `connect` guarda o acesso. Sem ele, dá para usar o ambiente:

```bash
export JIRA_BASE_URL=https://suaempresa.atlassian.net
export JIRA_EMAIL=voce@empresa.com
export JIRA_API_TOKEN=<token de id.atlassian.com > API tokens>
```

A integração vive atrás da interface `Tracker` (épico ↔ issue, transição de status, comentário de entrega). O adaptador Atlassian MCP entra depois atrás da mesma interface.

## Declarativo

Agente = `harness/agents/<nome>.md`:

```md
---
name: dev
provider: claude-code
model: opus
skills: ponytail
---
Prompt do papel aqui.
```

Skill = `harness/skills/<nome>/SKILL.md`, anexada ao prompt de quem a declara.
Trocar de provedor é trocar o `provider:` do agente (ou `--provider` na chamada). Modelo idem.

### Modelo e esforço de cada agente

Na aba Agentes, `m` troca entre os modelos do provedor do agente (se forem mais de 10, abre o `/model` já com as sugestões, para filtrar digitando) e `e` troca o esforço (`low` a `max`). Pelo comando:

```bash
harness model                      # o que cada agente usa
harness model dev sonnet high      # modelo e esforço
harness model dev padrao padrao    # volta ao padrão do provedor
```

A escolha fica em `model:` e `effort:` no arquivo do agente e vale a partir da próxima conversa dele. O esforço funciona no Claude Code e no Codex. Quem assume por falta de cota usa o modelo padrão do próprio provedor.

### Menos tokens por conversa

- O cache do Claude Code dura uma hora. Um coordenador parado por mais tempo recomeça com o retrato do épico e um resumo do que já foi decidido, em vez de reescrever a conversa inteira.
- `claude.skipPlugins` em `~/.config/gaqno-harness/config.json` (ou `HARNESS_CLAUDE_SKIP_PLUGINS`, separado por vírgula) desliga, só para os agentes, os plugins que eles não usam. Exemplo: `{ "claude": { "skipPlugins": ["nome@marketplace"] } }`.

Provedores: `claude-code` (CLI `claude -p`, custo via saída JSON), `codex` (CLI `codex exec`), `opencode` (CLI `opencode run`), `antigravity` (CLI `agy -p`), `openrouter` (API, exige `OPENROUTER_API_KEY`), `fake` (teste, custo zero).

- **OpenCode** roda com um servidor só do run (`--standalone`) e aprova sozinho o que a configuração dele não recusa (`--auto`). `HARNESS_OPENCODE_MODEL` (`provedor/modelo`) define o modelo de quem não declara um; sem ela vale o padrão do OpenCode. Com `soCentral` no `mcp.json`, os servidores MCP do próprio OpenCode são recusados e só o portão do harness passa.
- **Antigravity** roda em modo `auto`: edita a pasta do trabalho, roda comandos na sandbox dele e recusa o resto, com o aviso na resposta. O CLI não recebe servidor MCP por rodada, então o agente fica sem as ferramentas do portão (Jira, por exemplo).

Estado: um JSON por run em `.harness/runs/`. Sem banco, sem daemon.
