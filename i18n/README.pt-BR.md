# OpenCastle

<p align="center">
  <img src="../opencastle-logo.png" alt="OpenCastle" width="480" />
</p>

<p align="center">
  <strong>O que a IA do seu time aprende fica com o time.</strong>
</p>

<p align="center">
  <a href="https://github.com/monkilabs/opencastle/stargazers"><img src="https://img.shields.io/github/stars/monkilabs/opencastle?style=flat" alt="GitHub stars" /></a>
  <a href="https://www.npmjs.com/package/opencastle"><img src="https://img.shields.io/npm/v/opencastle.svg?v=1" alt="npm version" /></a>
  <a href="https://github.com/monkilabs/opencastle/actions/workflows/ci.yml"><img src="https://github.com/monkilabs/opencastle/actions/workflows/ci.yml/badge.svg" alt="CI" /></a>
  <a href="https://www.npmjs.com/package/opencastle"><img src="https://img.shields.io/npm/dm/opencastle.svg?v=1" alt="downloads" /></a>
</p>

<p align="center">
  <a href="https://www.opencastle.dev/">Site</a> &middot;
  <a href="../docs/quickstart.md">Primeiros passos</a> &middot;
  <a href="https://www.opencastle.dev/docs/">Documentação</a> &middot;
  <a href="../ARCHITECTURE.md">Arquitetura</a> &middot;
  <a href="../CONTRIBUTING.md">Como contribuir</a>
</p>

<div align="center">

[English](../README.md) · [Español](README.es.md) · **Português (Brasil)** · [Français](README.fr.md) · [Deutsch](README.de.md) · [简体中文](README.zh-CN.md)

</div>

*Tradução do [README em inglês](../README.md), que é o que vale se houver diferença. Os documentos indicados nos links estão em inglês.*

O Claude Code se lembra do build que precisa de uma flag e da API de staging que limita as requisições, mas só na sua máquina. O OpenCastle transforma o que seus assistentes aprendem em arquivos no seu repositório. Você os revisa em um pull request, como código, e o assistente de cada pessoa do time os lê antes da próxima tarefa.

Funciona com **Claude Code, GitHub Copilot, Cursor, Windsurf, Codex, OpenCode e Antigravity**, inclusive misturados no mesmo time. Não há servidor nem conta.

