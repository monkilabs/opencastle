import { existsSync, readFileSync } from 'node:fs'
import { dirname, join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..')
const read = (path: string): string => readFileSync(join(root, path), 'utf8')

/**
 * The README in English and in each language it is translated into, by the name its language bar shows. A change to the
 * English one's commands moves them in every translation. The prose of a translation may trail, and says that the
 * English one is current.
 */
const TRANSLATIONS = [
  { file: 'i18n/README.es.md', name: 'Español' },
  { file: 'i18n/README.pt-BR.md', name: 'Português (Brasil)' },
  { file: 'i18n/README.fr.md', name: 'Français' },
  { file: 'i18n/README.de.md', name: 'Deutsch' },
  { file: 'i18n/README.zh-CN.md', name: '简体中文' },
]
const READMES = [{ file: 'README.md', name: 'English' }, ...TRANSLATIONS]

/** Every language, this one's in bold, each other linked from where this one is. */
const bar = (own: string): string =>
  READMES.map(({ file, name }) => (file === own ? `**${name}**` : `[${name}](${relative(dirname(own), file)})`)).join(' · ')
const codeBlocks = (text: string): string[] => text.match(/^```[^\n]*\n[\s\S]*?^```$/gm) ?? []
/** The commands of a table's first column, which no translation changes. */
const commands = (text: string): string[] => [...text.matchAll(/^\| (`[^|]+`) \|/gm)].map((m) => m[1])
/** What a link or an image names, when it is a file here. */
const targets = (text: string): string[] =>
  [...text.matchAll(/\]\(([^)\s]+)\)|(?:src|href)="([^"]+)"/g)].map((m) => m[1] ?? m[2]).filter((t) => !/^(https?:|mailto:|#)/.test(t))

describe.each(READMES)('$file', ({ file }) => {
  it('has the language bar', () => {
    expect(read(file)).toContain(`\n${bar(file)}\n`)
  })

  it('links only to files that are there', () => {
    const files = targets(read(file))
    expect(files.length).toBeGreaterThan(0)
    for (const target of files) expect(existsSync(join(root, dirname(file), target.split('#')[0])), target).toBe(true)
  })

  it('has no link to a heading it does not have', () => {
    expect(read(file)).not.toMatch(/(?:\]\(|href=")#/)
  })
})

describe.each(TRANSLATIONS)('$file', ({ file }) => {
  it('has the English README’s code blocks, commands and badges as they are', () => {
    expect(codeBlocks(read(file))).toEqual(codeBlocks(read('README.md')))
    expect(commands(read(file))).toEqual(commands(read('README.md')))
    expect(read(file).match(/https:\/\/img\.shields\.io[^"]+/g)).toEqual(read('README.md').match(/https:\/\/img\.shields\.io[^"]+/g))
  })

  it('counts the agents, skills and integrations as the English README does', () => {
    const counts = (text: string): string[] => [...text.matchAll(/^- \*\*(\d+)|\*\*(\d+)/gm)].map((m) => m[1] ?? m[2])
    expect(counts(read(file))).toEqual(counts(read('README.md')))
    expect(counts(read(file)).length).toBeGreaterThan(2)
  })

  it('says it is a translation of the English README, which is current', () => {
    expect(read(file)).toMatch(/^\*.*\]\(\.\.\/README\.md\).*\*$/m)
  })
})
