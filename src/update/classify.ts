/**
 * Match a project's usages against an update plan (`auro update` TRD §10–11):
 *
 *  - **Affects you** — a change in this update touches a `certain`, static
 *    usage. Drives the row's default; may offer a fix.
 *  - **Worth a look** — anything weaker: `inferred` or dynamic usages, spreads.
 *  - **Already not part of the API** — not in the installed version either, so
 *    not caused by this update (§10.2).
 *  - **Already deprecated** — deprecated before this update; still works.
 *
 * Fixes are offered only for the §11.1 shapes, and applied only to `certain`,
 * static, exactly matched usages (§11.3); everything else is guided.
 */

import type { Usage } from "../scanner/types.ts";
import {
  type ApiDescription,
  type ApiEntry,
  type EntryKind,
  findElement,
  findField,
} from "./api-model.ts";
import { parseDeprecation, type Replacement } from "./deprecation.ts";
import { type ApiChange, describeChange, unionValues } from "./diff.ts";
import { deprecationKey, type UpdatePlan } from "./plan.ts";
import { resolveSubpath } from "./surface.ts";

export type Bucket =
  | "affects"
  | "worth-a-look"
  | "already-not-in-api"
  | "already-deprecated";

export type Severity = "breaking" | "deprecated" | "default" | "info";

export interface Fix {
  type:
    | "attribute-rename"
    | "attribute-to-value"
    | "slot-rename"
    | "tag-rename"
    | "guided";
  /** Safe to apply mechanically (TRD §11.3). */
  automatic: boolean;
  /** What to write instead, e.g. `variant="inverse"`. */
  to?: string;
  note: string;
  edit?: { file: string; start: number; end: number; replacement: string };
}

export interface Finding {
  bucket: Bucket;
  severity: Severity;
  usage: Usage;
  /** Groups findings about the same API change, e.g. `auro-x|field|ondark|removed`. */
  key: string;
  summary: string;
  /** The release that made the change, when known. */
  changedIn?: string;
  /** Deprecation text from the release that deprecated it. */
  deprecation?: string;
  fix?: Fix;
  reason?: string;
}

export interface Classification {
  findings: Finding[];
  /** Breaking changes in this update that no usage hit. */
  notFound: ApiChange[];
}

const MEMBER_KIND: Partial<Record<Usage["kind"], EntryKind>> = {
  attribute: "field",
  property: "field",
  event: "event",
  slot: "slot",
  "css-part": "css-part",
  "css-property": "css-property",
  method: "method",
};

function lookup(
  api: ApiDescription,
  usage: Usage,
  kind: EntryKind,
): ApiEntry | undefined {
  const element = findElement(api, usage.tag ?? "");
  if (kind === "field") {
    return findField(element, usage.name, {
      caseSensitive: usage.caseSensitive,
    });
  }
  if (kind === "css-property") {
    // Custom properties belong to the element but are often set on an ancestor.
    for (const candidate of usage.tag ? [element] : api.elements) {
      const found = candidate?.entries.find(
        (entry) => entry.kind === kind && entry.name === usage.name,
      );
      if (found) {
        return found;
      }
    }
    return undefined;
  }
  return element?.entries.find(
    (entry) => entry.kind === kind && entry.name === usage.name,
  );
}

/** A usage strong enough for "affects you" (TRD §10.1). */
function isStrong(usage: Usage): boolean {
  return (
    usage.confidence === "certain" && !usage.dynamic && usage.via !== "spread"
  );
}

function memberLabel(usage: Usage, kind: EntryKind): string {
  const noun: Record<EntryKind, string> = {
    field: usage.kind === "property" ? "property" : "attribute",
    method: "method",
    event: "event",
    slot: "slot",
    "css-part": "CSS part",
    "css-property": "CSS custom property",
  };
  return `${noun[kind]} \`${usage.name}\``;
}

// ─── fixes ──────────────────────────────────────────────────────────────────

/**
 * Follow deprecation texts across releases: `onDark` → `appearance="inverse"`
 * (1.1.0) → `variant` (4.1.0) gives `variant="inverse"` for 1.0.0 → 5.0.0,
 * though the net diff only says "`onDark` removed".
 */
