/**
 * npm registry access for `auro update`: the packument (versions, dist-tags,
 * `npm deprecate` messages) and the published files of a version, unpacked into
 * a local cache so repeated runs work offline.
 *
 * Prototype for the `auro update` TRD (auro-cli Discussion 368, §7.3–7.4, §8.1).
 */

import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, rename, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";

const run = promisify(execFile);

export interface PackumentVersion {
  version: string;
  deprecated?: string;
  dist?: { tarball?: string };
}

export interface Packument {
  name: string;
  "dist-tags": Record<string, string>;
  versions: Record<string, PackumentVersion>;
  time?: Record<string, string>;
}

export interface Registry {
  /** Every published version, with dist-tags and deprecation messages. */
  packument(pkg: string): Promise<Packument>;
  /** The folder holding the published files of `pkg@version`. */
  packageDir(pkg: string, version: string): Promise<string>;
}

export interface NpmRegistryOptions {
  cacheDir?: string;
  registryUrl?: string;
  fetchImpl?: typeof fetch;
}

export function defaultCacheDir(): string {
  return path.join(os.homedir(), ".cache", "auro-update");
}

/** Scoped names become one folder: `@scope/name` → `@scope+name`. */
function cacheKey(pkg: string): string {
  return pkg.replace("/", "+");
}

export function npmRegistry(options: NpmRegistryOptions = {}): Registry {
  const cacheDir = options.cacheDir ?? defaultCacheDir();
  const registryUrl = options.registryUrl ?? "https://registry.npmjs.org";
  const fetchImpl = options.fetchImpl ?? fetch;
  const packuments = new Map<string, Promise<Packument>>();

  async function getJson(url: string): Promise<unknown> {
    const response = await fetchImpl(url, {
      signal: AbortSignal.timeout(20_000),
    });
    if (!response.ok) {
      throw new Error(`GET ${url} → HTTP ${response.status}`);
    }
    return response.json();
  }

  function packument(pkg: string): Promise<Packument> {
    let pending = packuments.get(pkg);
    if (!pending) {
      // Scoped names keep the `@` but encode the slash.
      const url = `${registryUrl}/${pkg.replace("/", "%2F")}`;
      pending = getJson(url) as Promise<Packument>;
      packuments.set(pkg, pending);
    }
    return pending;
  }

  async function packageDir(pkg: string, version: string): Promise<string> {
    const target = path.join(cacheDir, cacheKey(pkg), version);
    const unpacked = path.join(target, "package");
    if (existsSync(unpacked)) {
      return unpacked;
    }
    const meta = (await packument(pkg)).versions[version];
    const tarball = meta?.dist?.tarball;
    if (!tarball) {
      throw new Error(`${pkg}@${version} is not published`);
    }
    const response = await fetchImpl(tarball, {
      signal: AbortSignal.timeout(60_000),
    });
    if (!response.ok) {
      throw new Error(`GET ${tarball} → HTTP ${response.status}`);
    }
    // Unpack beside the final folder, then rename, so an interrupted run never
    // leaves a half-written package that later runs would trust.
    const staging = `${target}.partial-${process.pid}`;
    await rm(staging, { recursive: true, force: true });
    await mkdir(staging, { recursive: true });
    const archive = path.join(staging, "package.tgz");
    await writeFile(archive, Buffer.from(await response.arrayBuffer()));
    await run("tar", ["-xzf", archive, "-C", staging]);
    await rm(archive);
    await mkdir(path.dirname(target), { recursive: true });
    await rm(target, { recursive: true, force: true });
    await rename(staging, target);
    return unpacked;
  }

  return { packument, packageDir };
}
