/**
 * A package's API as `auro update` compares it, read from its
 * `custom-elements.json` (CEM). `update` runs only after `auro init`, which
 * grounds only manifest-shipping versions, so the CEM is always there.
 *
 * Fields merge the property and its reflected attribute into one entry, so a
 * usage matches on either name (TRD §10.3).
 */

import { deprecatedFromDescription } from "./deprecation.ts";

export type EntryKind =
  | "field"
  | "method"
  | "event"
  | "slot"
  | "css-part"
  | "css-property";

export interface ApiEntry {
  kind: EntryKind;
  /** Property name for fields; `""` is the default slot. */
  name: string;
  /** Fields only: the attribute it reflects to, when there is one. */
  attribute?: string;
  type?: string;
  default?: string;
  description?: string;
  static?: boolean;
  /** Deprecation text; `""` when deprecated without a message. */
  deprecated?: string;
}

export interface ElementApi {
  tag: string;
  className?: string;
  entries: ApiEntry[];
}

export interface RootExport {
  name: string;
  deprecated?: string;
}

/** What the package exposes as files and modules, which no API table lists. */
export interface PackageSurface {
  main?: string;
  /** `package.json` `exports`, untouched. */
  exports?: unknown;
  /** Every published file, relative, with `/` separators. */
  files: string[];
  /** Named exports of the package root. */
  rootExports: RootExport[];
}

export type ApiSource = "cem" | "none";

export interface ApiDescription {
  version: string;
  source: ApiSource;
  elements: ElementApi[];
  surface: PackageSurface;
}

// ─── CEM ────────────────────────────────────────────────────────────────────

interface CemNamed {
  name: string;
  description?: string;
  summary?: string;
  deprecated?: boolean | string;
  type?: { text?: string };
  default?: string;
}

interface CemAttribute extends CemNamed {
  fieldName?: string;
}

interface CemMember extends CemNamed {
  kind: string;
  privacy?: string;
  static?: boolean;
  /** The attribute a field reflects, when the analyzer records it. */
  attribute?: string;
}

interface CemDeclaration extends CemNamed {
  kind?: string;
  tagName?: string;
  customElement?: boolean;
  attributes?: CemAttribute[];
  members?: CemMember[];
  events?: CemNamed[];
  slots?: CemNamed[];
  cssParts?: CemNamed[];
  cssProperties?: CemNamed[];
}

export interface CemManifest {
  modules?: { path?: string; declarations?: CemDeclaration[] }[];
}

function deprecationOf(entry: CemNamed): string | undefined {
  if (typeof entry.deprecated === "string") {
    return entry.deprecated.trim();
  }
  if (entry.deprecated === true) {
    return "";
  }
  return deprecatedFromDescription(entry.description ?? entry.summary);
}

function isPublic(member: CemMember): boolean {
  return (
    member.privacy !== "private" &&
    member.privacy !== "protected" &&
    typeof member.name === "string" &&
    !member.name.startsWith("#")
  );
}

function simple(kind: EntryKind, entry: CemNamed): ApiEntry {
  return {
    kind,
    name: entry.name ?? "",
    type: entry.type?.text,
    description: entry.description ?? entry.summary,
    deprecated: deprecationOf(entry),
  };
}

function elementFromCem(declaration: CemDeclaration): ElementApi {
  const entries: ApiEntry[] = [];
  const fields = new Map<string, ApiEntry>();
  // The attribute each field says it reflects, for attributes whose `fieldName`
  // doesn't match the field (inherited ones can carry a lowercased name).
  const reflected = new Map<string, ApiEntry>();
  for (const member of declaration.members ?? []) {
    if (!isPublic(member)) {
      continue;
    }
    if (member.kind === "field") {
      const field: ApiEntry = {
        ...simple("field", member),
        default: member.default,
        static: member.static,
      };
      fields.set(member.name, field);
      if (member.attribute) {
        reflected.set(member.attribute, field);
      }
      entries.push(field);
    } else if (member.kind === "method") {
      entries.push({ ...simple("method", member), static: member.static });
    }
  }
  /** The field an attribute belongs to, if any public field claims it. */
  const fieldFor = (attribute: CemAttribute): ApiEntry | undefined => {
    const byName = attribute.fieldName
      ? fields.get(attribute.fieldName)
      : undefined;
    if (byName) {
      return byName;
    }
    const byReflection = reflected.get(attribute.name);
    if (byReflection && byReflection.attribute === undefined) {
      return byReflection;
    }
    const lower = attribute.fieldName?.toLowerCase();
    return lower
      ? [...fields.values()].find(
          (field) =>
            field.attribute === undefined && field.name.toLowerCase() === lower,
        )
      : undefined;
  };
  for (const attribute of declaration.attributes ?? []) {
    const field = fieldFor(attribute);
    if (field) {
      field.attribute = attribute.name;
      field.deprecated ??= deprecationOf(attribute);
      field.default ??= attribute.default;
      field.type ??= attribute.type?.text;
    } else {
      // An attribute whose field is private (or missing) is still usable from
      // markup, so it stays in the API.
      entries.push({
        ...simple("field", attribute),
        name: attribute.fieldName ?? attribute.name,
        attribute: attribute.name,
        default: attribute.default,
      });
    }
  }
  for (const event of declaration.events ?? []) {
    entries.push(simple("event", event));
  }
  for (const slot of declaration.slots ?? []) {
    entries.push(simple("slot", slot));
  }
  for (const part of declaration.cssParts ?? []) {
    entries.push(simple("css-part", part));
  }
  for (const property of declaration.cssProperties ?? []) {
    entries.push({
      ...simple("css-property", property),
      default: property.default,
    });
  }
  return {
    tag: declaration.tagName ?? "",
    className: declaration.name,
    entries,
  };
}

/** Elements with a tag name, plus deprecations of module-level functions. */
export function readCem(manifest: CemManifest): {
  elements: ElementApi[];
  functions: RootExport[];
} {
  const elements: ElementApi[] = [];
  const functions: RootExport[] = [];
  for (const module of manifest.modules ?? []) {
    for (const declaration of module.declarations ?? []) {
      if (declaration.customElement && declaration.tagName) {
        elements.push(elementFromCem(declaration));
      } else if (declaration.kind === "function") {
        functions.push({
          name: declaration.name,
          deprecated: deprecationOf(declaration),
        });
      }
    }
  }
  return { elements, functions };
}

// ─── lookups ────────────────────────────────────────────────────────────────

export function findElement(
  api: ApiDescription | undefined,
  tag: string,
): ElementApi | undefined {
  return api?.elements.find((element) => element.tag === tag);
}

/**
 * The field a markup name refers to. HTML attributes are case-insensitive;
 * properties are matched exactly (TRD §10.3). A name hits a field if it is
 * either its property or its attribute.
 */
export function findField(
  element: ElementApi | undefined,
  name: string,
  options: { caseSensitive?: boolean } = {},
): ApiEntry | undefined {
  if (!element) {
    return undefined;
  }
  const lower = name.toLowerCase();
  return element.entries.find(
    (entry) =>
      entry.kind === "field" &&
      (entry.name === name ||
        entry.attribute === name ||
        (!options.caseSensitive &&
          (entry.attribute?.toLowerCase() === lower ||
            entry.name.toLowerCase() === lower))),
  );
}

export function findEntry(
  element: ElementApi | undefined,
  kind: EntryKind,
  name: string,
): ApiEntry | undefined {
  if (kind === "field") {
    return findField(element, name);
  }
  return element?.entries.find(
    (entry) => entry.kind === kind && entry.name === name,
  );
}
