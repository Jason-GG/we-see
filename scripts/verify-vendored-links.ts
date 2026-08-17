/**
 * Verify that package-lock.json resolves every vendored package name to its
 * workspace link — never a registry copy. npm links any workspace member whose
 * name and version satisfy the dependency specifier, so the workspace manifests
 * reference every vendored member with `*`; a registry copy of the same name
 * coexisting with the vendored one silently forks the framework layer
 * (vendor/README.md).
 */
import { readdir, readFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'

const root = resolve(import.meta.dirname, '..')

async function vendoredNames(): Promise<Map<string, string>> {
  const names = new Map<string, string>()
  for (const entry of await readdir(join(root, 'vendor'), { withFileTypes: true })) {
    if (!entry.isDirectory()) continue
    let manifest: { name?: string }
    try {
      manifest = JSON.parse(await readFile(join(root, 'vendor', entry.name, 'package.json'), 'utf8')) as { name?: string }
    } catch {
      continue // not a package directory (e.g. vendor/README.md siblings)
    }
    if (manifest.name !== undefined) names.set(manifest.name, entry.name)
  }
  return names
}

interface LockEntry {
  resolved?: string
  link?: boolean
  dev?: boolean
}

const names = await vendoredNames()
if (names.size === 0) throw new Error('verify-vendored-links: no vendored package manifests found under vendor/')
const lockfile = JSON.parse(await readFile(join(root, 'package-lock.json'), 'utf8')) as { packages?: Record<string, LockEntry> }
const packages = lockfile.packages ?? {}

const violations: string[] = []

// Every vendored name must resolve to a workspace link at the root install
// path, and must never appear as a registry copy.
for (const [name, directory] of names) {
  const key = `node_modules/${name}`
  const entry = packages[key]
  if (entry === undefined) {
    violations.push(`${name} has no root install entry ${key}`)
    continue
  }
  if (entry.link !== true) {
    violations.push(`${name} resolves to ${JSON.stringify(entry.resolved)} (expected a workspace link)`)
  } else if (entry.resolved !== `vendor/${directory}`) {
    violations.push(`${name} links to ${JSON.stringify(entry.resolved)} (expected vendor/${directory})`)
  }
}

// A registry copy materializes as a key under a nested node_modules whose
// entry lacks the workspace link marker; vendored names must never appear
// there.
for (const [key, entry] of Object.entries(packages)) {
  if (entry.link === true) continue
  const marker = 'node_modules/'
  const at = key.lastIndexOf(marker)
  if (at < 0) continue
  const name = key.slice(at + marker.length)
  if (names.has(name)) violations.push(`package-lock.json entry ${key} is a registry copy of vendored package ${name}`)
}

if (violations.length > 0) {
  console.error(`verify-vendored-links: ${String(violations.length)} lockfile resolution(s) bypass the vendored workspaces:`)
  for (const violation of violations) console.error(`  - ${violation}`)
  process.exit(1)
}
console.log(`verify-vendored-links: all ${String(names.size)} vendored package names resolve to workspace links.`)
