import { readFile } from "node:fs/promises";
import path from "node:path";
import process from "node:process";

const UNPKG_BASE = "https://unpkg.com";
const REGISTRY_BASE = "https://registry.npmjs.org";

/**
 * Abort a manifest request that stalls. Without this a single connection that
 * is accepted but never answered would hang the CLI indefinitely — `auro cem`
 * fetches every component concurrently via `Promise.all`, so one stalled
 * request would leave the whole command spinning forever.
 */
const REQUEST_TIMEOUT_MS = 10_000;

/** Outcome of resolving a package's Custom Elements Manifest. */
export interface ManifestFetchResult {
  /** The npm package (or `package@tag`) that was requested. */
  target: string;
  /** Parsed custom-elements.json, or null when it could not be resolved. */
  manifest: unknown;
  /** Where the manifest was resolved from, when successful. */
  source?: "local" | "unpkg";
  /** Resolved package version. Currently only known for local reads. */
  version?: string;
  /**
   * Set on an offline (`allowNetwork: false`) miss when the package *is*
   * installed in local `node_modules` but has no usable `custom-elements.json`
   * there, such as a release that predates CEM publishing or a corrupt install
   * (see {@link manifestUnreadable}). Holds the installed version from its
   * `package.json` (`""` when it declares none), so callers can tell
   * "installed without a CEM" apart from "not installed".
   */
  installedWithoutManifest?: string;
  /**
   * Set alongside {@link installedWithoutManifest} when the package's
   * `custom-elements.json` *exists* but couldn't be read or parsed (a corrupt or
   * partial install), so callers don't mistake it for a release with no CEM.
   */
  manifestUnreadable?: true;
  /** Human-readable reason the manifest was unavailable. */
  reason?: string;
  /** True when the failure was transient (network/5xx/parse), not a genuine 404. */
  transient?: boolean;
}

/** Options controlling how a manifest is resolved. */
export interface FetchManifestOptions {
  /**
   * Reads an installed copy from the current directory's `node_modules` before
   * falling back to unpkg. Applies only when `target` has no explicit version or
   * tag, which the local install may not match. Defaults to true.
   */
  preferLocal?: boolean;
  /**
   * Allow network (unpkg) fetches. Defaults to true. When false, only a local
   * read is attempted and a miss returns a non-transient result.
   */
  allowNetwork?: boolean;
}

/**
 * Splits a target into its package name and optional version/tag. The scope's
 * leading `@` (`@scope/name`) isn't a separator; only a later `@` is:
 * `@aurodesignsystem/auro-button@3.0.0` → `{ pkg, ref: "3.0.0" }`.
 */
function parseTarget(target: string): { pkg: string; ref?: string } {
  const at = target.lastIndexOf("@");
  if (at > 0) {
    return { pkg: target.slice(0, at), ref: target.slice(at + 1) };
  }
  return { pkg: target };
}

/**
 * Checks whether `child` resolves to `parent` itself or a path nested inside
 * it, which keeps local reads confined to the intended directory.
 */
function isInside(parent: string, child: string): boolean {
  const rel = path.relative(parent, child);
  return rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel));
}

/** What a local `node_modules` read found for a package. */
type LocalRead =
  /** Not installed (or its `package.json` is unreadable). */
  | { kind: "missing" }
  /** Installed, but ships no manifest file. */
  | { kind: "no-manifest"; version?: string }
  /** Installed with a manifest file that couldn't be read or parsed. */
  | { kind: "unreadable-manifest"; version?: string }
  /** Installed with a parsed manifest. */
  | { kind: "manifest"; result: ManifestFetchResult };

/**
 * Reads an installed package's manifest from the current directory's
 * `node_modules`. It tells apart a package that isn't installed, one installed
 * with no manifest file, one whose manifest can't be read or parsed, and one
 * with a usable manifest, so the caller can fall back to unpkg or report the
 * installed version. The manifest path comes from the package's
 * `customElements` field when that points inside the package, and is
 * `custom-elements.json` otherwise.
 */
async function readLocalManifest(pkg: string): Promise<LocalRead> {
  const modulesRoot = path.join(process.cwd(), "node_modules");
  const pkgDir = path.join(modulesRoot, ...pkg.split("/"));
  // Defense-in-depth: package names come from the curated static list or the
  // user's own CLI argument (never untrusted network data), but a name with a
  // `..` segment could still resolve outside node_modules — refuse it.
  if (!isInside(modulesRoot, pkgDir)) {
    return { kind: "missing" };
  }

  let version: string | undefined;
  let manifestRelPath = "custom-elements.json";
  try {
    const pkgJson = JSON.parse(
      await readFile(path.join(pkgDir, "package.json"), "utf-8"),
    );
    if (typeof pkgJson.version === "string") {
      version = pkgJson.version;
    }
    // The `customElements` field comes from the installed package's own
    // package.json; constrain it to the package directory so a malformed or
    // hostile value can't redirect the read at a file outside the package.
    if (
      typeof pkgJson.customElements === "string" &&
      isInside(pkgDir, path.resolve(pkgDir, pkgJson.customElements))
    ) {
      manifestRelPath = pkgJson.customElements;
    }
  } catch {
    // Not installed (or unreadable package.json) — no local copy.
    return { kind: "missing" };
  }

  try {
    const manifest = JSON.parse(
      await readFile(path.join(pkgDir, manifestRelPath), "utf-8"),
    );
    return {
      kind: "manifest",
      result: { target: pkg, manifest, source: "local", version },
    };
  } catch (error) {
    // Only a missing file means the release ships no manifest (e.g. one that
    // predates CEM publishing). Anything else — a parse error, a permissions
    // problem — is a broken install, which "update the package" won't explain.
    // Either way the caller can fall back to unpkg or report it.
    const code = (error as NodeJS.ErrnoException).code;
    return code === "ENOENT" || code === "ENOTDIR"
      ? { kind: "no-manifest", version }
      : { kind: "unreadable-manifest", version };
  }
}

