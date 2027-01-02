# OpenCastle

<p align="center">
  <img src="../opencastle-logo.png" alt="OpenCastle" width="480" />
</p>

<p align="center">
  <strong>Lo que aprende la IA de tu equipo se queda en el equipo.</strong>
</p>

<p align="center">
  <a href="https://github.com/monkilabs/opencastle/stargazers"><img src="https://img.shields.io/github/stars/monkilabs/opencastle?style=flat" alt="GitHub stars" /></a>
  <a href="https://www.npmjs.com/package/opencastle"><img src="https://img.shields.io/npm/v/opencastle.svg?v=1" alt="npm version" /></a>
  <a href="https://github.com/monkilabs/opencastle/actions/workflows/ci.yml"><img src="https://github.com/monkilabs/opencastle/actions/workflows/ci.yml/badge.svg" alt="CI" /></a>
  <a href="https://www.npmjs.com/package/opencastle"><img src="https://img.shields.io/npm/dm/opencastle.svg?v=1" alt="downloads" /></a>
</p>

<p align="center">
  <a href="https://www.opencastle.dev/">Sitio web</a> &middot;
  <a href="../docs/quickstart.md">Primeros pasos</a> &middot;
  <a href="https://www.opencastle.dev/docs/">Documentación</a> &middot;
  <a href="../ARCHITECTURE.md">Arquitectura</a> &middot;
  <a href="../CONTRIBUTING.md">Contribuir</a>
</p>

<div align="center">

[English](../README.md) · **Español** · [Português (Brasil)](README.pt-BR.md) · [Français](README.fr.md) · [Deutsch](README.de.md) · [简体中文](README.zh-CN.md)

</div>

*Traducción del [README en inglés](../README.md), que es el que vale si no coinciden. Los documentos que enlaza están en inglés.*

Claude Code recuerda la compilación que necesita un flag y la API de staging que limita las peticiones, pero solo en tu máquina. OpenCastle convierte lo que aprenden tus asistentes en archivos de tu repositorio. Los revisas en un pull request, como el código, y el asistente de cada persona del equipo los lee antes de su siguiente tarea.

Funciona con **Claude Code, GitHub Copilot, Cursor, Windsurf, Codex, OpenCode y Antigravity**, también mezclados en un mismo equipo. No hay servidor ni cuenta.

