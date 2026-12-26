/**
 * KEYLESS functional proof over the REAL confinement: the bwrap backend confines
 * underneath the REAL `SandboxBashExecutor` and the REAL ToolBash dispatch.
 * Under the `whitelist` preset a whitelisted command skips the
 * sandbox entirely and lands a write beside the workspace with no approval; an
 * unmatched command stays confined; another preset stays confined even when the
 * command is whitelisted; and an `allowed-whitelist` approval escalates the call
 * and persists the command so the next identical call passes through untouched.
 * Self-skips when the bwrap binary is absent (the Landlock launcher needs a
 * static-musl build CI produces; both backends confine the same way).
 */
import { spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import { createLiveSession, provideWorkingDirectoryFixture } from '@deepseek-ai/dsh-agent-loop-testkit'
import { executeToolFixture } from '@deepseek-ai/dsh-tool-testkit'
import { brandString } from '@deepseek-ai/dsh-brand'
import type { ToolCallId } from '@deepseek-ai/dsh-llm'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type { SessionId } from '@deepseek-ai/dsh-session'
import type { ApprovalOutcome } from '@deepseek-ai/dsh-user-approval'
import AgentRegistry from '@deepseek-ai/dsh-agent'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import ToolRuntime from '@deepseek-ai/dsh-tools'
import * as NativeToolRegistry from '@deepseek-ai/dsh-tool-registry-native'
import SessionStore from '@deepseek-ai/dsh-session-store'
import LocalJobRegistry from '@deepseek-ai/dsh-jobs-local'
import * as ToolJobs from '@deepseek-ai/dsh-tool-jobs'
import ApprovalService from '@deepseek-ai/dsh-user-approval'
import LocalSandboxProvider from '@deepseek-ai/dsh-sandbox-local'
import SandboxPolicyService from '@deepseek-ai/dsh-sandbox-policy'
import { SandboxBashExecutor } from '@deepseek-ai/dsh-bash-sandbox'
import LocalSubprocessRuntime from '@deepseek-ai/dsh-subprocess-local'
import PersistedSessionDataService from '@deepseek-ai/dsh-session-data-persisted'
import SessionProjectionRegistry from '@deepseek-ai/dsh-session-projection'
import PermissionPresetService from '@deepseek-ai/dsh-permission-presets'
import * as ToolBash from '@deepseek-ai/dsh-tool-bash'
import * as BashEnvPlugin from '@deepseek-ai/dsh-shell-env'

const bwrapAvailable = spawnSync('bwrap', ['--version'], { timeout: 5_000 }).status === 0

const tempDirs: string[] = []

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-whitelist-e2e-'))
  tempDirs.push(dir)
  return dir
}

let ctx: Context | undefined
let previousDshHome: string | undefined
let hadDshHome = false

afterEach(async () => {
  await ctx?.fiber.dispose()
  ctx = undefined
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true })
  if (hadDshHome) {
    if (previousDshHome === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = previousDshHome
  }
  hadDshHome = false
  previousDshHome = undefined
})

/**
 * Full harness over the REAL confinement: bwrap forced off so the Landlock-run
 * launcher confines, with the permission service mounted before the bash tool so
 * the tool's optional `ctx.get('permissionPresets')` resolves to the real one.
 */
