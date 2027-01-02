# OpenCastle

<p align="center">
  <img src="../opencastle-logo.png" alt="OpenCastle" width="480" />
</p>

<p align="center">
  <strong>Ce que l'IA de votre équipe apprend reste dans l'équipe.</strong>
</p>

<p align="center">
  <a href="https://github.com/monkilabs/opencastle/stargazers"><img src="https://img.shields.io/github/stars/monkilabs/opencastle?style=flat" alt="GitHub stars" /></a>
  <a href="https://www.npmjs.com/package/opencastle"><img src="https://img.shields.io/npm/v/opencastle.svg?v=1" alt="npm version" /></a>
  <a href="https://github.com/monkilabs/opencastle/actions/workflows/ci.yml"><img src="https://github.com/monkilabs/opencastle/actions/workflows/ci.yml/badge.svg" alt="CI" /></a>
  <a href="https://www.npmjs.com/package/opencastle"><img src="https://img.shields.io/npm/dm/opencastle.svg?v=1" alt="downloads" /></a>
</p>

<p align="center">
  <a href="https://www.opencastle.dev/">Site web</a> &middot;
  <a href="../docs/quickstart.md">Premiers pas</a> &middot;
  <a href="https://www.opencastle.dev/docs/">Documentation</a> &middot;
  <a href="../ARCHITECTURE.md">Architecture</a> &middot;
  <a href="../CONTRIBUTING.md">Contribuer</a>
</p>

<div align="center">

[English](../README.md) · [Español](README.es.md) · [Português (Brasil)](README.pt-BR.md) · **Français** · [Deutsch](README.de.md) · [简体中文](README.zh-CN.md)

</div>

*Traduction du [README anglais](../README.md), qui fait foi en cas de différence. Les documents vers lesquels il renvoie sont en anglais.*

Claude Code se souvient du build qui a besoin d'une option et de l'API de préproduction qui limite les requêtes, mais seulement sur votre machine. OpenCastle transforme ce que vos assistants apprennent en fichiers dans votre dépôt. Vous les relisez dans une pull request, comme du code, et l'assistant de chaque membre de l'équipe les lit avant sa prochaine tâche.

Il fonctionne avec **Claude Code, GitHub Copilot, Cursor, Windsurf, Codex, OpenCode et Antigravity**, y compris côte à côte dans une même équipe. Il n'y a ni serveur ni compte.

