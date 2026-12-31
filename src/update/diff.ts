/**
 * Structured API diff for `auro update`. `api-diff`'s `diffManifests` returns
 * only `{bump, source, message}` strings; `update` needs to know *which* member
 * of *which* element changed, and how, to match it against usages (TRD §10)
 * and to offer fixes (§11).
 */

import type {
  ApiDescription,
  ApiEntry,
  ElementApi,
  EntryKind,
} from "./api-model.ts";
import { type Deprecation, parseDeprecation } from "./deprecation.ts";
import { resolveSubpath } from "./surface.ts";

export type ChangeKind = EntryKind | "element" | "export" | "file" | "subpath";

export type ChangeType =
  | "added"
  | "removed"
  | "deprecated"
  | "undeprecated"
  | "default-changed"
  | "type-narrowed"
  | "type-widened";

export interface ApiChange {
  kind: ChangeKind;
  change: ChangeType;
  /** Element tag; `""` for package-level changes. */
  tag: string;
  /** Member name (`""` is the default slot), export name, or file path. */
  name: string;
  /** Fields only: the attribute name, when there is one. */
  attribute?: string;
  before?: ApiEntry;
  after?: ApiEntry;
  /** Set for `deprecated`, and for `removed` when the base had deprecated it. */
  deprecation?: Deprecation;
  /** Human-readable detail, e.g. the old and new default. */
  detail?: string;
  breaking: boolean;
}

// ─── value normalisation ────────────────────────────────────────────────────