**¿Todo tu equipo usa GitHub Copilot?** Entonces puede que te baste con [Copilot Memory](https://docs.github.com/en/copilot/concepts/agents/copilot-memory): comparte lo que Copilot aprende sobre un repositorio con todas las personas que pueden usarlo en él. OpenCastle es para equipos que combinan asistentes, o que quieren revisar una lección antes de que llegue a los demás y guardarla en Git.

## Mira primero tu propia cifra

Ejecuta esto en un repositorio donde ya uses un asistente. No hace falta configurar nada:

```bash
npx opencastle scan   # writes nothing, sends nothing, prints counts only
```

Responde con algo como `Claude Code holds 87 memories about this repo; 0 reached a teammate.` Lee lo que Claude Code, VS Code y Codex guardan en tu máquina y nunca muestra lo que dice un recuerdo. No escribe nada, no envía nada y solo muestra cifras. Cursor y Copilot Memory guardan los suyos en un servidor, así que no se cuentan.

[![opencastle scan en un proyecto de demostración: Claude Code guarda 5 recuerdos de este repositorio y ninguno ha llegado al equipo](../website/public/opencastle-demo.jpg)](https://www.opencastle.dev/opencastle-demo.mp4)

▶ **[Mira la demo](https://www.opencastle.dev/opencastle-demo.mp4)** (1:44, en inglés): de esa cifra a que el Cursor de otra persona del equipo sepa lo que aprendió Claude Code.

## Inicio rápido

Necesitas Node.js 22.5 o posterior y un repositorio Git.

```bash
npx opencastle init --dry-run   # shows every place it writes to, and writes nothing
npx opencastle init             # shows the same, asks once, and writes them
```

La primera línea muestra todos los sitios donde escribiría y no escribe nada. La segunda muestra lo mismo, pregunta una vez y lo escribe. Cada asistente recibe sus propios archivos: para Claude Code son unos 60, y para tres asistentes, unos 170. Súbelos al repositorio, como un lockfile:

| Para Claude Code | Qué es |
| --- | --- |
| `.opencastle/` | El origen de todo, para que lo edites: datos de tu proyecto, lecciones y ajustes |
| `CLAUDE.md` | Un bloque marcado debajo de tu propio texto, que se queda como está |
| `.claude/` | Agentes, skills y comandos. Un asistente solo carga uno cuando una tarea lo necesita |
| `.claude/settings.json` | Un hook. Al terminar una sesión ejecuta `opencastle promote memory`, que escribe las lecciones |
| `.mcp.json` | Servidores MCP para las herramientas que usas |

Después escribe `/oc:bootstrap-customizations` una vez en Claude Code o en Copilot Chat. Un agente completa lo que el código no podía decir. En un proyecto nuevo y vacío, déjalo para más adelante.

**¿Has cambiado de idea?** `npx opencastle uninstall` lo quita todo. Tus propios textos, reglas, skills y agentes se quedan, y lo que escribiste en `.opencastle/` se guarda en `.opencastle.removed/`.

**¿Prefieres que lo haga tu asistente?** Pégale esto. Primero te enseña la vista previa y espera tu confirmación:

> Set up OpenCastle in this repository by following https://www.opencastle.dev/llms.txt

El [recorrido guiado](../docs/quickstart.md) dura diez minutos y termina con el primer cambio hecho con OpenCastle.

## Cómo viaja una lección

1. **Tu agente aprende algo** y lo guarda como siempre.
2. **Se convierte en un archivo.** Al terminar la sesión, el hook de Claude Code o de VS Code escribe una lección en `.opencastle/lessons/`. Un recuerdo que tu asistente marcó como algo sobre ti se queda en tu máquina. Lee el resto antes de hacer commit, como leerías cualquier cambio.
3. **Tu equipo la revisa,** en el pull request, junto con el trabajo.
4. **Los agentes de todo el equipo la conocen.** Claude Code, Copilot, Cursor y Windsurf cargan las lecciones del equipo antes de cada tarea.

## Comandos

| Comando | Qué hace |
| --- | --- |
| `npx opencastle scan` | Cuenta lo que tus asistentes recuerdan de este repositorio y cuánto ha llegado a alguien más del equipo |
| `npx opencastle` | Dice en qué punto estás y qué ejecutar a continuación |
| `npx opencastle sync` | Vuelve a escribir los archivos de todos los asistentes después de que cambies `.opencastle/` |
| `npx opencastle sync --check` | Falla cuando un archivo ya no coincide con su origen. `npx opencastle ci` lo configura en GitHub |
| `npx opencastle add stripe` | Añade una integración: su skill y su servidor MCP. `add --list` muestra las 34 |
| `npx opencastle remove stripe` | La quita |
| `npx opencastle doctor` | Encuentra problemas de configuración y comprueba qué ejecutan tus servidores MCP |

[Todos los comandos y opciones](https://www.opencastle.dev/docs/cli/).

## Qué reciben tus asistentes

- **Datos de tu proyecto, sacados del código:** su stack con las versiones, sus comandos, rutas y modelos.
- **13 agentes** con un papel cada uno, como desarrollo, revisión o seguridad, y **18 skills**, como pruebas o accesibilidad. Recibes los que encajan con tu proyecto, y puedes dejar fuera cualquiera.
- **34 integraciones,** como Supabase, Stripe o Linear. `init` elige las que usa tu proyecto.
- **Un solo origen para todos los asistentes.** Cada uno recibe su propio formato, así que un equipo puede mezclarlos o cambiar de uno a otro.

Un asistente lee unos 3000 tokens de todo esto antes de cada tarea: las instrucciones y un índice del resto. `npx opencastle explain` muestra en qué consiste en tu proyecto.

## Para más de un repositorio

Una organización puede tener su estándar en un paquete de npm que todos los repositorios extienden: instrucciones, skills, agentes y una política sobre qué servidores MCP pueden ejecutarse. Un repositorio puede ser más estricto que ese estándar, nunca más laxo. Consulta [OpenCastle para equipos](https://www.opencastle.dev/docs/teams/).

## Más

- [Conceptos](https://www.opencastle.dev/docs/concepts/) y [solución de problemas](https://www.opencastle.dev/docs/troubleshooting/)
- [Contribuir](../CONTRIBUTING.md) y la [arquitectura](../ARCHITECTURE.md)
- [Avisar de una vulnerabilidad](../SECURITY.md) en privado

Licencia MIT, consulta [LICENSE](../LICENSE).
