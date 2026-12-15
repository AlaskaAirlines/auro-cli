/**
 * Render the grounding files `auro init` writes, the canonical `AGENTS.md` and
 * the thin `CLAUDE.md`, from a resolved component set plus the resolved custom
 * tags. Pure, side-effect-free string builders: detection, resolution, and tag
 * resolution happen upstream (`resolver.ts` / `registry.ts`); this module only
 * assembles the frozen scaffolding (`layout.ts` / `rules.ts`) around a table of
 * each component's resolved tag, class, and subpath-aware import. Component APIs
 * aren't inlined: `AGENTS.md` is loaded into every assistant session, so it
 * points assistants at an on-demand lookup instead.
 *
 * The generator takes resolved tags as an INPUT: it never computes prefixes
 * itself (that's `registry.ts`). Structured as a set of per-target renderers so
 * future targets, such as `copilot-instructions.md`, are additive over the same
 * `ResolvedComponent[]` model, per build-order step 4 / task #11.
 */

import {
  AGENTS_FILENAME,
  API_LOOKUP_COMMAND,
  CLAUDE_FILENAME,
  CLAUDE_MD,
  GROUNDING_HEADER,
  INSTALLED_TABLE_HEADER,
  REGENERATION_NOTE,
} from "#init/layout.js";
import type { ResolvedComponent } from "#init/resolver.js";
import { AURO_CODING_RULES } from "#init/rules.js";
import { FORMKIT_PACKAGE } from "#static/formkitMigration.js";
import { clean } from "#utils/cem.js";

/** A file `auro init` writes: its name and full contents. */
export interface GroundingFile {
  /** The file to write, relative to the project root (e.g. `AGENTS.md`). */
  filename: string;
  /** The complete file contents. */
  contents: string;
}

/**
 * The tag to display for a component: its resolved custom/prefixed tag when the
 * registry provided one (keyed by the canonical bare `auro-*` tag), else the
 * canonical tag itself. The generator never derives prefixes — an absent entry
 * simply means "no custom registration", so the bare tag stands.
 */
function displayTag(
  component: ResolvedComponent,
  resolvedTags: ReadonlyMap<string, string>,
): string {
  return resolvedTags.get(component.tagName) ?? component.tagName;
}

/** Makes text safe for one Markdown table cell: one line, no bare pipes. */
function tableCell(text: string): string {
  return clean(text).replace(/\|/gu, "\\|");
}

/**
 * Gets a component's one-line summary for the table: its manifest `summary`,
 * else the first sentence of its `description`, so a long description doesn't bloat a
 * file every session loads.
 */
function summaryOf(component: ResolvedComponent): string {
  const { summary, description } = component.declaration;
  if (summary) {
    return tableCell(summary);
  }
  const text = clean(description);
  const sentence = /^.*?[.!?](?=\s|$)/u.exec(text);
  return tableCell(sentence ? sentence[0] : text);
}

/**
 * Gets the name to pass to {@link API_LOOKUP_COMMAND} for a component. The lookup
 * treats a name as a package, falling back to a tag in auro-formkit's manifest
 * when no such package exists. So a formkit element is named by its canonical
 * tag without `auro-` (`auro-checkbox-group` → `checkbox-group`), and any other
 * element by its package without `auro-` (`auro-alaska` → `icon`), since its
 * tag needn't match a package. Never the project's custom tag.
 */
function lookupName(component: ResolvedComponent): string {
  return component.pkg === FORMKIT_PACKAGE
    ? component.tagName.replace(/^auro-/u, "")
    : component.pkg.replace(/^@aurodesignsystem\/auro-/u, "");
}

/**
 * Renders one "Installed Components" table row: the component's tag, class,
 * import, version, lookup name, and summary.
 */
function componentRow(component: ResolvedComponent, tag: string): string {
  const { declaration: decl, importPath, version } = component;
  return `| \`<${tag}>\` | \`${decl.name}\` | \`${importPath}\` | ${version} | \`${lookupName(component)}\` | ${summaryOf(component)} |`;
}

