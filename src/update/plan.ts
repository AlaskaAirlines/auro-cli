/**
 * Resolve what an update means for one package (`auro update` TRD §7.3–7.4,
 * §8): the target (newest version npm hasn't deprecated), the "step" option
 * when the jump crosses `stepThreshold` majors, the net
 * API diff, and a per-release walk that checks each version label against the
 * diff (§8.4) and collects release notes and deprecation texts on the way.
 */

import { readFile } from "node:fs/promises";
import path from "node:path";
import semver from "semver";
import type { ApiDescription, EntryKind } from "./api-model.ts";
import { type ChangelogEntry, ownEntry } from "./changelog.ts";
import { type ApiChange, diffApis, requiredBump } from "./diff.ts";
import type { Registry } from "./registry.ts";
import { loadApiDescription } from "./surface.ts";

export interface Hop {
  from: string;
  to: string;
  /** What the version number claims. */
  label: "major" | "minor" | "patch";
  /** What the API diff requires; `undefined` when either side is undescribed. */
  required?: "major" | "minor" | "patch";
  labelHidesBreaking: boolean;
  changes: ApiChange[];
  notes?: ChangelogEntry;
  /** `npm deprecate` message on `to`. */
  deprecated?: string;
  /** The API of `to`. */
  api: ApiDescription;
}

export interface DeprecationRecord {
  text: string;
  /** First version that carried the deprecation. */
  since: string;
}

export interface UpdatePlan {
  package: string;
  installed: string;
  installedDeprecated?: string;
  latest: string;
  target: string;
  /** Why the target isn't simply `latest`, when it isn't. */
  targetNote?: string;
  majorsBehind: number;
  /** "Update to N.x only" (TRD §7.3), when the jump crosses enough majors. */
  step?: string;
  /** Versions in range that npm marks as bad. */
  avoided: { version: string; message: string }[];
  /**
   * Set when either side ships no `custom-elements.json`. `update` runs only
   * after `auro init`, which needs one too, so the row says to fix that first.
   */
  unsupported?: string;
  before: ApiDescription;
  after: ApiDescription;
  /** Net change from installed to target. */
  changes: ApiChange[];
  hops: Hop[];
  /** `tag|kind|name` (or `|export|name`) → earliest deprecation in range. */
  deprecations: Map<string, DeprecationRecord>;
}

export interface PlanOptions {
  /** Explicit target; default is the newest version npm hasn't deprecated. */
  to?: string;
  stepThreshold?: number;
}

export function deprecationKey(
  tag: string,
  kind: EntryKind | "export",
  name: string,
): string {
  return `${tag}|${kind}|${kind === "field" ? name.toLowerCase() : name}`;
}

function unsupportedReason(
  pkg: string,
  before: ApiDescription,
  after: ApiDescription,
): string | undefined {
  if (before.source === "none") {
    return `${pkg}@${before.version} ships no custom-elements.json. Update it to a version that does, then run \`auro init\`.`;
  }
  if (after.source === "none") {
    return `${pkg}@${after.version} ships no custom-elements.json, so its changes can't be checked.`;
  }
  return undefined;
}

function labelOf(from: string, to: string): Hop["label"] {
  const diff = semver.diff(from, to);
  if (diff === "major" || diff === "premajor") {
    return "major";
  }
  if (diff === "minor" || diff === "preminor") {
    return "minor";
  }
  return "patch";
}

function recordDeprecations(
  api: ApiDescription,
  into: Map<string, DeprecationRecord>,
): void {
  for (const element of api.elements) {
    for (const entry of element.entries) {
      if (entry.deprecated === undefined) {
        continue;
      }
      const keys = [deprecationKey(element.tag, entry.kind, entry.name)];
      if (entry.attribute) {
        keys.push(deprecationKey(element.tag, entry.kind, entry.attribute));
      }
      for (const key of keys) {
        if (!into.has(key)) {
          into.set(key, { text: entry.deprecated, since: api.version });
        }
      }
    }
  }
  for (const fn of api.surface.rootExports) {
    const key = deprecationKey("", "export", fn.name);
    if (fn.deprecated !== undefined && !into.has(key)) {
      into.set(key, { text: fn.deprecated, since: api.version });
    }
  }
}

export async function planUpdate(
  registry: Registry,
  pkg: string,
  installed: string,
  options: PlanOptions = {},
): Promise<UpdatePlan> {
  const packument = await registry.packument(pkg);
  const published = Object.keys(packument.versions)
    .filter((version) => semver.valid(version) && !semver.prerelease(version))
    .sort(semver.compare);
  const deprecatedOf = (version: string) =>
    packument.versions[version]?.deprecated;
  const latest = packument["dist-tags"].latest ?? published.at(-1) ?? installed;

  let target = options.to ?? latest;
  let targetNote: string | undefined;
  if (!options.to && deprecatedOf(target)) {
    const fallback = published
      .filter(
        (version) => semver.lte(version, latest) && !deprecatedOf(version),
      )
      .at(-1);
    if (fallback) {
      targetNote = `latest (${latest}) is marked "${deprecatedOf(latest)}"; using ${fallback}`;
      target = fallback;
    }
  }

  const majorsBehind = semver.major(target) - semver.major(installed);
  let step: string | undefined;
  if (majorsBehind >= (options.stepThreshold ?? 2)) {
    const nextMajor = semver.major(installed) + 1;
    step = published
      .filter(
        (version) =>
          semver.major(version) === nextMajor && !deprecatedOf(version),
      )
      .at(-1);
  }

  const inRange = published.filter(
    (version) => semver.gt(version, installed) && semver.lte(version, target),
  );
  const avoided = inRange
    .filter((version) => deprecatedOf(version))
    .map((version) => ({ version, message: deprecatedOf(version) ?? "" }));

  const apis = new Map<string, ApiDescription>();
  const load = async (version: string) => {
    let api = apis.get(version);
    if (!api) {
      api = await loadApiDescription(
        await registry.packageDir(pkg, version),
        version,
      );
      apis.set(version, api);
    }
    return api;
  };

  const before = await load(installed);
  const after = await load(target);
  const deprecations = new Map<string, DeprecationRecord>();
  recordDeprecations(before, deprecations);

  const hops: Hop[] = [];
  let previous = before;
  for (const version of inRange) {
    const next = await load(version);
    const changes = diffApis(previous, next);
    const described = previous.source !== "none" && next.source !== "none";
    const label = labelOf(previous.version, version);
    const required = described ? requiredBump(changes) : undefined;
    const dir = await registry.packageDir(pkg, version);
    const changelog = await readFile(
      path.join(dir, "CHANGELOG.md"),
      "utf8",
    ).catch(() => "");
    hops.push({
      from: previous.version,
      to: version,
      label,
      required,
      labelHidesBreaking:
        (required === "major" || changes.some((c) => c.breaking)) &&
        label !== "major",
      changes,
      notes: ownEntry(changelog, version),
      deprecated: deprecatedOf(version),
      api: next,
    });
    recordDeprecations(next, deprecations);
    previous = next;
  }

  return {
    package: pkg,
    installed,
    installedDeprecated: deprecatedOf(installed),
    latest,
    target,
    targetNote,
    majorsBehind,
    step,
    avoided,
    unsupported: unsupportedReason(pkg, before, after),
    before,
    after,
    changes: diffApis(before, after),
    hops,
    deprecations,
  };
}
