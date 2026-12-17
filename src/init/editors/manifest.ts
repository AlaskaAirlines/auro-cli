/**
 * Shared plumbing for the three per-target editor builders
 * (./htmlCustomData.ts, ./jsxTypes.ts, ./svelteTypes.ts). It owns the two seams
 * every builder needs — the resolved-tag lookup and the synthetic manifest the
 * community tools consume — plus the temp-dir shim that discards the files those
 * tools insist on writing. The builders stay pure functions of
 * `(components, resolvedTags)`; all the "turn our model into their input" glue
 * lives here so it is defined once and cannot drift between targets.
 *
 * @see docs/pt-m2-completion-plan.md → "Frozen decisions → Tag-swap seam /
 *   Class-import seam" and build-order step 2.
 */

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ResolvedComponent } from "#init/resolver.js";
import type { CemAttribute, CemDeclaration, Manifest } from "#utils/cem.js";

/**
 * Blank out string/template-literal contents (replacing each with a space to keep
 * surrounding offsets stable) so a bracket **inside** a quoted string-literal type
 * member — e.g. the `>` in `'">" | "none"'`, a perfectly valid union — isn't
 * mistaken for an unbalanced delimiter. Shared by {@link hasBalancedDelimiters}
 * and the `cem-check` type rules so the *check* and the silent *prune* judge the
 * same text.
 */
export function withoutStringLiterals(text: string): string {
  return text.replace(/(['"`])(?:\\.|(?!\1)[\s\S])*\1/gu, " ");
}

/**
 * True when every bracket pair (`()[]{}<>`) in `text` is balanced, treating a
 * `=>` arrow as text rather than a generic close and ignoring brackets that live
 * **inside** string/template literals (a quoted `">"` is a valid literal member,
 * not an unbalanced close). The community JSX/Svelte tools splice a CEM
 * `type.text` verbatim into generated TypeScript, so a truncated or garbled type —
 * e.g. auro-formkit's `auroDropdown-idAdded` event ships the type `"Object<key"` —
 * yields output no parser (prettier/tsc) can read. A cheap balance check is enough
 * to catch these real-world defects without trying to be a TypeScript parser;
 * anything that fails it is dropped so the generator falls back to its default
 * handler/prop type.
 */
export function hasBalancedDelimiters(text: string): boolean {
  const closeToOpen: Record<string, string> = {
    ")": "(",
    "]": "[",
    "}": "{",
    ">": "<",
  };
  const stack: string[] = [];
  let prev = "";
  for (const ch of withoutStringLiterals(text)) {
    if (ch === ">" && prev === "=") {
      // `=>` arrow — not a generic close.
      prev = ch;
      continue;
    }
    if (ch === "(" || ch === "[" || ch === "{" || ch === "<") {
      stack.push(ch);
    } else if (ch === ")" || ch === "]" || ch === "}" || ch === ">") {
      if (stack.pop() !== closeToOpen[ch]) {
        return false;
      }
    }
    prev = ch;
  }
  return stack.length === 0;
}

/**
 * Strip an entry's `type` when its `type.text` is present but malformed (see
 * {@link hasBalancedDelimiters}), leaving a well-formed entry the generators can
 * fall back to a default type for. A slightly looser type (`CustomEvent`,
 * `unknown`) beats an artifact no compiler accepts.
 */
function withSafeType<T extends { type?: { text?: string } }>(entry: T): T {
  const text = entry.type?.text;
  if (typeof text === "string" && text !== "" && !hasBalancedDelimiters(text)) {
    const { type: _dropped, ...rest } = entry;
    return rest as T;
  }
  return entry;
}

/**
 * True when `attribute` merely reflects an internal (private or omitted) property
 * and carries no documentation of its own — e.g. auro-button's `data-hover` /
 * `data-active`, reflected from its `@private onHover` / `onActive` members. The
 * CEM analyzer derives an attribute from a property's `attribute:` / `reflect:`
 * options **independently of the property's `privacy`**, so `@private` (or
 * `@ignore`) on the source suppresses the *member* but still emits the
 * *attribute* as a public, description-less entry — which then leaks into editor
 * autocomplete as something a consumer might set, when it never should.
 *
 * We treat an attribute as such a leak when its backing member (`fieldName`) is
 * private/protected, or absent from the (pruned) member list — meaning the
 * property was intentionally omitted, e.g. dropped as `@private` — **and** the
 * attribute has no description. The no-description guard deliberately preserves
 * documented reflections a component *does* expose on purpose (e.g. a11y
 * `role` / `aria-*` attributes carrying real descriptions). An attribute with no
 * `fieldName` has no backing member to judge and is always kept.
 *
 * @see docs/pt-m2-completion-plan.md → Risks/open questions, "Private-reflected
 *   attributes leak into autocomplete".
 */
export function isPrivateReflection(
  attribute: CemAttribute,
  memberPrivacyByName: ReadonlyMap<string, string | undefined>,
): boolean {
  const { fieldName, description } = attribute;
  if (typeof fieldName !== "string" || fieldName === "") {
    return false; // no backing member to judge — keep it
  }
  if (typeof description === "string" && description !== "") {
    return false; // deliberately documented — keep it
  }
  if (!memberPrivacyByName.has(fieldName)) {
    return true; // backing property omitted (e.g. pruned as @private)
  }
  const privacy = memberPrivacyByName.get(fieldName);
  return privacy === "private" || privacy === "protected";
}

/**
 * Normalise a CEM declaration into something the community JSX/Svelte/HTML
 * generators reliably accept:
 *
 * 1. Drop entries whose `name` is not a string from every named collection
 *    (members, attributes, slots, events, css parts/properties). The schema
 *    types these as required, but real manifests ship the odd nameless entry —
 *    e.g. auro-formkit's `auro-menu` has a `{ kind: "field", type, default }`
 *    member with no `name` — and the tools call `member.name.startsWith("#")`,
 *    throwing mid-generation. A nameless member can't become a typed prop anyway.
 *    (An empty-string name is kept — it is the valid default-slot name.)
 * 2. Drop a malformed `type.text` from members/attributes/events (see
 *    {@link withSafeType}) so a garbled type can't produce unparseable output.
 * 3. Drop attributes that merely reflect a private/omitted property and carry no
 *    description (see {@link isPrivateReflection}) so an internal reflection like
 *    `data-hover` never leaks into editor autocomplete as a settable attribute.
 *
 * Everything else on the declaration is preserved verbatim.
 */
function withNamedEntriesPruned(declaration: CemDeclaration): CemDeclaration {
  const hasName = (entry: { name?: unknown }): boolean =>
    typeof entry.name === "string";
  const members = declaration.members?.filter(hasName).map(withSafeType);
  // Backing-member privacy for the private-reflection guard, keyed by member
  // name. Built from the pruned members (nameless entries can't be a fieldName
  // target); an attribute whose fieldName is missing here reflects an omitted
  // property.
  const memberPrivacyByName = new Map<string, string | undefined>(
    (members ?? []).map((member) => [member.name, member.privacy]),
  );
  return {
    ...declaration,
    ...(members && { members }),
    ...(declaration.attributes && {
      attributes: declaration.attributes
        .filter(hasName)
        .filter(
          (attribute) => !isPrivateReflection(attribute, memberPrivacyByName),
        )
        .map(withSafeType),
    }),
    ...(declaration.slots && { slots: declaration.slots.filter(hasName) }),
    ...(declaration.events && {
      events: declaration.events.filter(hasName).map(withSafeType),
    }),
    ...(declaration.cssParts && {
      cssParts: declaration.cssParts.filter(hasName),
    }),
    ...(declaration.cssProperties && {
      cssProperties: declaration.cssProperties.filter(hasName),
    }),
  };
}

/** An editor artifact `auro init` writes: its project-root-relative path + body. */
export interface EditorArtifact {
  /**
   * The file to write, relative to the project root, using forward slashes
   * (e.g. `.vscode/auro.html-custom-data.json`). `init` splits on `/` to join it
   * onto the target OS's path separator.
   */
  filename: string;
  /** The complete file contents, newline-terminated. */
  contents: string;
}

/**
 * The tag a consumer actually registers for a component: its resolved
 * custom/prefixed tag when the registry provided one (keyed by the canonical
 * bare `auro-*` tag), else the canonical tag itself. Mirrors the generator's
 * `displayTag` so every target keys on the same resolved tag — never the bare
 * `auro-*` tag — and an absent entry simply means "no custom registration".
 */
export function resolvedTagFor(
  component: ResolvedComponent,
  resolvedTags: ReadonlyMap<string, string>,
): string {
  return resolvedTags.get(component.tagName) ?? component.tagName;
}

/**
 * A map from each component's class name to the module specifier it should be
 * imported from — the component's `importPath`: the package `exports` entry that
 * exports its class (such as `@aurodesignsystem/auro-icon/class`), or, when no
 * entry does, the package root for a standalone package and `<pkg>/<tag>` for a
 * multi-component one. The JSX and Svelte tools take a
 * `componentTypePath` callback keyed by class name; this feeds it so the emitted
 * `import type { AuroButton } from "…"` points at the installed package, not the
 * CEM's internal `src/auro-button.js` path.
 */
export function importPathsByClass(
  components: readonly ResolvedComponent[],
): Map<string, string> {
  return new Map(components.map((c) => [c.declaration.name, c.importPath]));
}

/**
 * The names each component import path is taken to supply
 * ({@link ResolvedComponent.moduleExports}): the matching entry point's declared
 * exports, else the declaring module's `js` exports, or just the component class
 * when neither is known. The input to
 * {@link dropUnexportedImports}.
 */
export function exportedNamesByImportPath(
  components: readonly ResolvedComponent[],
): Map<string, Set<string>> {
  const byPath = new Map<string, Set<string>>();
  for (const component of components) {
    const names = byPath.get(component.importPath) ?? new Set<string>();
    for (const name of component.moduleExports ?? [
      component.declaration.name,
    ]) {
      names.add(name);
    }
    byPath.set(component.importPath, names);
  }
  return byPath;
}

/** One `import type { … } from "…";` statement at the start of a line. */
const IMPORT_TYPE_STATEMENT =
  /^import type \{([^}]*)\} from "([^"]+)";[ \t]*\n?/gmu;

