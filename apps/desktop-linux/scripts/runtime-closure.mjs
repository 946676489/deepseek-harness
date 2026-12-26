import { existsSync, globSync, readFileSync, readdirSync } from 'node:fs'
import { dirname, join } from 'node:path'

/**
 * Read the workspace package globs from `pnpm-workspace.yaml`.
 * @param path - Workspace manifest path.
 * @returns Package glob patterns.
 */
function workspacePatterns(path) {
  const patterns = []
  let readingPackages = false
  for (const line of readFileSync(path, 'utf8').split(/\r?\n/u)) {
    if (/^packages:\s*$/u.test(line)) {
      readingPackages = true
      continue
    }
    if (!readingPackages) continue
    const item = /^\s+-\s+(.+?)\s*$/u.exec(line)
    if (item !== null) {
      patterns.push(item[1].replace(/^['"]|['"]$/gu, ''))
      continue
    }
    if (/^\S/u.test(line)) break
  }
  if (patterns.length === 0) throw new Error(`runtime-closure: ${path} declares no workspace packages`)
  return patterns
}

/**
 * Whether a package manifest accepts the target platform and CPU.
 * @param manifest - Package manifest declaring optional `os` / `cpu` constraints.
 * @param target - Target platform and architecture.
 * @returns True when the manifest does not exclude the target.
 */
function supportsTarget(manifest, target) {
  const accepts = (field, value) => {
    const values = manifest[field]
    if (values === undefined) return true
    if (!Array.isArray(values) || !values.every(entry => typeof entry === 'string')) {
      throw new Error(`runtime-closure: ${String(manifest.name)} has invalid ${field}`)
    }
    if (values.includes(`!${value}`)) return false
    return values.length === 0 || (values.length === 1 && values[0] === 'any')
      || values.includes(value) || values.every(entry => entry.startsWith('!'))
  }
  return accepts('os', target.platform) && accepts('cpu', target.arch)
}

/**
 * Compute the production workspace closure rooted at the CLI package.
 * Required workspace dependencies and peers join the closure, plus optional
 * workspace dependencies compatible with the target platform and CPU. This mirrors
 * the official Desktop package-set selection so a new workspace peer is deployed
 * without editing any deploy-root manifest by hand.
 * @param repositoryRoot - Repository workspace root containing `pnpm-workspace.yaml`.
 * @param rootPackages - Workspace package names at the root of the closure.
 * @param target - Target platform and architecture.
 * @returns Sorted workspace package names in the runtime closure.
 */
export function selectWorkspaceRuntimeClosure(
  repositoryRoot,
  rootPackages = ['@deepseek-ai/dsh'],
  target = { platform: process.platform, arch: process.arch },
) {
  const workspace = new Map()
  const manifestPaths = globSync(
    workspacePatterns(join(repositoryRoot, 'pnpm-workspace.yaml')).map(pattern => `${pattern}/package.json`),
    { cwd: repositoryRoot },
  ).sort()
  for (const path of manifestPaths) {
    const manifest = JSON.parse(readFileSync(join(repositoryRoot, path), 'utf8'))
    if (typeof manifest.name !== 'string' || manifest.name === '') continue
    workspace.set(manifest.name, manifest)
  }
  const selected = new Set()
  const visit = (name) => {
    if (selected.has(name)) return
    const manifest = workspace.get(name)
    if (manifest === undefined) {
      throw new Error(`runtime-closure: workspace omits required runtime package ${name}`)
    }
    selected.add(name)
    for (const section of ['dependencies', 'peerDependencies']) {
      const dependencies = manifest[section]
      if (dependencies === undefined || dependencies === null || typeof dependencies !== 'object') continue
      for (const dependency of Object.keys(dependencies).sort()) {
        if (workspace.has(dependency)) visit(dependency)
      }
    }
    const optional = manifest.optionalDependencies
    if (optional !== undefined && optional !== null && typeof optional === 'object') {
      for (const dependency of Object.keys(optional).sort()) {
        const candidate = workspace.get(dependency)
        if (candidate !== undefined && supportsTarget(candidate, target)) visit(dependency)
      }
    }
  }
  for (const name of rootPackages) visit(name)
  return [...selected].sort()
}

/**
 * Collect every package directory in a deployed pnpm tree, including the root package.
 * Package contents other than nested `node_modules` directories are not traversed.
 * @param {string} root - Deployed runtime package root.
 * @returns {string[]} Absolute package directories.
 */
function deployedPackageDirs(root) {
  const result = []
  const pending = [root]
  while (pending.length > 0) {
    const directory = pending.pop()
    if (existsSync(join(directory, 'package.json'))) {
      result.push(directory)
      const nested = join(directory, 'node_modules')
      if (existsSync(nested)) pending.push(nested)
      continue
    }
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      if (entry.isDirectory()) pending.push(join(directory, entry.name))
    }
  }
  return result
}

/**
 * Whether a required peer resolves from a package directory inside the deployed runtime.
 * @param {string} packageDir - Package directory requesting the peer.
 * @param {string} peer - Peer package name.
 * @param {string} runtimeRoot - Deployed runtime root; resolution never escapes it.
 * @returns {boolean} True when an ancestor `node_modules` supplies the peer.
 */
function peerResolves(packageDir, peer, runtimeRoot) {
  let current = packageDir
  while (true) {
    if (existsSync(join(current, 'node_modules', peer, 'package.json'))) return true
    if (current === runtimeRoot) return false
    const parent = dirname(current)
    if (parent === current) return false
    current = parent
  }
}

/**
 * Fail when `pnpm deploy --prod` omitted a required peer dependency.
 * Production deployment only carries packages reachable through production dependency edges;
 * a workspace peer mentioned only by `peerDependencies` is absent from the virtual store and
 * surfaces as a missing plugin only when the application starts.
 * @param {string} runtimeRoot - Deployed runtime package root.
 */
export function verifyDeployedRuntimePeers(runtimeRoot) {
  const missing = []
  for (const directory of deployedPackageDirs(runtimeRoot)) {
    const manifest = JSON.parse(readFileSync(join(directory, 'package.json'), 'utf8'))
    const peers = manifest.peerDependencies
    if (peers === undefined || typeof peers !== 'object' || peers === null) continue
    for (const peer of Object.keys(peers).sort()) {
      if (manifest.peerDependenciesMeta?.[peer]?.optional === true) continue
      if (!peerResolves(directory, peer, runtimeRoot)) {
        missing.push(`  ${String(manifest.name ?? directory)} -> ${peer}`)
      }
    }
  }
  if (missing.length > 0) {
    throw new Error(
      'package-deb: deployed runtime omits required peer dependencies:\n'
      + `${missing.join('\n')}\n`
      + 'The generated workspace runtime closure must include every required workspace peer.',
    )
  }
}