**Todo o seu time usa o GitHub Copilot?** Então o [Copilot Memory](https://docs.github.com/en/copilot/concepts/agents/copilot-memory) pode ser suficiente: ele compartilha o que o Copilot aprende sobre um repositório com todas as pessoas que podem usá-lo ali. O OpenCastle é para times que misturam assistentes, ou que querem revisar uma lição antes que ela chegue aos outros e guardá-la no Git.

## Veja primeiro o seu próprio número

Rode isto em um repositório onde você já usa um assistente. Não é preciso configurar nada:

```bash
npx opencastle scan   # writes nothing, sends nothing, prints counts only
```

Ele responde com algo como `Claude Code holds 87 memories about this repo; 0 reached a teammate.` Ele lê o que o Claude Code, o VS Code e o Codex guardam na sua máquina e nunca mostra o que uma memória diz. Não escreve nada, não envia nada e mostra só números. O Cursor e o Copilot Memory guardam as deles em um servidor, por isso não entram na conta.

[![opencastle scan em um projeto de demonstração: o Claude Code guarda 5 memórias deste repositório e nenhuma chegou ao time](../website/public/opencastle-demo.jpg)](https://www.opencastle.dev/opencastle-demo.mp4)

▶ **[Assista à demo](https://www.opencastle.dev/opencastle-demo.mp4)** (1:44, em inglês): desse número até o Cursor de outra pessoa do time saber o que o Claude Code aprendeu.

## Início rápido

Você precisa do Node.js 22.5 ou mais recente e de um repositório Git.

```bash
npx opencastle init --dry-run   # shows every place it writes to, and writes nothing
npx opencastle init             # shows the same, asks once, and writes them
```

A primeira linha mostra todos os lugares em que ele escreveria e não escreve nada. A segunda mostra o mesmo, pergunta uma vez e escreve. Cada assistente recebe os próprios arquivos: para o Claude Code são cerca de 60, e para três assistentes, cerca de 170. Faça commit deles, como de um lockfile:

| Para o Claude Code | O que é |
| --- | --- |
| `.opencastle/` | A origem de tudo, para você editar: fatos sobre o seu projeto, lições e configurações |
| `CLAUDE.md` | Um bloco marcado abaixo do seu próprio texto, que fica como está |
| `.claude/` | Agentes, skills e comandos. Um assistente só carrega um deles quando a tarefa precisa |
| `.claude/settings.json` | Um hook. Quando uma sessão termina, ele roda `opencastle promote memory`, que escreve as lições |
| `.mcp.json` | Servidores MCP para as ferramentas que você usa |

Depois digite `/oc:bootstrap-customizations` uma vez no Claude Code ou no Copilot Chat. Um agente completa o que o código não podia dizer. Em um projeto novo e vazio, deixe isso para depois.

**Mudou de ideia?** `npx opencastle uninstall` remove tudo. Seus próprios textos, regras, skills e agentes ficam, e o que você escreveu em `.opencastle/` é guardado em `.opencastle.removed/`.

**Prefere que o seu assistente faça isso?** Cole isto nele. Ele mostra a prévia primeiro e espera a sua confirmação:

> Set up OpenCastle in this repository by following https://www.opencastle.dev/llms.txt

O [passo a passo](../docs/quickstart.md) leva dez minutos e termina com a primeira mudança feita com o OpenCastle.

## Como uma lição viaja

1. **Seu agente aprende algo** e salva como sempre faz.
2. **Vira um arquivo.** Quando a sessão termina, o hook no Claude Code ou no VS Code escreve uma lição em `.opencastle/lessons/`. Uma memória que o seu assistente marcou como sendo sobre você fica na sua máquina. Leia o resto antes do commit, como leria qualquer mudança.
3. **Seu time revisa,** no pull request, junto com o trabalho.
4. **Os agentes de todo mundo ficam sabendo.** Claude Code, Copilot, Cursor e Windsurf carregam as lições do time antes de cada tarefa.

## Comandos

| Comando | O que faz |
| --- | --- |
| `npx opencastle scan` | Conta o que seus assistentes lembram deste repositório e quanto disso chegou a outra pessoa do time |
| `npx opencastle` | Diz em que pé você está e o que rodar em seguida |
| `npx opencastle sync` | Escreve de novo os arquivos de todos os assistentes depois que você muda `.opencastle/` |
| `npx opencastle sync --check` | Falha quando um arquivo não corresponde mais à sua origem. `npx opencastle ci` configura isso no GitHub |
| `npx opencastle add stripe` | Adiciona uma integração: a skill e o servidor MCP dela. `add --list` mostra todas as 33 |
| `npx opencastle remove stripe` | Remove a integração |
| `npx opencastle doctor` | Encontra problemas de configuração e verifica o que seus servidores MCP executam |

[Todos os comandos e opções](https://www.opencastle.dev/docs/cli/).

## O que seus assistentes recebem

- **Fatos sobre o seu projeto, tirados do código:** a stack com as versões, os comandos, as rotas e os modelos.
- **13 agentes** com um papel cada, como desenvolvimento, revisão ou segurança, e **18 skills**, como testes ou acessibilidade. Você recebe os que combinam com o seu projeto e pode deixar qualquer um de fora.
- **33 integrações,** como Supabase, Stripe ou Linear. O `init` escolhe as que o seu projeto usa.
- **Uma única origem para todos os assistentes.** Cada um recebe o próprio formato, então um time pode misturá-los ou trocar de um para outro.

Um assistente lê cerca de 3.000 tokens disso antes de cada tarefa: as instruções e um índice do resto. `npx opencastle explain` mostra em que isso consiste no seu projeto.

## Para mais de um repositório

Uma organização pode manter o seu padrão em um pacote npm que todos os repositórios estendem: instruções, skills, agentes e uma política sobre quais servidores MCP podem rodar. Um repositório pode ser mais rígido que esse padrão, nunca mais frouxo. Veja [OpenCastle para times](https://www.opencastle.dev/docs/teams/).

## Mais

- [Conceitos](https://www.opencastle.dev/docs/concepts/) e [solução de problemas](https://www.opencastle.dev/docs/troubleshooting/)
- [Como contribuir](../CONTRIBUTING.md) e a [arquitetura](../ARCHITECTURE.md)
- [Relate uma vulnerabilidade](../SECURITY.md) de forma privada

Licença MIT, veja [LICENSE](../LICENSE).
