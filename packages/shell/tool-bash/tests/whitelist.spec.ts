/**
 * Whitelist-tier passthrough for the bash tool: when the session runs the
 * `whitelist` preset and every command name the text parses to is on the
 * persisted whitelist, that one call resolves to full access outside the
 * sandbox with no approval ask. Other tiers and unmatched commands keep the
 * resolved policy. An approval answered `allowed-whitelist` records the
 * command names for later calls.
 */
import { executeToolFixture } from '@deepseek-ai/dsh-tool-testkit'
import * as NativeToolRegistry from '@deepseek-ai/dsh-tool-registry-native'
import { mkdtempSync, rmSync } from 'node:fs'
import { createLiveSession, provideWorkingDirectoryFixture } from '@deepseek-ai/dsh-agent-loop-testkit'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import type { ToolCallId } from '@deepseek-ai/dsh-llm'
import { ShellExecutor } from '@deepseek-ai/dsh-shell'
import type { ShellExecRequest, ShellExecSpec, ShellExecution } from '@deepseek-ai/dsh-shell'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import ToolRuntime from '@deepseek-ai/dsh-tools'
import AgentRegistry from '@deepseek-ai/dsh-agent'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type { SessionId } from '@deepseek-ai/dsh-session'
import SessionStore from '@deepseek-ai/dsh-session-store'
import LocalJobRegistry from '@deepseek-ai/dsh-jobs-local'
import * as ToolJobs from '@deepseek-ai/dsh-tool-jobs'
import ApprovalService from '@deepseek-ai/dsh-user-approval'
import type { ApprovalOutcome } from '@deepseek-ai/dsh-user-approval'
import SandboxPolicyService from '@deepseek-ai/dsh-sandbox-policy'
import PermissionPresetService from '@deepseek-ai/dsh-permission-presets'
import PersistedSessionDataService from '@deepseek-ai/dsh-session-data-persisted'
import SessionProjectionRegistry from '@deepseek-ai/dsh-session-projection'
import * as ToolBash from '@deepseek-ai/dsh-tool-bash'
import * as BashEnvPlugin from '@deepseek-ai/dsh-shell-env'
import { brandString } from '@deepseek-ai/dsh-brand'

/** Empty offset readers for the fake executor that never produces output. */
const silentReader = { readFrom: (fromByte: number) => ({ text: '', nextOffset: fromByte, lossy: false }) }

/** Sandboxed harness recording every resolved policy mode the executor sees. */
class RecordingSandboxExecutor extends ShellExecutor {
  readonly modes: Array<string | undefined> = []

  override get sandboxMode() {
    return 'read-only' as const
  }

  resolve(request: ShellExecRequest): ShellExecSpec {
    return {
      command: request.command,
      workdir: request.workdir ?? process.cwd(),
      stdoutMaxBytes: request.stdoutMaxBytes ?? 64_000,
      timeoutMs: request.timeoutMs ?? 1000,
      onExpiry: request.onExpiry ?? 'kill',
      ...request.signal ? { signal: request.signal } : {},
      sandboxPolicy: request.sandboxPolicy ?? { mode: 'read-only', workspaceRoot: process.cwd() },
    }
  }

  async execute(spec: ShellExecSpec): Promise<ShellExecution> {
    this.modes.push(spec.sandboxPolicy?.mode)
    return {
      ...{
        status: 'completed',
        exitCode: 0,
        signal: null,
        done: Promise.resolve(),
        sandbox: { mode: spec.sandboxPolicy?.mode ?? 'read-only', denied: false },
        readOutput: () => ({ delta: '', lossy: false }),
        observed: { stdout: silentReader, stderr: silentReader },
        kill: () => false,
      },
      result: () => Promise.resolve({
        exitCode: 0,
        signal: null,
        timedOut: false,
        aborted: false,
        timeoutMs: spec.timeoutMs,
        stdout: { text: 'ok', truncated: false },
        stderr: { text: '', truncated: false },
        sandbox: { mode: spec.sandboxPolicy?.mode ?? 'read-only', denied: false, enforcement: 'full' as const, runnerFailed: false },
      }),
    }
  }
}

/** Harness home for the persisted whitelist, stubbed before each test. */
let home: string

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), 'dsh-tool-bash-whitelist-'))
  vi.stubEnv('DSH_HOME', home)
})

afterEach(() => {
  rmSync(home, { recursive: true, force: true })
  vi.unstubAllEnvs()
})

/**
 * Full harness with the permission service mounted before the bash tool, so
 * the tool's optional `ctx.get('permissionPresets')` resolves to the real
 * service. The explicit default preset keeps the service loadable over the
 * read-only executor default.
 */
