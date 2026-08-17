#!/usr/bin/env node
/**
 * Pack every published package into release tarballs, in publish order
 * (platform packages first, then the entries that optionally depend on
 * them), and write `publish-order.txt` next to them. `npm pack` produces
 * the EXACT bytes `npm publish` would upload and runs each package's
 * `prepack` gate, so a missing binary or unbuilt `lib/` refuses here.
 *
 * The workspace platform manifests carry no `os`/`cpu` (npm refuses to link
 * a workspace member whose platform does not match the host, so a darwin
 * checkout could never install); this script restores them into a staged
 * manifest so the published tarballs keep npm's install-time platform guard.
 *
 * Usage: `node scripts/pack-release.mjs [dest] [--current-platform-only]`.
 * The flag packs only THIS host's platform package plus the entries — for
 * per-architecture CI legs, where the other architecture's binary does not
 * exist (the exact refusal its prepack gate exists for).
 */

import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { spawnSync } from 'node:child_process';
import { entryDirs, platformDirs, readJson, root, verifyPlatformBinaries } from './repo.mjs';

const args = process.argv.slice(2);
const currentPlatformOnly = args.includes('--current-platform-only');
const destination = path.resolve(args.find((arg) => !arg.startsWith('--')) || path.join(root, 'dist', 'npm'));

function hostPlatformDirs() {
  const hostPlatform = `${process.platform}-${process.arch}`;
  return platformDirs().filter((dir) => readJson(path.join(root, dir, 'prebuilds.json')).platform === hostPlatform);
}

function run(command, args) {
  const result = spawnSync(command, args, {
    cwd: root,
    stdio: 'inherit',
  });
  if (result.error) throw result.error;
  if (result.status !== 0) {
    process.exit(result.status ?? 1);
  }
}

function tarballName(manifest) {
  if (manifest.name.startsWith('@')) {
    return `${manifest.name.slice(1).replace('/', '-')}-${manifest.version}.tgz`;
  }
  return `${manifest.name}-${manifest.version}.tgz`;
}

/** The published `os`/`cpu` guard for one platform package, from its prebuilds.json `platform`. */
function platformGuard(prebuilds) {
  const separator = prebuilds.platform.lastIndexOf('-');
  if (separator <= 0) {
    throw new Error(`pack-release: cannot derive os/cpu from platform ${prebuilds.platform}`);
  }
  return {
    os: [prebuilds.platform.slice(0, separator)],
    cpu: [prebuilds.platform.slice(separator + 1)],
  };
}

/**
 * Stage one platform package into a temp directory with a manifest that
 * carries the published `os`/`cpu` guard, and pack it there.
 * @param dir - repository-relative platform package directory.
 * @param destination - absolute output directory.
 */
function packPlatformPackage(dir, destination) {
  const staging = fs.mkdtempSync(path.join(os.tmpdir(), 'landlock-pack-'));
  try {
    const sourceDir = path.join(root, dir);
    const manifest = readJson(path.join(sourceDir, 'package.json'));
    const guard = platformGuard(readJson(path.join(sourceDir, 'prebuilds.json')));
    for (const entry of fs.readdirSync(sourceDir)) {
      fs.cpSync(path.join(sourceDir, entry), path.join(staging, entry), { recursive: true });
    }
    fs.writeFileSync(path.join(staging, 'package.json'), `${JSON.stringify({ ...manifest, ...guard }, null, 2)}\n`);
    run('npm', ['pack', staging, '--pack-destination', destination]);
    verifyPlatformBinaries(staging);
  } finally {
    fs.rmSync(staging, { recursive: true, force: true });
  }
}

fs.rmSync(destination, { recursive: true, force: true });
fs.mkdirSync(destination, { recursive: true });

const dirs = [...(currentPlatformOnly ? hostPlatformDirs() : platformDirs()), ...entryDirs()];
const platformSet = new Set(platformDirs());
const publishOrder = [];
for (const dir of dirs) {
  const manifest = readJson(path.join(root, dir, 'package.json'));
  // Platform packages are packed with npm: pnpm pack (observed on 11.7.0)
  // normalizes file modes and STRIPS the executable bit, which ships a
  // launcher no consumer can spawn; npm pack preserves it. Platform packages
  // have no dependencies by construction. The entry packages carry the
  // workspace-protocol-free `*` ranges and no executables, so npm pack
  // serves them too.
  if (platformSet.has(dir)) {
    packPlatformPackage(dir, destination);
  } else {
    run('npm', ['pack', `./${dir}`, '--pack-destination', destination]);
  }

  const tarball = tarballName(manifest);
  const tarballPath = path.join(destination, tarball);
  if (!fs.existsSync(tarballPath)) {
    throw new Error(`expected pack output not found: ${tarballPath}`);
  }
  publishOrder.push(tarball);
}

fs.writeFileSync(path.join(destination, 'publish-order.txt'), `${publishOrder.join('\n')}\n`);
console.log(`Packed ${publishOrder.length} packages into ${path.relative(root, destination)}`);
