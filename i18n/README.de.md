# OpenCastle

<p align="center">
  <img src="../opencastle-logo.png" alt="OpenCastle" width="480" />
</p>

<p align="center">
  <strong>Was die KI deines Teams lernt, bleibt im Team.</strong>
</p>

<p align="center">
  <a href="https://github.com/monkilabs/opencastle/stargazers"><img src="https://img.shields.io/github/stars/monkilabs/opencastle?style=flat" alt="GitHub stars" /></a>
  <a href="https://www.npmjs.com/package/opencastle"><img src="https://img.shields.io/npm/v/opencastle.svg?v=1" alt="npm version" /></a>
  <a href="https://github.com/monkilabs/opencastle/actions/workflows/ci.yml"><img src="https://github.com/monkilabs/opencastle/actions/workflows/ci.yml/badge.svg" alt="CI" /></a>
  <a href="https://www.npmjs.com/package/opencastle"><img src="https://img.shields.io/npm/dm/opencastle.svg?v=1" alt="downloads" /></a>
</p>

<p align="center">
  <a href="https://www.opencastle.dev/">Website</a> &middot;
  <a href="../docs/quickstart.md">Erste Schritte</a> &middot;
  <a href="https://www.opencastle.dev/docs/">Dokumentation</a> &middot;
  <a href="../ARCHITECTURE.md">Architektur</a> &middot;
  <a href="../CONTRIBUTING.md">Mitmachen</a>
</p>

<div align="center">

[English](../README.md) · [Español](README.es.md) · [Português (Brasil)](README.pt-BR.md) · [Français](README.fr.md) · **Deutsch** · [简体中文](README.zh-CN.md)

</div>

*Übersetzung des [englischen READMEs](../README.md), das im Zweifel gilt. Die verlinkten Dokumente sind auf Englisch.*

Dein KI-Assistent merkt sich den Build, der eine bestimmte Option braucht, und die Staging-API, die Anfragen begrenzt, aber nur auf deinem Rechner. OpenCastle macht aus dem Gelernten Dateien in deinem Repository. Du prüfst sie in einem Pull Request wie Code, und die Assistenten aller im Team lesen sie vor ihrer nächsten Aufgabe.

Es funktioniert mit **Claude Code, GitHub Copilot, Cursor, Windsurf, Codex, OpenCode und Antigravity**, auch nebeneinander in einem Team. Es gibt keinen Server und kein Konto.

## Schnellstart

Du brauchst Node.js 22.5 oder neuer und ein Git-Repository.

```bash
npx opencastle init --dry-run   # shows every place it writes to, and writes nothing
npx opencastle init             # shows the same, asks once, and writes them
```

Die erste Zeile zeigt jeden Ort, an den es schreiben würde, und schreibt nichts. Die zweite zeigt dasselbe, fragt einmal und schreibt dann. Jeder Assistent bekommt seine eigenen Dateien: für Claude Code sind es etwa 60, für drei Assistenten etwa 170. Committe sie, wie ein Lockfile:

| Für Claude Code | Was es ist |
| --- | --- |
| `.opencastle/` | Die Quelle von allem, zum Bearbeiten: Fakten über dein Projekt, Lektionen, Einstellungen |
| `CLAUDE.md` | Ein markierter Block unter deinem eigenen Text, der bleibt, wie er ist |
| `.claude/` | Agenten, Skills und Befehle. Ein Assistent lädt einen erst, wenn eine Aufgabe ihn braucht |
| `.claude/settings.json` | Ein Hook. Wenn eine Sitzung endet, führt er `opencastle promote memory` aus, das die Lektionen schreibt |
| `.mcp.json` | MCP-Server für die Werkzeuge, die du verwendest |

Gib danach einmal `/oc:bootstrap-customizations` in Claude Code oder Copilot Chat ein. Ein Agent ergänzt, was der Code nicht sagen konnte. In einem neuen, leeren Projekt hat das Zeit bis später.