export function resolveReplacement(
  plan: UpdatePlan,
  tag: string,
  kind: EntryKind,
  name: string,
): { replacement?: Replacement; text?: string; since?: string } {
  const first = plan.deprecations.get(deprecationKey(tag, kind, name));
  if (!first) {
    return {};
  }
  let replacement = parseDeprecation(first.text).replacement;
  const element = findElement(plan.after, tag);
  for (let i = 0; replacement && i < 5; i++) {
    if (
      replacement.type !== "attribute" &&
      replacement.type !== "attribute-value"
    ) {
      break;
    }
    const target = findField(element, replacement.name);
    if (target && target.deprecated === undefined) {
      break;
    }
    const next = plan.deprecations.get(
      deprecationKey(tag, "field", replacement.name),
    );
    const nextReplacement = next
      ? parseDeprecation(next.text).replacement
      : undefined;
    if (!nextReplacement || nextReplacement.type !== "attribute") {
      // The chain ends somewhere the target doesn't support.
      return target
        ? { replacement, text: first.text, since: first.since }
        : { text: first.text, since: first.since };
    }
    replacement =
      replacement.type === "attribute-value"
        ? {
            type: "attribute-value",
            name: nextReplacement.name,
            value: replacement.value,
          }
        : { type: "attribute", name: nextReplacement.name };
  }
  return { replacement, text: first.text, since: first.since };
}

function fixFor(
  usage: Usage,
  replacement: Replacement | undefined,
  text?: string,
): Fix {
  const guided = (note: string): Fix => ({
    type: "guided",
    automatic: false,
    note,
  });
  if (!replacement) {
    return guided(
      text ? `Release notes say: ${text}` : "No replacement is documented.",
    );
  }
  const exact = isStrong(usage) && usage.via !== "script";
  const nameAt = usage.text.indexOf(usage.name);
  if (
    replacement.type === "attribute" &&
    (usage.kind === "attribute" || usage.kind === "property")
  ) {
    const ok = exact && nameAt >= 0;
    return {
      type: "attribute-rename",
      automatic: ok,
      to: replacement.name,
      note: `Rename \`${usage.name}\` to \`${replacement.name}\`, keeping its value.`,
      edit: ok
        ? {
            file: usage.file,
            start: usage.start + nameAt,
            end: usage.start + nameAt + usage.name.length,
            replacement: replacement.name,
          }
        : undefined,
    };
  }
  if (
    replacement.type === "attribute-value" &&
    (usage.kind === "attribute" || usage.kind === "property")
  ) {
    const to = `${replacement.name}="${replacement.value}"`;
    // Only a plain boolean attribute (`onDark`, `onDark=""`) maps to one
    // fixed value; a bound value needs a conditional the developer writes.
    const ok =
      exact &&
      !usage.valueDynamic &&
      (usage.value === undefined || usage.value === "") &&
      usage.via === "static";
    return {
      type: "attribute-to-value",
      automatic: ok,
      to,
      note: ok
        ? `Replace \`${usage.text}\` with \`${to}\`.`
        : `Replace \`${usage.name}\` with \`${to}\` where it's on; the value here is bound, so write the condition by hand.`,
      edit: ok
        ? {
            file: usage.file,
            start: usage.start,
            end: usage.end,
            replacement: to,
          }
        : undefined,
    };
  }
  if (replacement.type === "slot" && usage.kind === "slot") {
    const ok = exact;
    return {
      type: "slot-rename",
      automatic: ok,
      to: replacement.name,
      note: `Use \`slot="${replacement.name}"\` instead.`,
      edit: ok
        ? {
            file: usage.file,
            start: usage.start,
            end: usage.end,
            replacement: `slot="${replacement.name}"`,
          }
        : undefined,
    };
  }
  if (replacement.type === "tag" && usage.kind === "tag") {
    return {
      type: "tag-rename",
      automatic: false,
      to: replacement.name,
      note: `Use \`<${replacement.name}>\` instead (rename the closing tag too).`,
    };
  }
  return guided(text ?? "");
}

// ─── classification ─────────────────────────────────────────────────────────

function firstHop(
  plan: UpdatePlan,
  test: (api: ApiDescription) => boolean,
): string | undefined {
  return plan.hops.find((hop) => test(hop.api))?.to;
}