async function harness(workspace: string, preset: string | undefined): Promise<Agent> {
  const context = new Context()
  ctx = context
  hadDshHome = true
  previousDshHome = process.env.DSH_HOME
  process.env.DSH_HOME = tempDir()
  provideWorkingDirectoryFixture(context)
  await context.plugin(SessionStore)
  await context.plugin(PersistedSessionDataService)
  await context.plugin(SessionProjectionRegistry)
  await context.plugin(SystemPrompt)
  await context.plugin(ToolRuntime)
  await context.plugin(NativeToolRegistry)
  await context.plugin(AgentRegistry)
  await context.plugin(LocalJobRegistry)
  await context.plugin(ToolJobs)
  await context.plugin(LocalSubprocessRuntime)
  await context.plugin(BashEnvPlugin)
  await context.plugin(LocalSandboxProvider, {})
  await context.plugin(SandboxBashExecutor, { cwd: workspace, timeoutMs: 30_000 })
  await context.plugin(SandboxPolicyService, { mode: 'workspace-write', workspaceRoot: workspace })
  await context.plugin(ApprovalService)
  await context.plugin(PermissionPresetService, { defaultPreset: 'workspace-write' })
  await context.plugin(ToolBash)
  const id = brandString<SessionId>(`whitelist-e2e-${tempDirs.length}-${Math.random().toString(36).slice(2)}`)
  const session = await createLiveSession(context, { id })
  session.append('turn/start', { turn: 1 })
  if (preset !== undefined) context.permissionPresets.set(session, preset)
  return { id, ctx: context.plugin(() => {}).ctx, session } as Agent
}

let callCounter = 0

/** Dispatch one bash call through the real tool registry. */
async function callBash(context: Context, agent: Agent, args: Record<string, unknown>): Promise<unknown> {
  return executeToolFixture(context, {
    signal: new AbortController().signal,
    callId: brandString<ToolCallId>(`whitelist-e2e-call-${++callCounter}`),
    name: 'bash',
    arguments: args,
    agent,
  })
}

describe.skipIf(!bwrapAvailable)('tool-bash: whitelist passthrough under real confinement', () => {
  it('runs a whitelisted command outside the sandbox with no approval under the whitelist preset', async () => {
    const workspace = tempDir()
    const outside = tempDir()
    const agent = await harness(workspace, 'whitelist')
    ctx!.permissionPresets.addWhitelistCommand(`printf trusted > ${outside}/trusted.txt`)
    const result = await callBash(ctx!, agent, { command: `printf trusted > ${outside}/trusted.txt` }) as { content?: Array<{ text?: string }> }
    expect(existsSync(join(outside, 'trusted.txt'))).toBe(true)
    expect(result).toBeDefined()
  })

  it('keeps an unmatched command confined under the whitelist preset', async () => {
    const workspace = tempDir()
    const outside = tempDir()
    const agent = await harness(workspace, 'whitelist')
    const result = await callBash(ctx!, agent, { command: `printf denied > ${outside}/denied.txt` }) as { content?: Array<{ text?: string }> }
    expect(existsSync(join(outside, 'denied.txt'))).toBe(false)
    expect(result).toBeDefined()
  })

  it('stays confined for a whitelisted command under another preset', async () => {
    const workspace = tempDir()
    const outside = tempDir()
    const agent = await harness(workspace, 'workspace-write')
    ctx!.permissionPresets.addWhitelistCommand(`printf trusted > ${outside}/trusted.txt`)
    await callBash(ctx!, agent, { command: `printf trusted > ${outside}/trusted.txt` })
    expect(existsSync(join(outside, 'trusted.txt'))).toBe(false)
  })

  it('records the command on an allowed-whitelist approval and passes the next identical call through', async () => {
    const workspace = tempDir()
    const outside = tempDir()
    const agent = await harness(workspace, 'workspace-write')
    const command = `printf approved > ${outside}/approved.txt`
    let answers = 0
    const outcome: ApprovalOutcome = 'allowed-whitelist'
    ctx!.on('approval/request', () => {
      answers += 1
      return Promise.resolve(outcome)
    })
    await callBash(ctx!, agent, { command, sandbox_permissions: 'danger-full-access', justification: 'the write lands beside the workspace' })
    expect(answers).toBe(1)
    expect(existsSync(join(outside, 'approved.txt'))).toBe(true)
    expect(ctx!.permissionPresets.whitelistMatches(command)).toBe(true)
    await callBash(ctx!, agent, { command })
    expect(answers).toBe(1)
    expect(existsSync(join(outside, 'approved.txt'))).toBe(true)
  })
})