/**
 * Remove, from each `import type { … } from "path"` statement the JSX tool
 * writes, every name the module at `path` does not export, and the whole statement
 * when none is left.
 *
 * The tool imports a bare capitalized event detail, such as `Element` in
 * `CustomEvent<Element>`, from the component's own module. That module exports
 * the element class and little else, so the import fails (`TS2305`), resolves to
 * `any` under `skipLibCheck`, collides when two components do it (`TS2300`), and
 * made the `cem-check` smoke stub `Element` as a class (`TS2506` for
 * `HTMLElement`). With the import gone, the name in the type resolves to the
 * global type, so `event.detail` is an `Element`. A name the module does export
 * stays imported.
 *
 * A path that is not in `exportedByPath`, such as a cross-package type reference
 * the manifest points at another module, is left as written. A name that is
 * neither exported nor a global is an unresolved name in the type text, which is
 * still an error, but for the manifest to fix.
 */
export function dropUnexportedImports(
  contents: string,
  exportedByPath: ReadonlyMap<string, ReadonlySet<string>>,
): string {
  return contents.replace(
    IMPORT_TYPE_STATEMENT,
    (statement: string, names: string, path: string) => {
      const exported = exportedByPath.get(path);
      if (!exported) {
        return statement;
      }
      const entries = names
        .split(",")
        .map((entry) => entry.trim())
        .filter(Boolean);
      // `A as B` is exported as `A`.
      const kept = entries.filter((entry) =>
        exported.has(entry.split(/\s+as\s+/u)[0].trim()),
      );
      if (kept.length === entries.length) {
        return statement;
      }
      return kept.length > 0
        ? `import type { ${kept.join(", ")} } from "${path}";\n`
        : "";
    },
  );
}

/**
 * Assemble a Custom Elements Manifest the community tools can consume from our
 * flat `ResolvedComponent[]`: one `javascript-module` per component, its `path`
 * set to the component's `importPath` so any manifest-derived import resolves to
 * the installed package. Each declaration is emitted verbatim EXCEPT its
 * `tagName`, which is set via {@link resolvedTagFor} when `resolvedTags` is
 * given — the pre-swap seam the HTML and Svelte targets rely on (they have no
 * per-tag formatter hook). The JSX target omits `resolvedTags` (keeping the bare
 * `auro-*` tags) and swaps via the tool's `tagFormatter` instead.
 */
export function buildManifest(
  components: readonly ResolvedComponent[],
  resolvedTags?: ReadonlyMap<string, string>,
): Manifest {
  return {
    schemaVersion: "1.0.0",
    modules: components.map((component) => {
      const declaration: CemDeclaration = withNamedEntriesPruned({
        ...component.declaration,
        tagName: resolvedTags
          ? resolvedTagFor(component, resolvedTags)
          : component.tagName,
      });
      return {
        kind: "javascript-module",
        path: component.importPath,
        declarations: [declaration],
        exports: [
          {
            kind: "js",
            name: declaration.name,
            declaration: {
              name: declaration.name,
              module: component.importPath,
            },
          },
        ],
      };
    }),
  };
}

/**
 * Rewrite the lowercase JS type words real manifests use as TypeScript type
 * names: `array` → `any[]` (`array<T>` → `Array<T>`) and `function` →
 * `((...args: any[]) => any)`, parenthesized so it stays valid in a union or an
 * array type. The JSX and Svelte tools paste a manifest's
 * `type.text` into the generated file verbatim, so `array` became
 * `Cannot find name 'array'` (14 times for the formkit manifest) and `function`
 * likewise. Quoted strings (`"array" | "list"`) and object keys named `array` or
 * `function`, and method names (`array(): void`, `array<T>(x: T): void`), are
 * left alone. Applied to the JSX and Svelte manifests only: the
 * HTML target shows the type as documentation, and the component build already
 * repairs unparseable types in its own self-check.
 */