function classifyMember(
  plan: UpdatePlan,
  usage: Usage,
  kind: EntryKind,
): Finding[] {
  const findings: Finding[] = [];
  if (!usage.tag) {
    return findings;
  }
  const was = lookup(plan.before, usage, kind);
  const now = lookup(plan.after, usage, kind);
  const label = memberLabel(usage, kind);
  const keyName =
    kind === "field"
      ? ((was ?? now)?.name.toLowerCase() ?? usage.name.toLowerCase())
      : usage.name;
  const strong = isStrong(usage);
  const strongBucket = strong ? "affects" : "worth-a-look";
  const weakReason = strong
    ? undefined
    : (usage.reason ?? `${usage.confidence}, ${usage.via} usage`);
  const scriptMember =
    usage.via === "script" &&
    (usage.kind === "property" || usage.kind === "method");

  if (was && !now) {
    const history = resolveReplacement(plan, usage.tag, kind, usage.name);
    findings.push({
      bucket: strongBucket,
      severity: "breaking",
      usage,
      key: `${usage.tag}|${kind}|${keyName}|removed`,
      summary: `${label} is removed`,
      changedIn: firstHop(plan, (api) => !lookup(api, usage, kind)),
      deprecation: history.text,
      fix: fixFor(usage, history.replacement, history.text),
      reason: weakReason,
    });
  } else if (now && now.deprecated !== undefined) {
    const already = was?.deprecated !== undefined;
    const history = resolveReplacement(plan, usage.tag, kind, usage.name);
    findings.push({
      bucket: already ? "already-deprecated" : strongBucket,
      severity: "deprecated",
      usage,
      key: `${usage.tag}|${kind}|${keyName}|deprecated`,
      summary: `${label} is deprecated${already ? " (already before this update)" : ""}`,
      changedIn: already
        ? undefined
        : firstHop(
            plan,
            (api) => lookup(api, usage, kind)?.deprecated !== undefined,
          ),
      deprecation: now.deprecated,
      fix: fixFor(usage, history.replacement, now.deprecated),
      reason: weakReason,
    });
  } else if (!was && !now && !scriptMember) {
    findings.push({
      bucket: "already-not-in-api",
      severity: "info",
      usage,
      key: `${usage.tag}|${kind}|${keyName}|unknown`,
      summary: `${label} isn't part of ${usage.tag}'s API in ${plan.installed} or ${plan.target}`,
    });
  }

  // Narrowed types hit literal values that are no longer accepted.
  if (now && kind === "field" && usage.value !== undefined) {
    for (const change of plan.changes) {
      if (
        change.change === "type-narrowed" &&
        change.tag === usage.tag &&
        change.after === now &&
        unionValues(change.before?.type).includes(usage.value) &&
        !unionValues(now.type).includes(usage.value)
      ) {
        findings.push({
          bucket: strongBucket,
          severity: "breaking",
          usage,
          key: `${usage.tag}|field|${now.name.toLowerCase()}|type-narrowed`,
          summary: `${label} no longer accepts "${usage.value}" (${change.detail})`,
          reason: weakReason,
        });
      }
    }
  }
  return findings;
}

