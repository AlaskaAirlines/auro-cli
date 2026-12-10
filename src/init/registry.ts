/**
 * Resolve each installed component's canonical `auro-*` tag to the tag the
 * consumer project actually registers, producing the `resolvedTags`
 * `Map<canonical-tag, custom-tag>` the generator (`generator.ts`) consumes.
 *
 * Resolution precedence is **config → AST scan → default prefix** (the frozen
 * decision): an explicit `auro.config.json` override wins; else a
 * statically-detected `register('<tag>')` in consumer source; else the default
 * prefix is applied. Anything unresolvable is **warned, never guessed**.
 *
 * This module is a PURE PLANNER plus two thin IO wrappers (`loadConfig`/
 * `saveConfig`, `scanProject`). It performs no prompting: the interactive prefix
 * prompt, the majority-confirm, and the non-interactive TTY/CI guard live in the
 * `init` command (build-order step 6), which consumes {@link planTagResolution}.
 *
 * **Two-phase caller contract.** Call {@link planTagResolution} once. If the plan
 * reports `needsDefaultPrefix`, obtain a prefix (prompt/confirm `suggestedDefault`,
 * take `--prefix`, or fail cleanly in CI) and **re-call** with that `prefix` to get
 * the authoritative `resolvedTags` + `config`. Only persist (`saveConfig`) a plan
 * whose `needsDefaultPrefix` is `false`.
 */

import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { globSync } from "glob";
import ts from "typescript";
import {
  type AuroConfig,
  CONFIG_FILENAME,
  CONFIG_VERSION,
} from "#init/config.js";
import type { ResolvedComponent } from "#init/resolver.js";

const AURO_PREFIX = "auro-";

/**
 * The consumer source files both the AST scan and the formkit migration walk:
 * JS/TS in every common extension, plus Svelte and Vue single-file components.
 * It's shared so the two stay in lockstep, and any source file the scanner
 * parses is one the migration may rewrite. Markup files ({@link MARKUP_GLOB})
 * are only searched by the scan, never rewritten.
 */
export const SOURCE_GLOB = "**/*.{js,jsx,ts,tsx,mjs,cjs,mts,cts,svelte,vue}";

/** Single-file component extensions whose logic lives in `<script>` blocks. */
const SFC_EXTENSIONS = new Set([".svelte", ".vue"]);

/**
 * Markup files the scan searches for Auro package references, so a component
 * loaded only from markup still counts as used: an inline `<script
 * type="module">` import, a CDN `<script src>`, an import map, or Astro/MDX
 * imports. They're only searched as text (see {@link AURO_REFERENCE}), never
 * parsed for `register()` calls, and the formkit migration doesn't rewrite them.
 */
const MARKUP_GLOB = "**/*.{html,htm,astro,mdx,cshtml,razor}";

/**
 * An `@aurodesignsystem/<package>` reference in markup, with an optional
 * `@<version>` and path, such as the `@aurodesignsystem/auro-formkit@6.2.4/
 * auro-input/+esm` in a CDN URL. The match is passed on as a module specifier.
 */
const AURO_REFERENCE =
  /@aurodesignsystem\/[\w.-]+(?:@[^/\s"'`<>()]*)?(?:\/[^\s"'`<>()]*)?/g;

/**
 * Directories excluded from {@link SOURCE_GLOB} and {@link MARKUP_GLOB}:
 * dependencies and build output. Their Auro `static register` defaults would be
 * false positives for the scan, and they aren't the consumer's own source for
 * the migration to rewrite.
 */
export const SOURCE_GLOB_IGNORE = [
  "**/node_modules/**",
  "**/dist/**",
  "**/build/**",
  "**/coverage/**",
];

/** A registry-layer failure with a caller-presentable message. */
export class RegistryError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "RegistryError";
  }
}

// ---------------------------------------------------------------------------
// Config IO
// ---------------------------------------------------------------------------

/** A fresh, empty config with the given default prefix (`""` = bare/no prefix). */
export function emptyConfig(defaultPrefix = ""): AuroConfig {
  return {
    version: CONFIG_VERSION,
    init: { prefix: { default: defaultPrefix, overrides: {} } },
  };
}

/**
 * Structurally validate a parsed value against the frozen {@link AuroConfig}
 * shape. Returns the narrowed config or throws {@link RegistryError} — a newer
 * `version` is an explicit, actionable failure (the format-freeze contract), not
 * a silent best-effort read.
 */
