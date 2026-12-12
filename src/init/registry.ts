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
 * The dot directories that hold a project's own code that loads components:
 * Storybook's config and preview, and a VitePress theme. Glob wildcards skip
 * dot directories, so these are named. Others, such as `.git`, `.next`,
 * `.svelte-kit` or an editor's or tool's folder, hold history, build output or
 * copies of other checkouts, and stay skipped.
 */
const SOURCE_DOT_DIRECTORIES = [".storybook", ".vitepress"];

/** Gets `pattern` plus the same pattern inside each {@link SOURCE_DOT_DIRECTORIES}. */
function withDotDirectories(pattern: string): string[] {
  return [pattern, `**/{${SOURCE_DOT_DIRECTORIES.join(",")}}/${pattern}`];
}

/**
 * The consumer source files both the AST scan and the formkit migration walk:
 * JS/TS in every common extension, plus Svelte and Vue single-file components.
 * It's shared so the two stay in lockstep, and any source file the scanner
 * parses is one the migration may rewrite. Markup files ({@link MARKUP_GLOB})
 * are only searched by the scan, never rewritten.
 */
export const SOURCE_GLOB = withDotDirectories(
  "**/*.{js,jsx,ts,tsx,mjs,cjs,mts,cts,svelte,vue}",
);

/** Single-file component extensions whose logic lives in `<script>` blocks. */
const SFC_EXTENSIONS = new Set([".svelte", ".vue"]);

/**
 * Markup and server-side template files the scan searches for canonical
 * `<auro-*>` tags ({@link canonicalTagUses}), alongside {@link SOURCE_GLOB}.
 * Only the inline scripts of HTML and Astro files are parsed
 * ({@link inlineScripts}); the formkit migration doesn't rewrite any of them.
 * Plain Markdown is left out, since a README's examples show tags without
 * using them.
 */
const MARKUP_GLOB = withDotDirectories(
  "**/*.{html,htm,astro,mdx,cshtml,razor,njk,hbs,handlebars,ejs,liquid,php,erb,pug,twig,jsp,aspx}",
);

/**
 * A CDN URL that stops exactly where a package name begins: the package root
 * of a known CDN host (`https://cdn.jsdelivr.net/npm/`, `https://unpkg.com/`,
 * `https://esm.sh/v135/`, `https://ga.jspm.io/npm:`), or the `,npm/` between
 * the files of a jsDelivr `combine` URL.
 */
const CDN_PACKAGE_ROOT = String.raw`//(?:(?:cdn|fastly)\.jsdelivr\.net/(?:combine/)?npm/|unpkg\.com/|esm\.sh/(?:(?:v\d+|stable)/)?\*?|esm\.run/|cdn\.skypack\.dev/|jspm\.dev/|ga\.jspm\.io/npm:)|,npm/`;

/** A `node_modules/` directory, where a package name begins. */
const NODE_MODULES_ROOT = String.raw`(?<![\w.-])node_modules/`;

/**
 * A point in a module path where any package name can begin: a CDN package
 * root ({@link CDN_PACKAGE_ROOT}), an `npm:` prefix or a `node_modules/`
 * directory. An `import()` or `require()` path built at runtime that stops
 * there, such as `"https://cdn.jsdelivr.net/npm/" + name`, could load any
 * installed package.
 */
const PACKAGE_ROOT = new RegExp(
  `(?:${CDN_PACKAGE_ROOT}|npm:|${NODE_MODULES_ROOT})$`,
);

/**
 * A file that loads no component code when imported: data, styles, images,
 * fonts, documents, source maps and type declarations.
 */
const NON_CODE_FILE =
  /\.(?:json|css|scss|sass|less|svg|png|jpe?g|gif|webp|avif|ico|woff2?|ttf|otf|eot|md|txt|map|html?|d\.[cm]?ts)$/i;

/**
 * Whether a module path names a {@link NON_CODE_FILE}, ignoring any query or
 * hash, or asks a bundler for a file's text or URL (`?raw`, `?url`) rather
 * than running it.
 */
