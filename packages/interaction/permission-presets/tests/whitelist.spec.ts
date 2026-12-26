/**
 * The whitelist tier: the default preset table carries `whitelist`, and the
 * service persists approved command texts under the DSH home. Persistence is
 * global (one file per harness home, shared across sessions), matching is the
 * exact full command text with newlines, and an unusable file warns and starts
 * empty instead of failing the load.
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
  it('addWhitelistCommand persists the exact command text under the DSH home', async () => {
    const ctx = await mounted()
    ctx.permissionPresets.addWhitelistCommand('echo hi')
    expect(persisted()).toEqual({ commands: ['echo hi'] })
    expect(ctx.permissionPresets.whitelistEntries()).toEqual(['echo hi'])
    expect(ctx.permissionPresets.whitelistMatches('echo hi')).toBe(true)
    expect(ctx.permissionPresets.whitelistMatches('echo hi ')).toBe(false)
  })

  it('a fresh service instance restores the persisted list from the same home', async () => {
    const first = await mounted()
    first.permissionPresets.addWhitelistCommand('echo one')
    first.permissionPresets.addWhitelistCommand('printf "a\\nb\\n"')
    await first.fiber.dispose()

    const second = await mounted()
    expect(second.permissionPresets.whitelistEntries()).toEqual(['echo one', 'printf "a\\nb\\n"'])
    expect(second.permissionPresets.whitelistMatches('echo one')).toBe(true)
    expect(second.permissionPresets.whitelistMatches('printf "a\\nb\\n"')).toBe(true)
    expect(second.permissionPresets.whitelistMatches('echo two')).toBe(false)
  })

  it('matching is the exact full text including newlines, and the working directory does not participate', async () => {
    const ctx = await mounted()
    const multiline = 'echo one\necho two'
    ctx.permissionPresets.addWhitelistCommand(multiline)
    expect(ctx.permissionPresets.whitelistMatches(multiline)).toBe(true)
    // A prefix, a suffix newline, and a whitespace variant are different texts.
    expect(ctx.permissionPresets.whitelistMatches('echo one')).toBe(false)
    expect(ctx.permissionPresets.whitelistMatches(`${multiline}\n`)).toBe(false)
    expect(ctx.permissionPresets.whitelistMatches(' echo one\necho two')).toBe(false)
    // cwd is not part of the identity: the same text matches from any directory.
    const before = process.cwd()
    try {
      process.chdir(home)
      expect(ctx.permissionPresets.whitelistMatches(multiline)).toBe(true)
    } finally {
      process.chdir(before)
    }
  })

  it('removeWhitelistCommand drops the entry and rewrites the file', async () => {
    const ctx = await mounted()
    ctx.permissionPresets.addWhitelistCommand('echo keep')
    ctx.permissionPresets.addWhitelistCommand('echo drop')
    expect(persisted()).toEqual({ commands: ['echo keep', 'echo drop'] })

    ctx.permissionPresets.removeWhitelistCommand('echo drop')
    expect(persisted()).toEqual({ commands: ['echo keep'] })
    expect(ctx.permissionPresets.whitelistMatches('echo drop')).toBe(false)
    expect(ctx.permissionPresets.whitelistMatches('echo keep')).toBe(true)

    // Removing an absent entry is a no-op on both the list and the file.
    ctx.permissionPresets.removeWhitelistCommand('echo never-added')
    expect(persisted()).toEqual({ commands: ['echo keep'] })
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