/**
 * Resolves a package's Custom Elements Manifest (`custom-elements.json`),
 * preferring a copy installed in the current directory's `node_modules` (so the
 * API shown matches the version the user actually has) and falling back to
 * unpkg when there's no usable installed copy. Never throws: failures are
 * returned as a result so callers can distinguish a genuine absence (404) from a
 * transient error. `target` may be a bare package name (`@aurodesignsystem/auro-button`)
 * or include a dist-tag or version (`@aurodesignsystem/auro-button@latest`).
 */
export async function fetchManifest(
  target: string,
  options: FetchManifestOptions = {},
): Promise<ManifestFetchResult> {
  const { preferLocal = true, allowNetwork = true } = options;
  const { ref } = parseTarget(target);

  // Local-first only when no explicit version/tag was requested.
  if (preferLocal && !ref) {
    const local = await readLocalManifest(target);
    if (local.kind === "manifest") {
      return { ...local.result, target };
    }
    // Offline, an installed package without a manifest can't be resolved — say
    // so (with its installed version) rather than reporting it as not installed.
    if (local.kind === "no-manifest" && !allowNetwork) {
      return {
        target,
        manifest: null,
        reason:
          "installed locally but ships no custom-elements.json, and network fetching is disabled",
        installedWithoutManifest: local.version ?? "",
      };
    }
    if (local.kind === "unreadable-manifest" && !allowNetwork) {
      return {
        target,
        manifest: null,
        reason:
          "installed locally but its custom-elements.json can't be read or parsed, and network fetching is disabled",
        installedWithoutManifest: local.version ?? "",
        manifestUnreadable: true,
      };
    }
  }

  if (!allowNetwork) {
    return {
      target,
      manifest: null,
      reason: "not installed locally and network fetching is disabled",
    };
  }

  const url = `${UNPKG_BASE}/${target}/custom-elements.json`;

  let response: Response;
  try {
    response = await fetch(url, {
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
  } catch (error) {
    const timedOut =
      error instanceof DOMException && error.name === "TimeoutError";
    const message = timedOut
      ? `timed out after ${REQUEST_TIMEOUT_MS / 1000}s`
      : error instanceof Error
        ? error.message
        : String(error);
    return {
      target,
      manifest: null,
      reason: `request failed (${message})`,
      transient: true,
    };
  }

  if (response.status === 404) {
    return {
      target,
      manifest: null,
      reason: "no custom-elements.json published",
    };
  }

  if (!response.ok) {
    return {
      target,
      manifest: null,
      reason: `HTTP ${response.status}`,
      transient: true,
    };
  }

  try {
    return { target, manifest: await response.json(), source: "unpkg" };
  } catch {
    return {
      target,
      manifest: null,
      reason: "custom-elements.json is not valid JSON",
      transient: true,
    };
  }
}

/** A set of fetch outcomes split by how their failures should be treated. */
export interface OutcomePartition {
  /** Every outcome that yielded no manifest — genuine 404s and transient
   *  failures alike (all are absent from the aggregate). */
  skipped: ManifestFetchResult[];
  /** The subset of skips that failed transiently. Their absence means a manifest
   *  that *should* be present is missing, so any aggregate built from the
   *  remaining sources is incomplete and the run should be treated as failed. */
  transientFailures: ManifestFetchResult[];
}

/**
 * Partition fetch outcomes into those that produced no manifest and, within
 * those, the ones that failed transiently. A genuine 404 is an expected skip
 * (not every package publishes a CEM), whereas a transient failure (network
 * error, timeout, 5xx, unparseable body) means an expected manifest is missing —
 * distinguishing the two lets a caller skip the former but fail on the latter.
 */
export function partitionOutcomes(
  outcomes: ManifestFetchResult[],
): OutcomePartition {
  const skipped = outcomes.filter((outcome) => !outcome.manifest);
  return {
    skipped,
    transientFailures: skipped.filter((outcome) => outcome.transient),
  };
}

/**
 * Fetch the latest published version of a package from the npm registry.
 * Returns null on any failure — staleness reporting is best-effort and must
 * never break the command that calls it.
 */
export async function fetchLatestVersion(pkg: string): Promise<string | null> {
  try {
    const response = await fetch(`${REGISTRY_BASE}/${pkg}/latest`, {
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
    if (!response.ok) {
      return null;
    }
    const data = (await response.json()) as { version?: unknown };
    return typeof data.version === "string" ? data.version : null;
  } catch {
    return null;
  }
}
