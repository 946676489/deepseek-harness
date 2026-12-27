/**
 * The whitelist tier: the default preset table carries `whitelist`, and the
 * service persists approved command names under the DSH home. Persistence is
 * global (one file per harness home, shared across sessions), matching parses
 * the command text into argument-less names and requires every name of a call
 * (including each command of an `&&` chain), and an unusable file warns and
 * starts empty instead of failing the load.
 */
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import {
  mountAgentLoopTestDependencies, mountAgentLoopTestHarness,
} from '@deepseek-ai/dsh-agent-loop-testkit'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import PermissionPresetService from '@deepseek-ai/dsh-permission-presets'
import { WHITELIST_PRESET } from '../src/whitelist.ts'

/** The persisted whitelist file name under the harness home. */
const WHITELIST_FILE = 'permission-whitelist.json'

/** The whitelist file inside the current temporary harness home. */
function whitelistFile(): string {
  return join(home, WHITELIST_FILE)
}

/** Read the persisted whitelist file back as parsed JSON. */
function persisted(): unknown {
  return JSON.parse(readFileSync(whitelistFile(), 'utf8'))
}

let home: string

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), 'dsh-permission-whitelist-'))
  vi.stubEnv('DSH_HOME', home)
})

afterEach(() => {
  rmSync(home, { recursive: true, force: true })
  vi.unstubAllEnvs()
})

/** Mount the service over the agent-loop test dependencies. */
async function mounted(options: { config?: NonNullable<Parameters<typeof PermissionPresetService.Config>[0]> } = {}): Promise<Context> {
  const ctx = new Context()
  onTestFinished(() => ctx.fiber.dispose())
  await mountAgentLoopTestDependencies(ctx)
  await mountAgentLoopTestHarness(ctx)
  ctx.provide('shell', {
    sandboxMode: 'workspace-write',
    resolve() { throw new Error('whitelist tests do not execute bash') },
    run() { throw new Error('whitelist tests do not execute bash') },
    start() { throw new Error('whitelist tests do not execute bash') },
  })
  ctx.provide('approval', { config: { policy: 'ask' } })
  await ctx.plugin(PermissionPresetService, options.config ?? {})
  return ctx
}

/** Mount with a logger.warn spy installed before the service reads the file. */
async function mountedWithWarnSpy() {
  const ctx = new Context()
  onTestFinished(() => ctx.fiber.dispose())
  await mountAgentLoopTestDependencies(ctx)
  await mountAgentLoopTestHarness(ctx)
  ctx.provide('shell', {
    sandboxMode: 'workspace-write',
    resolve() { throw new Error('whitelist tests do not execute bash') },
    run() { throw new Error('whitelist tests do not execute bash') },
    start() { throw new Error('whitelist tests do not execute bash') },
  })
  ctx.provide('approval', { config: { policy: 'ask' } })
  const warned = vi.spyOn(ctx.logger, 'warn')
  await ctx.plugin(PermissionPresetService, {})
  return { ctx, warned }
}

describe('the whitelist preset entry', () => {
  it('ships in the default table as workspace-write confinement with ask approval', async () => {
    const ctx = await mounted()
    expect(ctx.permissionPresets.names).toContain(WHITELIST_PRESET)
    expect(ctx.permissionPresets.resolve(WHITELIST_PRESET)).toMatchObject({
      sandbox: 'workspace-write', approval: 'ask',
    })
    expect(ctx.permissionPresets.optionOf(WHITELIST_PRESET)).toMatchObject({
      value: WHITELIST_PRESET, name: WHITELIST_PRESET,
    })
  })
})

