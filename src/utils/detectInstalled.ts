import { readdirSync } from "node:fs";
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
 * Picks the packages that are installed locally but have no usable manifest out
 * of a set of offline manifest fetch outcomes, including ones whose manifest
 * can't be read or parsed. It's pure and side-effect-free, and it's the
 * counterpart of {@link installedFromOutcomes}, which never includes these.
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

/** The scanned packages that are installed, split by whether they can be grounded. */
export interface Installation {
  /** Installed with a manifest: the set `auro init` grounds against. */
  installed: InstalledComponent[];
  /**
   * Installed without a usable manifest, either because the release ships none
   * or because it can't be read or parsed, so these can't be grounded.
   */
  withoutManifest: InstalledWithoutManifest[];
}

/** The npm scope every Auro package is published under. */
const AURO_SCOPE = "@aurodesignsystem";

/**
 * The `@aurodesignsystem/*` packages installed in `<modulesRoot>/@aurodesignsystem`,
 * whether or not they're components. Returns `[]` when the folder is missing.
 */
function installedScopePackages(modulesRoot: string): string[] {
  try {
    return readdirSync(path.join(modulesRoot, AURO_SCOPE), {
      withFileTypes: true,
    })
      .filter((entry) => entry.isDirectory() || entry.isSymbolicLink())
      .map((entry) => `${AURO_SCOPE}/${entry.name}`);
  } catch {
    return [];
  }
}

/**
 * Scans the current directory's `node_modules` for Auro component packages and
 * classifies each as installed with a manifest, installed without one (with its
 * version), or not installed (omitted). It only reads local files and never
 * hits the network.
 *
 * By default it checks the curated candidate list plus any other installed
 * `@aurodesignsystem/*` package that ships a `custom-elements.json`, such as a
 * component that isn't on the list yet. A package found only that way and
 * shipping no manifest (design tokens, stylesheets, the CLI itself) isn't a
 * component, so it's left out rather than reported as installed without one.
 * Pass an explicit set to scan only those packages.
 */
export async function detectInstallation(
  packages?: readonly string[],
): Promise<Installation> {
  const modulesRoot = path.join(process.cwd(), "node_modules");
  const listed = packages ?? AURO_COMPONENT_PACKAGES;
  const candidates = packages
    ? listed
    : [
        ...listed,
        ...installedScopePackages(modulesRoot).filter(
          (pkg) => !listed.includes(pkg),
        ),
      ];
  const outcomes = await Promise.all(
    candidates.map((pkg) => fetchManifest(pkg, { allowNetwork: false })),
  );
  return {
    installed: installedFromOutcomes(outcomes).map((component) => ({
      ...component,
      entryPoints: readPackageEntryPoints(
        path.join(modulesRoot, ...component.pkg.split("/")),
      ),
    })),
    withoutManifest: withoutManifestFromOutcomes(
      outcomes.filter((outcome) => listed.includes(outcome.target)),
    ),
  };
}

/**
 * Detects which Auro component packages are installed in the current directory's
 * `node_modules`, capturing each one's installed version, manifest, and public
 * entry points (see {@link readPackageEntryPoints}). It scans the curated
 * candidate list plus any other installed `@aurodesignsystem/*` package that
 * ships a manifest, unless you pass an explicit set. It only reads local files,
 * so the result reflects exactly what the project has installed (the
 * version-pinned set `auro init` grounds against). Packages installed without a
 * manifest are excluded; use {@link detectInstallation} to see them.
 */
export async function detectInstalled(
  packages?: readonly string[],
): Promise<InstalledComponent[]> {
  return (await detectInstallation(packages)).installed;
}
