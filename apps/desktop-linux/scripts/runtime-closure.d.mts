/** Target platform and CPU used to filter optional workspace dependencies. */
export interface WorkspaceRuntimeTarget {
  readonly platform: string
  readonly arch: string
}

/**
 * Compute the production workspace closure rooted at the CLI package.
 * @param repositoryRoot - Repository workspace root containing `pnpm-workspace.yaml`.
 * @param rootPackages - Workspace package names at the root of the closure.
 * @param target - Target platform and architecture.
 * @returns Sorted workspace package names in the runtime closure.
 */
export function selectWorkspaceRuntimeClosure(
  repositoryRoot: string,
  rootPackages?: readonly string[],
  target?: WorkspaceRuntimeTarget,
): string[]

/**
 * Fail when a deployed runtime omits a required peer dependency.
 * @param runtimeRoot - Deployed runtime package root.
 */
export function verifyDeployedRuntimePeers(runtimeRoot: string): void