**Toute votre équipe utilise GitHub Copilot ?** Alors [Copilot Memory](https://docs.github.com/en/copilot/concepts/agents/copilot-memory) peut suffire : il partage ce que Copilot apprend sur un dépôt avec toutes les personnes qui peuvent l'y utiliser. OpenCastle s'adresse aux équipes qui mélangent les assistants, ou qui veulent relire une leçon avant que les autres la reçoivent et la garder dans Git.

## Voyez d'abord votre propre chiffre

Lancez ceci dans un dépôt où vous utilisez déjà un assistant. Il n'y a rien à configurer :

```bash
npx opencastle scan   # writes nothing, sends nothing, prints counts only
```

La réponse ressemble à `Claude Code holds 87 memories about this repo; 0 reached a teammate.` Il lit ce que Claude Code, VS Code et Codex gardent sur votre machine, et n'affiche jamais ce que dit un souvenir. Il n'écrit rien, n'envoie rien et n'affiche que des nombres. Cursor et Copilot Memory gardent les leurs sur un serveur : ils ne sont donc pas comptés.

[![opencastle scan dans un projet de démonstration : Claude Code garde 5 souvenirs de ce dépôt, aucun n'est arrivé dans l'équipe](../website/public/opencastle-demo.jpg)](https://www.opencastle.dev/opencastle-demo.mp4)

▶ **[Voir la démo](https://www.opencastle.dev/opencastle-demo.mp4)** (1:44, en anglais) : de ce chiffre au moment où le Cursor d'un collègue sait ce que Claude Code a appris.

## Démarrage rapide

Il vous faut Node.js 22.5 ou plus récent et un dépôt Git.

```bash
npx opencastle init --dry-run   # shows every place it writes to, and writes nothing
npx opencastle init             # shows the same, asks once, and writes them
```

La première ligne montre tous les endroits où il écrirait, et n'écrit rien. La deuxième montre la même chose, demande confirmation une fois, puis écrit. Chaque assistant reçoit ses propres fichiers : une soixantaine pour Claude Code, environ 170 pour trois assistants. Committez-les, comme un lockfile :

| Pour Claude Code | Ce que c'est |
| --- | --- |
| `.opencastle/` | La source de tout, que vous pouvez modifier : des faits sur votre projet, des leçons, des réglages |
| `CLAUDE.md` | Un bloc balisé sous votre propre texte, qui reste tel quel |
| `.claude/` | Des agents, des skills et des commandes. Un assistant n'en charge un que si une tâche le demande |
| `.claude/settings.json` | Un hook. À la fin d'une session, il lance `opencastle promote memory`, qui écrit les leçons |
| `.mcp.json` | Des serveurs MCP pour les outils que vous utilisez |

Tapez ensuite `/oc:bootstrap-customizations` une fois dans Claude Code ou Copilot Chat. Un agent complète ce que le code ne pouvait pas dire. Dans un projet nouveau et vide, gardez cela pour plus tard.

**Vous avez changé d'avis ?** `npx opencastle uninstall` retire tout. Vos propres textes, règles, skills et agents restent, et ce que vous avez écrit dans `.opencastle/` est conservé dans `.opencastle.removed/`.

**Vous préférez que votre assistant s'en charge ?** Collez-lui ceci. Il vous montre d'abord l'aperçu et attend votre accord :

> Set up OpenCastle in this repository by following https://www.opencastle.dev/llms.txt

La [visite guidée](../docs/quickstart.md) prend dix minutes et se termine par le premier changement fait avec OpenCastle.

## Le trajet d'une leçon

1. **Votre agent apprend quelque chose** et l'enregistre comme d'habitude.
2. **Cela devient un fichier.** À la fin de la session, le hook de Claude Code ou de VS Code écrit une leçon dans `.opencastle/lessons/`. Un souvenir que votre assistant a marqué comme vous concernant reste sur votre machine. Lisez le reste avant de committer, comme vous liriez n'importe quel changement.
3. **Votre équipe la relit,** dans la pull request, en même temps que le travail.
4. **Les agents de toute l'équipe la connaissent.** Claude Code, Copilot, Cursor et Windsurf chargent les leçons de l'équipe avant chaque tâche.

## Commandes

| Commande | Ce qu'elle fait |
| --- | --- |
| `npx opencastle scan` | Compte ce que vos assistants retiennent de ce dépôt, et ce qui en est arrivé à quelqu'un d'autre dans l'équipe |
| `npx opencastle` | Dit où vous en êtes et quoi lancer ensuite |
| `npx opencastle sync` | Réécrit les fichiers de tous les assistants après une modification de `.opencastle/` |
| `npx opencastle sync --check` | Échoue quand un fichier ne correspond plus à sa source. `npx opencastle ci` le met en place sur GitHub |
| `npx opencastle add stripe` | Ajoute une intégration : son skill et son serveur MCP. `add --list` montre les 34 |
| `npx opencastle remove stripe` | La retire |
| `npx opencastle doctor` | Trouve les problèmes de configuration et vérifie ce que lancent vos serveurs MCP |

[Toutes les commandes et options](https://www.opencastle.dev/docs/cli/).

## Ce que reçoivent vos assistants

- **Des faits sur votre projet, tirés du code :** sa stack avec les versions, ses commandes, ses routes et ses modèles.
- **13 agents** qui ont chacun un rôle, comme le développement, la revue ou la sécurité, et **18 skills**, comme les tests ou l'accessibilité. Vous recevez ceux qui conviennent à votre projet, et pouvez en écarter n'importe lequel.
- **34 intégrations,** comme Supabase, Stripe ou Linear. `init` choisit celles que votre projet utilise.
- **Une seule source pour tous les assistants.** Chacun reçoit son propre format : une équipe peut donc les mélanger ou en changer.

Un assistant lit environ 3 000 tokens de tout cela avant chaque tâche : les instructions et un index du reste. `npx opencastle explain` montre en quoi cela consiste dans votre projet.

## Pour plusieurs dépôts

Une organisation peut garder son standard dans un paquet npm que chaque dépôt étend : des instructions, des skills, des agents et une politique qui dit quels serveurs MCP peuvent tourner. Un dépôt peut être plus strict que ce standard, jamais plus souple. Voir [OpenCastle pour les équipes](https://www.opencastle.dev/docs/teams/).

## Pour aller plus loin

- [Concepts](https://www.opencastle.dev/docs/concepts/) et [dépannage](https://www.opencastle.dev/docs/troubleshooting/)
- [Contribuer](../CONTRIBUTING.md) et l'[architecture](../ARCHITECTURE.md)
- [Signaler une vulnérabilité](../SECURITY.md) en privé

Licence MIT, voir [LICENSE](../LICENSE).