describe('command whitelist storage', () => {
  it('addWhitelistCommand persists the argument-less command name under the DSH home', async () => {
    const ctx = await mounted()
    ctx.permissionPresets.addWhitelistCommand('echo hi')
    expect(persisted()).toEqual({ commands: ['echo'] })
    expect(ctx.permissionPresets.whitelistEntries()).toEqual(['echo'])
    expect(ctx.permissionPresets.whitelistMatches('echo hi')).toBe(true)
    // Arguments do not participate: any argument text still matches.
    expect(ctx.permissionPresets.whitelistMatches('echo hi there')).toBe(true)
    expect(ctx.permissionPresets.whitelistMatches('printf hi')).toBe(false)
  })

  it('an && chain passes only when every command name is whitelisted', async () => {
    const ctx = await mounted()
    ctx.permissionPresets.addWhitelistCommand('rm -rf build')
    ctx.permissionPresets.addWhitelistCommand('echo done')
    expect(ctx.permissionPresets.whitelistMatches('rm -rf build && echo done')).toBe(true)
    expect(ctx.permissionPresets.whitelistMatches('rm -rf build && cat build.log')).toBe(false)
    expect(ctx.permissionPresets.whitelistMatches('cat build.log && echo done')).toBe(false)
    // Pipelines and semicolons carry the same rule.
    ctx.permissionPresets.addWhitelistCommand('ls -la')
    expect(ctx.permissionPresets.whitelistMatches('ls -la | wc -l')).toBe(false)
    ctx.permissionPresets.addWhitelistCommand('wc -l')
    expect(ctx.permissionPresets.whitelistMatches('ls -la | wc -l')).toBe(true)
    expect(ctx.permissionPresets.whitelistMatches('ls -la; rm -rf tmp')).toBe(true)
    expect(ctx.permissionPresets.whitelistMatches('ls -la; cat tmp')).toBe(false)
  })

  it('wrapper commands and assignment prefixes match the command they run', async () => {
    const ctx = await mounted()
    ctx.permissionPresets.addWhitelistCommand('git status')
    expect(ctx.permissionPresets.whitelistEntries()).toEqual(['git'])
    expect(ctx.permissionPresets.whitelistMatches('sudo git status')).toBe(true)
    expect(ctx.permissionPresets.whitelistMatches('CI=1 git status')).toBe(true)
    expect(ctx.permissionPresets.whitelistMatches('sudo -u liu git status')).toBe(true)
    // Name-level matching: any git command passes once `git` is whitelisted.
    expect(ctx.permissionPresets.whitelistMatches('git pull')).toBe(true)
    expect(ctx.permissionPresets.whitelistMatches('ls x')).toBe(false)
    // Control structures contribute the commands they contain, not their keywords.
    ctx.permissionPresets.addWhitelistCommand('for f in *; do echo $f; done')
    expect(ctx.permissionPresets.whitelistEntries()).toEqual(['git', 'echo'])
    expect(ctx.permissionPresets.whitelistMatches('for f in a b; do echo $f; done')).toBe(true)
    expect(ctx.permissionPresets.whitelistMatches('if true; then echo x; fi')).toBe(true)
    expect(ctx.permissionPresets.whitelistMatches('rm -rf tmp')).toBe(false)
  })

  it('a fresh service instance restores the persisted list from the same home', async () => {
    const first = await mounted()
    first.permissionPresets.addWhitelistCommand('echo one')
    first.permissionPresets.addWhitelistCommand('printf "a\\nb\\n"')
    await first.fiber.dispose()

    const second = await mounted()
    expect(second.permissionPresets.whitelistEntries()).toEqual(['echo', 'printf'])
    expect(second.permissionPresets.whitelistMatches('echo one')).toBe(true)
    expect(second.permissionPresets.whitelistMatches('printf "a\\nb\\n"')).toBe(true)
    expect(second.permissionPresets.whitelistMatches('ls two')).toBe(false)
  })

  it('newline-separated lines contribute every name and the working directory does not participate', async () => {
    const ctx = await mounted()
    const multiline = 'echo one\necho two'
    ctx.permissionPresets.addWhitelistCommand(multiline)
    expect(ctx.permissionPresets.whitelistEntries()).toEqual(['echo'])
    expect(ctx.permissionPresets.whitelistMatches(multiline)).toBe(true)
    expect(ctx.permissionPresets.whitelistMatches('echo one')).toBe(true)
    expect(ctx.permissionPresets.whitelistMatches('echo three')).toBe(true)
    expect(ctx.permissionPresets.whitelistMatches(`printf one\n${multiline}`)).toBe(false)
    // cwd is not part of the identity: the same text matches from any directory.
    const before = process.cwd()
    try {
      process.chdir(home)
      expect(ctx.permissionPresets.whitelistMatches(multiline)).toBe(true)
    } finally {
      process.chdir(before)
    }
  })

  it('whitelistCandidatesFor reports the un-whitelisted names in order', async () => {
    const ctx = await mounted()
    ctx.permissionPresets.addWhitelistCommand('echo hi')
    expect(ctx.permissionPresets.whitelistCandidatesFor('echo hi && ls -la && rm -rf tmp')).toEqual(['ls', 'rm'])
    expect(ctx.permissionPresets.whitelistCandidatesFor('echo hi')).toEqual([])
  })

  it('addWhitelistCommands records a user-selected set of names', async () => {
    const ctx = await mounted()
    ctx.permissionPresets.addWhitelistCommands(['git', 'ls'])
    expect(persisted()).toEqual({ commands: ['git', 'ls'] })
    expect(ctx.permissionPresets.whitelistMatches('git status && ls -la')).toBe(true)
    expect(ctx.permissionPresets.whitelistMatches('git status && rm x')).toBe(false)
  })

  it('a legacy exact-text file is normalized to command names on load', async () => {
    writeFileSync(whitelistFile(), JSON.stringify({ commands: ['rm -rf build', 'echo hi'] }), 'utf8')
    const ctx = await mounted()
    expect(ctx.permissionPresets.whitelistEntries()).toEqual(['rm', 'echo'])
    expect(ctx.permissionPresets.whitelistMatches('rm -rf tmp')).toBe(true)
    expect(ctx.permissionPresets.whitelistMatches('echo hi')).toBe(true)
    expect(ctx.permissionPresets.whitelistMatches('ls tmp')).toBe(false)
  })

  it('removeWhitelistCommand drops the entry and rewrites the file', async () => {
    const ctx = await mounted()
    ctx.permissionPresets.addWhitelistCommand('echo keep')
    ctx.permissionPresets.addWhitelistCommand('ls drop')
    expect(persisted()).toEqual({ commands: ['echo', 'ls'] })

    ctx.permissionPresets.removeWhitelistCommand('ls')
    expect(persisted()).toEqual({ commands: ['echo'] })
    expect(ctx.permissionPresets.whitelistMatches('ls anything')).toBe(false)
    expect(ctx.permissionPresets.whitelistMatches('echo keep')).toBe(true)

    // Removing an absent entry is a no-op on both the list and the file.
    ctx.permissionPresets.removeWhitelistCommand('echo never-added')
    expect(persisted()).toEqual({ commands: ['echo'] })
  })

  it('a missing whitelist file starts empty without a warning', async () => {
    const { ctx, warned } = await mountedWithWarnSpy()
    expect(ctx.permissionPresets.whitelistEntries()).toEqual([])
    expect(warned).not.toHaveBeenCalledWith(expect.stringContaining('whitelist'))
  })

  it('an unusable whitelist file warns and starts empty', async () => {
    writeFileSync(whitelistFile(), '{ not json', 'utf8')
    const { ctx, warned } = await mountedWithWarnSpy()
    expect(ctx.permissionPresets.whitelistEntries()).toEqual([])
    expect(warned).toHaveBeenCalledWith(expect.stringContaining('command whitelist unusable, starting empty'))

    // A schema violation (commands is not a string array) fails the same way.
    rmSync(whitelistFile())
    writeFileSync(whitelistFile(), JSON.stringify({ commands: [42] }), 'utf8')
    const second = await mountedWithWarnSpy()
    expect(second.ctx.permissionPresets.whitelistEntries()).toEqual([])
    expect(second.warned).toHaveBeenCalledWith(expect.stringContaining('command whitelist unusable, starting empty'))
  })
})
