import path from "node:path";
import process from "node:process";
import { AURO_COMPONENT_PACKAGES } from "#static/auroComponents.js";
import type { Manifest } from "#utils/cem.js";
import {
  fetchManifest,
  type ManifestFetchResult,
} from "#utils/fetchManifest.js";
import {
  type PackageEntryPoint,
  readPackageEntryPoints,
} from "#utils/packageEntryPoints.js";

/** A component package resolved from the current project's `node_modules`. */
export interface InstalledComponent {
  /** The installed npm package, e.g. `@aurodesignsystem/auro-button`. */
  pkg: string;
  /** The installed version, read from the package's own `package.json`. */
  version: string;
  /** The package's parsed `custom-elements.json`. */
  manifest: Manifest;
  /**
   * The package's public entry points (its `exports` subpaths) and the names
   * each one's type declarations export. The resolver imports each component
   * from one of these. Absent when the package's `package.json` wasn't read.
   */
  entryPoints?: PackageEntryPoint[];
}

/**
 * Pick the locally installed components out of a set of manifest fetch outcomes.
 * Pure and side-effect-free: an outcome counts as installed only when it was
 * resolved from local `node_modules` (`source: "local"`) and carries both a
 * parsed manifest and a version. Shared by {@link detectInstalled} and the
 * `context` command so the "scan node_modules + capture the installed version"
 * rule lives in exactly one place.
 */
export function installedFromOutcomes(
  outcomes: readonly ManifestFetchResult[],
): InstalledComponent[] {
  const installed: InstalledComponent[] = [];
  for (const outcome of outcomes) {
    if (outcome.source === "local" && outcome.manifest && outcome.version) {
      installed.push({
        pkg: outcome.target,
        version: outcome.version,
        manifest: outcome.manifest as Manifest,
      });
    }
  }
  return installed;
}

/**
 * A component package installed in `node_modules` without a usable
 * `custom-elements.json`, so it can't be grounded. Usually it's a release that
 * predates CEM publishing; when `unreadable` is set, the file is there but can't
 * be read or parsed.
 */
export interface InstalledWithoutManifest {
  /** The installed npm package, such as `@aurodesignsystem/auro-button`. */
  pkg: string;
  /** The installed version from its `package.json`; `""` when it declares none. */
  version: string;
  /**
   * True when a `custom-elements.json` *is* there but can't be read or parsed.
   * That's a broken install to reinstall, not a release to update. Omitted
   * otherwise.
   */
  unreadable?: true;
}

/**
 * Pick the packages that are installed locally but have no usable manifest out
 * of a set of offline manifest fetch outcomes, including ones whose manifest
 * can't be read or parsed. Pure and side-effect-free; the counterpart of
 * {@link installedFromOutcomes}, which never includes these.
 */
export function withoutManifestFromOutcomes(
  outcomes: readonly ManifestFetchResult[],
): InstalledWithoutManifest[] {
  const found: InstalledWithoutManifest[] = [];
  for (const outcome of outcomes) {
    if (!outcome.manifest && outcome.installedWithoutManifest !== undefined) {
      found.push({
        pkg: outcome.target,
        version: outcome.installedWithoutManifest,
        ...(outcome.manifestUnreadable ? { unreadable: true as const } : {}),
      });
    }
  }
  return found;
}

/** Every curated package's install state, split by whether it can be grounded. */
export interface Installation {
  /** Installed with a manifest: the set `auro init` grounds against. */
  installed: InstalledComponent[];
  /**
   * Installed without a usable manifest, either because the release ships none
   * or because it can't be read or parsed, so these can't be grounded.
   */
  withoutManifest: InstalledWithoutManifest[];
}

/**
 * Scan the current directory's `node_modules` for Auro component packages and
 * classify each as installed with a manifest, installed without one (with its
 * version), or not installed (omitted). It only reads local files and never
 * hits the network. Defaults to the curated candidate list; pass an explicit set
 * to scope the scan.
 */
export async function detectInstallation(
  packages: readonly string[] = AURO_COMPONENT_PACKAGES,
): Promise<Installation> {
  const outcomes = await Promise.all(
    packages.map((pkg) => fetchManifest(pkg, { allowNetwork: false })),
  );
  const modulesRoot = path.join(process.cwd(), "node_modules");
  return {
    installed: installedFromOutcomes(outcomes).map((component) => ({
      ...component,
      entryPoints: readPackageEntryPoints(
        path.join(modulesRoot, ...component.pkg.split("/")),
      ),
    })),
    withoutManifest: withoutManifestFromOutcomes(outcomes),
  };
}

/**
 * Detect which Auro component packages are installed in the current directory's
 * `node_modules`, capturing each one's installed version, manifest, and public
 * entry points (see {@link readPackageEntryPoints}). It only reads local files
 * and never hits the network, so the result reflects exactly what the project
 * has installed (the version-pinned set `auro init` grounds against).
 * Packages installed without a manifest are excluded; use
 * {@link detectInstallation} to see them. Defaults to the curated candidate list;
 * pass an explicit set to scope the scan.
 */
export async function detectInstalled(
  packages: readonly string[] = AURO_COMPONENT_PACKAGES,
): Promise<InstalledComponent[]> {
  return (await detectInstallation(packages)).installed;
}