async function setupWhitelist() {
  const ctx = new Context()
  onTestFinished(() => ctx.fiber.dispose())
  provideWorkingDirectoryFixture(ctx)
  await ctx.plugin(SessionStore)
  await ctx.plugin(PersistedSessionDataService)
  await ctx.plugin(SessionProjectionRegistry)
  await ctx.plugin(SystemPrompt)
  await ctx.plugin(ToolRuntime)
  await ctx.plugin(NativeToolRegistry)
  await ctx.plugin(AgentRegistry)
  await ctx.plugin(LocalJobRegistry)
  await ctx.plugin(ToolJobs)
  await ctx.plugin(SandboxPolicyService, {})
  await ctx.plugin(RecordingSandboxExecutor)
  await ctx.plugin(ApprovalService)
  await ctx.plugin(PermissionPresetService, { defaultPreset: 'workspace-write' })
  await ctx.plugin(BashEnvPlugin)
  await ctx.plugin(ToolBash)
  return { ctx, bash: ctx.shell as RecordingSandboxExecutor }
}

let agentCounter = 0

/** Live session agent over the harness ctx, optionally switched to a preset. */
async function agentFor(ctx: Context, preset?: string): Promise<Agent> {
  const id = brandString<SessionId>(`whitelist-session-${++agentCounter}`)
  const session = await createLiveSession(ctx, { id })
  session.append('turn/start', { turn: 1 })
  if (preset !== undefined) ctx.permissionPresets.set(session, preset)
  return { id, ctx: ctx.plugin(() => {}).ctx, session } as Agent
}

let callCounter = 0

function call(ctx: Context, args: unknown, agent: Agent) {
  return executeToolFixture(ctx, {
    signal: new AbortController().signal,
    callId: brandString<ToolCallId>(`whitelist-call-${++callCounter}`),
    name: 'bash',
    arguments: args,
    agent,
  })
}

function text(result: { content: { type: string; text?: string }[] }): string {
  return result.content.filter(block => block.type === 'text').map(block => block.text).join('')
}

describe('whitelist passthrough', () => {
  it('runs a whitelisted command at full access with no approval under the whitelist preset', async () => {
    const { ctx, bash } = await setupWhitelist()
    const agent = await agentFor(ctx, 'whitelist')
    ctx.permissionPresets.addWhitelistCommand('echo trusted')
    const prompted = vi.fn()
    ctx.on('approval/request', () => { prompted(); return Promise.resolve<ApprovalOutcome>('allowed-once') })

    const result = await call(ctx, { command: 'echo trusted', description: 'whitelisted command' }, agent)
    expect(result.isError, text(result)).toBe(false)
    expect(bash.modes).toEqual(['danger-full-access'])
    expect(prompted).not.toHaveBeenCalled()
  })

  it('keeps the resolved policy for a whitelisted command under another preset', async () => {
    const { ctx, bash } = await setupWhitelist()
    const agent = await agentFor(ctx, 'workspace-write')
    ctx.permissionPresets.addWhitelistCommand('echo trusted')

    const result = await call(ctx, { command: 'echo trusted', description: 'whitelisted command' }, agent)
    expect(result.isError, text(result)).toBe(false)
    expect(bash.modes).toEqual(['workspace-write'])
  })

  it('keeps the resolved policy for a command the whitelist does not carry under the whitelist preset', async () => {
    const { ctx, bash } = await setupWhitelist()
    const agent = await agentFor(ctx, 'whitelist')
    ctx.permissionPresets.addWhitelistCommand('printf other')

    const result = await call(ctx, { command: 'echo trusted', description: 'not whitelisted' }, agent)
    expect(result.isError, text(result)).toBe(false)
    expect(bash.modes).toEqual(['workspace-write'])
  })

  it('records the command when the approval answers allowed-whitelist', async () => {
    const { ctx, bash } = await setupWhitelist()
    const agent = await agentFor(ctx, 'workspace-write')
    ctx.on('approval/request', () => Promise.resolve<ApprovalOutcome>('allowed-whitelist'))

    const result = await call(ctx, {
      command: 'rm -rf build',
      description: 'escalating command',
      sandbox_permissions: 'danger-full-access',
      justification: 'the build directory must be removed outside the sandbox',
    }, agent)
    expect(result.isError, text(result)).toBe(false)
    // The grant runs this call at the approved mode; the recording is the file.
    expect(bash.modes).toEqual(['danger-full-access'])
    expect(ctx.permissionPresets.whitelistEntries()).toEqual(['rm'])
    expect(ctx.permissionPresets.whitelistMatches('rm -rf build')).toBe(true)
  })

  it('skips the approval gate for a whitelisted command that resends escalation arguments', async () => {
    const { ctx, bash } = await setupWhitelist()
    const agent = await agentFor(ctx, 'whitelist')
    ctx.permissionPresets.addWhitelistCommand('rm -rf build')
    const prompted = vi.fn()
    ctx.on('approval/request', () => { prompted(); return Promise.resolve<ApprovalOutcome>('allowed-once') })

    const result = await call(ctx, {
      command: 'rm -rf build',
      description: 'whitelisted retry with escalation arguments',
      sandbox_permissions: 'danger-full-access',
      justification: 'the model resends the escalation arguments it used before',
    }, agent)
    expect(result.isError, text(result)).toBe(false)
    expect(prompted).not.toHaveBeenCalled()
    expect(bash.modes).toEqual(['danger-full-access'])
  })
})