**Doch nichts für dich?** `npx opencastle uninstall` entfernt alles wieder. Deine eigenen Texte, Regeln, Skills und Agenten bleiben, und was du in `.opencastle/` geschrieben hast, liegt danach in `.opencastle.removed/`.

**Soll es lieber dein Assistent machen?** Füg ihm das ein. Er zeigt dir zuerst die Vorschau und wartet auf dein Ja:

> Set up OpenCastle in this repository by following https://www.opencastle.dev/llms.txt

Die [Anleitung](../docs/quickstart.md) dauert zehn Minuten und endet mit der ersten Änderung, die du mit OpenCastle machst.

## Der Weg einer Lektion

1. **Dein Agent lernt etwas** und speichert es wie immer.
2. **Daraus wird eine Datei.** Wenn die Sitzung endet, schreibt der Hook in Claude Code oder VS Code eine Lektion nach `.opencastle/lessons/`. Eine Erinnerung, die dein Assistent als etwas über dich markiert hat, bleibt auf deinem Rechner. Lies den Rest vor dem Commit, so wie du jede Änderung liest.
3. **Dein Team prüft sie,** im Pull Request zusammen mit der Arbeit.
4. **Alle Agenten im Team kennen sie.** Claude Code, Copilot, Cursor und Windsurf laden die Lektionen des Teams vor jeder Aufgabe.

## Befehle

| Befehl | Was er tut |
| --- | --- |
| `npx opencastle` | Sagt, wo du stehst und was du als Nächstes ausführen kannst |
| `npx opencastle sync` | Schreibt die Dateien aller Assistenten neu, nachdem du `.opencastle/` geändert hast |
| `npx opencastle sync --check` | Schlägt fehl, wenn eine Datei nicht mehr zu ihrer Quelle passt. `npx opencastle ci` richtet das auf GitHub ein |
| `npx opencastle add stripe` | Fügt eine Integration hinzu: ihren Skill und ihren MCP-Server. `add --list` zeigt alle 33 |
| `npx opencastle remove stripe` | Entfernt sie wieder |
| `npx opencastle doctor` | Findet Probleme in der Einrichtung und prüft, was deine MCP-Server ausführen |

[Alle Befehle und Optionen](https://www.opencastle.dev/docs/cli/).

## Was deine Assistenten bekommen

- **Fakten über dein Projekt, aus dem Code:** den Stack mit Versionen, Befehle, Routen und Modelle.
- **13 Agenten** mit je einer Rolle, etwa Entwicklung, Review oder Sicherheit, und **18 Skills**, etwa Testen oder Barrierefreiheit. Du bekommst die, die zu deinem Projekt passen, und kannst jeden weglassen.
- **33 Integrationen,** etwa Supabase, Stripe oder Linear. `init` wählt die aus, die dein Projekt verwendet.
- **Eine Quelle für alle Assistenten.** Jeder bekommt sein eigenes Format, ein Team kann sie also mischen oder wechseln.

Ein Assistent liest davon vor jeder Aufgabe etwa 3.000 Tokens: die Anweisungen und ein Index für den Rest. `npx opencastle explain` zeigt, woraus das in deinem Projekt besteht.

## Für mehr als ein Repository

Eine Organisation kann ihren Standard in einem npm-Paket pflegen, auf dem jedes Repository aufbaut: Anweisungen, Skills, Agenten und eine Richtlinie, welche MCP-Server laufen dürfen. Ein Repository darf strenger sein als dieser Standard, aber nie lockerer. Siehe [OpenCastle für Teams](https://www.opencastle.dev/docs/teams/).

## Mehr

- [Konzepte](https://www.opencastle.dev/docs/concepts/) und [Fehlerbehebung](https://www.opencastle.dev/docs/troubleshooting/)
- [Mitmachen](../CONTRIBUTING.md) und die [Architektur](../ARCHITECTURE.md)
- [Eine Sicherheitslücke melden](../SECURITY.md), vertraulich

MIT-Lizenz, siehe [LICENSE](../LICENSE).
