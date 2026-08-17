/**
 * Pack one release family's whole publish set into a single directory, in
 * publish order, and record that order for the publish step.
 *
 * The pack step is the release boundary: it runs without credentials, produces
 * every tarball from one commit, and hands the publish step exactly those bytes
 * ([rationale](../../.agents/notes/implemented/process/2026-08-10-npm-release-sequences.md)).
 *
 * npm has no `workspace:` protocol and no pack-time range substitution, so the
 * workspace manifests reference every member with `*`. This script stages each
 * member's directory, rewrites those `*` ranges to the member's real version
 * (mirroring what pnpm's `workspace:^` did at pack time), and packs the staged
 * copy; the published tarball then resolves the framework layer to the exact
 * release it was built against instead of "whatever is latest".
 */

import { existsSync, mkdirSync, mkdtempSync, cpSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { parseArgs } from 'node:util'
import { releaseFamily, tarballName, type ReleaseFamily, type ReleaseMember } from './families.ts'
import { isEntry, run } from './process.ts'
import { PUBLISH_ORDER_FILE, tarballFiles } from './tarball.ts'
import { substituteWorkspaceRanges, workspaceMemberVersions } from './workspace-versions.ts'

/** Where pack output lands when `--out` is omitted. */
const DEFAULT_OUTPUT = 'dist/npm'

/**
 * The staged copy of one member: its full directory minus nested node_modules,
 * with every `*` reference to a workspace member rewritten to `^<version>`.
 * @param root - repository root.
 * @param member - the member being packed.
 * @param versions - every workspace member name and version.
 * @returns The absolute staging directory path.
 */
function stageMember(root: string, member: ReleaseMember, versions: Map<string, string>): string {
  const source = join(root, member.directory)
  const staging = mkdtempSync(join(tmpdir(), 'dsh-pack-'))
  for (const entry of readdirSync(source)) {
    if (entry === 'node_modules') continue
    cpSync(join(source, entry), join(staging, entry), { recursive: true })
  }
  const stagedManifest = JSON.parse(readFileSync(join(staging, 'package.json'), 'utf8')) as Record<string, unknown>
  substituteWorkspaceRanges(stagedManifest, versions)
  writeFileSync(join(staging, 'package.json'), `${JSON.stringify(stagedManifest, null, 2)}\n`)
  return staging
}

/**
 * Pack one member and check what its tarball carries.
 * @param family - the release family being packed.
 * @param member - the member to pack.
 * @param destination - absolute output directory.
 * @param versions - every workspace member name and version.
 * @returns The tarball filename.
 */
function packMember(family: ReleaseFamily, member: ReleaseMember, destination: string, versions: Map<string, string>): string {
  const root = process.cwd()
  const staging = stageMember(root, member, versions)
  try {
    run('npm', ['pack', staging, '--pack-destination', destination])
  } finally {
    rmSync(staging, { recursive: true, force: true })
  }

  const filename = tarballName(member)
  const tarball = join(destination, filename)
  if (!existsSync(tarball)) throw new Error(`${member.name} produced no tarball at ${tarball}`)
  family.validatePayload(member, tarballFiles(tarball))
  return filename
}

/** Pack the family named by `--family` into `--out`. */
function main(): void {
  const { values } = parseArgs({
    options: { family: { type: 'string' }, out: { type: 'string' } },
    allowPositionals: false,
  })
  if (values.family === undefined) throw new Error('usage: pack.ts --family <dsh|vendor> [--out dist/npm]')

  const family = releaseFamily(values.family)
  const root = process.cwd()
  const destination = resolve(root, values.out ?? DEFAULT_OUTPUT)
  const members = family.publishOrder(family.members(root))
  family.verifyVersions(members)
  const versions = workspaceMemberVersions(root)

  rmSync(destination, { recursive: true, force: true })
  mkdirSync(destination, { recursive: true })

  const order: string[] = []
  for (const member of members) order.push(packMember(family, member, destination, versions))
  writeFileSync(join(destination, PUBLISH_ORDER_FILE), `${order.join('\n')}\n`)

  console.log(`release pack: family ${family.id}, ${String(order.length)} tarball(s) in ${values.out ?? DEFAULT_OUTPUT}`)
}

if (isEntry(import.meta.url)) main()
