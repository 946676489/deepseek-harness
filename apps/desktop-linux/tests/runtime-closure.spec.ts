import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { selectWorkspaceRuntimeClosure, verifyDeployedRuntimePeers } from '../scripts/runtime-closure.mjs'

const roots: string[] = []

function writeManifest(path: string, manifest: Record<string, unknown>): void {
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, `${JSON.stringify(manifest)}\n`)
}

function fixture(): string {
  const root = mkdtempSync(join(tmpdir(), 'dsh-desktop-linux-closure-'))
  roots.push(root)
  return root
}

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

describe('selectWorkspaceRuntimeClosure', () => {
  it('includes workspace peer dependencies without editing the deploy root manifest', () => {
    const root = fixture()
    writeFileSync(join(root, 'pnpm-workspace.yaml'), 'packages:\n  - apps/*\n  - packages/*\n')
    writeManifest(join(root, 'apps/cli/package.json'), {
      name: '@scope/dsh',
      dependencies: { '@scope/api': 'workspace:*' },
    })
    writeManifest(join(root, 'packages/api/package.json'), {
      name: '@scope/api',
      peerDependencies: { '@scope/search': 'workspace:*' },
    })
    writeManifest(join(root, 'packages/search/package.json'), { name: '@scope/search' })
    writeManifest(join(root, 'packages/unused/package.json'), { name: '@scope/unused' })

    expect(selectWorkspaceRuntimeClosure(root, ['@scope/dsh'], { platform: 'linux', arch: 'x64' })).toEqual([
      '@scope/api', '@scope/dsh', '@scope/search',
    ])
  })

  it('selects optional workspace dependencies only for compatible targets', () => {
    const root = fixture()
    writeFileSync(join(root, 'pnpm-workspace.yaml'), 'packages:\n  - packages/*\n')
    writeManifest(join(root, 'packages/dsh/package.json'), {
      name: '@scope/dsh',
      optionalDependencies: { '@scope/linux': 'workspace:*', '@scope/darwin': 'workspace:*' },
    })
    writeManifest(join(root, 'packages/linux/package.json'), { name: '@scope/linux', os: ['linux'], cpu: ['x64'] })
    writeManifest(join(root, 'packages/darwin/package.json'), { name: '@scope/darwin', os: ['darwin'] })

    expect(selectWorkspaceRuntimeClosure(root, ['@scope/dsh'], { platform: 'linux', arch: 'x64' })).toEqual([
      '@scope/dsh', '@scope/linux',
    ])
  })
})

describe('verifyDeployedRuntimePeers', () => {
  it('accepts required peers resolved from the pnpm virtual store', () => {
    const root = fixture()
    const runtime = join(root, 'runtime')
    writeManifest(join(runtime, 'package.json'), { name: '@scope/dsh' })
    const virtual = join(runtime, 'node_modules/.pnpm/@scope+dep@1.0.0/node_modules')
    writeManifest(join(virtual, '@scope/dep/package.json'), {
      name: '@scope/dep',
      peerDependencies: { '@scope/peer': 'workspace:*' },
    })
    writeManifest(join(virtual, '@scope/peer/package.json'), { name: '@scope/peer' })

    expect(() => { verifyDeployedRuntimePeers(runtime) }).not.toThrow()
  })

  it('reports missing required workspace peers', () => {
    const root = fixture()
    const runtime = join(root, 'runtime')
    writeManifest(join(runtime, 'package.json'), { name: '@scope/dsh' })
    writeManifest(join(runtime, 'node_modules/@scope/dep/package.json'), {
      name: '@scope/dep',
      peerDependencies: { '@scope/required': 'workspace:*', '@scope/absent': 'workspace:*' },
      peerDependenciesMeta: { '@scope/absent': { optional: true } },
    })

    expect(() => { verifyDeployedRuntimePeers(runtime) }).toThrow(/@scope\/dep -> @scope\/required/u)
  })

  it('does not resolve peers from outside the deployed runtime', () => {
    const root = fixture()
    const runtime = join(root, 'runtime')
    writeManifest(join(runtime, 'package.json'), { name: '@scope/dsh' })
    writeManifest(join(runtime, 'node_modules/@scope/dep/package.json'), {
      name: '@scope/dep',
      peerDependencies: { '@scope/peer': 'workspace:*' },
    })
    writeManifest(join(root, 'node_modules/@scope/peer/package.json'), { name: '@scope/peer' })

    expect(() => { verifyDeployedRuntimePeers(runtime) }).toThrow(/@scope\/dep -> @scope\/peer/u)
  })
})
