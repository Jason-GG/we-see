/**
 * Workspace-wide name→version resolution and pack-time range substitution.
 *
 * npm has no `workspace:` protocol and no pack-time range substitution, so the
 * workspace manifests reference every member with `*`. The release pack steps
 * stage each published manifest and rewrite those `*` ranges to the member's
 * real version, so a published tarball resolves the framework layer to the
 * release it was built against instead of "whatever is latest".
 */

import { globSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'

/** Workspace member globs from the root manifest; the lockfile links every one. */
const WORKSPACE_GLOBS = [
  'vendor/*',
  'packages/*/*',
  'native/landlock-run',
  'native/landlock-run/packages/*',
  'apps/*',
  'examples',
  'python/sdk-runtime',
] as const

/** Dependency sections a published tarball must resolve against real versions. */
const SUBSTITUTED_SECTIONS = ['dependencies', 'devDependencies', 'peerDependencies', 'optionalDependencies'] as const

/**
 * Every workspace member's name and version, keyed by name.
 * @param root - repository root.
 * @returns Map of package name to version.
 */
export function workspaceMemberVersions(root: string): Map<string, string> {
  const versions = new Map<string, string>()
  for (const pattern of WORKSPACE_GLOBS) {
    for (const path of globSync(`${pattern}/package.json`, { cwd: root })) {
      const normalized = path.replaceAll('\\', '/')
      // node-pty is vendored but never a release member; its version is stable
      // and the range in subprocess-local is the ordinary registry ^1.1.0.
      if (normalized === 'vendor/node-pty/package.json') continue
      const manifest = JSON.parse(readFileSync(resolve(root, normalized), 'utf8')) as { name?: unknown; version?: unknown }
      if (typeof manifest.name === 'string' && typeof manifest.version === 'string') {
        versions.set(manifest.name, manifest.version)
      }
    }
  }
  return versions
}

/**
 * Rewrite every `*` reference to a workspace member in a manifest's dependency
 * sections to `^<version>`, in place.
 * @param manifest - the manifest being staged for packing.
 * @param versions - every workspace member name and version.
 * @returns The manifest, mutated.
 */
export function substituteWorkspaceRanges(
  manifest: Record<string, unknown>,
  versions: ReadonlyMap<string, string>,
): Record<string, unknown> {
  for (const section of SUBSTITUTED_SECTIONS) {
    const dependencies = manifest[section]
    if (dependencies === null || typeof dependencies !== 'object' || Array.isArray(dependencies)) continue
    for (const [name, range] of Object.entries(dependencies as Record<string, string>)) {
      const version = versions.get(name)
      if (range === '*' && version !== undefined) {
        (dependencies as Record<string, string>)[name] = `^${version}`
      }
    }
  }
  return manifest
}