function unquote(value: string): string {
  return value.trim().replace(/^[`'"]+|[`'"]+$/gu, "");
}

export function normaliseDefault(value: string | undefined): string {
  return unquote(value ?? "");
}

/** Literal members of a union type, unquoted and sorted. Empty for non-unions. */
export function unionValues(type: string | undefined): string[] {
  if (!type || !type.includes("|")) {
    return [];
  }
  const parts = type.split("|").map(unquote).filter(Boolean);
  return [...new Set(parts)].sort();
}

// ─── entry comparison ───────────────────────────────────────────────────────

function compareEntry(
  tag: string,
  before: ApiEntry,
  after: ApiEntry,
  changes: ApiChange[],
): void {
  const base = {
    kind: before.kind,
    tag,
    name: after.name,
    attribute: after.attribute,
  };
  if (before.deprecated === undefined && after.deprecated !== undefined) {
    changes.push({
      ...base,
      change: "deprecated",
      before,
      after,
      deprecation: parseDeprecation(after.deprecated),
      breaking: false,
    });
  } else if (
    before.deprecated !== undefined &&
    after.deprecated === undefined
  ) {
    changes.push({
      ...base,
      change: "undeprecated",
      before,
      after,
      breaking: false,
    });
  }
  // Older tables leave defaults blank where newer ones fill them in, so only a
  // change between two stated defaults counts (TRD §8.2: B is weaker on these).
  const oldDefault = normaliseDefault(before.default);
  const newDefault = normaliseDefault(after.default);
  if (oldDefault && newDefault && oldDefault !== newDefault) {
    changes.push({
      ...base,
      change: "default-changed",
      before,
      after,
      detail: `${oldDefault} → ${newDefault}`,
      breaking: true,
    });
  }
  const oldValues = unionValues(before.type);
  const newValues = unionValues(after.type);
  if (oldValues.length && newValues.length) {
    const dropped = oldValues.filter((value) => !newValues.includes(value));
    const added = newValues.filter((value) => !oldValues.includes(value));
    if (dropped.length) {
      changes.push({
        ...base,
        change: "type-narrowed",
        before,
        after,
        detail: `no longer accepts ${dropped.map((v) => `"${v}"`).join(", ")}`,
        breaking: true,
      });
    }
    if (added.length) {
      changes.push({
        ...base,
        change: "type-widened",
        before,
        after,
        detail: `now accepts ${added.map((v) => `"${v}"`).join(", ")}`,
        breaking: false,
      });
    }
  }
}

/**
 * An entry's identity within its kind. Manifests spell the default slot `""` or
 * `"default"`, and markup fills both the same way, so they're one slot.
 */
function entryKey(entry: ApiEntry): string {
  return entry.kind === "slot" && entry.name === "default" ? "" : entry.name;
}

/**
 * Whether two fields are the same API under different spellings: one's
 * property or attribute is the other's, ignoring case (attributes are
 * case-insensitive in HTML).
 */
function fieldsMatch(a: ApiEntry, b: ApiEntry): boolean {
  const names = (entry: ApiEntry) =>
    [entry.name, entry.attribute]
      .filter((name): name is string => Boolean(name))
      .map((name) => name.toLowerCase());
  const other = names(b);
  return names(a).some((name) => other.includes(name));
}

function diffElement(
  before: ElementApi,
  after: ElementApi,
  changes: ApiChange[],
): void {
  const tag = after.tag;
  const matched = new Set<ApiEntry>();
  const pairs = new Map<ApiEntry, ApiEntry>();
  const unmatched = (entry: ApiEntry) => !matched.has(entry);
  // Pair entries one-to-one, exact names first, so a loose field/attribute
  // match can't take an entry that has an exact counterpart of its own (an
  // `open` property next to an `isPopoverVisible` field reflected as `open`).
  for (const entry of before.entries) {
    const counterpart = after.entries.find(
      (candidate) =>
        unmatched(candidate) &&
        candidate.kind === entry.kind &&
        entryKey(candidate) === entryKey(entry),
    );
    if (counterpart) {
      matched.add(counterpart);
      pairs.set(entry, counterpart);
    }
  }
  for (const entry of before.entries) {
    if (pairs.has(entry) || entry.kind !== "field") {
      continue;
    }
    const counterpart = after.entries.find(
      (candidate) =>
        unmatched(candidate) &&
        candidate.kind === "field" &&
        fieldsMatch(entry, candidate),
    );
    if (counterpart) {
      matched.add(counterpart);
      pairs.set(entry, counterpart);
    }
  }
  for (const entry of before.entries) {
    const counterpart = pairs.get(entry);
    if (counterpart) {
      compareEntry(tag, entry, counterpart, changes);
    } else {
      changes.push({
        kind: entry.kind,
        change: "removed",
        tag,
        name: entry.name,
        attribute: entry.attribute,
        before: entry,
        deprecation:
          entry.deprecated === undefined
            ? undefined
            : parseDeprecation(entry.deprecated),
        breaking: true,
      });
    }
  }
  for (const entry of after.entries) {
    if (!matched.has(entry)) {
      changes.push({
        kind: entry.kind,
        change: entry.deprecated === undefined ? "added" : "deprecated",
        tag,
        name: entry.name,
        attribute: entry.attribute,
        after: entry,
        breaking: false,
      });
    }
  }
}

// ─── package surface ────────────────────────────────────────────────────────

/** Bundler chunks (`name-C7ifrkNs.js`), maps and types aren't entry points. */
function isEntryFile(file: string): boolean {
  return (
    /\.(m?js|css)$/u.test(file) &&
    !/-[A-Za-z0-9_-]{8}\.m?js$/u.test(file) &&
    !/\.min\.js$/u.test(file) &&
    !/^(demo|packageScripts|scripts|test)\//u.test(file)
  );
}

function diffSurface(
  before: ApiDescription,
  after: ApiDescription,
  changes: ApiChange[],
): void {
  const oldExports = new Map(
    before.surface.rootExports.map((e) => [e.name, e]),
  );
  const newExports = new Map(after.surface.rootExports.map((e) => [e.name, e]));
  for (const [name, entry] of oldExports) {
    const next = newExports.get(name);
    if (!next) {
      changes.push({
        kind: "export",
        change: "removed",
        tag: "",
        name,
        deprecation:
          entry.deprecated === undefined
            ? undefined
            : parseDeprecation(entry.deprecated),
        breaking: true,
      });
    } else if (
      entry.deprecated === undefined &&
      next.deprecated !== undefined
    ) {
      changes.push({
        kind: "export",
        change: "deprecated",
        tag: "",
        name,
        deprecation: parseDeprecation(next.deprecated),
        breaking: false,
      });
    }
  }
  for (const name of newExports.keys()) {
    if (!oldExports.has(name)) {
      changes.push({
        kind: "export",
        change: "added",
        tag: "",
        name,
        breaking: false,
      });
    }
  }
  // A file that was importable (no `exports`, or allowed by it) and no longer
  // resolves breaks deep imports and CDN URLs alike.
  for (const file of before.surface.files.filter(isEntryFile)) {
    const wasImportable = resolveSubpath(before.surface, `./${file}`) === file;
    if (!after.surface.files.includes(file)) {
      changes.push({
        kind: "file",
        change: "removed",
        tag: "",
        name: file,
        breaking: true,
      });
    } else if (wasImportable && !resolveSubpath(after.surface, `./${file}`)) {
      changes.push({
        kind: "subpath",
        change: "removed",
        tag: "",
        name: file,
        detail:
          "still published (CDN URLs work) but `exports` no longer allows importing it",
        breaking: true,
      });
    }
  }
}

// ─── public ─────────────────────────────────────────────────────────────────

export function diffApis(
  before: ApiDescription,
  after: ApiDescription,
): ApiChange[] {
  const changes: ApiChange[] = [];
  const described = before.source !== "none" && after.source !== "none";
  if (described) {
    for (const element of before.elements) {
      const next = after.elements.find((e) => e.tag === element.tag);
      if (next) {
        diffElement(element, next, changes);
      } else {
        changes.push({
          kind: "element",
          change: "removed",
          tag: element.tag,
          name: element.tag,
          breaking: true,
        });
      }
    }
    for (const element of after.elements) {
      if (!before.elements.some((e) => e.tag === element.tag)) {
        changes.push({
          kind: "element",
          change: "added",
          tag: element.tag,
          name: element.tag,
          breaking: false,
        });
      }
    }
  }
  diffSurface(before, after, changes);
  return changes;
}

/** The bump a set of changes requires, by the same rules as `api-diff`. */
export function requiredBump(
  changes: ApiChange[],
): "major" | "minor" | "patch" {
  if (changes.some((change) => change.breaking)) {
    return "major";
  }
  if (changes.some((change) => change.change !== "undeprecated")) {
    return "minor";
  }
  return "patch";
}

/** Readable one-line label for a change, e.g. "attribute `appearance` removed". */
export function describeChange(change: ApiChange): string {
  const noun: Record<ChangeKind, string> = {
    field: change.attribute ? "attribute" : "property",
    method: "method",
    event: "event",
    slot: "slot",
    "css-part": "CSS part",
    "css-property": "CSS custom property",
    element: "element",
    export: "export",
    file: "file",
    subpath: "import path",
  };
  const name =
    change.kind === "slot" && change.name === ""
      ? "default slot"
      : `\`${change.attribute ?? change.name}\``;
  const verb = change.change.replace("-", " ");
  const detail = change.detail ? ` (${change.detail})` : "";
  return `${noun[change.kind]} ${name} ${verb}${detail}`;
}