/**
 * Renders the "Looking up a component's API" subsection: how to get a
 * component's full API on demand, for the installed version. Names the project's generated type
 * files only when this run writes them.
 */
function apiLookupSection(
  components: readonly ResolvedComponent[],
  typeFiles: readonly string[],
): string {
  const example = lookupName(components[0]);
  const lines = [
    "### Looking up a component's API",
    "",
    "This guide doesn't repeat each component's API. Before you use an attribute,",
    "property, slot, event or CSS part you haven't confirmed, look it up for the",
    "installed version:",
    "",
    "- Run this command with the component's **Lookup** name from the table:",
    `  \`${API_LOOKUP_COMMAND} <name>\`. For example:`,
    `  \`${API_LOOKUP_COMMAND} ${example}\`.`,
    "  It prints the attributes with their allowed values and defaults,",
    "  properties, methods, slots, events, CSS parts and CSS custom properties,",
    "  read from the installed package. Add `--json` for the raw manifest entry.",
    "  It shows the default `auro-*` tag and import: use the tag, class and import",
    "  from the table instead.",
  ];
  if (typeFiles.length > 0) {
    const files = typeFiles.map((file) => `\`${file}\``).join(" and ");
    const size =
      typeFiles.length === 1 ? "The file is large" : "The files are large";
    lines.push(
      `- The generated types in ${files}`,
      "  cover every tag in the table: each attribute with its allowed values and",
      `  documentation, and each event. ${size}, so search for the tag you need`,
      "  instead of reading the whole file.",
      "- After editing Auro markup, run the project's type check. It reports any",
      "  tag, attribute or value that doesn't match the installed API.",
    );
  }
  return lines.join("\n");
}

/** What the project uses, beyond its components, that changes `AGENTS.md`. */
export interface AgentsMdOptions {
  /** The project uses Svelte, so `AGENTS.md` gets the Svelte notes. */
  svelte?: boolean;
  /**
   * The generated framework type files this run writes, such as
   * `auro-types/auro-jsx.d.ts`. `AGENTS.md` names them as an API source.
   */
  typeFiles?: readonly string[];
}

/**
 * The Auro elements that render a native button, link or input and handle focus
 * and keyboard activation themselves, so a key press fires `click` on the host.
 * Svelte's accessibility checks can't see inside a custom element, so they flag
 * `onclick` on these as if they were a `<div>`. Keyed by the default tag.
 */
const SVELTE_CONTROL_TAGS: ReadonlySet<string> = new Set([
  "auro-button",
  "auro-hyperlink",
  "auro-checkbox",
  "auro-radio",
]);

/** The two Svelte 5 warnings `onclick` on a custom element produces. */
const SVELTE_CLICK_WARNINGS =
  "a11y_click_events_have_key_events a11y_no_static_element_interactions";

/** `<a>`, `<a> and <b>`, or `<a>, <b>, and <c>`, each tag in backticks. */
function tagList(tags: readonly string[]): string {
  const quoted = tags.map((tag) => `\`<${tag}>\``);
  if (quoted.length <= 2) {
    return quoted.join(" and ");
  }
  return `${quoted.slice(0, -1).join(", ")}, and ${quoted.at(-1)}`;
}

/**
 * The "Svelte Notes" section: why Svelte warns about `onclick` on an Auro
 * element, how to silence it on the project's controls, and where the warning
 * is real. Named with the project's own tags. When no control is installed,
 * there's no false positive to silence, so the ignore comment is left out.
 */