function assertConfig(value: unknown, source: string): AuroConfig {
  const obj = value as Partial<AuroConfig> | null;
  if (!obj || typeof obj !== "object") {
    throw new RegistryError(`${source}: not a JSON object.`);
  }
  if (obj.version !== CONFIG_VERSION) {
    throw new RegistryError(
      `${source}: unsupported config version ${String(obj.version)} (expected ${CONFIG_VERSION}). Upgrade the CLI or remove the file.`,
    );
  }
  const prefix = obj.init?.prefix;
  if (
    !prefix ||
    typeof prefix.default !== "string" ||
    typeof prefix.overrides !== "object" ||
    prefix.overrides === null
  ) {
    throw new RegistryError(`${source}: malformed init.prefix block.`);
  }
  return obj as AuroConfig;
}

/**
 * Read `<cwd>/auro.config.json`. Returns `null` when the file is absent (a
 * first-run project), or the validated {@link AuroConfig}. Throws
 * {@link RegistryError} on malformed or unsupported-version JSON.
 */
export function loadConfig(cwd: string): AuroConfig | null {
  const file = path.join(cwd, CONFIG_FILENAME);
  let raw: string;
  try {
    raw = readFileSync(file, "utf-8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      return null;
    }
    throw error;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new RegistryError(`${CONFIG_FILENAME}: invalid JSON.`);
  }
  return assertConfig(parsed, CONFIG_FILENAME);
}

/** Write `<cwd>/auro.config.json` as pretty JSON with a trailing newline. */
export function saveConfig(cwd: string, config: AuroConfig): void {
  const file = path.join(cwd, CONFIG_FILENAME);
  writeFileSync(file, `${JSON.stringify(config, null, 2)}\n`, "utf-8");
}

// ---------------------------------------------------------------------------
// AST scan — read-only detection of existing register('<tag>') calls
// ---------------------------------------------------------------------------

/** A statically-resolvable `<Class>.register('<tag>')` found in consumer source. */
export interface RegistrationMatch {
  /** The callee object identifier (e.g. `AuroInput`), when it is a plain name. */
  className?: string;
  /** The literal tag passed to `register(...)`. */
  tag: string;
}

/** The result of scanning source: resolvable matches plus skip/parse warnings. */
export interface RegistrationScan {
  matches: RegistrationMatch[];
  /**
   * Callee class names that called `register()` with **no argument**, the
   * canonical default-tag registration. For example, `AuroButton.register()`
   * registers `<auro-button>`. Optional so callers may omit it; the planner
   * reads it to warn when a default registration is grounded under a custom
   * prefix.
   */
  defaultRegistrations?: string[];
  /**
   * Every module the source loads at runtime:
   *
   * - `import` and `export ... from` declarations, side-effect imports
   *   included and type-only ones excluded, plus `import x = require('<x>')`.
   * - `import('<x>')` and `require('<x>')` calls. When the path is built at
   *   runtime, its fixed start is recorded with a trailing `*`, such as
   *   `@aurodesignsystem/auro-formkit/*`.
   * - From {@link scanProject}, the `@aurodesignsystem/` references found in
   *   markup files.
   *
   * The planner reads it to tell which installed components the project uses.
   * Optional so callers may omit it; when absent, usage is treated as unknown.
   */
  importedModules?: string[];
  warnings: string[];
}

function scriptKindFor(filePath: string): ts.ScriptKind {
  switch (path.extname(filePath).toLowerCase()) {
    case ".tsx":
      return ts.ScriptKind.TSX;
    case ".jsx":
      return ts.ScriptKind.JSX;
    case ".ts":
    case ".mts":
    case ".cts":
      return ts.ScriptKind.TS;
    default:
      return ts.ScriptKind.JS;
  }
}

/**
 * A statically-resolvable tag argument is a plain string literal or a backtick
 * string with no `${}` substitutions (a `NoSubstitutionTemplateLiteral`).
 */
function staticTag(arg: ts.Expression | undefined): string | null {
  if (!arg) {
    return null;
  }
  if (ts.isStringLiteral(arg) || ts.isNoSubstitutionTemplateLiteral(arg)) {
    return arg.text;
  }
  return null;
}

/**
 * Scans one source string for `<Class>.register('<tag>')` calls and the modules
 * it loads. The scan is syntactic only (`ts.createSourceFile`, no type-checker).
 *
 * - A call with a static tag is recorded in `matches`.
 * - A `register()` with no argument registers the component's default `auro-*`
 *   tag. It's recorded by class name in `defaultRegistrations` and isn't warned.
 * - A tag that isn't static (a template with substitutions, an identifier, a
 *   call, or a spread) is warned and skipped. The scan never guesses a tag.
 * - Every module loaded with a static specifier, or the fixed start of a
 *   computed `import()` or `require()` path followed by `*`, is recorded in
 *   `importedModules`, so the planner can tell which components are used.
 *
 * A file that can't be parsed is warned and yields no matches.
 *
 * @param scriptKind - The script kind to parse as. Defaults to the kind for
 *   `filePath`'s extension. Pass it when the source comes from another file
 *   type, such as a Svelte `<script lang="ts">` block scanned under its
 *   `.svelte` path.
 */