const LOWERCASE_TYPE_WORD =
  /("(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|`(?:[^`\\]|\\.)*`)|\b(array)(?=\s*<(?:[^<>()]|<[^<>]*>)*>(?!\s*\())|\b(array|function)\b(?!\s*(?:\?\s*)?[:(<])/g;

function fixTypeText(text: string): string {
  return text.replace(
    LOWERCASE_TYPE_WORD,
    (_match, quoted?: string, arrayGeneric?: string, word?: string) => {
      if (quoted) {
        return quoted;
      }
      if (arrayGeneric) {
        return "Array";
      }
      // The function type is parenthesized: unparenthesized it is a syntax error
      // in a union (`string | function`) and swallows what follows it
      // (`function | null`, `function[]`).
      return word === "array" ? "any[]" : "((...args: any[]) => any)";
    },
  );
}

export function withNormalizedTypeNames(manifest: Manifest): Manifest {
  const fixEntries = <T extends { type?: { text?: string } }>(
    entries: T[] | undefined,
  ): T[] | undefined =>
    entries?.map((entry) =>
      entry.type?.text
        ? {
            ...entry,
            type: { ...entry.type, text: fixTypeText(entry.type.text) },
          }
        : entry,
    );
  return {
    ...manifest,
    modules: manifest.modules?.map((mod) => ({
      ...mod,
      declarations: mod.declarations?.map((declaration) => ({
        ...declaration,
        attributes: fixEntries(declaration.attributes),
        members: fixEntries(declaration.members),
        events: fixEntries(declaration.events),
      })),
    })),
  };
}

/**
 * Run `fn` with a throwaway temp directory, always removing it afterward. The
 * three community tools each insist on writing their output to a file on disk;
 * the builders point them at this scratch dir and either use the string they
 * also return (HTML/JSX) or read the written file back (Svelte), so nothing ever
 * lands in the consumer's project except the artifact `init` writes itself.
 */
export function withTempDir<T>(fn: (dir: string) => T): T {
  const dir = mkdtempSync(join(tmpdir(), "auro-editors-"));
  try {
    return fn(dir);
  } finally {
    // Best-effort cleanup. On Windows a just-exited child process (the pinned
    // `tsc` the smoke runs via execFileSync) can hold a lock on files it wrote
    // past the retry window, so removal throws EBUSY. A leaked throwaway temp dir
    // is harmless (the OS reclaims it) and must never crash cem-check or the test
    // suite — retry, then swallow.
    try {
      rmSync(dir, {
        recursive: true,
        force: true,
        maxRetries: 10,
        retryDelay: 100,
      });
    } catch {
      // ignore — temp-dir removal is advisory
    }
  }
}

/** Guarantee exactly one trailing newline, matching the grounding-file convention. */
export function ensureTrailingNewline(contents: string): string {
  return contents.endsWith("\n") ? contents : `${contents}\n`;
}

/**
 * The standard WAI-ARIA state/property attributes plus a `data-*` catch-all — the
 * accessibility/data global attributes the community JSX/Svelte tools omit from
 * their hardcoded `BaseProps`. Each generated element type
 * (`Partial<Props & BaseProps & BaseEvents>`) *replaces* the tag's intrinsic
 * element type, so any attribute absent here is flagged as unknown — without this
 * block `<auro-button aria-label="Save" />` errors as an unknown prop.
 *
 * Value types mirror React's `AriaAttributes`; boolean-ish unions are inlined
 * (`boolean | "true" | "false"`) so the whole block is a single splice needing no
 * extra top-level alias. The `data-*` entry is a **template-literal** index
 * signature (not `[key: string]`), so it constrains only `data-*` keys and does
 * not force the tools' existing `style` / `ref` / `tabIndex` members to conform.
 * Lines are 2-space indented to match the tools' prettier output. `role` and
 * `tabindex` are not here — the JSX tool already emits them (as `role` / camelCase
 * `tabIndex`); {@link injectGlobalAttributes} prepends the lowercase Svelte forms
 * ({@link SVELTE_GLOBAL_MEMBERS}) for the Svelte target, whose `BaseProps` lacks them.
 */
const GLOBAL_ARIA_ATTRS = `  /** Identifies the currently active descendant of a composite widget. */
  "aria-activedescendant"?: string;
  /** Whether assistive technologies present all, or only parts of, changed regions. */
  "aria-atomic"?: boolean | "true" | "false";
  /** Whether inputting text triggers display of one or more predictions. */
  "aria-autocomplete"?: "none" | "inline" | "list" | "both";
  /** Defines a string value that labels the current element (braille). */
  "aria-braillelabel"?: string;
  /** Defines a human-readable, author-localized abbreviated role description (braille). */
  "aria-brailleroledescription"?: string;
  /** Whether an element is being modified and assistive technologies may wait. */
  "aria-busy"?: boolean | "true" | "false";
  /** The current "checked" state of checkboxes, radio buttons, and other widgets. */
  "aria-checked"?: boolean | "false" | "mixed" | "true";
  /** Defines the total number of columns in a table, grid, or treegrid. */
  "aria-colcount"?: number;
  /** Defines an element's column index or position within a table, grid, or treegrid. */
  "aria-colindex"?: number;
  /** A human-readable text alternative of aria-colindex. */
  "aria-colindextext"?: string;
  /** Defines the number of columns spanned by a cell or gridcell. */
  "aria-colspan"?: number;
  /** Identifies the element(s) whose contents or presence are controlled by this element. */
  "aria-controls"?: string;
  /** The element that represents the current item within a container or set. */
  "aria-current"?: boolean | "false" | "true" | "page" | "step" | "location" | "date" | "time";
  /** Identifies the element(s) that describes the object. */
  "aria-describedby"?: string;
  /** Defines a string value that describes or annotates the current element. */
  "aria-description"?: string;
  /** Identifies the element that provides a detailed, extended description. */
  "aria-details"?: string;
  /** Whether the element is perceivable but disabled, so not editable or operable. */
  "aria-disabled"?: boolean | "true" | "false";
  /** What functions can be performed when a dragged object is released. */
  "aria-dropeffect"?: "none" | "copy" | "execute" | "link" | "move" | "popup";
  /** Identifies the element that provides an error message for the object. */
  "aria-errormessage"?: string;
  /** Whether the element, or another grouping element it controls, is expanded. */
  "aria-expanded"?: boolean | "true" | "false";
  /** The next element(s) in an alternate reading order of content. */
  "aria-flowto"?: string;
  /** Whether an element is in a "grabbed" state in a drag-and-drop operation. */
  "aria-grabbed"?: boolean | "true" | "false";
  /** Indicates the availability and type of an interactive popup element. */
  "aria-haspopup"?: boolean | "false" | "true" | "menu" | "listbox" | "tree" | "grid" | "dialog";
  /** Whether the element is exposed to an accessibility API. */
  "aria-hidden"?: boolean | "true" | "false";
  /** Whether the entered value does not conform to the expected format. */
  "aria-invalid"?: boolean | "false" | "true" | "grammar" | "spelling";
  /** Keyboard shortcuts an author has implemented to activate or focus an element. */
  "aria-keyshortcuts"?: string;
  /** A string value that labels the current element. */
  "aria-label"?: string;
  /** Identifies the element(s) that labels the current element. */
  "aria-labelledby"?: string;
  /** Defines the hierarchical level of an element within a structure. */
  "aria-level"?: number;
  /** Indicates that an element will be updated, and how live updates are described. */
  "aria-live"?: "off" | "assertive" | "polite";
  /** Whether an element is modal when displayed. */
  "aria-modal"?: boolean | "true" | "false";
  /** Whether a text box accepts multiple lines of input or only a single line. */
  "aria-multiline"?: boolean | "true" | "false";
  /** Whether the user may select more than one item from the current selectable descendants. */
  "aria-multiselectable"?: boolean | "true" | "false";
  /** Whether the element's orientation is horizontal, vertical, or unknown/ambiguous. */
  "aria-orientation"?: "horizontal" | "vertical";
  /** Identifies an element in order to define a visual, functional, or contextual relationship. */
  "aria-owns"?: string;
  /** A short hint intended to aid the user with data entry when the control has no value. */
  "aria-placeholder"?: string;
  /** The number or position of an item in the current set of listitems or treeitems. */
  "aria-posinset"?: number;
  /** The current "pressed" state of toggle buttons. */
  "aria-pressed"?: boolean | "false" | "mixed" | "true";
  /** Whether the element is not editable but is otherwise operable. */
  "aria-readonly"?: boolean | "true" | "false";
  /** What notifications the user agent triggers when the accessibility tree is modified. */
  "aria-relevant"?: "additions" | "additions removals" | "additions text" | "all" | "removals" | "removals additions" | "removals text" | "text" | "text additions" | "text removals";
  /** Whether user input is required on the element before a form may be submitted. */
  "aria-required"?: boolean | "true" | "false";
  /** A human-readable, author-localized description for the role of an element. */
  "aria-roledescription"?: string;
  /** Defines the total number of rows in a table, grid, or treegrid. */
  "aria-rowcount"?: number;
  /** Defines an element's row index or position within a table, grid, or treegrid. */
  "aria-rowindex"?: number;
  /** A human-readable text alternative of aria-rowindex. */
  "aria-rowindextext"?: string;
  /** Defines the number of rows spanned by a cell or gridcell. */
  "aria-rowspan"?: number;
  /** The current "selected" state of various widgets. */
  "aria-selected"?: boolean | "true" | "false";
  /** Defines the number of items in the current set of listitems or treeitems. */
  "aria-setsize"?: number;
  /** Indicates if items in a table or grid are sorted in ascending or descending order. */
  "aria-sort"?: "none" | "ascending" | "descending" | "other";
  /** Defines the maximum allowed value for a range widget. */
  "aria-valuemax"?: number;
  /** Defines the minimum allowed value for a range widget. */
  "aria-valuemin"?: number;
  /** Defines the current value for a range widget. */
  "aria-valuenow"?: number;
  /** Defines the human-readable text alternative of aria-valuenow. */
  "aria-valuetext"?: string;
  /** Custom data-* attributes for the element. */
  [key: \`data-\${string}\`]: string | number | boolean | null | undefined;
`;

/** Matches the opening of the tool-generated `BaseProps` block (JSX form is generic). */
const BASE_PROPS_OPEN = /(type BaseProps(?:<[^>]*>)? = \{\n)/;

/**
 * Lowercase HTML global attributes the Svelte tool omits or React-cases, prepended
 * for the Svelte target only. Svelte markup uses the native lowercase attribute
 * names (`role`, `tabindex`), but the tool's `BaseProps` lacks `role` entirely and
 * spells tab order as React's camelCase `tabIndex` — so `<auro-button tabindex="0">`
 * is flagged as an unknown prop. The JSX tool already emits both `role` and
 * `tabIndex`, so these are not prepended there (see {@link injectGlobalAttributes}).
 * `tabindex` is typed `number`, matching the tool's `tabIndex`; svelte2tsx coerces
 * the string literal in `tabindex="0"` to it.
 */
const SVELTE_GLOBAL_MEMBERS =
  "  /** Defines the element's semantic role for accessibility APIs. */\n" +
  "  role?: string;\n" +
  "  /** The position of the element in the sequential keyboard navigation order. */\n" +
  "  tabindex?: number;\n";

/**
 * Splices the standard ARIA and `data-*` global attributes ({@link GLOBAL_ARIA_ATTRS})
 * into a generated file's `BaseProps` block, immediately after its opening brace,
 * mirroring how `SVELTE_NATIVE_EVENTS` (svelteTypes.ts) is folded into `BaseEvents`.
 * Pass `svelteGlobals: true` for the Svelte target, whose `BaseProps` also lacks
 * the lowercase HTML globals `role` and `tabindex` ({@link SVELTE_GLOBAL_MEMBERS}).
 * The JSX tool already emits those, so pass `svelteGlobals: false` there to avoid
 * duplicate members.
 *
 * @throws If the `BaseProps` opening is absent, for example after an upstream
 *   reflow of the community tool. Returning the string unchanged would ship
 *   element types that reject `aria-*`, so the drift fails loudly in tests
 *   instead, matching `globalizeSvelteNamespace`.
 */
export function injectGlobalAttributes(
  contents: string,
  { svelteGlobals }: { svelteGlobals: boolean },
): string {
  if (!BASE_PROPS_OPEN.test(contents)) {
    throw new Error(
      "the JSX/Svelte generator no longer emits a recognizable `type BaseProps = {` " +
        "block; the global-attribute injection in manifest.ts must be updated to match.",
    );
  }
  const block = `${svelteGlobals ? SVELTE_GLOBAL_MEMBERS : ""}${GLOBAL_ARIA_ATTRS}`;
  return contents.replace(BASE_PROPS_OPEN, `$1${block}`);
}

/**
 * In-place corrections to members of the JSX tool's hardcoded `BaseProps`
 * (`GLOBAL_PROPS` in `@wc-toolkit/jsx-types`) whose types reject valid values.
 * Each `from` is the tool's exact emitted line; {@link adaptJsxBaseProps} throws
 * if one is missing, so an upstream reflow or fix surfaces as a test failure to
 * review instead of silently shipping the old types. Every `to` is a superset of
 * its `from`, so nothing that type-checked before stops type-checking.
 *
 * - `ref`: the tool emits Solid's shape (`T` or `(e: T) => void`), which rejects
 *   a React/Preact ref object from `useRef()` / `createRef()`. The added members
 *   make the union a superset of React's `Ref<T>` (`RefCallback<T> |
 *   RefObject<T | null> | null`): `{ current: T | null }` is `RefObject<T | null>`,
 *   and a React callback ref `(el: T | null) => void` (optionally returning a
 *   cleanup function) already fits `(e: T) => void` by parameter contravariance.
 *   React's `Ref<T>` is written out structurally rather than referenced because
 *   the file must compile without React installed: a `Ref` reference inside
 *   `declare module 'react'` fails with "Cannot find name 'Ref'" in a Solid,
 *   Svelte or component-build project, and the build drops a file that fails to
 *   type-check. `{ current: HTMLElement | null }` additionally accepts a ref typed
 *   to a supertype, such as `useRef<HTMLElement>(null)` or a wrapper component's
 *   `RefObject<HTMLElement>` prop. That is sound at runtime (the framework writes
 *   the element into the ref, and every Auro element is an `HTMLElement`) and is
 *   common in consuming apps, though looser than React's typing of its own
 *   elements: it also accepts a ref typed to an unrelated element class.
 *   `{ value: Element | undefined }` is Qwik's `Signal<Element | undefined>`
 *   (`useSignal<Element>()`); `Element` also covers a signal typed to `T` or
 *   `HTMLElement`, since a property read is covariant.
 * - `key`: React also allows `bigint` and `null`.
 * - `style`: React's `CSSProperties` is an interface with optional members, so
 *   it does not fit `Record<string, string | number>`, and a plain string
 *   (`style="color: red"` in Preact/Solid) was rejected outright. An index
 *   signature typed `any` accepts interfaces.
 * - `dir`: `"auto"` is valid HTML.
 * - `popover`: the empty-string form (`popover=""`) is valid HTML.
 * - `popovertarget`: takes the ID of the popover element, not a placement.
 * - `BaseProps<T extends HTMLElement>`: `T` is the component class, imported
 *   from the package. When the package's declarations don't resolve its base
 *   class (some `auro-formkit` builds point at modules they don't ship), the
 *   class no longer extends `HTMLElement`, and every element using it failed the
 *   constraint (`TS2740`) in this file. `T` only types `ref`, which already
 *   accepts `HTMLElement`, so the constraint is dropped.
 */
const JSX_BASE_PROP_FIXES: readonly { from: string; to: string }[] = [
  {
    from: "type BaseProps<T extends HTMLElement> = {\n",
    to: "type BaseProps<T> = {\n",
  },
  {
    from: "  ref?: T | ((e: T) => void);\n",
    to: "  ref?: T | ((e: T) => void) | { current: T | null } | { current: HTMLElement | null } | { value: Element | undefined } | null;\n",
  },
  {
    from: "  key?: string | number;\n",
    to: "  key?: string | number | bigint | null;\n",
  },
  {
    from: "  style?: Record<string, string | number>;\n",
    to: "  style?: string | Record<string, any>;\n",
  },
  {
    from: '  dir?: "ltr" | "rtl";\n',
    to: '  dir?: "ltr" | "rtl" | "auto";\n',
  },
  {
    from: '  popover?: "auto" | "hint" | "manual";\n',
    to: '  popover?: "" | "auto" | "hint" | "manual";\n',
  },
  {
    from: '  popovertarget?: "top" | "bottom" | "left" | "right" | "auto";\n',
    to: "  popovertarget?: string;\n",
  },
];

/**
 * In-place corrections to the native handlers `includeDefaultDOMEvents` adds to
 * the JSX tool's `BaseEvents`. Each `from` is the tool's exact emitted text;
 * {@link adaptJsxBaseProps} throws if one is missing.
 *
 * - `onDoubleClick` → `onDblClick`. `onDoubleClick` is React's name, and React's
 *   map takes React's own handler instead of this one. Preact and Solid, which
 *   use `BaseEvents` directly, derive the event name from the prop: Preact
 *   listens for `dblclick` only when the element has an `ondblclick` property,
 *   and Solid lowercases the name. So `onDoubleClick` type-checked there but
 *   never fired, and their working `onDblClick` was rejected.
 *   {@link EVENTS_FROM_TYPE} keeps `onDblClick` out of React's map, where it
 *   would never fire either.
 * - `onKeyPressed` is removed. There's no `keypressed` DOM event, so it never
 *   fired in any framework.
 */
const JSX_BASE_EVENT_FIXES: readonly { from: string; to: string }[] = [
  {
    from:
      "  /** Fired when the element is double-clicked. */\n" +
      "  onDoubleClick?: (event: MouseEvent) => void;\n",
    to:
      "  /** Fired when the element is double-clicked (the `dblclick` event). */\n" +
      "  onDblClick?: (event: MouseEvent) => void;\n",
  },
  {
    from:
      "  /** Fired when a key is pressed down. */\n" +
      "  onKeyPressed?: (event: KeyboardEvent) => void;\n",
    to: "",
  },
];

/**
 * Native handlers the JSX tool's `BaseEvents` omits, added after its own list
 * by {@link addMissingEvents}: the pointer events, `focusin` and `focusout`, and
 * the touch events. Without them, Preact and Solid, which use `BaseEvents`
 * directly, rejected `onPointerDown`, `onFocusIn` and `onTouchStart`, though
 * each fires on a custom element:
 *
 * - Solid 1.x lowercases the name after `on` (`onPointerDown` → `pointerdown`).
 * - Preact 11 lowercases any name that starts with a capital letter.
 * - Preact 10 lowercases only when the element has the `on<name>` property, or
 *   for `onFocusIn` and `onFocusOut`, which it special-cases. Every element has
 *   the pointer properties, and `ontouchstart` exists exactly when the browser
 *   fires touch events, so each handler here fires whenever its event can.
 *
 * React's types declare the pointer and touch handlers, so React's map keeps
 * React's own. They declare no `onFocusIn` or `onFocusOut`, which React would
 * never call, so {@link EVENTS_FROM_TYPE} keeps those out of React's map.
 */
const JSX_MISSING_EVENTS: readonly GlobalMember[] = [
  ...(
    [
      [
        "onPointerDown",
        "a pointer becomes active, such as a mouse button press, a pen contact, or a touch",
      ],
      ["onPointerUp", "a pointer is no longer active"],
      ["onPointerMove", "a pointer changes position"],
      ["onPointerEnter", "a pointer moves into the element"],
      ["onPointerLeave", "a pointer moves out of the element"],
      [
        "onPointerOver",
        "a pointer moves into the element or one of its descendants",
      ],
      [
        "onPointerOut",
        "a pointer moves out of the element or one of its descendants",
      ],
      [
        "onPointerCancel",
        "the browser cancels a pointer, such as when a touch turns into a scroll",
      ],
      ["onGotPointerCapture", "the element captures a pointer"],
      ["onLostPointerCapture", "the element releases a captured pointer"],
    ] as const
  ).map(([name, when]) => ({
    name,
    doc: `Fired when ${when}.`,
    type: "(event: PointerEvent) => void",
  })),
  {
    name: "onFocusIn",
    doc: "Fired when the element or one of its descendants is about to receive focus. Unlike `focus`, it bubbles.",
    type: "(event: FocusEvent) => void",
  },
  {
    name: "onFocusOut",
    doc: "Fired when the element or one of its descendants is about to lose focus. Unlike `blur`, it bubbles.",
    type: "(event: FocusEvent) => void",
  },
  ...(
    [
      ["onTouchStart", "a touch point is placed on the element"],
      ["onTouchEnd", "a touch point is removed"],
      ["onTouchMove", "a touch point moves"],
      ["onTouchCancel", "the browser cancels a touch point"],
    ] as const
  ).map(([name, when]) => ({
    name,
    doc: `Fired when ${when}.`,
    type: "(event: TouchEvent) => void",
  })),
];

/** Matches the opening of the JSX tool's `BaseEvents` block. */
const BASE_EVENTS_OPEN = /type BaseEvents = \{\n/;

/**
 * Adds the {@link JSX_MISSING_EVENTS} handlers to the end of the JSX tool's
 * `BaseEvents` block, skipping any the block already declares, so an upstream
 * release that adds one never produces a duplicate member. Throws when the block
 * is missing.
 */
function addMissingEvents(contents: string): string {
  const open = BASE_EVENTS_OPEN.exec(contents);
  const close = open ? contents.indexOf("\n};", open.index) : -1;
  if (!open || close === -1) {
    throw baseDrift("JSX", "a recognizable `type BaseEvents = { … }` block");
  }
  const block = contents.slice(open.index, close + 1);
  const additions = JSX_MISSING_EVENTS.filter(
    ({ name }) => !block.includes(`\n  ${name}?:`),
  )
    .map(({ name, doc, type }) => `  /** ${doc} */\n  ${name}?: ${type};\n`)
    .join("");
  if (additions === "") {
    return contents;
  }
  const additionsBlock = `\n  // Pointer, focusin/focusout, and touch events\n\n${additions}`;
  return `${contents.slice(0, close + 1)}${additionsBlock.replace(/\n$/, "")}${contents.slice(close)}`;
}

/**
 * HTML global attributes (and React-only special props) the JSX tool's
 * `BaseProps` omits, so `<auro-button inert />` or `<auro-button autoFocus />`
 * is flagged as an unknown prop. Where React's camelCase spelling differs from
 * the lowercase HTML name (which Preact and Solid also accept), both are listed.
 * Value types mirror React 19's `HTMLAttributes`. {@link adaptJsxBaseProps}
 * skips any name the tool already emits, so a tool upgrade that adds one never
 * produces a duplicate member.
 */
const JSX_MISSING_GLOBALS: readonly {
  name: string;
  doc: string;
  type: string;
}[] = [
  {
    name: "accessKey",
    doc: "Keyboard shortcut hint for activating or focusing the element.",
    type: "string",
  },
  {
    name: "accesskey",
    doc: "Keyboard shortcut hint for activating or focusing the element.",
    type: "string",
  },
  {
    name: "autoFocus",
    doc: "Focuses the element when it is rendered.",
    type: "boolean",
  },
  {
    name: "autofocus",
    doc: "Focuses the element when it is rendered.",
    type: "boolean",
  },
  {
    name: "contentEditable",
    doc: "Whether the element's content is editable by the user.",
    type: 'boolean | "true" | "false" | "inherit" | "plaintext-only"',
  },
  {
    name: "contenteditable",
    doc: "Whether the element's content is editable by the user.",
    type: 'boolean | "true" | "false" | "inherit" | "plaintext-only"',
  },
  {
    name: "draggable",
    doc: "Whether the element can be dragged with the HTML Drag and Drop API.",
    type: 'boolean | "true" | "false"',
  },
  {
    name: "enterKeyHint",
    doc: "Label hint for the enter key on virtual keyboards.",
    type: '"enter" | "done" | "go" | "next" | "previous" | "search" | "send"',
  },
  {
    name: "enterkeyhint",
    doc: "Label hint for the enter key on virtual keyboards.",
    type: '"enter" | "done" | "go" | "next" | "previous" | "search" | "send"',
  },
  {
    name: "inert",
    doc: "Makes the element and its subtree non-interactive and hidden from assistive technologies.",
    type: 'boolean | ""',
  },
  {
    name: "inputMode",
    doc: "Hint for which virtual keyboard to display.",
    type: '"none" | "text" | "tel" | "url" | "email" | "numeric" | "decimal" | "search"',
  },
  {
    name: "inputmode",
    doc: "Hint for which virtual keyboard to display.",
    type: '"none" | "text" | "tel" | "url" | "email" | "numeric" | "decimal" | "search"',
  },
  {
    name: "is",
    doc: "Name of a customized built-in element to use.",
    type: "string",
  },
  {
    name: "nonce",
    doc: "Cryptographic nonce used by Content Security Policy.",
    type: "string",
  },
  {
    name: "popoverTarget",
    doc: "Turns the element into a popover control button; takes the ID of the popover element to control.",
    type: "string",
  },
  {
    name: "popoverTargetAction",
    doc: "The action to perform on the popover element controlled by this element.",
    type: '"show" | "hide" | "toggle"',
  },
  {
    name: "spellCheck",
    doc: "Whether the element's content is checked for spelling errors.",
    type: 'boolean | "true" | "false"',
  },
  {
    name: "spellcheck",
    doc: "Whether the element's content is checked for spelling errors.",
    type: 'boolean | "true" | "false"',
  },
  {
    name: "suppressHydrationWarning",
    doc: "Suppresses React's hydration mismatch warning for this element.",
    type: "boolean",
  },
  {
    name: "dangerouslySetInnerHTML",
    doc: "Sets the element's light-DOM HTML (React). The value is not sanitized.",
    type: "{ __html: string | object }",
  },
];

/**
 * Matches each element entry in the tool's `CustomElements` /
 * `CustomElementsSolidJs` maps: `Partial<NameProps [& NameSolidJsProps] &
 * BaseProps<Name> & BaseEvents>`, capturing the class name too.
 */
const JSX_ELEMENT_TYPE =
  /Partial<(\w+Props)((?: & \w+SolidJsProps)?) & BaseProps<(\w+)> & BaseEvents>/g;

/**
 * `Partial<T>` that also accepts `null` and an explicit `undefined` for each
 * member, the rule the Auro team settled on: a prop takes `null | undefined`,
 * matching the Svelte output (`Nullable` in {@link SVELTE_PREAMBLE}). The tool's `Partial<…>`
 * element types make a prop optional but not `| undefined`, so under
 * `exactOptionalPropertyTypes` a common `prop={maybeUndefined}` is rejected, and
 * `null`, the usual "no value", never compiled. Declared once, just before
 * `BaseProps`, and used by every element type. Purely a loosening.
 */
const LOOSE_TYPE = `/**
 * \`Partial<T>\` that also accepts \`null\` and an explicit \`undefined\` for each
 * member, so \`prop={null}\` and \`prop={undefined}\` both compile, including under
 * \`exactOptionalPropertyTypes\`.
 */
type Loose<T> = { [K in keyof T]?: T[K] | null | undefined };

`;

/**
 * The framework attribute types the Preact and Solid maps take, declared once
 * just before `BaseProps`, and the check for a framework that isn't installed.
 *
 * - `Unresolved<T>`: `true` when `T` is `any`. A framework's types are reached
 *   through `import("preact")` and the like, behind an ignore directive, so the
 *   file loads in a project without that framework. There the import is an
 *   unresolved type, and the usual `0 extends 1 & T` test for `any` gives an
 *   unresolved type too, not either branch, so every element type that used it
 *   collapsed to `any`. Wrapped in a tuple, the unresolved type is still
 *   assignable to anything, while a real attribute interface lacks the marker
 *   property.
 * - `PreactAttributes<T>`: Preact's `HTMLAttributes<T>`, its global attributes
 *   and handlers for an element of class `T`, exported since Preact 10.28. Earlier
 *   releases declare it only in their `JSX` namespace (before 10.25, with every
 *   element's attributes, such as `type` and `size`, which would widen a
 *   component's own), so the import is unresolved there and the map keeps the
 *   native handlers.
 * - `SolidAttributes<T>`: Solid's `JSX.HTMLAttributes<T>`, from `@solidjs/web`
 *   in Solid 2.0 or from `solid-js` in Solid 1.x, whichever is installed.
 * - `FrameworkAttributes<T>`: the attribute types `CustomElementsOf` can merge,
 *   by name. `none` (`any`) leaves the element types unchanged.
 * - `FrameworkValue<T, F>`: a prop value of type `T` as framework `F` accepts it
 *   on its own elements. In Preact that's `T` or a signal of `T`
 *   (`SignalLike<T>`): with `@preact/signals`, Preact passes a signal's value to
 *   any element, custom elements included. Every other framework takes `T`.
 * - `WithAttributes<P, A, Own, F>`: an element's props `P` merged with the
 *   framework's attributes `A`, so every global attribute and handler the
 *   framework types on its own elements is accepted, typed the same way: a
 *   handler's event has the element class as `currentTarget`, Preact attributes
 *   take a signal, Solid's take `false` to remove the attribute, and so on.
 *   Names only one side declares keep that side's type, and a component prop
 *   other than a handler takes it as `FrameworkValue`, so in Preact
 *   `variant={signal}` is accepted as `aria-label={signal}` is. A name the
 *   component declares itself (`Own`, its props outside `BaseProps`) keeps the
 *   component's value type, as in the Svelte types ({@link declareAddedGlobals}):
 *   a component that declares a global more narrowly than HTML, such as
 *   auro-input's `spellcheck` (`"true" | "false"`), handles only those values, so
 *   a boolean `spellcheck`, or a signal of one, is rejected rather than ignored
 *   at runtime. A signal of the component's own type is accepted (auro-button's
 *   boolean `autofocus`), since Preact passes its value through. Solid 2's
 *   `false` to remove the attribute isn't, since `false` isn't in the
 *   component's type. Any other handler both declare takes the framework's type.
 *   Any other name both declare, a `BaseProps` global such as `title` or `ref`,
 *   takes either type, so nothing either accepts is rejected. Function members
 *   of a shared global (a callback `ref`) come from the framework alone, so an
 *   unannotated callback still gets a contextual type. `P` is returned unchanged
 *   when `A` is unresolved.
 */
const FRAMEWORK_ATTRIBUTES_TYPE = `/**
 * \`true\` when \`T\` is \`any\`, as a framework's types are where the framework
 * isn't installed.
 */
type Unresolved<T> = [T] extends [{ "auro:unresolved": true }] ? true : false;

/**
 * Preact's global attributes and handlers for an element of class \`T\`.
 */
// @ts-ignore -- Preact's types exist only in a Preact project
type PreactAttributes<T> = import("preact").HTMLAttributes<T>;

/**
 * Solid 2.0's global attributes and handlers for an element of class \`T\`.
 */
// @ts-ignore -- Solid 2.0's types exist only in a Solid 2.0 project
type Solid2Attributes<T> = import("@solidjs/web").JSX.HTMLAttributes<T>;

/**
 * Solid 1.x's global attributes and handlers for an element of class \`T\`.
 */
// @ts-ignore -- Solid 1.x's types exist only in a Solid 1.x project
type Solid1Attributes<T> = import("solid-js").JSX.HTMLAttributes<T>;

/**
 * Solid's global attributes and handlers for an element of class \`T\`, from
 * whichever Solid is installed.
 */
type SolidAttributes<T> = Unresolved<Solid2Attributes<T>> extends true ? Solid1Attributes<T> : Solid2Attributes<T>;

/**
 * The framework attribute types an element map can merge, by name.
 */
interface FrameworkAttributes<T> {
  none: any;
  preact: PreactAttributes<T>;
}

/**
 * Preact's signal of a \`T\`, which Preact passes to an element as its value.
 */
// @ts-ignore -- Preact's types exist only in a Preact project
type PreactSignal<T> = import("preact").SignalLike<T>;

/**
 * A prop value of type \`T\` as framework \`F\` accepts it on its own elements:
 * \`T\` or a signal of \`T\` in Preact, \`T\` elsewhere.
 */
type FrameworkValue<T, F> = F extends "preact" ? Unresolved<PreactSignal<T>> extends true ? T : T | PreactSignal<T> : T;

/**
 * Element props \`P\` merged with a framework's attributes \`A\`. A component prop
 * other than a handler takes framework \`F\`'s value forms; a name the component
 * declares itself (\`Own\`) keeps the component's value type. Any other handler
 * both declare takes the framework's type, and any other prop both declare takes
 * either type.
 */
type WithAttributes<P, A, Own, F = "none"> = Unresolved<A> extends true ? P : {
  [K in keyof P as K extends keyof A ? never : K]: K extends \`on\${string}\` ? P[K] : FrameworkValue<P[K], F>;
} & Omit<A, keyof P> & {
  [K in keyof Pick<P, Extract<keyof P, keyof A>>]?: K extends keyof Own
    ? K extends \`on\${string}\` ? P[K] : FrameworkValue<P[K], F>
    : K extends \`on\${string}\`
      ? A[K & keyof A]
      : Exclude<P[K], (...args: any[]) => any> | A[K & keyof A];
};

`;

/**
 * The event types for a framework whose attribute interface is `D` (React's
 * `ReactAttributes`, see {@link REACT_ATTRIBUTES_TYPE}). It takes `D` as a type
 * parameter so the file itself never names a framework; when `D` is `any` (the
 * framework is not installed) everything falls back to the native handlers. That
 * check is `Unresolved<D>` ({@link FRAMEWORK_ATTRIBUTES_TYPE}): with the usual
 * `0 extends 1 & D`, an unresolved `import("react")` made every element type
 * `any` in the global `JSX` namespace of a project without React.
 *
 * - `UnfiredHandlers`: the handlers of React's non-delegated events, which React
 *   never calls on a custom element (see below).
 * - `React18UnfiredHandlers<D>`: `onChange` and `onChangeCapture` when `D` is
 *   React 18's.
 * - `HandlersOf<D>`: every `on*` handler `D` declares, except those.
 * - `UnfiredCaptures<D>`: the `Capture` forms of `UnfiredHandlers`, which do run.
 * - `NonReactHandlers`: the `BaseEvents` handlers React never calls: `onDblClick`
 *   (see {@link JSX_BASE_EVENT_FIXES}), `onFocusIn` and `onFocusOut` (see
 *   {@link JSX_MISSING_EVENTS}).
 * - `EventsFrom<D>`: those handlers with `D`'s own types (`onClick` becomes
 *   `MouseEventHandler`, and so on), plus the native `BaseEvents` handlers `D`
 *   does not declare, except `NonReactHandlers`. Every handler `D` declares is
 *   kept, not only those in the tool's `BaseEvents` list, which lacks some
 *   (`onPointerDown`).
 * - `CustomElementsFrom<D>`: the element map with those events.
 *
 * React listens for most events once, at the root, and calls every matching
 * handler as the event bubbles there. It does not delegate the events in
 * `UnfiredHandlers` (`toggle`, `cancel`, `close`, `load`, `error`, `invalid`, and
 * the media events). It listens for those only on the built-in elements that
 * fire them (`<details>`, `<dialog>`, `<img>`, `<video>`, form controls), so on a
 * custom element their handler never runs, in React 18 or 19. Accepting
 * `onToggle` there would hide a dead prop, so it is a type error. `onScroll` and
 * `onScrollEnd` are not in the list, since React listens for them on any
 * element.
 *
 * The `Capture` forms (`onToggleCapture`) do run: React adds a capture-phase
 * root listener for every event it supports, delegated or not. React's types
 * declare only some of them (`onLoadCapture`, but no `onToggleCapture` in 18 or
 * 19), so `UnfiredCaptures<D>` adds the rest, typed like the bubble handler where
 * `D` declares it (React 19's `onToggle`), else like `onLoad`.
 *
 * React 18 also never calls `onChange` or `onChangeCapture` on a custom element:
 * its change plugin handles custom elements only behind
 * `enableCustomElementPropertySupport`, which is off in 18. React 19 calls both.
 * The types tell the versions apart: only React 19's `DOMAttributes` declares
 * `onToggle`. Checked in React 18.3 and 19.3.
 *
 * A component event also keeps its own lowercase prop (`ontoggle`, typed with
 * the event's detail): React 19 adds it as a listener on a custom element, while
 * React 18 drops it.
 */
const EVENTS_FROM_TYPE = `/**
 * Handlers React declares but never calls on a custom element: it listens for
 * these events only on the built-in elements that fire them (\`<details>\`,
 * \`<dialog>\`, \`<img>\`, \`<video>\`, form controls). Their \`Capture\` forms do
 * run (see \`UnfiredCaptures\`). For a component event such as \`toggle\`, use
 * \`onToggleCapture\` (React 18 and 19) or the component's lowercase prop
 * (\`ontoggle\`, React 19).
 */
type UnfiredHandlers = "onAbort" | "onBeforeToggle" | "onCancel" | "onCanPlay" | "onCanPlayThrough" | "onClose" | "onDurationChange" | "onEmptied" | "onEncrypted" | "onEnded" | "onError" | "onInvalid" | "onLoad" | "onLoadedData" | "onLoadedMetadata" | "onLoadStart" | "onPause" | "onPlay" | "onPlaying" | "onProgress" | "onRateChange" | "onResize" | "onSeeked" | "onSeeking" | "onStalled" | "onSuspend" | "onTimeUpdate" | "onToggle" | "onVolumeChange" | "onWaiting";

/**
 * \`onChange\` and \`onChangeCapture\` when \`D\` is React 18's: React 18 never calls
 * them on a custom element, and React 19 does. Only React 19's \`DOMAttributes\`
 * declares \`onToggle\`.
 */
type React18UnfiredHandlers<D> = "onToggle" extends keyof D ? never : "onChange" | "onChangeCapture";

/**
 * The \`on*\` handler names \`D\` declares, except \`UnfiredHandlers\` and
 * \`React18UnfiredHandlers<D>\`; none when \`D\` is \`any\`.
 */
type HandlersOf<D> = Unresolved<D> extends true ? never : Exclude<Extract<keyof D, \`on\${string}\`>, UnfiredHandlers | React18UnfiredHandlers<D>>;

/**
 * The \`Capture\` forms of \`UnfiredHandlers\`, which React calls on a custom element
 * through its capture-phase root listener. React's types declare only some
 * (\`onLoadCapture\`), so each is typed like its bubble handler where \`D\` declares
 * one, else like \`onLoad\`.
 */
type UnfiredCaptures<D> = { [K in UnfiredHandlers as \`\${K}Capture\`]?: K extends keyof D ? D[K] : D extends { onLoad?: infer H } ? H : never };

/**
 * \`BaseEvents\` handlers React never calls on a custom element. React adds a
 * listener for an \`on*\` prop it doesn't know under the name as written
 * (\`DblClick\`, \`FocusIn\`), which never fires. React spells double-click
 * \`onDoubleClick\`, and has no \`focusin\` or \`focusout\` handler.
 */
type NonReactHandlers = "onDblClick" | "onFocusIn" | "onFocusOut";

/**
 * Every handler in \`HandlersOf<D>\`, with \`D\`'s own type, the \`UnfiredCaptures<D>\`
 * \`D\` does not declare, and the \`BaseEvents\` handlers \`D\` does not declare,
 * except \`NonReactHandlers\`; just \`BaseEvents\` when \`D\` is \`any\`.
 */
type EventsFrom<D> = Unresolved<D> extends true ? BaseEvents : Pick<D, HandlersOf<D>> & Omit<UnfiredCaptures<D>, keyof D> & Omit<BaseEvents, keyof D | UnfiredHandlers | NonReactHandlers>;

/**
 * The element map with \`D\`'s handlers. A component's own event props
 * (\`ontoggle\`) are kept.
 */
type CustomElementsFrom<D> = CustomElementsOf<EventsFrom<D>>;

`;

/**
 * React's attribute interface for the handlers the React modules take: only its
 * `on*` members are used (see {@link EVENTS_FROM_TYPE}). Declared once, behind
 * the same ignore directive as the React modules, and `any` (so the native
 * handlers) where React is not installed.
 */
const REACT_ATTRIBUTES_TYPE = `/**
 * React's event handler attributes.
 */
// @ts-ignore -- React's types exist only in a React project
type ReactAttributes = import("react").DOMAttributes<HTMLElement>;

`;

/**
 * Why React is typed apart from the other frameworks. In React, `onClick` on a
 * custom element receives a synthetic `React.MouseEvent`, not a native
 * `MouseEvent`, so a handler annotated `(e: React.MouseEvent) => …` is the right
 * code, and the shared native-event types rejected it. The three React modules
 * the tool augments therefore use `CustomElementsFrom<ReactAttributes>` (React's
 * own handler types, see {@link REACT_ATTRIBUTES_TYPE}) while every other framework keeps
 * `CustomElements`, which is `CustomElementsOf<BaseEvents>`. The global `JSX`
 * block gets the same type: React 18's `JSX.IntrinsicElements` also extends the
 * global one, and two bases that type the same tag differently are an error
 * ("cannot simultaneously extend").
 *
 * `import("react")` is only resolvable in a React project. The ignore directive
 * on each such line keeps the file type-checking everywhere else (the component
 * build checks its output without React installed), where the types simply fall
 * back to `any`. It is not an expect-error directive, which would itself fail in
 * a React project, where the import resolves.
 */
const REACT_MODULES_EXTENDS =
  /(declare (?:module '(?:react|react\/jsx-runtime|react\/jsx-dev-runtime)'|global) \{\n\s*namespace JSX \{\n)(\s*)interface IntrinsicElements extends CustomElements \{\}/g;

interface GlobalMember {
  name: string;
  doc: string;
  type: string;
}

function baseDrift(generator: string, what: string): Error {
  return new Error(
    `the ${generator} generator no longer emits ${what}; the BaseProps adaptation in ` +
      "manifest.ts must be updated to match.",
  );
}

/**
 * Rewrite each `from` line of a generator's `BaseProps` to its `to`. Throws when
 * a `from` is missing, so an upstream reflow or fix fails loudly instead of
 * silently shipping the old types.
 */
function applyBaseFixes(
  contents: string,
  fixes: readonly { from: string; to: string }[],
  generator: string,
): string {
  let result = contents;
  for (const { from, to } of fixes) {
    if (!result.includes(from)) {
      throw baseDrift(generator, `the expected line \`${from.trim()}\``);
    }
    result = result.replace(from, to);
  }
  return result;
}

/**
 * Declares the `members` the generator's `BaseProps` omits as a separate
 * `AddedGlobals` type, right after `BaseProps`, skipping any name `BaseProps`
 * already emits so a tool upgrade never produces a duplicate member.
 *
 * It is a separate type, not more `BaseProps` members, because the two are mapped
 * differently. A global the tool already emits wins a name collision with a
 * component's own attribute (`Omit<NameProps, keyof BaseProps>`). An added global
 * must not: real components declare `inputmode` as a plain `string`, and letting
 * the narrower added global replace it would reject a `string` wrapper prop that
 * compiled before. So each element maps `Omit<AddedGlobals, keyof NameProps>` and
 * the component's declaration wins.
 *
 * The same rule keeps a component's type when it's narrower than the global, so
 * a Svelte wrapper that spreads `HTMLAttributes` onto it is rejected for that
 * name. auro-input's `autocorrect` (`"on" | "off"`) and `spellcheck`
 * (`"true" | "false"`) are like this. Widening them here would accept values the
 * component doesn't handle, such as a boolean `spellcheck`, which auro-input's
 * `=== "false"` check misses, so the fix belongs in the component's own types.
 */
function declareAddedGlobals(
  contents: string,
  members: readonly GlobalMember[],
  generator: string,
): string {
  const open = BASE_PROPS_OPEN.exec(contents);
  const close = open ? contents.indexOf("\n}", open.index) : -1;
  const end = close === -1 ? -1 : contents.indexOf(";", close);
  if (!open || end === -1) {
    throw baseDrift(generator, "a recognizable `type BaseProps = { … }` block");
  }
  const block = contents.slice(open.index, close + 1);
  const additions = members
    .filter(({ name }) => !block.includes(`\n  ${name}?:`))
    .map(({ name, doc, type }) => `  /** ${doc} */\n  ${name}?: ${type};\n`)
    .join("");
  const declaration = `\n\n/**\n * Globals the generator omits, mapped apart from \`BaseProps\` so a component's own\n * declaration of the same name wins.\n */\ntype AddedGlobals = {\n${additions}};`;
  return `${contents.slice(0, end + 1)}${declaration}${contents.slice(end + 1)}`;
}

/**
 * Corrects the JSX tool's global attribute types so valid framework usage
 * type-checks. Run it on the tool's output; it doesn't need
 * {@link injectGlobalAttributes} first (the component build calls it alone).
 * Every change is additive or loosening, with three exceptions. In a React project,
 * event handlers take React's own types, so a handler annotated with the native
 * DOM type (`(e: MouseEvent) => …`) is rejected there and `React.MouseEvent` is
 * accepted. Outside React, `onDoubleClick` and `onKeyPressed` are rejected,
 * because they never fire; `onDblClick` is accepted in their place. And in a
 * Preact or Solid project, handlers and callback refs take that framework's own
 * types, as on its built-in elements: a Preact callback ref receives
 * `T | null`, so one annotated `(el: T) => …` is rejected there, as it is on a
 * `<div>`.
 *
 * 1. Rewrite the mistyped `BaseProps` members ({@link JSX_BASE_PROP_FIXES}),
 *    most visibly `ref`, which rejected a React `useRef()` object, and the
 *    `BaseEvents` handlers that never fire ({@link JSX_BASE_EVENT_FIXES}):
 *    `onDoubleClick` becomes `onDblClick`, and `onKeyPressed` is removed. Then
 *    add the pointer, `focusin`/`focusout`, and touch handlers the tool omits
 *    ({@link JSX_MISSING_EVENTS}), skipping any it already emits.
 * 2. Declare the global attributes the tool omits ({@link JSX_MISSING_GLOBALS})
 *    as `AddedGlobals`, skipping any it already emits.
 * 3. Map each element as `Loose<Omit<NameProps, keyof BaseProps<Name>> &
 *    BaseProps<Name> & Omit<AddedGlobals, keyof NameProps> & BaseEvents>`. The
 *    element type is an intersection, so a component attribute sharing a name
 *    with a global but not its type would collapse that member to `never` and
 *    reject every value. The tool's own globals win (the first `Omit`), matching
 *    the Svelte generator's collision rule; the added globals don't (the second),
 *    so a component's `inputmode: string` keeps its type. `Loose` is `Partial`
 *    that also accepts `null` and an explicit `undefined` ({@link LOOSE_TYPE}).
 *    Each is wrapped in `WithAttributes<…, Attributes, Omit<NameProps, keyof
 *    BaseProps<Name>>, F>`, which merges in a framework's own global attributes
 *    and handlers, typed for the element class, except where the component
 *    declares the name itself, and lets each prop take the framework's value
 *    forms, such as a Preact signal ({@link FRAMEWORK_ATTRIBUTES_TYPE}): Solid's
 *    in `CustomElementsSolidJs`, and in `CustomElements`, the framework its type
 *    parameter `F` names.
 * 4. Make the element map generic over its event types and framework, point the
 *    React modules at React's own handler types ({@link REACT_MODULES_EXTENDS}),
 *    and the Preact module at Preact's attributes ({@link PREACT_MODULE_EXTENDS}).
 * 5. Add the tags to `solid-js/jsx-runtime` and `@solidjs/web/jsx-runtime`
 *    too ({@link addSolidJsxRuntime}), so Solid 1.x and 2.0 find them with no
 *    setup in the app.
 *
 * Throws when an expected line, the `BaseProps` or `BaseEvents` block, the expected
 * `Partial<…>` element types, the `CustomElements` / `CustomElementsSolidJs` maps,
 * or the React, Preact, Solid, and global `JSX` module augmentations are missing, for the same reason as
 * {@link injectGlobalAttributes}: a silent no-op would ship types that reject
 * valid markup.
 *
 * @see https://github.com/orgs/AlaskaAirlines/discussions/665
 */
export function adaptJsxBaseProps(contents: string): string {
  let result = applyBaseFixes(contents, JSX_BASE_PROP_FIXES, "JSX");
  result = applyBaseFixes(result, JSX_BASE_EVENT_FIXES, "JSX");
  result = addMissingEvents(result);
  result = declareAddedGlobals(result, JSX_MISSING_GLOBALS, "JSX");

  const elementEntries = result.match(/": Partial</g)?.length ?? 0;
  let rewritten = 0;
  result = result.replace(
    JSX_ELEMENT_TYPE,
    (_match, props: string, solid: string, name: string) => {
      rewritten += 1;
      const base = `BaseProps<${name}>`;
      const declared = solid ? `(${props}${solid})` : props;
      const own = `Omit<${props}${solid}, keyof ${base}>`;
      const loose = `Loose<${own} & ${base} & Omit<AddedGlobals, keyof ${declared}> & BaseEvents>`;
      // The Solid map takes Solid's attributes and the default value forms; the
      // generic map takes those of the framework its type parameter `F` names.
      const framework = solid
        ? `SolidAttributes<${name}>, ${own}`
        : `FrameworkAttributes<${name}>[F], ${own}, F`;
      return `WithAttributes<${loose}, ${framework}>`;
    },
  );
  if (rewritten !== elementEntries) {
    throw baseDrift(
      "JSX",
      "element types in the form `Partial<NameProps & BaseProps<Name> & BaseEvents>`",
    );
  }

  result = parameterizeEventTypes(result);
  result = addSolidJsxRuntime(result);

  const open = BASE_PROPS_OPEN.exec(result);
  if (!open) {
    throw baseDrift("JSX", "a recognizable `type BaseProps = { … }` block");
  }
  return `${result.slice(0, open.index)}${LOOSE_TYPE}${FRAMEWORK_ATTRIBUTES_TYPE}${EVENTS_FROM_TYPE}${REACT_ATTRIBUTES_TYPE}${result.slice(open.index)}`;
}

/** The tool's `solid-js` augmentation, through the line that closes it. */
const SOLID_MODULE_BLOCK =
  /^declare module ["']solid-js["'] \{\n[\s\S]*?^\}\n/mu;

/**
 * The modules that declare the `JSX` namespace Solid type-checks TSX against:
 * `solid-js/jsx-runtime` in Solid 1.x, and `@solidjs/web/jsx-runtime` in Solid
 * 2.0, which moved JSX out of `solid-js`. The tool only augments `solid-js`,
 * which re-exports that namespace (1.x) or no longer has it (2.0), so the tags
 * never reach it and every Auro tag is an unknown element until the app adds
 * these blocks itself. An app has only one of the two installed; the other
 * block augments a module that isn't there, which TypeScript ignores, like the
 * tool's other framework blocks.
 */
const SOLID_JSX_RUNTIME_MODULES = [
  "solid-js/jsx-runtime",
  "@solidjs/web/jsx-runtime",
] as const;

/**
 * Creates the augmentation that adds the tags to Solid's JSX namespace in
 * `module`.
 */
function solidJsxRuntimeBlock(module: string): string {
  return `
declare module "${module}" {
  namespace JSX {
    interface IntrinsicElements extends CustomElementsSolidJs {}
  }
}
`;
}

/**
 * Adds a {@link SOLID_JSX_RUNTIME_MODULES} block after the tool's `solid-js`
 * augmentation for each module the tool doesn't already augment. Returns
 * `contents` unchanged when the tool augments them all, and throws when it
 * emits no `solid-js` augmentation to follow.
 */
function addSolidJsxRuntime(contents: string): string {
  const augmented = new Set(
    Array.from(
      contents.matchAll(/^declare module ["']([^"']+)["']/gmu),
      ([, module]) => module,
    ),
  );
  const missing = SOLID_JSX_RUNTIME_MODULES.filter(
    (module) => !augmented.has(module),
  );
  if (missing.length === 0) {
    return contents;
  }
  const block = SOLID_MODULE_BLOCK.exec(contents);
  if (!block) {
    throw baseDrift("JSX", "the `solid-js` module augmentation");
  }
  const end = block.index + block[0].length;
  return `${contents.slice(0, end)}${missing.map(solidJsxRuntimeBlock).join("")}${contents.slice(end)}`;
}

/**
 * The tool's `preact` augmentation, which extends the native-handler map. Preact
 * types its handlers with the element as `currentTarget`
 * (`TargetedMouseEvent<T>`), declares capture forms (`onClickCapture`) and more
 * events than the tool's list, and lets every attribute take a signal, so the
 * module extends `CustomElementsPreact` ({@link CUSTOM_ELEMENTS_PREACT}).
 */
const PREACT_MODULE_EXTENDS =
  /(declare module ["']preact["'] \{\n\s*namespace JSX \{\n\s*)interface IntrinsicElements extends CustomElements \{\}/g;

/**
 * The Preact element map, `CustomElementsOf<BaseEvents, "preact">`, which merges
 * Preact's own `HTMLAttributes<T>` into each element
 * ({@link FRAMEWORK_ATTRIBUTES_TYPE}); `CustomElements` where Preact isn't
 * installed. Declared at the top level, like `CustomElementsSolidJs`, so the
 * component build's split tag declarations can import it.
 */
const CUSTOM_ELEMENTS_PREACT = `/**
 * The element map for Preact, with Preact's own attribute and handler types.
 */
export type CustomElementsPreact = CustomElementsOf<BaseEvents, "preact">;

`;

/**
 * Make the tool's `CustomElements` map generic over the event types and the
 * framework whose attributes it merges (`CustomElementsOf<E, F>`, with
 * `CustomElements = CustomElementsOf<BaseEvents>`, which merges none), make the
 * three React modules extend it with React's own handler types
 * (`CustomElementsFrom<ReactAttributes>`, see {@link EVENTS_FROM_TYPE}), and
 * make the Preact module merge Preact's attributes ({@link PREACT_MODULE_EXTENDS}).
 * A package whose elements have no tag names has an empty map, which is valid.
 * Qwik, Stencil, Hono, and React Native are unchanged; `CustomElementsSolidJs`
 * already merges Solid's attributes.
 */
function parameterizeEventTypes(contents: string): string {
  const mapOpen = "export type CustomElements = {";
  const solidOpen = "export type CustomElementsSolidJs = {";
  const start = contents.indexOf(mapOpen);
  const solid = contents.indexOf(solidOpen);
  if (start === -1 || solid < start) {
    throw baseDrift(
      "JSX",
      "the `CustomElements` and `CustomElementsSolidJs` type maps",
    );
  }

  const span = contents.slice(start, solid);
  const entries = span.match(/": WithAttributes</g)?.length ?? 0;
  let swapped = 0;
  const generic = span
    .replace(
      mapOpen,
      'export type CustomElementsOf<E, F extends keyof FrameworkAttributes<HTMLElement> = "none"> = {',
    )
    .replace(/& BaseEvents>, FrameworkAttributes</g, () => {
      swapped += 1;
      return "& E>, FrameworkAttributes<";
    });
  if (swapped !== entries) {
    throw baseDrift(
      "JSX",
      "element types ending in `& BaseEvents>` in the `CustomElements` map",
    );
  }

  let result = `${contents.slice(0, start)}${generic.replace(/\s*$/u, "")}\n\nexport type CustomElements = CustomElementsOf<BaseEvents>;\n\n${CUSTOM_ELEMENTS_PREACT}${contents.slice(solid)}`;

  let reactModules = 0;
  result = result.replace(
    REACT_MODULES_EXTENDS,
    (_match, head: string, indent: string) => {
      reactModules += 1;
      return `${head}${indent}// @ts-ignore -- React's types exist only in a React project\n${indent}interface IntrinsicElements extends CustomElementsFrom<ReactAttributes> {}`;
    },
  );
  if (reactModules !== 4) {
    throw baseDrift(
      "JSX",
      "the `react`, `react/jsx-runtime`, `react/jsx-dev-runtime` and global `JSX` augmentations",
    );
  }

  let preactModules = 0;
  result = result.replace(PREACT_MODULE_EXTENDS, (_match, head: string) => {
    preactModules += 1;
    return `${head}interface IntrinsicElements extends CustomElementsPreact {}`;
  });
  if (preactModules !== 1) {
    throw baseDrift("JSX", "the `preact` augmentation");
  }
  return result;
}

/**
 * In-place corrections to the Svelte tool's `BaseProps`. Its `style` is typed
 * `JSX.CSSProperties` only, but Svelte markup writes `style="color: red"`, and it
 * names a global `JSX` namespace that Svelte 5 does not provide. Both now avoid
 * `JSX`; `style` accepts a string or an object.
 *
 * `class`, `dir`, and `translate` are widened to what Svelte's own
 * `HTMLAttributes` accepts, so a wrapper can spread those props onto an element:
 *
 * - `class`: Svelte 5 also takes arrays and objects (`class={["x", active &&
 *   "y"]}`), which it passes to clsx. See {@link SVELTE_PREAMBLE}'s `ClassValue`.
 * - `dir`: `"auto"` is valid HTML.
 * - `translate`: the empty string is valid HTML and means `"yes"`.
 */
const SVELTE_BASE_PROP_FIXES: readonly { from: string; to: string }[] = [
  {
    from: "  class?: string;\n",
    to: "  class?: ClassValue;\n",
  },
  {
    from: '  dir?: "ltr" | "rtl";\n',
    to: '  dir?: "ltr" | "rtl" | "auto";\n',
  },
  {
    from: '  translate?: "yes" | "no";\n',
    to: '  translate?: "yes" | "no" | "";\n',
  },
  {
    from: "  style?: JSX.CSSProperties;\n",
    to: "  style?: string | Record<string, any>;\n",
  },
  {
    // Svelte 5 has no global `JSX` namespace, so `JSX.Element` was an unresolved
    // name (an error under `skipLibCheck: false`). A Svelte `children` is a
    // snippet, not a JSX element.
    from: "  children?: JSX.Element;\n",
    to: "  children?: any;\n",
  },
];

/**
 * Globals the Svelte tool's `BaseProps` omits, so `<auro-button inert />` or
 * `<auro-button popovertarget="menu" />` is flagged as an unknown prop. Svelte
 * markup uses the lowercase HTML names, so these are the lowercase entries of
 * {@link JSX_MISSING_GLOBALS} (the camelCase and React-only ones are dropped),
 * plus the popover trio, which the Svelte tool lacks entirely (the JSX tool
 * already emits them). {@link adaptSvelteBaseProps} declares them together with
 * {@link SVELTE_ONLY_GLOBALS}.
 */
const SVELTE_MISSING_GLOBALS: readonly GlobalMember[] = [
  ...JSX_MISSING_GLOBALS.filter(({ name }) => name === name.toLowerCase()),
  {
    name: "popover",
    doc: "Designates the element as a popover; the empty string is the same as `auto`.",
    type: '"" | "auto" | "hint" | "manual"',
  },
  {
    name: "popovertarget",
    doc: "Turns the element into a popover control button; takes the ID of the popover element to control.",
    type: "string",
  },
  {
    name: "popovertargetaction",
    doc: "The action to perform on the popover element controlled by this element.",
    type: '"show" | "hide" | "toggle"',
  },
];

/**
 * Global attributes and element bindings Svelte's `HTMLAttributes` types on every
 * element that neither tool emits, typed as Svelte types them. Svelte supports
 * these bindings on any element, so without them svelte-check rejects
 * `bind:clientWidth={width}` on an Auro element. `bind:innerHTML`,
 * `bind:innerText`, and `bind:textContent` also need `contenteditable`, which the
 * Svelte compiler enforces.
 */
const SVELTE_ONLY_GLOBALS: readonly GlobalMember[] = [
  {
    name: "autocapitalize",
    doc: "How text typed into the element is capitalized on virtual keyboards.",
    type: '"characters" | "off" | "on" | "none" | "sentences" | "words"',
  },
  {
    name: "autocorrect",
    doc: "Whether the browser corrects spelling as the user types.",
    type: '"on" | "off" | ""',
  },
  {
    name: "writingsuggestions",
    doc: "Whether the browser offers writing suggestions for the element's content.",
    type: 'boolean | "true" | "false"',
  },
  {
    name: "itemid",
    doc: "The global identifier of a microdata item.",
    type: "string",
  },
  {
    name: "itemprop",
    doc: "Adds a microdata property to an item.",
    type: "string",
  },
  {
    name: "itemref",
    doc: "IDs of elements elsewhere in the document that hold more properties of this microdata item.",
    type: "string",
  },
  {
    name: "itemscope",
    doc: "Creates a microdata item.",
    type: "boolean",
  },
  {
    name: "itemtype",
    doc: "The URL of the vocabulary that defines the microdata item's properties.",
    type: "string",
  },
  {
    name: '"bind:clientWidth"',
    doc: "Binds the element's `clientWidth` (read-only).",
    type: "number",
  },
  {
    name: '"bind:clientHeight"',
    doc: "Binds the element's `clientHeight` (read-only).",
    type: "number",
  },
  {
    name: '"bind:offsetWidth"',
    doc: "Binds the element's `offsetWidth` (read-only).",
    type: "number",
  },
  {
    name: '"bind:offsetHeight"',
    doc: "Binds the element's `offsetHeight` (read-only).",
    type: "number",
  },
  {
    name: '"bind:contentRect"',
    doc: "Binds the element's content rectangle from a `ResizeObserver` (read-only).",
    type: "DOMRectReadOnly",
  },
  {
    name: '"bind:contentBoxSize"',
    doc: "Binds the element's content box size from a `ResizeObserver` (read-only).",
    type: "ResizeObserverSize[]",
  },
  {
    name: '"bind:borderBoxSize"',
    doc: "Binds the element's border box size from a `ResizeObserver` (read-only).",
    type: "ResizeObserverSize[]",
  },
  {
    name: '"bind:devicePixelContentBoxSize"',
    doc: "Binds the element's content box size in device pixels from a `ResizeObserver` (read-only).",
    type: "ResizeObserverSize[]",
  },
  {
    name: '"bind:focused"',
    doc: "Binds whether the element has focus (read-only).",
    type: "boolean",
  },
  {
    name: '"bind:innerHTML"',
    doc: "Binds the element's `innerHTML`. The element must be `contenteditable`.",
    type: "string",
  },
  {
    name: '"bind:innerText"',
    doc: "Binds the element's `innerText`. The element must be `contenteditable`.",
    type: "string",
  },
  {
    name: '"bind:textContent"',
    doc: "Binds the element's `textContent`. The element must be `contenteditable`.",
    type: "string",
  },
];

/**
 * Matches each element entry after the Svelte collision override:
 * `Partial<Omit<NameProps, keyof BaseProps> & BaseProps & Omit<BaseEvents<Element>,
 * keyof NameProps>>`, capturing the class-name stem and the `BaseEvents<Element>`
 * reference (the type argument is optional, so the tool's own form still matches).
 */
const SVELTE_ELEMENT_TYPE =
  /Partial<Omit<(\w+)Props, keyof BaseProps> & BaseProps & Omit<(BaseEvents(?:<[^<>]+>)?), keyof \1Props>>/g;

/**
 * Types declared once, just before `BaseProps`:
 *
 * - `Nullable<T>`: `Partial<T>` that also accepts `null` (and an explicit
 *   `undefined`) for each member, used by every Svelte element type. In Svelte
 *   `null` is the normal way to say "no value": Svelte's own attribute types
 *   allow it (`id?: string | undefined | null`), and at runtime it sets the
 *   property to `null` when the element has one and removes the attribute when
 *   it does not. The tool's `Partial<…>` allowed only `undefined`, so
 *   `<auro-input error={message}>` with `message: string | null` was rejected.
 * - `ClassValue`: what the `class` attribute accepts. Svelte 5 passes an array or
 *   object `class` value to clsx, so this is clsx's own `ClassValue`, which also
 *   accepts every value Svelte's `ClassValue` does. Declared here rather than
 *   imported from `svelte/elements` for the reason given at `SVELTE_NATIVE_EVENTS`
 *   in svelteTypes.ts.
 */
const SVELTE_PREAMBLE = `/**
 * \`Partial<T>\` that also accepts \`null\` for each member, as Svelte's own
 * attribute types do.
 */
type Nullable<T> = { [K in keyof T]?: T[K] | null | undefined };

/**
 * A \`class\` value: a string, or the arrays and objects Svelte 5 combines into
 * one with clsx.
 */
type ClassValue = ClassValue[] | Record<string, any> | string | number | bigint | boolean | null | undefined;

`;

/**
 * Correct the Svelte tool's global attribute types: let `style` take a string,
 * widen `class`, `dir`, and `translate` ({@link SVELTE_BASE_PROP_FIXES}),
 * declare the globals and bindings it omits as `AddedGlobals`, mapped so a component's own
 * declaration of the same name wins (see {@link declareAddedGlobals}), and map each
 * element with `Nullable` ({@link SVELTE_PREAMBLE}) so a prop accepts `null`. Run it on
 * the tool's output *after* the collision override has rewritten the element
 * types, since it extends that mapping. Additive, and throws on drift like
 * {@link adaptJsxBaseProps}.
 */
export function adaptSvelteBaseProps(contents: string): string {
  const fixed = applyBaseFixes(contents, SVELTE_BASE_PROP_FIXES, "Svelte");
  const declared = declareAddedGlobals(
    fixed,
    [...SVELTE_MISSING_GLOBALS, ...SVELTE_ONLY_GLOBALS],
    "Svelte",
  );

  const elementEntries = declared.match(/": Partial</g)?.length ?? 0;
  let rewritten = 0;
  const mapped = declared.replace(
    SVELTE_ELEMENT_TYPE,
    (_match, props: string, events: string) => {
      rewritten += 1;
      return `Nullable<Omit<${props}Props, keyof BaseProps> & BaseProps & Omit<AddedGlobals, keyof ${props}Props> & Omit<${events}, keyof ${props}Props>>`;
    },
  );
  if (rewritten !== elementEntries) {
    throw baseDrift(
      "Svelte",
      "element types in the form `Partial<Omit<NameProps, keyof BaseProps> & BaseProps & Omit<BaseEvents<Element>, keyof NameProps>>`",
    );
  }

  const open = BASE_PROPS_OPEN.exec(mapped);
  if (!open) {
    throw baseDrift("Svelte", "a recognizable `type BaseProps = { … }` block");
  }
  return `${mapped.slice(0, open.index)}${SVELTE_PREAMBLE}${mapped.slice(open.index)}`;
}