function isNonCodeFile(specifier: string): boolean {
  return (
    NON_CODE_FILE.test(specifier.replace(/[?#].*$/, "")) ||
    /\?(?:[^#]*&)?(?:raw|url)(?:[&#=]|$)/.test(specifier)
  );
}

/** A TypeScript declaration file, which loads and renders nothing. */
const DECLARATION_FILE = /\.d\.[cm]?ts$/i;

/**
 * Comments in HTML, in JavaScript and JSX (`//` and `/* *\/` that start a line
 * or follow a space, `;`, a bracket or a brace, so the `//` of a URL isn't
 * one), and in the server-side template languages {@link MARKUP_GLOB} reads:
 * Handlebars `{{! }}`, EJS `<%# %>`, JSP and ASP.NET `<%-- --%>`, and Razor
 * `@* *@`.
 */
const COMMENT =
  /<!--[\s\S]*?-->|\{\{!--[\s\S]*?--\}\}|\{\{![\s\S]*?\}\}|<%#[\s\S]*?%>|<%--[\s\S]*?--%>|@\*[\s\S]*?\*@|(?<=^|[\s;)}])\/\/[^\n]*|(?<=^|[\s;{(])\/\*[\s\S]*?\*\//gm;

/**
 * A Nunjucks, Twig or Jinja `{# #}` comment, but not the `{#` inside a
 * Handlebars `{{#each}}`. Not read in Svelte or Handlebars files, whose
 * `{#if}` and `{{#each}}` blocks start the same way.
 */
const HASH_COMMENT = /(?<!\{)\{#[\s\S]*?#\}/g;

/** Extensions whose blocks start with `{#`, so {@link HASH_COMMENT} isn't read. */
const HASH_BLOCK_EXTENSIONS = new Set([".svelte", ".hbs", ".handlebars"]);

/**
 * Inline code spans and fenced code blocks in MDX. They show code to the
 * reader, such as a tag in backticks, and render nothing.
 */
const MDX_CODE = /^(`{3,}|~{3,})[^\n]*\n[\s\S]*?^\1[ \t]*$|`[^`\n]+`/gm;

/** Gets `text` with every regex special character escaped. */
function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * Gets the pattern for a use of one of `tags` ({@link canonicalTagUses}), or
 * `null` when there are none. Longer tags come first, so `auro-radio-group`
 * is tried before `auro-radio`. The groups are: 1, an element's tag; 2 and 3,
 * a string's quote and tag; 4, a `:` after the string; 5, a Pug element's tag
 * (only when `pug` is set).
 */
function tagUsePattern(tags: readonly string[], pug: boolean): RegExp | null {
  if (tags.length === 0) {
    return null;
  }
  const alternatives = [...new Set(tags)]
    .sort((a, b) => b.length - a.length)
    .map(escapeRegExp)
    .join("|");
  const element = `<\\/?(${alternatives})(?=[\\s/>])`;
  // Not a parameter's default, such as the `register(name = "auro-input")`
  // in a copy of Auro's own code.
  const string = `(?<![(,]\\s*[\\w$]+\\s*=\\s*)(["'\`])(${alternatives})\\2(\\s*:)?`;
  // A Pug element starts its line: `auro-radio(value="a")`.
  const pugElement = `^[ \\t]*(${alternatives})(?=[\\s(.#=:]|$)`;
  return new RegExp(
    [element, string, ...(pug ? [pugElement] : [])].join("|"),
    "gim",
  );
}

/** Whether the text before `index` ends, past any spaces, in `{` or `,`. */
function afterObjectOpenOrComma(text: string, index: number): boolean {
  return /[{,]\s*$/.test(text.slice(Math.max(0, index - 200), index));
}

/**
 * Gets where the text of a file uses one of the canonical tags `tags`, as the
 * 1-based line of each tag's first use. A use is an element (`<auro-input`
 * or `</auro-input` followed by a space, `/` or `>`, so `<auro-radio-group>`
 * isn't a use of `auro-radio`), a Pug element (`auro-radio(value="a")`), or
 * a string that is exactly the tag (`createElement("auro-input")`,
 * `querySelector('auro-input')`), unless it's an object key or a parameter's
 * default. A package path such as `@aurodesignsystem/auro-formkit/
 * auro-input` isn't a use, and neither is a selector that only contains the
 * tag. Comments ({@link COMMENT}) are left out, and so are an MDX file's code
 * samples ({@link MDX_CODE}).
 *
 * A use is evidence the project runs the tag itself, whatever loads the
 * component: an import the scan can't see, a CDN script or a page in another
 * template language.
 *
 * @param extension - The file's extension, such as `.mdx`.
 */
export function canonicalTagUses(
  text: string,
  tags: readonly string[],
  extension = "",
): Map<string, number> {
  const uses = new Map<string, number>();
  const pattern = tagUsePattern(tags, extension === ".pug");
  if (pattern === null) {
    return uses;
  }
  // Blank out comments and code samples but keep their line breaks, so the
  // line numbers still point into the file.
  const blank = (removed: string): string => removed.replace(/[^\n]/g, "");
  let searched = text.replace(COMMENT, blank);
  if (!HASH_BLOCK_EXTENSIONS.has(extension)) {
    searched = searched.replace(HASH_COMMENT, blank);
  }
  if (extension === ".mdx") {
    searched = searched.replace(MDX_CODE, blank);
  }
  let line = 1;
  let counted = 0;
  for (const match of searched.matchAll(pattern)) {
    const tag = (match[1] ?? match[3] ?? match[5]).toLowerCase();
    if (uses.has(tag)) {
      continue;
    }
    // A string before a `:` is an object key after `{` or `,`, but a use in
    // a `?:` branch or a `case`.
    if (
      match[4] !== undefined &&
      afterObjectOpenOrComma(searched, match.index)
    ) {
      continue;
    }
    for (let i = counted; i < match.index; i++) {
      if (searched.charCodeAt(i) === 10) {
        line++;
      }
    }
    counted = match.index;
    uses.set(tag, line);
  }
  return uses;
}

/**
 * Directories excluded from {@link SOURCE_GLOB} and {@link MARKUP_GLOB}:
 * dependencies and build output, including VitePress's prebundled
 * dependencies, a built Storybook and Playwright's reports. Bundled copies of
 * Auro's code there would be false positives for the scan, and they aren't
 * the consumer's own source for the migration to rewrite.
 */
export const SOURCE_GLOB_IGNORE = [
  "**/node_modules/**",
  "**/dist/**",
  "**/build/**",
  "**/coverage/**",
  "**/.vitepress/cache/**",
  "**/storybook-static/**",
  "**/playwright-report/**",
  "**/test-results/**",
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
   * - `import('<x>')` and `require('<x>')` calls, with every path a `?:`,
   *   `??`, `||` or `&&` argument could be. When the path is built at
   *   runtime, its fixed start is recorded with a trailing `*`, such as
   *   `@aurodesignsystem/auro-formkit/*`. A path that stops where any package
   *   name begins, such as `"https://cdn.jsdelivr.net/npm/" + name`, counts as
   *   loading any installed package.
   * - Imports of files that aren't code, such as a `package.json` or a
   *   stylesheet, are left out.
   *
   * Only module syntax is read. A component loaded any other way, such as a
   * CDN `<script src>` or a bundler alias, isn't here: the planner lists it in
   * {@link TagResolutionPlan.uncheckedComponents} unless the project uses its
   * canonical tag ({@link canonicalTagUses}).
   *
   * The planner reads it to tell which installed components the project uses.
   * Optional so callers may omit it; when absent, usage is treated as unknown.
   */
  importedModules?: string[];
  /**
   * The names each module in {@link importedModules} is imported under, for a
   * module only ever loaded by named `import { … }` or `export { … } from`
   * declarations: `["AuroCheckbox"]` for
   * `import { AuroCheckbox as Box } from "<formkit>/auro-checkbox/class"`.
   * Inline `type` names are left out. A module also loaded another way (a
   * side-effect, default, or namespace import, `export *`, `import()`, or
   * `require()`) could bring in anything it exports, so it isn't here.
   *
   * The planner reads it to tell apart components whose classes come from the
   * same `/class` entry, such as `auro-checkbox` and `auro-checkbox-group`.
   * Optional; when absent, every component a module loads counts as used.
   */
  importedNames?: Map<string, string[]>;
  /**
   * Each canonical `auro-*` tag the project's files use as an element or a
   * string ({@link canonicalTagUses}), with where it's first used, as
   * `<path relative to the project>:<line>`. Filled by {@link scanProject}.
   * The planner warns when such a tag is grounded under a different tag.
   */
  canonicalTagUses?: Map<string, string>;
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
  const names: ImportedNames = new Map();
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
    const loaded = loadedModules(node);
    importedModules.push(...loaded);
    for (const specifier of loaded) {
      recordImportedNames(names, specifier, namesTaken(node));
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

  return {
    matches,
    defaultRegistrations,
    importedModules: [...new Set(importedModules)],
    importedNames: onlyNamed(names),
    warnings,
  };
}

/**
 * Each loaded module, with the names it's imported under, or `null` once any
 * load of it could bring in anything it exports.
 */
type ImportedNames = Map<string, Set<string> | null>;

/**
 * Records in `into` that `specifier` was loaded taking `taken`, or anything it
 * exports when `taken` is `null`.
 */
function recordImportedNames(
  into: ImportedNames,
  specifier: string,
  taken: readonly string[] | null,
): void {
  const seen = into.get(specifier);
  into.set(
    specifier,
    taken === null || seen === null
      ? null
      : new Set([...(seen ?? []), ...taken]),
  );
}

/**
 * Gets the modules in `names` that were only ever loaded by name, with those
 * names.
 */
function onlyNamed(names: ImportedNames): Map<string, string[]> {
  const result = new Map<string, string[]>();
  for (const [specifier, taken] of names) {
    if (taken !== null) {
      result.set(specifier, [...taken]);
    }
  }
  return result;
}

/**
 * Gets the names an `import { … }` or `export { … } from` declaration takes
 * from its module, by the name the module exports them under, leaving out
 * inline `type` names: `["AuroCheckbox"]` for
 * `import { AuroCheckbox as Box, type AuroCheckboxGroup } from "…"`. Returns
 * `null` for a side-effect, default, or namespace import, `export *`, or any
 * other node, since those could bring in anything the module exports.
 */
function namesTaken(node: ts.Node): string[] | null {
  let elements: ts.NodeArray<ts.ImportSpecifier | ts.ExportSpecifier>;
  if (ts.isImportDeclaration(node)) {
    const clause = node.importClause;
    if (
      clause === undefined ||
      clause.name !== undefined ||
      clause.namedBindings === undefined ||
      !ts.isNamedImports(clause.namedBindings)
    ) {
      return null;
    }
    elements = clause.namedBindings.elements;
  } else if (
    ts.isExportDeclaration(node) &&
    node.exportClause !== undefined &&
    ts.isNamedExports(node.exportClause)
  ) {
    elements = node.exportClause.elements;
  } else {
    return null;
  }
  return elements
    .filter((element) => !element.isTypeOnly)
    .map((element) => (element.propertyName ?? element.name).text);
}

/**
 * Gets the module specifiers `node` loads at runtime: an `import` or
 * `export ... from` declaration (including a bare side-effect import) that
 * isn't type-only, a TypeScript `import x = require('<x>')`, or an
 * `import('<x>')` / `require('<x>')` call. Any other node returns `[]`. A
 * type-only import loads nothing, so it isn't evidence of use.
 *
 * An `import()` or `require()` call returns every path its argument could be
 * ({@link pathStarts}): both branches of a `?:`, `??`, `||` or `&&`, and for a
 * path built at runtime its fixed leading part followed by
 * {@link COMPUTED_MARKER}. So a lazy loader such as
 * `` import(`@aurodesignsystem/auro-formkit/${name}`) `` still counts as
 * loading that package.
 */
function loadedModules(node: ts.Node): string[] {
  // TypeScript's `import x = require("<x>")`.
  if (ts.isImportEqualsDeclaration(node)) {
    const specifier =
      !node.isTypeOnly && ts.isExternalModuleReference(node.moduleReference)
        ? staticTag(node.moduleReference.expression)
        : null;
    return specifier === null ? [] : [specifier];
  }
  if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) {
    const typeOnly = ts.isImportDeclaration(node)
      ? node.importClause?.isTypeOnly === true
      : node.isTypeOnly;
    const specifier =
      !typeOnly && node.moduleSpecifier
        ? staticTag(node.moduleSpecifier)
        : null;
    return specifier === null || isNonCodeFile(specifier) ? [] : [specifier];
  }
  if (isDynamicLoad(node)) {
    const arg = node.arguments[0];
    // A `package.json`, stylesheet or other file that isn't code loads no
    // component, even when its path is built at runtime.
    const texts = arg ? joinedTexts(arg) : null;
    if (texts?.every((text) => isNonCodeFile(text))) {
      return [];
    }
    return [
      ...pathStarts(arg)
        .filter((start) => start.text !== "")
        .map((start) =>
          start.complete ? start.text : `${start.text}${COMPUTED_MARKER}`,
        ),
      ...(texts ?? []).flatMap(packageAfterBase),
    ];
  }
  return [];
}

/** The scope every Auro package is published under. */
const AURO_SCOPE = "@aurodesignsystem/";

/**
 * Gets the Auro package path in an `import()` or `require()` path whose base
 * is computed, such as `` `${CDN}/@aurodesignsystem/auro-formkit@6/auro-radio/+esm` ``
 * or `CDN + "/@aurodesignsystem/…"`, which {@link pathStarts} can't read
 * since the path's start isn't fixed. `text` is one of the path's
 * {@link joinedTexts}. A part computed after the package's scope ends the
 * path with {@link COMPUTED_MARKER}. Returns `[]` when the path's start is
 * fixed or it names no Auro package.
 */
function packageAfterBase(text: string): string[] {
  const at = text.indexOf(AURO_SCOPE);
  if (at <= 0 || !text.slice(0, at).includes(RUNTIME_PLACEHOLDER)) {
    return [];
  }
  const rest = text.slice(at).replace(/[?#].*$/, "");
  const hole = rest.indexOf(RUNTIME_PLACEHOLDER);
  return [hole === -1 ? rest : `${rest.slice(0, hole)}${COMPUTED_MARKER}`];
}

/** Whether `node` is an `import()` or `require()` call. */
function isDynamicLoad(node: ts.Node): node is ts.CallExpression {
  return (
    ts.isCallExpression(node) &&
    (node.expression.kind === ts.SyntaxKind.ImportKeyword ||
      (ts.isIdentifier(node.expression) && node.expression.text === "require"))
  );
}

/** Whether `node` is a `+` expression. */
function isSum(node: ts.Node): node is ts.BinaryExpression {
  return (
    ts.isBinaryExpression(node) &&
    node.operatorToken.kind === ts.SyntaxKind.PlusToken
  );
}

/** What {@link joinedTexts} puts in place of a part computed at runtime. */
// biome-ignore lint/suspicious/noTemplateCurlyInString: a literal `${}`, standing in for a JavaScript substitution.
const RUNTIME_PLACEHOLDER = "${}";

/** The most texts {@link joinedTexts} returns for one expression. */
const MAX_JOINED_TEXTS = 16;

/**
 * Gets the texts a string, a template or a `+` concatenation can be, with a
 * `${}` in place of each part computed at runtime, or `null` when `node` is
 * none of them. So `` `${CDN}@aurodesignsystem/auro-${n}` `` and
 * `CDN + "@aurodesignsystem/auro-" + n` both read as
 * `${}@aurodesignsystem/auro-${}`. A `?:` operand of a concatenation gives
 * a text for each branch, up to {@link MAX_JOINED_TEXTS}.
 */
function joinedTexts(node: ts.Node): string[] | null {
  if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) {
    return [node.text];
  }
  if (ts.isTemplateExpression(node)) {
    return [
      node.head.text +
        node.templateSpans
          .map((span) => RUNTIME_PLACEHOLDER + span.literal.text)
          .join(""),
    ];
  }
  if (isSum(node)) {
    const operand = (part: ts.Expression): string[] => {
      if (ts.isParenthesizedExpression(part)) {
        return operand(part.expression);
      }
      if (ts.isConditionalExpression(part)) {
        return [...operand(part.whenTrue), ...operand(part.whenFalse)];
      }
      return joinedTexts(part) ?? [RUNTIME_PLACEHOLDER];
    };
    const rights = operand(node.right);
    return operand(node.left)
      .flatMap((left) => rights.map((right) => left + right))
      .slice(0, MAX_JOINED_TEXTS);
  }
  return null;
}

/**
 * Appended to the fixed start of a module path built at runtime, so the
 * planner can tell `@aurodesignsystem/auro-` (the start of any `auro-*`
 * package) from a real specifier. No real module specifier ends with it.
 */
const COMPUTED_MARKER = "*";

/** The fixed leading part of a module path, and whether that's the whole path. */
interface PathStart {
  text: string;
  complete: boolean;
}

/**
 * Gets the fixed leading part of each path an expression could evaluate to.
 * A static string is complete. A template contributes the text before its
 * first `${}`. A `+` concatenation joins its strings from the left until the
 * first part that isn't fixed, so `"@aurodesignsystem/" + "auro-button"` is
 * complete. A `?:` contributes both branches, and `??`, `||` and `&&`
 * contribute both sides. Any other expression, such as a variable, has no
 * fixed start and contributes nothing.
 */
function pathStarts(arg: ts.Expression | undefined): PathStart[] {
  if (!arg) {
    return [];
  }
  if (ts.isParenthesizedExpression(arg)) {
    return pathStarts(arg.expression);
  }
  if (ts.isConditionalExpression(arg)) {
    return [...pathStarts(arg.whenTrue), ...pathStarts(arg.whenFalse)];
  }
  if (ts.isTemplateExpression(arg)) {
    return [{ text: arg.head.text, complete: false }];
  }
  if (ts.isBinaryExpression(arg)) {
    switch (arg.operatorToken.kind) {
      case ts.SyntaxKind.QuestionQuestionToken:
      case ts.SyntaxKind.BarBarToken:
      case ts.SyntaxKind.AmpersandAmpersandToken:
        return [...pathStarts(arg.left), ...pathStarts(arg.right)];
      case ts.SyntaxKind.PlusToken:
        return pathStarts(arg.left).flatMap((left) => {
          if (!left.complete) {
            return [left];
          }
          const rights = pathStarts(arg.right);
          return rights.length > 0
            ? rights.map((right) => ({
                text: left.text + right.text,
                complete: right.complete,
              }))
            : [{ text: left.text, complete: false }];
        });
      default:
        return [];
    }
  }
  const text = staticTag(arg);
  return text === null ? [] : [{ text, complete: true }];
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
 * Markup files whose inline scripts are plain JavaScript or TypeScript: HTML,
 * and Astro (its `---` frontmatter too). A server-side template's scripts can
 * hold template tags, so they aren't parsed.
 */
const INLINE_SCRIPT_EXTENSIONS = new Set([".html", ".htm", ".astro"]);

/** An Astro component's frontmatter: TypeScript between `---` lines at the top. */
const ASTRO_FRONTMATTER = /^\s*---\r?\n([\s\S]*?)\r?\n---/;

/**
 * Gets the inline scripts of an HTML or Astro file
 * ({@link INLINE_SCRIPT_EXTENSIONS}): its `<script>` blocks
 * ({@link extractSvelteScripts}) and an Astro file's frontmatter.
 */
function inlineScripts(source: string, extension: string): SvelteScript[] {
  const scripts = extractSvelteScripts(source);
  const frontmatter =
    extension === ".astro" ? ASTRO_FRONTMATTER.exec(source)?.[1] : undefined;
  return frontmatter === undefined
    ? scripts
    : [{ content: frontmatter, scriptKind: ts.ScriptKind.TS }, ...scripts];
}

/**
 * Scans the project's own sources under `cwd` for existing registrations, the
 * modules they load, and uses of canonical tags. It globs {@link SOURCE_GLOB},
 * skipping {@link SOURCE_GLOB_IGNORE} (Auro's own `static register` defaults
 * in `node_modules` would be false positives), reads each file, and combines
 * the {@link scanSource} results, `importedModules` included. The globs read
 * `.storybook` and `.vitepress` but no other dot directory
 * ({@link SOURCE_DOT_DIRECTORIES}). A `.svelte` or `.vue` file is scanned per
 * extracted `<script>` block ({@link extractSvelteScripts}) so its template
 * markup never reaches the parser, and an HTML or Astro file's inline scripts
 * are scanned the same way ({@link inlineScripts}). Every source file, and every markup file
 * ({@link MARKUP_GLOB}), is searched as text for uses of `canonicalTags`
 * ({@link canonicalTagUses}). A read failure on one file warns and continues.
 *
 * @param canonicalTags - The installed components' canonical `auro-*` tags.
 *   Leave it unset to skip the tag search.
 */
export function scanProject(
  cwd: string,
  canonicalTags: readonly string[] = [],
): RegistrationScan {
  const files = globSync(SOURCE_GLOB, {
    cwd,
    absolute: true,
    nodir: true,
    ignore: SOURCE_GLOB_IGNORE,
  });
  const markup = globSync(MARKUP_GLOB, {
    cwd,
    absolute: true,
    nodir: true,
    ignore: SOURCE_GLOB_IGNORE,
  });

  const matches: RegistrationMatch[] = [];
  const defaultRegistrations: string[] = [];
  const importedModules: string[] = [];
  const names: ImportedNames = new Map();
  const tagUses = new Map<string, string>();
  const warnings: string[] = [];
  const collect = (scan: RegistrationScan): void => {
    matches.push(...scan.matches);
    defaultRegistrations.push(...(scan.defaultRegistrations ?? []));
    for (const specifier of scan.importedModules ?? []) {
      importedModules.push(specifier);
      recordImportedNames(
        names,
        specifier,
        scan.importedNames?.get(specifier) ?? null,
      );
    }
    warnings.push(...scan.warnings);
  };

  const sources = new Set(files);
  for (const file of [...files, ...markup]) {
    // A type declaration loads and renders nothing, and generated ones (such
    // as `HTMLElementTagNameMap` entries) name every tag.
    if (DECLARATION_FILE.test(file)) {
      continue;
    }
    let source: string;
    try {
      source = readFileSync(file, "utf-8");
    } catch {
      warnings.push(`${file}: could not be read; skipped.`);
      continue;
    }
    const extension = path.extname(file).toLowerCase();
    for (const [tag, line] of canonicalTagUses(
      source,
      canonicalTags,
      extension,
    )) {
      if (!tagUses.has(tag)) {
        tagUses.set(tag, `${path.relative(cwd, file)}:${line}`);
      }
    }
    if (SFC_EXTENSIONS.has(extension)) {
      for (const { content, scriptKind } of extractSvelteScripts(source)) {
        collect(scanSource(file, content, scriptKind));
      }
    } else if (sources.has(file)) {
      collect(scanSource(file, source));
    } else if (INLINE_SCRIPT_EXTENSIONS.has(extension)) {
      for (const { content, scriptKind } of inlineScripts(source, extension)) {
        collect(scanSource(file, content, scriptKind));
      }
    }
  }
  return {
    matches,
    defaultRegistrations,
    importedModules,
    importedNames: onlyNamed(names),
    canonicalTagUses: tagUses,
    warnings,
  };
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
  const match = new RegExp(
    `(?:^|/\\*?|npm:)${escaped}(?:@[^/]*)?(?:/(.*))?$`,
  ).exec(specifier.replace(/[?#].*$/, ""));
  return match ? (match[1] ?? "") : null;
}

/**
 * Whether a computed path whose fixed part is `text` could go on to load
 * `pkg`. That's when `text` stops where any package name can begin
 * ({@link PACKAGE_ROOT}: `https://cdn.jsdelivr.net/npm/`, `npm:`,
 * `node_modules/`), or partway through `pkg`'s name at a point where a
 * specifier can begin:
 *
 * - After a package root, anywhere in the name, scope included
 *   (`npm:@aurodesign`).
 * - At the start of `text` or after any other `/`, once the name reaches the
 *   end of its scope, so `@aurodesignsystem/` and
 *   `@aurodesignsystem/auro-flight` both stop partway through
 *   `@aurodesignsystem/auro-flightline`, but `@` and `./@` don't.
 */
function startsPackageName(text: string, pkg: string): boolean {
  if (PACKAGE_ROOT.test(text)) {
    return true;
  }
  const scopeEnd = pkg.startsWith("@") ? pkg.indexOf("/") + 1 : 1;
  for (let end = pkg.length - 1; end >= 1; end--) {
    const start = pkg.slice(0, end);
    if (!text.endsWith(start)) {
      continue;
    }
    const before = text.slice(0, text.length - start.length);
    if (
      PACKAGE_ROOT.test(before) ||
      (end >= scopeEnd && (before === "" || before.endsWith("/")))
    ) {
      return true;
    }
  }
  return false;
}

/**
 * Gets the installed components that loading `specifier` loads. A component
 * registered by more than one installed package is matched through each of
 * them ({@link shipmentsOf}).
 *
 * A path built at runtime ends in {@link COMPUTED_MARKER} and counts as
 * loading everything it could go on to load. When its fixed part stops partway
 * through a package name, such as `@aurodesignsystem/` or
 * `@aurodesignsystem/auro-flight` (which `auro-flightline` continues), every
 * component of each package it could name counts as loaded
 * ({@link startsPackageName}), along with the package it already names, if any.
 */
function componentsLoadedBy(
  specifier: string,
  shipments: readonly Shipment[],
): ResolvedComponent[] {
  const computed = specifier.endsWith(COMPUTED_MARKER);
  const base = computed
    ? specifier.slice(0, -COMPUTED_MARKER.length)
    : specifier;
  const loaded = new Set(componentsInPackage(base, computed, shipments));
  if (computed) {
    for (const shipment of shipments) {
      if (startsPackageName(base, shipment.pkg)) {
        loaded.add(shipment.component);
      }
    }
  }
  return [...loaded];
}

/**
 * Gets the components loaded through the installed package `specifier` names.
 *
 * - The package root loads every component the package ships.
 * - A subpath whose first segment is a component's subpath (the segment its
 *   import path in that package uses) or its tag loads just the components
 *   under it, so `<formkit>/auro-input` loads `auro-input` and not `auro-radio`.
 *   When the path is `computed` and that segment is its last, the segment may
 *   be cut short, so it loads every component whose subpath or tag starts
 *   with it: `<formkit>/auro-check` loads `auro-checkbox`.
 * - Any other path into the package, such as `<pkg>/dist/index.js` or a
 *   single-component package's `<pkg>/class`, can't be tied to one component,
 *   so it counts as loading every component the package ships.
 */
function componentsInPackage(
  specifier: string,
  computed: boolean,
  shipments: readonly Shipment[],
): ResolvedComponent[] {
  const hits = shipments.flatMap((shipment) => {
    const rest = pathInPackage(specifier, shipment.pkg);
    return rest === null ? [] : [{ shipment, rest }];
  });
  if (hits.length === 0) {
    return [];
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
  const cutShort = computed && !rest.includes("/");
  const names = (name: string | null): boolean =>
    name !== null && (cutShort ? name.startsWith(segment) : name === segment);
  const bySubpath = inPackage
    .filter(
      ({ shipment }) =>
        names(shipment.component.tagName) ||
        names(packageSubpath(shipment.pkg, shipment.importPath)),
    )
    .map((hit) => hit.shipment.component);
  return bySubpath.length > 0 ? [...new Set(bySubpath)] : all;
}

/**
 * Gets the path inside its package of `shipment`'s import path when that's a
 * class entry, such as `auro-checkbox/class`, or `null` otherwise. A class
 * entry only exports classes, so it registers nothing. Any other entry, such
 * as `<formkit>/auro-checkbox`, a package root, or `<pkg>/dist/index.js`, can
 * register every component it loads.
 */
function classEntryPath(shipment: Shipment): string | null {
  const prefix = `${shipment.pkg}/`;
  if (!shipment.importPath.startsWith(prefix)) {
    return null;
  }
  const rest = shipment.importPath.slice(prefix.length);
  return rest === "class" || rest.endsWith("/class") ? rest : null;
}

/**
 * Narrows `loaded`, the components `specifier` loads, to those whose class is
 * among the `names` it's imported under: `import { AuroCheckbox }` from
 * `<formkit>/auro-checkbox/class` uses `auro-checkbox` and not
 * `auro-checkbox-group`, whose class comes from the same entry. It narrows
 * only when `specifier` is the class entry ({@link classEntryPath}) every
 * loaded component imports from, since any other entry may register them all
 * whatever names it's imported for. Returns `loaded` unchanged when it doesn't
 * narrow, when `names` is unknown, or when `names` names none of their classes,
 * such as when only a helper is imported.
 */
function narrowByName(
  specifier: string,
  loaded: readonly ResolvedComponent[],
  names: readonly string[] | undefined,
  shipments: readonly Shipment[],
): readonly ResolvedComponent[] {
  if (names === undefined) {
    return loaded;
  }
  const fromClassEntry = loaded.every((component) =>
    shipments.some((shipment) => {
      if (shipment.component !== component) {
        return false;
      }
      const entry = classEntryPath(shipment);
      return entry !== null && pathInPackage(specifier, shipment.pkg) === entry;
    }),
  );
  if (!fromClassEntry) {
    return loaded;
  }
  const named = loaded.filter((component) =>
    names.includes(component.declaration.name),
  );
  return named.length > 0 ? named : loaded;
}

/**
 * Gets the canonical tags of the components the scanned source loads, or `null` when
 * usage can't be told. That's when the scan didn't record imports, or when no
 * loaded module belongs to an installed Auro package (the project may load them
 * through a bundler alias, or from files the scan doesn't read). `null` means
 * "assume every component is used". A `/class` entry imported only by name
 * counts as using just the components whose classes it imports, when it
 * imports any ({@link narrowByName}).
 */
function usedComponents(
  components: readonly ResolvedComponent[],
  scan: RegistrationScan | undefined,
): Set<string> | null {
  if (scan?.importedModules === undefined) {
    return null;
  }
  const shipments = shipmentsOf(components);
  const used = new Set<string>();
  for (const specifier of scan.importedModules) {
    const loaded = narrowByName(
      specifier,
      componentsLoadedBy(specifier, shipments),
      scan.importedNames?.get(specifier),
      shipments,
    );
    for (const component of loaded) {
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
   * grounded under a custom prefix. The first kind is raised for a component
   * whose canonical tag the project uses, one the scanned source imports, or
   * every component when usage can't be told from the scan; any other goes to
   * {@link uncheckedComponents}. A component grounded by a config or scan
   * override under a custom tag is raised too when the project's files still
   * use its canonical tag. These silently break IntelliSense (the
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
  /**
   * Canonical tags grounded under the prefix with no `register()` for the
   * grounded tag, where the scan saw neither an import of the component nor a
   * use of its canonical tag. Most are installed but unused, such as the rest
   * of auro-formkit. The scan reads only module syntax, so a component loaded
   * another way (a CDN script, a bundler alias) also lands here rather than
   * going unmentioned. The caller lists them on one quiet `ℹ` line instead of
   * the red banner.
   */
  uncheckedComponents: string[];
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
  // Prefixed components with no evidence of use (see the
  // TagResolutionPlan.uncheckedComponents doc).
  const uncheckedComponents: string[] = [];
  // Components the source loads; `null` = unknown, so every one counts as used.
  const used = usedComponents(components, scan);

  // A config- or scan-grounded custom tag whose default tag the project's own
  // files still use: that markup disagrees with every generated artifact,
  // however the grounding was chosen. A detected no-arg register() is skipped:
  // the mismatch warning after the loop covers it and names the markup.
  const adviseDefaultTagUse = (
    component: ResolvedComponent,
    resolved: string,
    from: "config" | "scan",
  ): void => {
    const tag = component.tagName;
    const usedAt = scan?.canonicalTagUses?.get(tag);
    if (
      resolved === tag ||
      usedAt === undefined ||
      reconciled.defaultRegistered.has(tag)
    ) {
      return;
    }
    const className = component.declaration.name;
    reconciliationWarnings.push(
      from === "config"
        ? `${tag}: grounded as '<${resolved}>' by the overrides in ${CONFIG_FILENAME}, but your project uses '<${tag}>' (${usedAt}). IntelliSense and AGENTS.md describe '<${resolved}>', so they will not match that markup — use '<${resolved}>' there (with ${className}.register('${resolved}') if your app doesn't call it yet), or change the override to "${tag}": "${tag}" to keep the default tag.`
        : `${tag}: grounded as '<${resolved}>' from the ${className}.register('${resolved}') in your source, but your project uses '<${tag}>' (${usedAt}). IntelliSense and AGENTS.md describe '<${resolved}>', so they will not match that markup — use '<${resolved}>' there.`,
    );
  };

  for (const component of components) {
    const tag = component.tagName;

    const fromConfig = configOverrides[tag];
    if (fromConfig !== undefined) {
      resolvedTags.set(tag, fromConfig);
      adviseDefaultTagUse(component, fromConfig, "config");
      continue;
    }

    const fromScan = reconciled.overrides.get(tag);
    if (fromScan !== undefined) {
      resolvedTags.set(tag, fromScan);
      persistOverrides[tag] = fromScan; // detected registrations are persisted
      adviseDefaultTagUse(component, fromScan, "scan");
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
    } else if (!reconciled.defaultRegistered.has(tag)) {
      // The prefix produced a custom tag, but nothing in the consumer's source
      // corroborates it — no scan match (those `continue` above) and no detected
      // no-arg default register() (that case is warned specifically below). Auro
      // components self-register their default `auro-*` tag on import, so a
      // project that never calls register('<resolved>') runs `<auro-*>` at
      // runtime while every generated artifact is keyed on `<resolved>` — the
      // IntelliSense silently matches nothing. We cannot see auto-registration
      // statically, so advise (never guess): name the exact call that makes the
      // app agree with the grounding.
      const className = component.declaration.name;
      const usedAt = scan?.canonicalTagUses?.get(tag);
      if (usedAt !== undefined) {
        // Direct evidence: the project's own files use the default tag, so
        // they already disagree with the generated files, however the
        // component is loaded.
        reconciliationWarnings.push(
          `${tag}: grounded as '<${resolved}>' from the '${effectiveDefault}' prefix, but your project uses '<${tag}>' (${usedAt}) and no register('${resolved}') was found in your source. IntelliSense and AGENTS.md describe '<${resolved}>', so they will not match that markup — call ${className}.register('${resolved}') and use '<${resolved}>', or add "${tag}": "${tag}" to the overrides in ${CONFIG_FILENAME} to keep the default tag.`,
        );
      } else if (used === null || used.has(tag)) {
        // The source imports the component (or usage can't be told).
        reconciliationWarnings.push(
          `${tag}: grounded as '<${resolved}>' from the '${effectiveDefault}' prefix, but no register('${resolved}') was found in your source. If ${className} is registered under a different tag (e.g. the default '<${tag}>' from a side-effect import), IntelliSense will not match your markup — call ${className}.register('${resolved}') so your app matches the generated tags.`,
        );
      } else {
        // No import or tag use was seen, so it's most likely unused (most of
        // auro-formkit, for a team using a few of its fields): nothing at
        // runtime to mismatch yet. It stays grounded under the prefix, ready if
        // the project starts using it. It's still listed, quietly, since the
        // scan can't see every way a component is loaded.
        uncheckedComponents.push(tag);
      }
    }
  }

  // A component the consumer registers with the default no-arg register() keeps
  // its canonical `auro-*` tag at runtime. If we grounded it under a custom tag
  // (a prefix or a config/scan override), the app and AGENTS.md diverge — warn so
  // the user updates their register() call. Never rewrite their source (v1 docs).
  for (const [canonical, className] of reconciled.defaultRegistered) {
    const resolved = resolvedTags.get(canonical);
    if (resolved !== undefined && resolved !== canonical) {
      // Name where the markup uses the default tag, when it does: that markup
      // needs '<resolved>' too once the register() call changes.
      const usedAt = scan?.canonicalTagUses?.get(canonical);
      const markup =
        usedAt === undefined
          ? ""
          : ` Your project also uses '<${canonical}>' (${usedAt}); change that markup to '<${resolved}>' as well.`;
      reconciliationWarnings.push(
        `${className}.register() uses the default '<${canonical}>' tag, but this project grounds it as '<${resolved}>'. Update the register() call to '${resolved}' so your app matches AGENTS.md.${markup}`,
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
    uncheckedComponents,
  };
}