export function scanSource(
  filePath: string,
  source: string,
  scriptKind: ts.ScriptKind = scriptKindFor(filePath),
): RegistrationScan {
  const matches: RegistrationMatch[] = [];
  const defaultRegistrations: string[] = [];
  const importedModules: string[] = [];
  const warnings: string[] = [];

  let sourceFile: ts.SourceFile;
  try {
    sourceFile = ts.createSourceFile(
      filePath,
      source,
      ts.ScriptTarget.ES2022,
      /* setParentNodes */ true,
      scriptKind,
    );
  } catch {
    return {
      matches,
      defaultRegistrations,
      importedModules,
      warnings: [`${filePath}: could not be parsed; skipped.`],
    };
  }

  const visit = (node: ts.Node): void => {
    const loaded = loadedModule(node);
    if (loaded !== null) {
      importedModules.push(loaded);
    }
    if (
      ts.isCallExpression(node) &&
      ts.isPropertyAccessExpression(node.expression) &&
      node.expression.name.text === "register"
    ) {
      const object = node.expression.expression;
      const className = ts.isIdentifier(object) ? object.text : undefined;

      if (node.arguments.length === 0) {
        // A no-arg register() uses the component's canonical default tag. Record
        // it (when the callee is a plain class name) so the planner can flag an
        // app-vs-grounding mismatch under a custom prefix; a callee we cannot name
        // is not actionable, so drop it silently.
        if (className) {
          defaultRegistrations.push(className);
        }
      } else {
        const tag = staticTag(node.arguments[0]);
        if (tag === null) {
          warnings.push(
            `${filePath}: register() with a non-literal tag could not be resolved; skipped.`,
          );
        } else {
          matches.push({ className, tag });
        }
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(sourceFile);

  return { matches, defaultRegistrations, importedModules, warnings };
}

/**
 * Gets the module specifier `node` loads at runtime, when it's a static string: an
 * `import`/`export ... from` declaration (including a bare side-effect import)
 * that isn't type-only, a TypeScript `import x = require('<x>')`, or an
 * `import('<x>')` / `require('<x>')` call. Any other node returns `null`. A
 * type-only import loads nothing, so it isn't evidence of use.
 *
 * An `import()` or `require()` whose path is built at runtime returns its fixed
 * leading part followed by {@link COMPUTED_MARKER} (see {@link pathStart}), so
 * a lazy loader such as `` import(`@aurodesignsystem/auro-formkit/${name}`) ``
 * still counts as loading that package.
 */
function loadedModule(node: ts.Node): string | null {
  // TypeScript's `import x = require("<x>")`.
  if (ts.isImportEqualsDeclaration(node)) {
    return !node.isTypeOnly &&
      ts.isExternalModuleReference(node.moduleReference)
      ? staticTag(node.moduleReference.expression)
      : null;
  }
  if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) {
    const typeOnly = ts.isImportDeclaration(node)
      ? node.importClause?.isTypeOnly === true
      : node.isTypeOnly;
    return !typeOnly && node.moduleSpecifier
      ? staticTag(node.moduleSpecifier)
      : null;
  }
  if (
    ts.isCallExpression(node) &&
    (node.expression.kind === ts.SyntaxKind.ImportKeyword ||
      (ts.isIdentifier(node.expression) && node.expression.text === "require"))
  ) {
    const start = pathStart(node.arguments[0]);
    if (!start?.text) {
      return null;
    }
    return start.complete ? start.text : `${start.text}${COMPUTED_MARKER}`;
  }
  return null;
}

/**
 * Appended to the fixed start of a module path built at runtime, so the
 * planner can tell `@aurodesignsystem/auro-` (the start of any `auro-*`
 * package) from a real specifier. No real module specifier ends with it.
 */
const COMPUTED_MARKER = "*";

/**
 * Gets the fixed leading part of a module path, and whether that's the whole
 * path. A static string is complete. A template contributes the text before
 * its first `${}`. A `+` concatenation joins its strings from the left until
 * the first part that isn't fixed, so `"@aurodesignsystem/" + "auro-button"`
 * is complete. Returns `null` when the path doesn't start with a string.
 */
function pathStart(
  arg: ts.Expression | undefined,
): { text: string; complete: boolean } | null {
  if (!arg) {
    return null;
  }
  if (ts.isParenthesizedExpression(arg)) {
    return pathStart(arg.expression);
  }
  if (ts.isTemplateExpression(arg)) {
    return { text: arg.head.text, complete: false };
  }
  if (
    ts.isBinaryExpression(arg) &&
    arg.operatorToken.kind === ts.SyntaxKind.PlusToken
  ) {
    const left = pathStart(arg.left);
    if (!left?.complete) {
      return left;
    }
    const right = pathStart(arg.right);
    return right
      ? { text: left.text + right.text, complete: right.complete }
      : { text: left.text, complete: false };
  }
  const text = staticTag(arg);
  return text === null ? null : { text, complete: true };
}

/** One extracted Svelte or Vue `<script>` block: its inner source and its language. */
interface SvelteScript {
  content: string;
  scriptKind: ts.ScriptKind;
}

// A Svelte `<script ...>...</script>` block. Non-greedy body so it stops at the
// first closing tag; `gi` walks every block (an instance block plus an optional
// `context="module"` / Svelte-5 `module` block).
// Quoted attribute values may contain `>`, as in Svelte's `generics="T extends
// Foo<Bar>"` or Vue's `generic="..."`, so a quoted value is read whole.
const SVELTE_SCRIPT =
  /<script\b((?:[^>"']|"[^"]*"|'[^']*')*)>([\s\S]*?)<\/script>/gi;
// A `lang="ts"` / `lang='typescript'` (quotes optional) attribute → TypeScript.
const SVELTE_LANG_TS = /\blang\s*=\s*["']?(?:ts|typescript)["']?/i;
// A Vue `lang="tsx"` attribute → TSX.
const SVELTE_LANG_TSX = /\blang\s*=\s*["']?tsx["']?/i;

/**
 * Gets the script blocks of a Svelte or Vue single-file component. A `.svelte`
 * file's logic lives in one or more `<script>` blocks (an instance block plus
 * an optional `context="module"` or `module` block), and a `.vue` file's in
 * `<script>` and `<script setup>` blocks. The template markup and `<style>`
 * around them can't be parsed as a module, so only the script bodies are
 * returned, each tagged TSX, TS, or JS from its `lang` attribute. Returns `[]`
 * when the component has no `<script>` block. The match is purely lexical (no
 * Svelte or Vue compiler), so a literal `</script>` inside a string ends a
 * block early, an accepted v1 limitation.
 */
export function extractSvelteScripts(source: string): SvelteScript[] {
  const scripts: SvelteScript[] = [];
  // A shared regex with the `g` flag carries lastIndex across calls, so reset it
  // before each scan to stay reentrant.
  SVELTE_SCRIPT.lastIndex = 0;
  let match: RegExpExecArray | null = SVELTE_SCRIPT.exec(source);
  while (match !== null) {
    const [, attributes, content] = match;
    scripts.push({
      content,
      scriptKind: SVELTE_LANG_TSX.test(attributes)
        ? ts.ScriptKind.TSX
        : SVELTE_LANG_TS.test(attributes)
          ? ts.ScriptKind.TS
          : ts.ScriptKind.JS,
    });
    match = SVELTE_SCRIPT.exec(source);
  }
  return scripts;
}

/**
 * Scans the project's own sources under `cwd` for existing registrations and
 * the modules they load. It globs {@link SOURCE_GLOB}, skipping
 * {@link SOURCE_GLOB_IGNORE} (Auro's own `static register` defaults in
 * `node_modules` would be false positives), reads each file, and combines the
 * {@link scanSource} results, `importedModules` included. A `.svelte` or `.vue`
 * file is scanned per extracted `<script>` block ({@link extractSvelteScripts})
 * so its template markup never reaches the parser. Markup files
 * ({@link MARKUP_GLOB}) add their Auro package references to
 * `importedModules`. A read failure on one file warns and continues.
 */
export function scanProject(cwd: string): RegistrationScan {
  const files = globSync(SOURCE_GLOB, {
    cwd,
    absolute: true,
    nodir: true,
    ignore: SOURCE_GLOB_IGNORE,
  });

  const matches: RegistrationMatch[] = [];
  const defaultRegistrations: string[] = [];
  const importedModules: string[] = [];
  const warnings: string[] = [];
  const collect = (scan: RegistrationScan): void => {
    matches.push(...scan.matches);
    defaultRegistrations.push(...(scan.defaultRegistrations ?? []));
    importedModules.push(...(scan.importedModules ?? []));
    warnings.push(...scan.warnings);
  };

  for (const file of files) {
    let source: string;
    try {
      source = readFileSync(file, "utf-8");
    } catch {
      warnings.push(`${file}: could not be read; skipped.`);
      continue;
    }
    if (SFC_EXTENSIONS.has(path.extname(file).toLowerCase())) {
      for (const { content, scriptKind } of extractSvelteScripts(source)) {
        collect(scanSource(file, content, scriptKind));
      }
    } else {
      collect(scanSource(file, source));
    }
  }

  const markup = globSync(MARKUP_GLOB, {
    cwd,
    absolute: true,
    nodir: true,
    ignore: SOURCE_GLOB_IGNORE,
  });
  for (const file of markup) {
    try {
      importedModules.push(
        ...(readFileSync(file, "utf-8").match(AURO_REFERENCE) ?? []),
      );
    } catch {
      warnings.push(`${file}: could not be read; skipped.`);
    }
  }
  return { matches, defaultRegistrations, importedModules, warnings };
}

// ---------------------------------------------------------------------------
// Prefix inference
// ---------------------------------------------------------------------------

/** The bare component base of a canonical tag: `auro-input` → `input`. */
function baseOf(canonicalTag: string): string {
  return canonicalTag.startsWith(AURO_PREFIX)
    ? canonicalTag.slice(AURO_PREFIX.length)
    : canonicalTag;
}

/**
 * Infer the prefix that turns a canonical tag into a custom tag: for
 * `auro-input` → `legacy-input` the prefix is `legacy-`. Returns `null` when the
 * custom tag is a full rename (does not end with the component base), and so
 * carries no reusable prefix.
 */
export function inferPrefixFromTag(
  canonicalTag: string,
  customTag: string,
): string | null {
  const base = baseOf(canonicalTag);
  if (!customTag.endsWith(base)) {
    return null;
  }
  return customTag.slice(0, customTag.length - base.length);
}

/** The most common default prefix suggested by existing registrations. */
export interface PrefixSuggestion {
  /** The majority real prefix, or `undefined` when none is inferable. */
  suggestion?: string;
  /** True when two or more distinct real prefixes were seen (a conflict). */
  mixed: boolean;
}

/**
 * Suggest a default prefix from a set of inferred prefixes. Empty and bare
 * (`auro-`) prefixes are not real custom registrations and are ignored. Returns
 * the most frequent remaining prefix and whether the real prefixes disagree.
 */
export function suggestDefaultPrefix(
  prefixes: readonly (string | null)[],
): PrefixSuggestion {
  const counts = new Map<string, number>();
  for (const prefix of prefixes) {
    if (!prefix || prefix === AURO_PREFIX) {
      continue;
    }
    counts.set(prefix, (counts.get(prefix) ?? 0) + 1);
  }
  if (counts.size === 0) {
    return { mixed: false };
  }
  let suggestion: string | undefined;
  let best = -1;
  for (const [prefix, count] of counts) {
    if (count > best) {
      best = count;
      suggestion = prefix;
    }
  }
  return { suggestion, mixed: counts.size > 1 };
}

// ---------------------------------------------------------------------------
// Tag-resolution planner
// ---------------------------------------------------------------------------

/** Existing registrations reconciled to their component's canonical tag. */
interface Reconciled {
  /** canonical `auro-*` tag → the custom tag detected for it. */
  overrides: Map<string, string>;
  /** canonical `auro-*` tag → callee class name that registered its default tag. */
  defaultRegistered: Map<string, string>;
  warnings: string[];
}

/**
 * Tie each scanned registration to an installed component by matching the
 * callee class name against the component's declaration `name`. A static-tag
 * match whose class name is missing or unknown among the components is warned (a
 * `register()` we cannot attribute to an installed component) and dropped. No-arg
 * default registrations are tied the same way, but an untieable one is dropped
 * silently — a bare `register()` on an unknown class is not actionable.
 */
function reconcileRegistrations(
  components: readonly ResolvedComponent[],
  matches: readonly RegistrationMatch[],
  defaultRegistrations: readonly string[] = [],
): Reconciled {
  const byClassName = new Map<string, string>();
  for (const component of components) {
    byClassName.set(component.declaration.name, component.tagName);
  }

  const overrides = new Map<string, string>();
  const warnings: string[] = [];
  for (const match of matches) {
    const canonical = match.className
      ? byClassName.get(match.className)
      : undefined;
    if (!canonical) {
      warnings.push(
        `Found register('${match.tag}')${match.className ? ` on ${match.className}` : ""} but could not tie it to an installed Auro component; ignored.`,
      );
      continue;
    }
    overrides.set(canonical, match.tag);
  }

  const defaultRegistered = new Map<string, string>();
  for (const className of defaultRegistrations) {
    const canonical = byClassName.get(className);
    if (canonical) {
      defaultRegistered.set(canonical, className);
    }
  }
  return { overrides, defaultRegistered, warnings };
}

/** One package a component can be imported from, with the path to import it. */
interface Shipment {
  component: ResolvedComponent;
  pkg: string;
  importPath: string;
}

/**
 * Gets every package each component can be imported from: the package it was
 * grounded from, plus any other installed package that registers the same tag
 * (`alsoShippedBy`, such as auro-formkit when a standalone package won).
 */
function shipmentsOf(components: readonly ResolvedComponent[]): Shipment[] {
  return components.flatMap((component) => [
    { component, pkg: component.pkg, importPath: component.importPath },
    ...(component.alsoShippedBy ?? []).map((source) => ({
      component,
      ...source,
    })),
  ]);
}

/**
 * Gets the first path segment under `pkg` in `importPath`: `auro-checkbox` for
 * `<formkit>/auro-checkbox/class` (shared by `auro-checkbox` and
 * `auro-checkbox-group`), or `null` when the import path is the package root.
 */
function packageSubpath(pkg: string, importPath: string): string | null {
  const prefix = `${pkg}/`;
  return importPath.startsWith(prefix)
    ? importPath.slice(prefix.length).split("/")[0]
    : null;
}

/**
 * Gets the path inside `pkg` that `specifier` loads: `""` for the package root,
 * `auro-input/class` for `<pkg>/auro-input/class`, or `null` when `specifier`
 * doesn't load `pkg`. Besides a bare specifier, it finds the package inside a
 * longer path or URL, such as `../node_modules/<pkg>/dist/index.js` or a CDN
 * `https://cdn.jsdelivr.net/npm/<pkg>@6.2.4/auro-input/+esm`, or after an
 * `npm:` prefix (Deno, npm aliases), skipping a `@<version>` after the package
 * name. A query or hash is ignored.
 */
function pathInPackage(specifier: string, pkg: string): string | null {
  const escaped = pkg.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const match = new RegExp(`(?:^|/|npm:)${escaped}(?:@[^/]*)?(?:/(.*))?$`).exec(
    specifier.replace(/[?#].*$/, ""),
  );
  return match ? (match[1] ?? "") : null;
}

/**
 * Whether `text` ends with the start of `pkg`'s name, past its scope, where a
 * specifier can begin: at the start, after a `/`, or after `npm:`. So
 * `@aurodesignsystem/auro-` starts `@aurodesignsystem/auro-formkit`, but
 * `@aurodesignsystem/` alone doesn't, since it names no package.
 */
function startsPackageName(text: string, pkg: string): boolean {
  const min = pkg.startsWith("@") ? pkg.indexOf("/") + 2 : 1;
  for (let end = pkg.length - 1; end >= min; end--) {
    const start = pkg.slice(0, end);
    if (!text.endsWith(start)) {
      continue;
    }
    const before = text.slice(0, text.length - start.length);
    if (before === "" || before.endsWith("/") || before.endsWith("npm:")) {
      return true;
    }
  }
  return false;
}

/**
 * Gets the installed components that loading `specifier` loads.
 *
 * - The package root loads every component the package ships.
 * - A subpath whose first segment is a component's subpath (the segment its
 *   import path in that package uses) or its tag loads just the components
 *   under it, so `<formkit>/auro-input` loads `auro-input` and not `auro-radio`.
 * - Any other path into the package, such as `<pkg>/dist/index.js` or a
 *   single-component package's `<pkg>/class`, can't be tied to one component,
 *   so it counts as loading every component the package ships.
 *
 * A component registered by more than one installed package is matched
 * through each of them ({@link shipmentsOf}).
 *
 * A path built at runtime ends in {@link COMPUTED_MARKER}. When its fixed part
 * stops partway through a package name, such as `@aurodesignsystem/auro-`, it
 * could load any installed package whose name starts that way, so it counts
 * as loading every component of each one.
 */
function componentsLoadedBy(
  specifier: string,
  shipments: readonly Shipment[],
): ResolvedComponent[] {
  const computed = specifier.endsWith(COMPUTED_MARKER);
  const base = computed
    ? specifier.slice(0, -COMPUTED_MARKER.length)
    : specifier;
  const hits = shipments.flatMap((shipment) => {
    const rest = pathInPackage(base, shipment.pkg);
    return rest === null ? [] : [{ shipment, rest }];
  });
  if (hits.length === 0) {
    return computed
      ? [
          ...new Set(
            shipments
              .filter((shipment) => startsPackageName(base, shipment.pkg))
              .map((shipment) => shipment.component),
          ),
        ]
      : [];
  }
  // One specifier loads one package. If two package names both match, the
  // longer one is the more specific.
  const pkg = hits.reduce((a, b) =>
    b.shipment.pkg.length > a.shipment.pkg.length ? b : a,
  ).shipment.pkg;
  const inPackage = hits.filter((hit) => hit.shipment.pkg === pkg);
  const all = [...new Set(inPackage.map((hit) => hit.shipment.component))];
  const { rest } = inPackage[0];
  if (rest === "") {
    return all;
  }
  const segment = rest.split("/")[0];
  const bySubpath = inPackage
    .filter(
      ({ shipment }) =>
        segment === shipment.component.tagName ||
        segment === packageSubpath(shipment.pkg, shipment.importPath),
    )
    .map((hit) => hit.shipment.component);
  return bySubpath.length > 0 ? [...new Set(bySubpath)] : all;
}

/**
 * Gets the canonical tags of the components the scanned source loads, or `null` when
 * usage can't be told. That's when the scan didn't record imports, or when no
 * loaded module belongs to an installed Auro package (the project may load them
 * through a bundler alias, or from files the scan doesn't read). `null` means
 * "assume every component is used".
 */
function usedComponents(
  components: readonly ResolvedComponent[],
  importedModules: readonly string[] | undefined,
): Set<string> | null {
  if (importedModules === undefined) {
    return null;
  }
  const shipments = shipmentsOf(components);
  const used = new Set<string>();
  for (const specifier of importedModules) {
    for (const component of componentsLoadedBy(specifier, shipments)) {
      used.add(component.tagName);
    }
  }
  return used.size > 0 ? used : null;
}

/** Options controlling {@link planTagResolution}. */
export interface PlanOptions {
  /** The loaded `auro.config.json`, if the project has one. */
  config?: AuroConfig | null;
  /** The result of scanning consumer source for existing registrations. */
  scan?: RegistrationScan;
  /** An explicit default prefix (from `--prefix`), overriding the config default. */
  prefix?: string;
}

/** The outcome of planning tag resolution for an installed component set. */
export interface TagResolutionPlan {
  /** canonical `auro-*` tag → resolved custom tag, for every resolvable component. */
  resolvedTags: Map<string, string>;
  /** The config to persist once `needsDefaultPrefix` is `false`. */
  config: AuroConfig;
  /** Canonical tags with no override/scan match, awaiting a default prefix. */
  needingDefault: string[];
  /** True when components await a default prefix but none is known yet. */
  needsDefaultPrefix: boolean;
  /** Majority prefix suggested from existing registrations, when any. */
  suggestedDefault?: string;
  /** True when existing registrations imply two or more distinct prefixes. */
  mixedPrefixes: boolean;
  /**
   * Non-fatal warnings (unresolvable registrations, scan parse skips). Advisory
   * only — the caller prints these as plain `⚠` lines.
   */
  warnings: string[];
  /**
   * The subset of advisories where a resolved/grounded tag may **not match the
   * tag the app registers at runtime** — a prefix grounded a custom tag with no
   * corroborating `register()` in source, or a detected default `register()` was
   * grounded under a custom prefix. These silently break IntelliSense (the
   * generated artifacts key on a tag the markup never uses), so the caller
   * surfaces them in a prominent bordered banner rather than a plain line. See
   * {@link renderWarningBanner}.
   */
  reconciliationWarnings: string[];
  /**
   * Components grounded under their bare `auro-*` tag because no custom prefix
   * was given. Less severe than a reconciliation mismatch (the grounding is
   * self-consistent), but still worth surfacing prominently since a bare tag
   * risks registration collisions — the caller renders these in a yellow
   * bordered banner. See {@link renderWarningBanner}.
   */
  noPrefixWarnings: string[];
}

/**
 * Apply a default prefix to a canonical tag. A missing or bare (`auro-`) prefix
 * yields the canonical tag unchanged (the component keeps its `auro-*` tag);
 * otherwise the `auro-` prefix is replaced, e.g. `myapp-` + `auro-button` →
 * `myapp-button`.
 */
function applyPrefix(prefix: string, canonicalTag: string): string {
  if (!prefix || prefix === AURO_PREFIX) {
    return canonicalTag;
  }
  return prefix + baseOf(canonicalTag);
}

/**
 * Plan the resolved custom tag for every installed component, following the
 * frozen **config → scan → default prefix** precedence. Pure: performs no IO and
 * no prompting. When some components still need the default prefix and none is
 * known (`needsDefaultPrefix`), the caller resolves a prefix (prompt/`--prefix`/
 * CI-fail) and re-calls with it; the returned `config` is authoritative only once
 * `needsDefaultPrefix` is `false`.
 */
export function planTagResolution(
  components: readonly ResolvedComponent[],
  options: PlanOptions = {},
): TagResolutionPlan {
  const { config, scan, prefix } = options;
  const configOverrides = config?.init.prefix.overrides ?? {};
  const reconciled = reconcileRegistrations(
    components,
    scan?.matches ?? [],
    scan?.defaultRegistrations ?? [],
  );

  // The effective default: an explicit --prefix wins over a persisted config
  // default. `undefined` means "not yet known" (distinct from a bare "").
  const configDefault = config?.init.prefix.default;
  const effectiveDefault = prefix ?? configDefault;

  const resolvedTags = new Map<string, string>();
  const persistOverrides: Record<string, string> = { ...configOverrides };
  const needingDefault: string[] = [];
  const warnings = [...(scan?.warnings ?? []), ...reconciled.warnings];
  // App-vs-grounding tag mismatches — surfaced prominently, not inline (see the
  // TagResolutionPlan.reconciliationWarnings doc).
  const reconciliationWarnings: string[] = [];
  // Bare `auro-*` groundings — surfaced in a yellow banner (see the
  // TagResolutionPlan.noPrefixWarnings doc).
  const noPrefixWarnings: string[] = [];
  // Components the source loads; `null` = unknown, so every one counts as used.
  const used = usedComponents(components, scan?.importedModules);

  for (const component of components) {
    const tag = component.tagName;

    const fromConfig = configOverrides[tag];
    if (fromConfig !== undefined) {
      resolvedTags.set(tag, fromConfig);
      continue;
    }

    const fromScan = reconciled.overrides.get(tag);
    if (fromScan !== undefined) {
      resolvedTags.set(tag, fromScan);
      persistOverrides[tag] = fromScan; // detected registrations are persisted
      continue;
    }

    if (effectiveDefault === undefined) {
      needingDefault.push(tag);
      continue;
    }

    const resolved = applyPrefix(effectiveDefault, tag);
    resolvedTags.set(tag, resolved);
    if (resolved === tag) {
      noPrefixWarnings.push(
        `${tag}: no custom prefix — grounding it under its bare 'auro-*' tag. Pass a prefix to avoid registration collisions.`,
      );
    } else if (
      !reconciled.defaultRegistered.has(tag) &&
      (used === null || used.has(tag))
    ) {
      // The prefix produced a custom tag, but nothing in the consumer's source
      // corroborates it — no scan match (those `continue` above) and no detected
      // no-arg default register() (that case is warned specifically below). Auro
      // components self-register their default `auro-*` tag on import, so a
      // project that never calls register('<resolved>') runs `<auro-*>` at
      // runtime while every generated artifact is keyed on `<resolved>` — the
      // IntelliSense silently matches nothing. We cannot see auto-registration
      // statically, so advise (never guess): name the exact call that makes the
      // app agree with the grounding.
      //
      // Only for a component the source loads: a component the project never
      // imports (most of auro-formkit, for a team using a few of its fields) has
      // no runtime tag to mismatch. It stays grounded under the prefix, so the
      // generated files are ready if the project starts using it.
      reconciliationWarnings.push(
        `${tag}: grounded as '<${resolved}>' from the '${effectiveDefault}' prefix, but no register('${resolved}') was found in your source. If ${component.declaration.name} is registered under a different tag (e.g. the default '<${tag}>' from a side-effect import), IntelliSense will not match your markup — call ${component.declaration.name}.register('${resolved}') so your app matches the generated tags.`,
      );
    }
  }

  // A component the consumer registers with the default no-arg register() keeps
  // its canonical `auro-*` tag at runtime. If we grounded it under a custom tag
  // (a prefix or a config/scan override), the app and AGENTS.md diverge — warn so
  // the user updates their register() call. Never rewrite their source (v1 docs).
  for (const [canonical, className] of reconciled.defaultRegistered) {
    const resolved = resolvedTags.get(canonical);
    if (resolved !== undefined && resolved !== canonical) {
      reconciliationWarnings.push(
        `${className}.register() uses the default '<${canonical}>' tag, but this project grounds it as '<${resolved}>'. Update the register() call to '${resolved}' so your app matches AGENTS.md.`,
      );
    }
  }

  // Suggest a default from every real (config + scanned) custom registration.
  const inferred = [
    ...Object.entries(configOverrides),
    ...reconciled.overrides,
  ].map(([canonical, custom]) => inferPrefixFromTag(canonical, custom));
  const { suggestion, mixed } = suggestDefaultPrefix(inferred);

  const needsDefaultPrefix =
    needingDefault.length > 0 && effectiveDefault === undefined;

  const persistedDefault = effectiveDefault ?? suggestion ?? "";
  const persistConfig: AuroConfig = {
    version: CONFIG_VERSION,
    init: {
      prefix: { default: persistedDefault, overrides: persistOverrides },
    },
  };

  return {
    resolvedTags,
    config: persistConfig,
    needingDefault,
    needsDefaultPrefix,
    suggestedDefault: suggestion,
    mixedPrefixes: mixed,
    warnings,
    reconciliationWarnings,
    noPrefixWarnings,
  };
}