function classifyDefaults(plan: UpdatePlan, usages: Usage[]): Finding[] {
  const findings: Finding[] = [];
  const defaults = plan.changes.filter(
    (change) => change.change === "default-changed",
  );
  if (!defaults.length) {
    return findings;
  }
  for (const tagUsage of usages.filter((usage) => usage.kind === "tag")) {
    const inside = usages.filter(
      (usage) =>
        usage !== tagUsage &&
        usage.file === tagUsage.file &&
        usage.start >= tagUsage.start &&
        usage.end <= tagUsage.end,
    );
    const hasSpread = inside.some((usage) => usage.kind === "spread");
    for (const change of defaults.filter((c) => c.tag === tagUsage.tag)) {
      const sets = inside.some(
        (usage) =>
          (usage.kind === "attribute" || usage.kind === "property") &&
          (usage.name.toLowerCase() === change.name.toLowerCase() ||
            usage.name.toLowerCase() === change.attribute?.toLowerCase()),
      );
      if (sets) {
        continue;
      }
      const sure = tagUsage.via === "static" && !hasSpread;
      findings.push({
        bucket: sure ? "affects" : "worth-a-look",
        severity: "default",
        usage: tagUsage,
        key: `${change.tag}|field|${change.name.toLowerCase()}|default-changed`,
        summary: `this element doesn't set \`${change.attribute ?? change.name}\`, whose default changes (${change.detail})`,
        changedIn: firstHop(plan, (api) => {
          const entry = findField(findElement(api, change.tag), change.name);
          return (
            entry?.default !== undefined &&
            entry.default.replace(/[`'"]/gu, "") ===
              (change.after?.default ?? "").replace(/[`'"]/gu, "")
          );
        }),
        reason: sure
          ? undefined
          : hasSpread
            ? "spread props may set it"
            : "created or wrapped in script; can't see every attribute",
      });
    }
  }
  return findings;
}

function classifySurface(plan: UpdatePlan, usage: Usage): Finding[] {
  const findings: Finding[] = [];
  const surfaceKey = (what: string, change: string) =>
    `|surface|${what}|${change}`;
  if (usage.kind === "import") {
    const was = resolveSubpath(plan.before.surface, usage.name);
    const now = resolveSubpath(plan.after.surface, usage.name);
    if (was && !now) {
      findings.push({
        bucket: "affects",
        severity: "breaking",
        usage,
        key: surfaceKey(usage.name, "removed"),
        summary: `import path \`${usage.package}${usage.name.slice(1)}\` no longer resolves`,
        changedIn: firstHop(
          plan,
          (api) => !resolveSubpath(api.surface, usage.name),
        ),
        fix: {
          type: "guided",
          automatic: false,
          note: "Import from the package root or a path its `exports` lists.",
        },
      });
    } else if (!was) {
      findings.push({
        bucket: "already-not-in-api",
        severity: "info",
        usage,
        key: surfaceKey(usage.name, "unknown"),
        summary: `import path \`${usage.package}${usage.name.slice(1)}\` doesn't resolve in ${plan.installed} either`,
      });
    }
    if (usage.name === ".") {
      for (const name of usage.names ?? []) {
        findings.push(...classifyExport(plan, usage, name));
      }
    }
  } else if (usage.kind === "registration") {
    if (usage.name === "register") {
      return classifyMember(
        plan,
        { ...usage, kind: "method", name: "register" },
        "method",
      );
    }
    findings.push(...classifyExport(plan, usage, usage.name));
  }
  // CDN URLs are out of scope: `update` runs after `auro init`, which needs
  // an npm install.
  return findings;
}

function classifyExport(
  plan: UpdatePlan,
  usage: Usage,
  name: string,
): Finding[] {
  if (name === "default" || name === "*") {
    return [];
  }
  const was = plan.before.surface.rootExports.find((e) => e.name === name);
  const now = plan.after.surface.rootExports.find((e) => e.name === name);
  const history = plan.deprecations.get(deprecationKey("", "export", name));
  if (was && !now) {
    return [
      {
        bucket: "affects",
        severity: "breaking",
        usage,
        key: `|export|${name}|removed`,
        summary: `\`${name}\` is no longer exported`,
        changedIn: firstHop(
          plan,
          (api) => !api.surface.rootExports.some((e) => e.name === name),
        ),
        deprecation: history?.text,
        fix: {
          type: "guided",
          automatic: false,
          note: history?.text || "No replacement is documented.",
        },
      },
    ];
  }
  if (now?.deprecated !== undefined) {
    const already = was?.deprecated !== undefined;
    return [
      {
        bucket: already ? "already-deprecated" : "affects",
        severity: "deprecated",
        usage,
        key: `|export|${name}|deprecated`,
        summary: `\`${name}\` is deprecated`,
        changedIn: already ? undefined : history?.since,
        deprecation: now.deprecated,
        fix: {
          type: "guided",
          automatic: false,
          note: now.deprecated || "No replacement is documented.",
        },
      },
    ];
  }
  return [];
}

export function classify(plan: UpdatePlan, usages: Usage[]): Classification {
  const findings: Finding[] = [];
  if (plan.unsupported) {
    return { findings, notFound: [] };
  }
  for (const usage of usages) {
    const kind = MEMBER_KIND[usage.kind];
    if (kind) {
      findings.push(...classifyMember(plan, usage, kind));
    } else if (usage.kind === "import" || usage.kind === "registration") {
      findings.push(...classifySurface(plan, usage));
    } else if (usage.kind === "spread") {
      const breaking = plan.changes.filter(
        (change) =>
          change.breaking &&
          change.tag === usage.tag &&
          change.kind === "field",
      );
      if (breaking.length) {
        findings.push({
          bucket: "worth-a-look",
          severity: "info",
          usage,
          key: `${usage.tag}|spread|${usage.file}:${usage.line}`,
          summary: `spread props can't be checked; ${breaking.length} breaking attribute change(s) might apply: ${breaking.map(describeChange).join("; ")}`,
          reason: usage.reason,
        });
      }
    }
  }
  findings.push(...classifyDefaults(plan, usages));

  const hit = new Set(
    findings
      .filter(
        (finding) =>
          finding.bucket === "affects" || finding.bucket === "worth-a-look",
      )
      .map((finding) => finding.key),
  );
  const notFound = plan.changes.filter((change) => {
    if (!change.breaking) {
      return false;
    }
    const name =
      change.kind === "field" ? change.name.toLowerCase() : change.name;
    const keys =
      change.kind === "export"
        ? [`|export|${name}|removed`]
        : change.kind === "file" || change.kind === "subpath"
          ? [`|surface|${name}|removed`, `|surface|./${name}|removed`]
          : [`${change.tag}|${change.kind}|${name}|${change.change}`];
    return !keys.some((key) => hit.has(key));
  });
  return { findings, notFound };
}
