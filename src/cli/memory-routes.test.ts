import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { INDEX_MARKER } from './lessons.js'
import { recordedIn, routeMemory, throughLink, type MemoryRoute } from './memory-routes.js'
import { memoryKey, readMemoryDir } from './memory-sources.js'

/** A folder of checkouts, as one person keeps them: `web` is where the session started. */
describe('which repository a memory goes to', () => {
  let root: string
  let src: string
  let web: string

  const write = (path: string, text: string): void => {
    mkdirSync(dirname(path), { recursive: true })
    writeFileSync(path, text)
  }
  const checkout = (dir: string, origin?: string): string => {
    mkdirSync(dir, { recursive: true })
    execFileSync('git', ['init', '-q', dir])
    if (origin) execFileSync('git', ['-C', dir, 'remote', 'add', 'origin', origin])
    return dir
  }
  const project = (dir: string, origin?: string): string => {
    checkout(dir, origin)
    write(join(dir, '.opencastle', 'manifest.json'), JSON.stringify({ ides: ['claude-code'] }))
    return dir
  }
  const route = (repository: string | undefined, from = web): MemoryRoute => routeMemory({ repository }, from)
  const why = (r: MemoryRoute): string => (r.kind === 'held' ? r.why : `not held: ${JSON.stringify(r)}`)

  beforeEach(() => {
    root = realpathSync.native(mkdtempSync(join(tmpdir(), 'oc-routes-')))
    vi.stubEnv('HOME', root)
    src = join(root, 'src')
    web = project(join(src, 'web'), 'git@git.example.com:acme/web.git')
  })
  afterEach(() => {
    vi.unstubAllEnvs()
    rmSync(root, { recursive: true, force: true })
  })

  it('stays here when it names no repository, or this one by folder, name or owner', () => {
    for (const name of [undefined, '', 'web', 'acme/web', 'Acme/Web']) expect(route(name), String(name)).toEqual({ kind: 'here' })
  })

  it('stays here when this checkout’s folder has another name than its repository', () => {
    const renamed = project(join(src, 'storefront'), 'https://git.example.com/acme/shop')
    expect(route('shop', renamed)).toEqual({ kind: 'here' })
    expect(route('storefront', renamed)).toEqual({ kind: 'here' })
  })

  it('goes to the checkout beside this one, by folder or by owner and name', () => {
    const api = project(join(src, 'api'), 'https://git.example.com/acme/api.git')
    expect(route('api')).toEqual({ kind: 'there', repository: 'api', root: api })
    expect(route('acme/api')).toEqual({ kind: 'there', repository: 'acme/api', root: api })
  })

  it('goes there from a worktree of this repository too, wherever the worktree is', () => {
    const api = project(join(src, 'api'))
    execFileSync('git', ['-C', web, '-c', 'user.name=t', '-c', 'user.email=t@example.com', 'commit', '-q', '--allow-empty', '-m', 'one'])
    const elsewhere = join(root, 'tmp', 'web-fix')
    const beside = join(src, 'web-fix')
    execFileSync('git', ['-C', web, 'worktree', 'add', '-q', '-b', 'a', elsewhere])
    execFileSync('git', ['-C', web, 'worktree', 'add', '-q', '-b', 'b', beside])
    expect(route('api', elsewhere)).toEqual({ kind: 'there', repository: 'api', root: api })
    expect(route('web', elsewhere)).toEqual({ kind: 'here' })
    // Named by a worktree's folder, it is still this repository.
    expect(route('web-fix')).toEqual({ kind: 'here' })
  })

  it('is held back when the folder is a worktree of another repository, or part of one', () => {
    const api = project(join(src, 'api'))
    execFileSync('git', ['-C', api, '-c', 'user.name=t', '-c', 'user.email=t@example.com', 'commit', '-q', '--allow-empty', '-m', 'one'])
    execFileSync('git', ['-C', api, 'worktree', 'add', '-q', '-b', 'a', join(src, 'api-fix')])
    write(join(src, 'api-fix', '.opencastle', 'manifest.json'), '{}')
    expect(why(route('api-fix'))).toBe('~/src/api-fix is part of ~/src/api: name that repository instead')
  })

  it('is held back when there is no such checkout, and says how to route it', () => {
    expect(why(route('api'))).toBe(
      'there is no ~/src/api: if its checkout is somewhere else, run npx opencastle promote memory --from <this memory file> there',
    )
  })

  it('is held back when the checkout is not an OpenCastle project', () => {
    checkout(join(src, 'api'))
    mkdirSync(join(src, 'notes', '.opencastle'), { recursive: true })
    expect(why(route('api'))).toContain('~/src/api is not set up with OpenCastle')
    expect(why(route('notes'))).toContain('~/src/notes is not set up with OpenCastle')
  })

  it('is held back when the folder is another owner’s repository, or its owner cannot be told', () => {
    project(join(src, 'api'), 'git@git.example.com:other/api.git')
    project(join(src, 'local'))
    expect(why(route('acme/api'))).toBe('~/src/api is a checkout of other/api, not of acme/api')
    expect(why(route('acme/local'))).toBe('~/src/local is a checkout with no origin, not of acme/local')
    expect(why(route('other/web'))).toBe('~/src/web is a checkout of acme/web, not of other/web')
  })

  it('is held back when the name means both this repository and the folder beside it', () => {
    const renamed = project(join(src, 'storefront'), 'git@git.example.com:acme/api.git')
    project(join(src, 'api'), 'git@git.example.com:other/api.git')
    expect(why(route('api', renamed))).toBe('both this repository and ~/src/api go by that name: write it as owner/api')
    expect(route('acme/api', renamed)).toEqual({ kind: 'here' })
  })

  it('takes a second clone of this repository for this repository', () => {
    const second = project(join(src, 'web-2'), 'https://git.example.com/acme/web')
    expect(route('web-2')).toEqual({ kind: 'here' })
    expect(route('web', second)).toEqual({ kind: 'here' })
  })

  it('never follows a path, though a project is at the end of it', () => {
    const outside = project(join(root, 'elsewhere', 'api'))
    project(join(src, 'api'))
    for (const path of ['../elsewhere/api', '../src/api', './api', outside, '~/elsewhere/api', '..', '.', 'api/', 'a/b/api', 'api/..', '..\\api', 'api\n', 'file:///api']) {
      const r = route(path)
      expect(r.kind, path).toBe('held')
      expect(why(r)).toContain('that is not the name of one repository')
    }
  })

  it('is held back when the folder, or anything a lesson rewrites in it, is a link', () => {
    symlinkSync(project(join(root, 'elsewhere', 'api')), join(src, 'api'))
    expect(why(route('api'))).toContain('~/src/api is a link, which is not followed')

    for (const [name, rel, target] of [
      ['a', '.opencastle/lessons', join(root, 'elsewhere')],
      ['b', '.opencastle/LESSONS-LEARNED.md', join(root, '.zshrc')],
      ['c', '.claude', join(root, 'elsewhere')],
    ]) {
      symlinkSync(target, join(project(join(src, name)), rel))
      expect(why(route(name))).toMatch(/is, or is inside, a link, which is not followed/)
    }
  })

  it('is held back while the other repository keeps its lessons in the old single file, which only its own sync should convert', () => {
    const api = project(join(src, 'api'))
    write(join(api, '.opencastle', 'LESSONS-LEARNED.md'), '# Lessons\n\n### LES-001: Quote paths\n')
    expect(why(route('api'))).toBe('~/src/api still keeps its lessons in one file: run npx opencastle sync there first')
    write(join(api, '.opencastle', 'LESSONS-LEARNED.md'), `${INDEX_MARKER}\n`)
    expect(route('api').kind).toBe('there')
  })

  it('finds a link at any depth, dangling ones included', () => {
    mkdirSync(join(web, 'a', 'b'), { recursive: true })
    symlinkSync(join(root, 'nowhere'), join(web, 'a', 'b', 'c'))
    expect(throughLink(web, 'a/b/c')).toBe(true)
    expect(throughLink(web, 'a/b/c/d.md')).toBe(true)
    expect(throughLink(web, 'a/b/d.md')).toBe(false)
    expect(throughLink(web, 'x/y/z')).toBe(false)
  })

  describe('as the frontmatter gives it', () => {
    const read = (frontmatter: string): string | undefined => {
      const store = join(root, 'store')
      write(join(store, 'note.md'), `---\n${frontmatter}\n---\n\nThe body.\n`)
      return readMemoryDir(store, 'Claude Code').candidates[0].repository
    }

    it('reads the field at the top or under metadata, and nothing from the prose', () => {
      expect(read('repository: api')).toBe('api')
      expect(read('name: x\nmetadata:\n  type: project\n  repository: acme/api')).toBe('acme/api')
      expect(read('description: "In the api repository, build with pnpm"')).toBeUndefined()
      expect(read('repository:')).toBeUndefined()
    })

    it('holds back a memory naming several repositories, rather than choose one', () => {
      project(join(src, 'api'))
      const several = read('repository: [api, web]')
      expect(several).toBe('["api","web"]')
      expect(why(route(several))).toContain('that is not the name of one repository')
    })

    it('still sees the field when the rest is not valid YAML, so the memory does not land here', () => {
      expect(read('type: project\ndescription: api: build with pnpm: always\nrepository: "api"')).toBe('api')
      expect(read('type: project\ndescription: api: build with pnpm: always')).toBeUndefined()
    })
  })

  describe('whose memory it is, when its frontmatter is not valid YAML', () => {
    const unreadable = 'its frontmatter cannot be read, so it may be about you: correct the frontmatter to share it'
    /** Why the one memory in the store is left out, or its title when it is not. */
    const outcome = (text: string): string => {
      const store = join(root, 'store')
      write(join(store, 'note.md'), text)
      const { candidates, skipped } = readMemoryDir(store, 'Claude Code')
      expect(candidates.length + skipped.length).toBe(1)
      return skipped[0]?.[1] ?? `shared: ${candidates[0].title}`
    }
    const withMeta = (frontmatter: string): string => outcome(`---\n${frontmatter}\n---\n\nPrefers tabs.\n`)

    it('keeps back one about the user', () => {
      expect(withMeta('type: user\ndescription: Note: prefers tabs')).toBe('about you, not the project')
      expect(withMeta('description: Note: prefers tabs\nmetadata:\n  node_type: memory\n  type: "user"')).toBe('about you, not the project')
    })

    it('still shares one that says it is the project’s', () => {
      expect(withMeta('type: feedback\ndescription: Note: use tabs')).toBe('shared: Note')
    })

    it('keeps back one whose type it cannot find', () => {
      expect(withMeta('description: Note: prefers tabs')).toBe(unreadable)
      expect(withMeta('description: Note: prefers tabs\ntype:')).toBe(unreadable)
      // YAML, and no field in it.
      expect(withMeta('description: Of him: prefers tabs, type: feedback')).toBe(unreadable)
      expect(withMeta('prefers tabs')).toBe(unreadable)
      expect(withMeta('- prefers tabs')).toBe(unreadable)
    })

    it('keeps back one that says it is the user’s in YAML that gives it no type', () => {
      for (const meta of ['type:user', 'name:tabs\ntype:user', '- type: user', 'Type: user', 'metadata:\n  - type: user', 'metadata: [{type: user}]', 'type: project\nmetadata: {type: user}', 'description: |\n  Prefers tabs.\n  type: user', 'description: Note: prefers tabs\nmetadata: {type: user}', '"type": user\ndescription: Note: a\n  type: project', 'metadata: {type: user}\ndescription: Note: a\n  type: project']) {
        expect(withMeta(meta), meta).toBe('about you, not the project')
      }
    })

    it('is not talked round by a line of the description that looks like a type', () => {
      expect(withMeta('description: Note: prefers\n  type: project\ntype: user')).toBe('about you, not the project')
    })

    it('keeps back one whose frontmatter never ends, or opens in a way it does not know', () => {
      expect(outcome('---\ntype: user\ndescription: prefers tabs\n\nPrefers tabs.\n')).toBe(unreadable)
      expect(outcome('---yaml\ntype: user\n---\n\nPrefers tabs.\n')).toBe(unreadable)
      expect(outcome('---\rtype: user\r---\r\rPrefers tabs.\r')).toBe(unreadable)
    })

    it('reads frontmatter below a blank line, or opened with a space after the dashes', () => {
      expect(outcome('\n---\ntype: user\n---\n\nPrefers tabs.\n')).toBe('about you, not the project')
      expect(outcome('\ufeff---\ntype: user\n---\n\nPrefers tabs.\n')).toBe('about you, not the project')
      expect(outcome('--- \ntype: user\n---\n\nPrefers tabs.\n')).toBe('about you, not the project')
    })

    it('does not take a type that is not one name for none', () => {
      expect(withMeta('type: [user]')).toBe('a ["user"] memory')
    })

    it('still shares a memory with no type, or with no frontmatter at all', () => {
      expect(withMeta('description: Use tabs')).toBe('shared: Use tabs')
      expect(withMeta('description: Use tabs\ntype:')).toBe('shared: Use tabs')
      expect(withMeta('# nothing set')).toBe('shared: Note')
      // A type in the text of a field, or of something else, is not the memory's.
      expect(withMeta('description: |\n  Errors are JSON.\n  Type: application/problem+json')).toBe('shared: Errors are JSON. Type: application/problem+json')
      expect(withMeta('description: Use tabs\napi:\n  type: rest')).toBe('shared: Use tabs')
      expect(outcome('# Use tabs\n\nNot spaces.\n')).toBe('shared: Use tabs')
    })
  })

  describe('what its lesson records', () => {
    const memory = { label: 'build.md', title: 'Build', body: 'Text.', source: 'claude-code-memory:build.md#aaaaaaaaaaaa' }

    it('is the plain source for a memory that names no repository, and for one in the repository’s own store', () => {
      expect(recordedIn(web, memory, join(root, 'store'), false)).toBe(memory)
      const named = { ...memory, repository: 'web' }
      expect(recordedIn(web, named, join(root, 'store'), true)).toBe(named)
    })

    it('carries the store it came from otherwise, the same one each time', () => {
      const named = { ...memory, repository: 'api' }
      const one = recordedIn(web, named, join(root, 'store'), false)
      expect(one.source).toMatch(/^claude-code-memory:[0-9a-f]{12}\/build\.md#aaaaaaaaaaaa$/)
      expect(one.before).toBe(memory.source)
      expect(recordedIn(web, named, join(root, 'store'), false).source).toBe(one.source)
      expect(memoryKey(recordedIn(web, named, join(root, 'other'), false).source)).not.toBe(memoryKey(one.source))
    })
  })
})