function svelteNotes(
  components: readonly ResolvedComponent[],
  resolvedTags: ReadonlyMap<string, string>,
): string {
  const controls = components
    .filter((component) => SVELTE_CONTROL_TAGS.has(component.tagName))
    .map((component) => displayTag(component, resolvedTags));

  const lines = [
    "## Svelte Notes",
    "",
    "Svelte's accessibility checks can't see inside a custom element, so they",
    "treat every Auro element as a non-interactive one. An `onclick` on an Auro",
    "element gets two warnings: `a11y_click_events_have_key_events` and",
    "`a11y_no_static_element_interactions`.",
    "",
  ];

  if (controls.length > 0) {
    const [first] = controls;
    const other = components.find(
      (component) => !SVELTE_CONTROL_TAGS.has(component.tagName),
    );
    const suchAs = other
      ? `, such as \`<${displayTag(other, resolvedTags)}>\``
      : "";
    lines.push(
      "These Auro controls render a native button, link or input and handle focus",
      `and keyboard activation themselves: ${tagList(controls)}. On them both`,
      "warnings are false positives. Silence them on that one element, with the",
      "comment on the line above it:",
      "",
      "```svelte",
      `<!-- svelte-ignore ${SVELTE_CLICK_WARNINGS} -->`,
      `<${first} onclick={save}>Save</${first}>`,
      "```",
      "",
      "- Don't add `role`, `tabindex` or `onkeydown` to the Auro element to quiet",
      "  the warnings. The control inside already has its role, focus and keyboard",
      "  handling, so these add a second tab stop or a conflicting role.",
      "- The warning is real on a non-interactive element: a `<div>`, a `<span>`,",
      `  or an Auro element that isn't a control${suchAs}. Don't silence it`,
      "  there. Make the clickable thing one of the controls above, or a native",
      "  `<button>`.",
    );
  } else {
    lines.push(
      "None of the Auro elements installed in this project is a control that",
      "handles keyboard activation itself, so on each of them the warning is",
      "real, as it is on a `<div>`. Don't silence it, and don't add `role`,",
      "`tabindex` or `onkeydown` to the Auro element. Make the clickable thing a",
      "native `<button>`, or install the Auro button and re-run `auro init`.",
    );
  }

  return lines.join("\n");
}

/**
 * Renders the canonical `AGENTS.md`: the frozen header + coding rules, the Svelte
 * notes when the project uses Svelte, an Installed Components table with one row
 * per component (resolved tag, class, import, version, lookup name, summary)
 * followed by how to look up a component's full API, and the frozen
 * Regeneration note. Components are emitted in the order given, so a caller
 * controls listing order by ordering the input. Passing an empty list yields a
 * valid document with just the table header and no rows or lookup section.
 */
export function generateAgentsMd(
  components: readonly ResolvedComponent[],
  resolvedTags: ReadonlyMap<string, string> = new Map(),
  options: AgentsMdOptions = {},
): string {
  const rows = components.map((component) =>
    componentRow(component, displayTag(component, resolvedTags)),
  );

  const installedLines = [
    "## Installed Components",
    "",
    INSTALLED_TABLE_HEADER,
    ...rows,
  ];
  if (components.length > 0) {
    installedLines.push(
      "",
      apiLookupSection(components, options.typeFiles ?? []),
    );
  }
  const installedSection = installedLines.join("\n");

  // Join the frozen sections with a single blank line between each, then one
  // trailing newline. Each constant's own trailing whitespace is trimmed so the
  // spacing is governed here, not by the constants.
  return `${[
    GROUNDING_HEADER.trimEnd(),
    AURO_CODING_RULES.trimEnd(),
    ...(options.svelte ? [svelteNotes(components, resolvedTags)] : []),
    installedSection,
    REGENERATION_NOTE.trimEnd(),
  ].join("\n\n")}\n`;
}

/** Render the thin `CLAUDE.md` — the frozen `@AGENTS.md` import. */
export function generateClaudeMd(): string {
  return CLAUDE_MD;
}

/**
 * Render every grounding file `auro init` writes for v1: the canonical
 * `AGENTS.md` and the thin `CLAUDE.md` that imports it. Returned as a list so the
 * command writes them uniformly and future targets are additive here.
 */
export function groundingFiles(
  components: readonly ResolvedComponent[],
  resolvedTags: ReadonlyMap<string, string> = new Map(),
  options: AgentsMdOptions = {},
): GroundingFile[] {
  return [
    {
      filename: AGENTS_FILENAME,
      contents: generateAgentsMd(components, resolvedTags, options),
    },
    { filename: CLAUDE_FILENAME, contents: generateClaudeMd() },
  ];
}
