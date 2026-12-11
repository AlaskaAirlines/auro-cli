import fs from "node:fs";
import path from "node:path";
import ts from "typescript";
import {
  buildFrameworkTypes,
  type CemDeclaration,
  type CemManifest,
  type CemMember,
  type CemParameter,
  type CemType,
  sourceStem,
  splitTagDeclarations,
} from "#scripts/build/frameworkTypes.ts";

/**
 * File holding the JSX, Solid, and Svelte element types. `dist/index.d.ts`
 * re-exports it. Whether it also adds the default tags depends on the
 * package's root entry; see {@link emitTypeDeclarations}.
 */
export const FRAMEWORK_TYPES_FILENAME = "custom-element-jsx.d.ts";

/**
 * Declarations for the package's root entry, `dist/registered.js`, which
 * registers each element under its default tag. When the root entry's types
 * point here, this file adds the default tags, so only an app that loads that
 * entry gets them.
 */
export const REGISTERED_TYPES_FILENAME = "registered.d.ts";

/** Base class the generated component classes extend when `lit` is a dependency. */
const LIT_BASE = { name: "LitElement", module: "lit" };

/**
 * Base class when the component doesn't depend on `lit`, or `lit` isn't
 * installed.
 */
const DOM_BASE = { name: "HTMLElement", module: undefined };

/** A name that can be written as a class member or parameter without quotes. */
const IDENTIFIER = /^[A-Za-z_$][\w$]*$/;

/** How many times to retry after replacing types or leaving out members that fail. */
const MAX_REPAIR_PASSES = 3;

export interface EmitTypeDeclarationsOptions {
  /**
   * Sets the project root: the folder with the package's `package.json` and
   * `node_modules`, which `outDir` and `manifest` are relative to.
   * @default process.cwd()
   */
  cwd?: string;
  /**
   * Sets the folder to write the declarations to, relative to `cwd`.
   * @default "dist"
   */
  outDir?: string;
  /**
   * Sets the Custom Elements Manifest to read, relative to `cwd`.
   * @default "custom-elements.json"
   */
  manifest?: string;
}

export interface EmitTypeDeclarationsResult {
  /** Absolute paths of the `.d.ts` files written. */
  files: string[];
  /** Whether the manifest exists. Without it, no files are written. */
  manifestFound: boolean;
  /**
   * Manifest types written as `any` because they didn't type-check, each as
   * `<where it's used>: <type>`, such as `AuroThing.config: ThingConfig`.
   */
  anyTypes: string[];
  /** Members left out because they still failed the type check. */
  droppedMembers: string[];
  /**
   * The type errors in the framework types, when they didn't type-check and
   * were left out. `undefined` when they were written or there are none.
   */
  frameworkTypesError?: string;
  /**
   * Whether the default tags are declared only for the root entry, because its
   * types point at `dist/registered.d.ts`. When `false`, `dist/index.d.ts`
   * declares them, so the `./class` entry does too.
   */
  tagsOnRegisteredEntry: boolean;
}

/**
 * Writes the package's type declarations to `dist/` from the Custom Elements
 * Manifest:
 *
 * - `dist/<module>.d.ts` for each module in `src/` that defines a component
 *   class or a class `src/index.js` exports. Each class extends `LitElement`
 *   when the package depends on `lit` and `lit` is installed, otherwise
 *   `HTMLElement`, and lists its public API from the manifest (fields, methods,
 *   and static methods such as `register`, including inherited ones), typed
 *   with the manifest types.
 * - `dist/custom-element-jsx.d.ts` with the JSX, Solid, and Svelte element types.
 * - `dist/index.d.ts`, which re-exports the classes `src/index.js` exports,
 *   plus the framework types. Other exports, such as helper functions, get the
 *   type `any`, and it leaves out an `export *` from a module with no classes.
 * - `dist/registered.d.ts`, when the root entry (`.`) in `package.json` takes
 *   its types from it. It re-exports `dist/index.d.ts` and adds each element's
 *   default tag to the React, Preact, Solid, global JSX, and Svelte element
 *   maps. `dist/custom-element-jsx.d.ts` then holds only the types, so an app
 *   that imports `./class` and registers its own tag names gets no default
 *   tags. When the root entry takes its types from anywhere else, such as
 *   `dist/index.d.ts`, `dist/custom-element-jsx.d.ts` adds the default tags
 *   itself, so the root entry keeps them, and `dist/registered.d.ts` isn't
 *   written.
 *
 * When the manifest is missing or has no classes to declare, it writes nothing.
 *
 * It generates the files from the manifest rather than compiling the
 * JavaScript source, because the source isn't type-checked: compiler output
 * refers to base classes from bundled devDependencies and carries
 * inconsistencies between overrides, which break consumers who type-check
 * libraries.
 *
 * It checks the result the way a strict consumer with `skipLibCheck: false`
 * would. A manifest type that doesn't type-check becomes `any`, and it leaves
 * out a member that still fails the check. When the framework types don't
 * type-check, such as when two elements share a class name, it leaves out
 * `custom-element-jsx.d.ts` and reports the errors.
 *
 * @throws If the declarations still don't type-check, so a build never ships
 *   broken types. It deletes the files it wrote before throwing.
 */
export function emitTypeDeclarations({
  cwd = process.cwd(),
  outDir = "dist",
  manifest = "custom-elements.json",
}: EmitTypeDeclarationsOptions = {}): EmitTypeDeclarationsResult {
  const repairs: Repairs = { anyTypes: new Map(), droppedMembers: new Set() };
  let files: string[] = [];
  const outPath = path.resolve(cwd, outDir);
  const tagsOnRegisteredEntry =
    rootEntryTypes(cwd) === path.join(outPath, REGISTERED_TYPES_FILENAME);
  const manifestPath = path.resolve(cwd, manifest);
  const manifestFound = fs.existsSync(manifestPath);
  const result = (): EmitTypeDeclarationsResult => ({
    files,
    manifestFound,
    anyTypes: [...new Set(repairs.anyTypes.values())],
    droppedMembers: [...repairs.droppedMembers],
    frameworkTypesError: repairs.frameworkTypesError,
    tagsOnRegisteredEntry,
  });

  if (!manifestFound) {
    return result();
  }

  const raw: CemManifest = JSON.parse(fs.readFileSync(manifestPath, "utf-8"));
  if (planDeclarations(raw).modules.size === 0) {
    return result();
  }

  // Swap manifest types that don't type-check for `any` up front, so they're
  // fixed in both the class declarations and the framework types.
  const { manifest: cem, replaced } = replaceInvalidTypes(raw, cwd);
  for (const entry of replaced)
    repairs.anyTypes.set(`manifest:${entry}`, entry);

  const plan = planDeclarations(cem);
  const base = resolveBase(cwd);
  const frameworkTypes = buildFrameworkTypes(cem);

  const formatErrors = (errors: readonly ts.Diagnostic[]) =>
    ts.formatDiagnostics(errors, {
      getCanonicalFileName: (fileName) => fileName,
      getCurrentDirectory: () => cwd,
      getNewLine: () => "\n",
    });

  for (let pass = 0; ; pass++) {
    const rendered = renderDeclarations(
      plan,
      base,
      repairs,
      repairs.frameworkTypesError === undefined ? frameworkTypes : undefined,
      tagsOnRegisteredEntry,
    );
    if (repairs.frameworkTypesError !== undefined) {
      // Written by an earlier pass, before the check failed.
      fs.rmSync(path.join(outPath, FRAMEWORK_TYPES_FILENAME), { force: true });
    }
    files = writeDeclarations(outPath, rendered);

    const errors = typeCheck(files);
    if (errors.length === 0) {
      return result();
    }

    if (
      pass >= MAX_REPAIR_PASSES ||
      !repair(errors, rendered, outPath, repairs, formatErrors)
    ) {
      // Don't leave declarations that fail the check in dist/.
      for (const file of files) fs.rmSync(file, { force: true });
      throw new Error(
        `The generated type declarations don't type-check:\n${formatErrors(errors)}`,
      );
    }
  }
}

/** The base class to extend and the member names it already declares. */
interface Base {
  name: string;
  /** Package to import the base from, or `undefined` for a DOM global. */
  module?: string;
  instanceMembers: Set<string>;
  staticMembers: Set<string>;
}

/**
 * Uses `LitElement` when the component depends on `lit` and it resolves from the
 * project, otherwise `HTMLElement`, and reads the members the base already
 * declares so the generated classes don't redeclare them.
 */
function resolveBase(cwd: string): Base {
  const pkgPath = path.join(cwd, "package.json");
  const pkg = fs.existsSync(pkgPath)
    ? JSON.parse(fs.readFileSync(pkgPath, "utf-8"))
    : {};
  const dependsOnLit = Boolean(
    pkg.dependencies?.[LIT_BASE.module] ||
      pkg.peerDependencies?.[LIT_BASE.module],
  );

  if (dependsOnLit) {
    const members = readBaseMembers(cwd, LIT_BASE);
    if (members) return { ...LIT_BASE, ...members };
  }

  const members = readBaseMembers(cwd, DOM_BASE);
  return {
    ...DOM_BASE,
    instanceMembers: members?.instanceMembers ?? new Set(),
    staticMembers: members?.staticMembers ?? new Set(),
  };
}

/**
 * Lists the instance and static member names of a base class by type-checking a
 * small in-memory file in the project, or `undefined` when the base doesn't
 * resolve.
 */
function readBaseMembers(
  cwd: string,
  base: { name: string; module?: string },
): Pick<Base, "instanceMembers" | "staticMembers"> | undefined {
  const source = [
    base.module ? `import { ${base.name} } from "${base.module}";` : "",
    `export declare const instance: ${base.name};`,
    `export declare const statics: typeof ${base.name};`,
  ].join("\n");

  const { program, sourceFile } = probeProgram(cwd, source);
  if (program.getSemanticDiagnostics(sourceFile).length > 0) {
    return undefined;
  }

  const checker = program.getTypeChecker();
  const moduleSymbol = checker.getSymbolAtLocation(sourceFile);
  const exports = moduleSymbol ? checker.getExportsOfModule(moduleSymbol) : [];
  const names = (exportName: string) => {
    const symbol = exports.find((candidate) => candidate.name === exportName);
    if (!symbol) return new Set<string>();
    const type = checker.getTypeOfSymbolAtLocation(symbol, sourceFile);
    return new Set(
      checker.getPropertiesOfType(type).map((property) => property.name),
    );
  };

  return {
    instanceMembers: names("instance"),
    staticMembers: names("statics"),
  };
}

/**
 * Creates a TypeScript program for an in-memory file placed in the project
 * folder, so its imports resolve from the project's `node_modules`.
 *
 * @throws If TypeScript can't load the in-memory file.
 */
function probeProgram(
  cwd: string,
  source: string,
): { program: ts.Program; sourceFile: ts.SourceFile } {
  // TypeScript hands the host forward-slash paths, even on Windows, so match that.
  const probe = path
    .join(cwd, "__auro_types_probe__.ts")
    .split(path.sep)
    .join("/");
  const options = checkOptions();
  const host = ts.createCompilerHost(options);
  const { getSourceFile, fileExists, readFile } = host;
  host.getSourceFile = (fileName, languageVersion, ...rest) =>
    fileName === probe
      ? ts.createSourceFile(fileName, source, languageVersion)
      : getSourceFile.call(host, fileName, languageVersion, ...rest);
  host.fileExists = (fileName) =>
    fileName === probe || fileExists.call(host, fileName);
  host.readFile = (fileName) =>
    fileName === probe ? source : readFile.call(host, fileName);

  const program = ts.createProgram([probe], options, host);
  const sourceFile = program.getSourceFile(probe);
  if (!sourceFile) {
    throw new Error("TypeScript couldn't load the in-memory type check file.");
  }
  return { program, sourceFile };
}

/**
 * Checks whether a member is part of the public API the class declarations
 * list: a public field or method that isn't a `#private` member.
 */
function isRenderedMember(member: CemMember): boolean {
  return (
    (member.kind === "field" || member.kind === "method") &&
    (!member.privacy || member.privacy === "public") &&
    !member.name.startsWith("#")
  );
}

/** A type in the manifest and where it's used, for warnings. */
interface TypeUse {
  type: CemType;
  location: string;
}

/**
 * Lists every type the class declarations and framework types read from the
 * manifest, and where each one is used.
 */
function typeUses(cem: CemManifest): TypeUse[] {
  const uses: TypeUse[] = [];
  const add = (type: CemType | undefined, location: string) => {
    if (type?.text?.trim()) uses.push({ type, location });
  };

  for (const mod of cem.modules ?? []) {
    if (sourceStem(mod.path) === undefined) continue;

    for (const declaration of mod.declarations ?? []) {
      for (const member of declaration.members ?? []) {
        // Only the members renderClass writes. A method's own `type` is its
        // whole signature, which isn't written.
        if (!isRenderedMember(member)) continue;
        const at = `${declaration.name}.${member.name}`;
        if (member.kind === "field") add(member.type, at);
        add(member.return?.type, `${at} return`);
        for (const parameter of member.parameters ?? []) {
          add(parameter.type, `${at} parameter ${parameter.name}`);
        }
      }
      for (const attribute of declaration.attributes ?? []) {
        add(attribute.type, `${declaration.name} attribute ${attribute.name}`);
      }
      for (const event of declaration.events ?? []) {
        add(event.type, `${declaration.name} event ${event.name}`);
      }
    }
  }

  return uses;
}

/**
 * Returns a copy of the manifest with every type that doesn't parse or
 * type-check on its own (such as `array`, or a class the package doesn't
 * export) replaced with `any`, and the uses it replaced.
 */
function replaceInvalidTypes(
  raw: CemManifest,
  cwd: string,
): { manifest: CemManifest; replaced: string[] } {
  const manifest: CemManifest = structuredClone(raw);
  const uses = typeUses(manifest);
  const texts = [...new Set(uses.map((use) => (use.type.text ?? "").trim()))];

  // Unparseable types would derail parsing the rest of the probe file.
  const parseable = texts.filter(parsesAsType);
  const invalid = new Set(texts.filter((text) => !parseable.includes(text)));

  if (parseable.length > 0) {
    // One alias per type. An error is matched to its alias by statement, not by
    // line, because a manifest type can span lines.
    const source = parseable
      .map((text, index) => `export type T${index} = ${text};`)
      .join("\n");
    const { program, sourceFile } = probeProgram(cwd, source);
    for (const diagnostic of program.getSemanticDiagnostics(sourceFile)) {
      const start = diagnostic.start;
      if (start === undefined) continue;
      const index = sourceFile.statements.findIndex(
        (statement) => start >= statement.pos && start < statement.end,
      );
      if (index >= 0) invalid.add(parseable[index]);
    }
  }

  const replaced: string[] = [];
  for (const use of uses) {
    const text = (use.type.text ?? "").trim();
    if (invalid.has(text)) {
      replaced.push(`${use.location}: ${text}`);
      use.type.text = "any";
      // The framework types import each reference, so a reference left behind
      // would bring back the import that doesn't resolve.
      delete use.type.references;
    }
  }

  return { manifest, replaced };
}

/** One export of `src/index.js`. */
interface IndexExport {
  /** The exported name, or `*` for `export * from`. */
  name: string;
  /** The name of the class in the module that declares it. */
  local: string;
  /** Output stem of the module that declares it, if it's a class declared here. */
  stem?: string;
}

/** What to write: classes grouped by output module, and the index exports. */
interface Plan {
  /**
   * Classes declared in each output module, keyed by the module's stem, such
   * as `auro-alert`.
   */
  modules: Map<string, CemDeclaration[]>;
  /** What `src/index.js` exports. */
  indexExports: IndexExport[];
}

/**
 * Resolves a manifest export's module to its output stem. The analyzer writes
 * most modules as `src/…` paths, but a re-export's module as written in the
 * source, relative to the exporting module.
 */
function resolveStem(
  modulePath: string | undefined,
  fromPath: string,
): string | undefined {
  if (!modulePath) return undefined;
  const resolved = modulePath.startsWith(".")
    ? path.posix.join(
        path.posix.dirname(fromPath.replace(/^\.?\//, "")),
        modulePath,
      )
    : modulePath;
  return sourceStem(resolved);
}

/**
 * Picks the classes to declare: every custom element in `src/` (the framework
 * types import each one) and every class `src/index.js` exports, directly or
 * through `export *`.
 */
function planDeclarations(cem: CemManifest): Plan {
  const modules = new Map<string, CemDeclaration[]>();
  const add = (stem: string, declaration: CemDeclaration) => {
    const list = modules.get(stem) ?? [];
    if (!list.includes(declaration)) list.push(declaration);
    modules.set(stem, list);
  };

  const classesByStem = new Map<string, CemDeclaration[]>();
  const stemsByName = new Map<string, string>();
  for (const mod of cem.modules ?? []) {
    const stem = sourceStem(mod.path);
    if (!stem) continue;

    for (const declaration of mod.declarations ?? []) {
      if (declaration.kind !== "class") continue;
      classesByStem.set(stem, [
        ...(classesByStem.get(stem) ?? []),
        declaration,
      ]);
      if (!stemsByName.has(declaration.name) || declaration.customElement) {
        stemsByName.set(declaration.name, stem);
      }
      if (declaration.customElement) add(stem, declaration);
    }
  }

  const findClass = (name: string, stem: string | undefined) => {
    // Prefer the module the export names; for `import { X }; export { X }` the
    // analyzer names src/index.js, so fall back to the class of that name.
    const candidates = [stem, stemsByName.get(name)];
    for (const candidate of candidates) {
      const declaration = candidate
        ? classesByStem.get(candidate)?.find((cls) => cls.name === name)
        : undefined;
      if (candidate && declaration) return { stem: candidate, declaration };
    }
    return undefined;
  };

  const index = (cem.modules ?? []).find(
    (mod) => sourceStem(mod.path) === "index",
  );
  const indexExports: IndexExport[] = [];

  for (const entry of index?.exports ?? []) {
    if (entry.kind !== "js" || !index) continue;
    const stem = resolveStem(entry.declaration?.module, index.path);

    if (entry.name === "*") {
      // `export * from "./x.js"`: declare that module's classes and re-export it.
      const classes = stem ? classesByStem.get(stem) : undefined;
      if (!stem || !classes) continue;
      for (const declaration of classes) add(stem, declaration);
      indexExports.push({ name: "*", local: "*", stem });
      continue;
    }

    const local = entry.declaration?.name ?? entry.name;
    const target = findClass(local, stem);
    if (target) add(target.stem, target.declaration);
    indexExports.push({ name: entry.name, local, stem: target?.stem });
  }

  return { modules, indexExports };
}

/** What earlier passes changed so the declarations type-check. */
interface Repairs {
  /**
   * Manifest types written as `any`, keyed by slot key (or `manifest:<label>`
   * for types replaced before rendering), with the label to report.
   */
  anyTypes: Map<string, string>;
  /** Slot keys of the members left out. */
  droppedMembers: Set<string>;
  /** The errors in the framework types, once they've been left out. */
  frameworkTypesError?: string;
}

/** A span of generated text that came from the manifest, so it can be repaired. */
interface Slot {
  kind: "type" | "member";
  key: string;
  /**
   * For a type, where it's used and its manifest text, such as
   * `AuroThing.log parameter args: string`, to report when it's written as
   * `any`.
   */
  label?: string;
  start: number;
  end: number;
}

interface Rendered {
  text: string;
  slots: Slot[];
}

/** Builds the text of a declaration file, recording where repairable parts are. */
class Writer {
  text = "";
  slots: Slot[] = [];

  write(chunk: string): void {
    this.text += chunk;
  }

  slot(
    kind: Slot["kind"],
    key: string,
    body: () => void,
    label?: string,
  ): void {
    const start = this.text.length;
    body();
    this.slots.push({ kind, key, label, start, end: this.text.length });
  }
}

/** Renders every output file, keyed by its path relative to `dist/`. */
function renderDeclarations(
  plan: Plan,
  base: Base,
  repairs: Repairs,
  frameworkTypes: string | undefined,
  tagsOnRegisteredEntry: boolean,
): Map<string, Rendered> {
  const files = new Map<string, Rendered>();

  for (const [stem, declarations] of plan.modules) {
    const writer = new Writer();
    if (base.module) {
      writer.write(`import { ${base.name} } from "${base.module}";\n\n`);
    }
    for (const declaration of declarations) {
      renderClass(writer, stem, declaration, base, repairs);
    }
    files.set(`${stem}.d.ts`, { text: writer.text, slots: writer.slots });
  }

  const split =
    frameworkTypes && tagsOnRegisteredEntry
      ? splitTagDeclarations(frameworkTypes)
      : undefined;
  if (frameworkTypes) {
    files.set(FRAMEWORK_TYPES_FILENAME, {
      text: split?.types ?? frameworkTypes,
      slots: [],
    });
  }
  if (tagsOnRegisteredEntry) {
    files.set(REGISTERED_TYPES_FILENAME, {
      text: registeredDeclarations(split),
      slots: [],
    });
  }

  const lines = plan.indexExports.flatMap(indexExportLines);
  if (frameworkTypes) {
    lines.push(
      `export * from "./${FRAMEWORK_TYPES_FILENAME.replace(/\.d\.ts$/, ".js")}";`,
    );
  }

  // Classes declared in src/index.js are already in index.d.ts, so the
  // re-exports go after them.
  const index = files.get("index.d.ts") ?? { text: "", slots: [] };
  files.set("index.d.ts", {
    text: `${index.text}${lines.join("\n")}\n`,
    slots: index.slots,
  });

  return files;
}

/**
 * Returns the contents of `registered.d.ts`: a re-export of `index.d.ts`, plus,
 * when there are framework types, the blocks that add the default tags. The
 * blocks import the types they extend, such as `CustomElements`, from
 * `custom-element-jsx.d.ts`, which declares them at the top level with no
 * `export {}`, so even the ones it doesn't mark `export` can be imported.
 */
function registeredDeclarations(
  split: ReturnType<typeof splitTagDeclarations>,
): string {
  const lines: string[] = [];
  if (split && split.referencedTypes.length > 0) {
    lines.push(
      `import type { ${split.referencedTypes.join(", ")} } from "./${FRAMEWORK_TYPES_FILENAME.replace(/\.d\.ts$/, ".js")}";`,
      "",
    );
  }
  lines.push('export * from "./index.js";', "");
  if (split) {
    lines.push(
      "// The default tags, declared only for the entry that registers them.",
      split.tagDeclarations,
    );
  }
  return lines.join("\n");
}

/**
 * Returns the absolute path of the declaration file TypeScript reads for an
 * import of the package's root entry (`.`), from the project's `package.json`:
 * the entry's `types` condition, else the `.d.ts` beside its runtime file. With
 * no `exports` map, it reads the `types` (or `typings`) field, else `main`.
 * Doesn't check that the file exists, since the build may not have written it
 * yet. Returns `undefined` when `package.json` can't be read or names no entry.
 */
export function rootEntryTypes(cwd: string): string | undefined {
  let pkg: Record<string, unknown>;
  try {
    pkg = JSON.parse(fs.readFileSync(path.join(cwd, "package.json"), "utf-8"));
  } catch {
    return undefined;
  }
  const { exports } = pkg;
  let target: unknown;
  if (exports === undefined || exports === null) {
    target = pkg.types ?? pkg.typings ?? pkg.main;
  } else if (
    typeof exports === "object" &&
    !Array.isArray(exports) &&
    Object.keys(exports).some((key) => key.startsWith("."))
  ) {
    target = (exports as Record<string, unknown>)["."];
  } else {
    // `"exports": "./x.js"` or a bare condition object: the root entry only.
    target = exports;
  }
  const file = typesPathForTarget(target);
  return file ? path.resolve(cwd, file) : undefined;
}

/** Conditions tried, in order, when an export target has no `types` condition. */
const RUNTIME_CONDITIONS = ["import", "module", "default", "node", "require"];

/**
 * Returns the declaration file an `exports` target, or a `types` or `main`
 * field, points at, relative to the package: a `.d.ts` path as is, else the
 * `.d.ts` beside the runtime file. Follows the `types` condition first, then
 * the runtime conditions.
 */
function typesPathForTarget(target: unknown, depth = 0): string | undefined {
  // Real packages nest conditions two or three levels deep.
  if (depth > 16) return undefined;
  if (typeof target === "string") {
    if (target.includes("*")) return undefined;
    if (/\.d\.[cm]?ts$/.test(target)) return target;
    return target.replace(/\.([cm]?)[jt]s$/, ".d.$1ts");
  }
  if (Array.isArray(target)) {
    for (const entry of target) {
      const file = typesPathForTarget(entry, depth + 1);
      if (file) return file;
    }
    return undefined;
  }
  if (target && typeof target === "object") {
    const conditions = target as Record<string, unknown>;
    for (const key of ["types", ...RUNTIME_CONDITIONS]) {
      if (key in conditions) {
        const file = typesPathForTarget(conditions[key], depth + 1);
        if (file) return file;
      }
    }
  }
  return undefined;
}

/** Returns the `index.d.ts` lines for one export of `src/index.js`. */
function indexExportLines({ name, local, stem }: IndexExport): string[] {
  if (name === "*") {
    return stem ? [`export * from "${relativeSpecifier("index", stem)}";`] : [];
  }

  const specifier = local === name ? name : `${local} as ${name}`;

  if (stem === "index") {
    // Declared in index.d.ts itself, which already exports it under its own name.
    return local === name ? [] : [`export { ${specifier} };`];
  }
  if (stem) {
    return [
      `export { ${specifier} } from "${relativeSpecifier("index", stem)}";`,
    ];
  }

  // Not a class the manifest describes, such as a helper function.
  if (name === "default") {
    return ["declare const _default: any;", "export default _default;"];
  }
  return IDENTIFIER.test(name) ? [`export declare const ${name}: any;`] : [];
}

/**
 * Returns the import path from one output module to another, such as
 * `./auro-alert.js`.
 */
function relativeSpecifier(fromStem: string, toStem: string): string {
  const relative = path.posix.relative(path.posix.dirname(fromStem), toStem);
  return `${relative.startsWith(".") ? "" : "./"}${relative}.js`;
}

function renderClass(
  writer: Writer,
  stem: string,
  declaration: CemDeclaration,
  base: Base,
  repairs: Repairs,
): void {
  writer.write(
    docComment(
      "",
      declaration.description ?? declaration.summary,
      declaration.deprecated,
      declaration.tagName ? [`@customElement ${declaration.tagName}`] : [],
    ),
  );
  writer.write(
    `export declare class ${declaration.name} extends ${base.name} {\n`,
  );

  const seen = new Set<string>();
  for (const member of declaration.members ?? []) {
    const memberKey = `${stem}#${declaration.name}.${member.static ? "static " : ""}${member.name}`;
    // Matches the locations replaceInvalidTypes reports.
    const at = `${declaration.name}.${member.name}`;
    const baseNames = member.static ? base.staticMembers : base.instanceMembers;

    if (
      !isRenderedMember(member) ||
      baseNames.has(member.name) ||
      seen.has(memberKey) ||
      repairs.droppedMembers.has(memberKey)
    ) {
      continue;
    }
    seen.add(memberKey);

    writer.slot("member", memberKey, () => {
      writer.write(
        docComment(
          "  ",
          member.description ?? member.summary,
          member.deprecated,
        ),
      );
      writer.write("  ");
      if (member.static) writer.write("static ");

      const name = IDENTIFIER.test(member.name)
        ? member.name
        : JSON.stringify(member.name);

      if (member.kind === "field") {
        if (member.readonly) writer.write("readonly ");
        writer.write(`${name}: `);
        writeType(
          writer,
          `${memberKey}:type`,
          at,
          member.type?.text ?? member.return?.type?.text,
          repairs,
        );
        writer.write(";\n");
        return;
      }

      writer.write(`${name}(`);
      const parameters = member.parameters ?? [];
      const canOmit = (parameter: CemParameter) =>
        Boolean(
          parameter.rest ||
            parameter.optional ||
            parameter.default !== undefined,
        );
      parameters.forEach((parameter, index) => {
        if (index > 0) writer.write(", ");
        const paramName = IDENTIFIER.test(parameter.name)
          ? parameter.name
          : `arg${index}`;
        const key = `${memberKey}:param${index}`;
        const label = `${at} parameter ${parameter.name}`;
        if (parameter.rest) {
          writer.write(`...${paramName}: `);
          writeType(writer, key, label, parameter.type?.text, repairs, "any[]");
          return;
        }
        if (!canOmit(parameter)) {
          writer.write(`${paramName}: `);
          writeType(writer, key, label, parameter.type?.text, repairs);
          return;
        }
        // An optional parameter can't come before a required one (TS1016), so
        // one that's followed by a required parameter is written as required
        // but accepting `undefined`, which is how callers skip it.
        if (parameters.slice(index + 1).every(canOmit)) {
          writer.write(`${paramName}?: `);
          writeType(writer, key, label, parameter.type?.text, repairs);
          return;
        }
        writer.write(`${paramName}: (`);
        writeType(writer, key, label, parameter.type?.text, repairs);
        writer.write(") | undefined");
      });
      writer.write("): ");
      writeType(
        writer,
        `${memberKey}:return`,
        `${at} return`,
        member.return?.type?.text,
        repairs,
      );
      writer.write(";\n");
    });
  }

  writer.write("}\n\n");
}

/**
 * Writes a manifest type, or `fallback` when there isn't one, it doesn't parse,
 * or an earlier check found it doesn't type-check. `location` says where the
 * type is used, such as `AuroThing.reset return`, for the warning when it's
 * written as `any`.
 */
function writeType(
  writer: Writer,
  key: string,
  location: string,
  text: string | undefined,
  repairs: Repairs,
  fallback = "any",
): void {
  const type = text?.trim();
  const usable = type && !repairs.anyTypes.has(key) && parsesAsType(type);
  writer.slot(
    "type",
    key,
    () => writer.write(usable ? type : fallback),
    `${location}: ${type || fallback}`,
  );
}

function parsesAsType(text: string): boolean {
  const source = ts.createSourceFile(
    "type.ts",
    `type T = ${text};`,
    ts.ScriptTarget.ES2022,
    false,
    ts.ScriptKind.TS,
  );
  // parseDiagnostics isn't in the public typings but is always set by the parser.
  const parseDiagnostics = (
    source as unknown as { parseDiagnostics?: unknown[] }
  ).parseDiagnostics;
  return (
    source.statements.length === 1 &&
    ts.isTypeAliasDeclaration(source.statements[0]) &&
    !parseDiagnostics?.length
  );
}

/**
 * Creates a JSDoc comment with a description, a deprecation notice, and extra
 * tags. Returns an empty string when there's nothing to write.
 */
function docComment(
  indent: string,
  description: string | undefined,
  deprecated?: boolean | string,
  tags: string[] = [],
): string {
  const lines = [
    ...(description?.trim() ? description.trim().split("\n") : []),
    ...(deprecated
      ? [`@deprecated${typeof deprecated === "string" ? ` ${deprecated}` : ""}`]
      : []),
    ...tags,
  ];
  if (lines.length === 0) return "";

  const body = lines
    .map((line) => `${indent} * ${line.replace(/\*\//g, "*\\/")}`.trimEnd())
    .join("\n");
  return `${indent}/**\n${body}\n${indent} */\n`;
}

/**
 * Writes the rendered files to `outPath`.
 *
 * @throws If a file would land outside `outPath`.
 */
function writeDeclarations(
  outPath: string,
  rendered: Map<string, Rendered>,
): string[] {
  const files: string[] = [];
  for (const [fileName, { text }] of rendered) {
    const filePath = path.resolve(outPath, fileName);
    const relative = path.relative(outPath, filePath);
    if (relative.startsWith("..") || path.isAbsolute(relative)) {
      throw new Error(
        `Refusing to write ${fileName}, because it's outside ${outPath}.`,
      );
    }
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    fs.writeFileSync(filePath, text);
    files.push(filePath);
  }
  return files;
}

/** Creates the compiler options of a strict consumer that type-checks libraries. */
function checkOptions(): ts.CompilerOptions {
  return {
    noEmit: true,
    skipLibCheck: false,
    strict: true,
    // Don't pull in whatever @types/* packages the repo happens to install.
    types: [],
    moduleResolution: ts.ModuleResolutionKind.Bundler,
    module: ts.ModuleKind.ESNext,
    target: ts.ScriptTarget.ES2022,
    lib: ["lib.es2022.d.ts", "lib.dom.d.ts", "lib.dom.iterable.d.ts"],
  };
}

/** Type-checks the written files and returns the errors in those files only. */
function typeCheck(files: string[]): ts.Diagnostic[] {
  const program = ts.createProgram(files, checkOptions());
  return files.flatMap((file) => {
    const sourceFile = program.getSourceFile(file);
    if (!sourceFile) return [];
    return [
      ...program.getSyntacticDiagnostics(sourceFile),
      ...program.getSemanticDiagnostics(sourceFile),
    ].filter(
      (diagnostic) => diagnostic.category === ts.DiagnosticCategory.Error,
    );
  });
}

/**
 * Records a repair for each error: an error inside a manifest type writes that
 * type as `any`; any other error inside a member leaves the member out; and
 * errors in the framework types leave that file out. Returns `false` when an
 * error can't be repaired, so the caller reports it.
 */
function repair(
  errors: ts.Diagnostic[],
  rendered: Map<string, Rendered>,
  outPath: string,
  repairs: Repairs,
  formatErrors: (errors: readonly ts.Diagnostic[]) => string,
): boolean {
  // A slot can raise several errors in one pass, such as both declarations of a
  // duplicate parameter name. The first error repairs the slot, so later ones in
  // the same pass are already handled.
  const repairedNow = new Set<string>();
  for (const error of errors) {
    const fileName = error.file
      ? path.relative(outPath, error.file.fileName).split(path.sep).join("/")
      : undefined;

    // The framework types come from `generateJsxTypes` as a whole, with
    // nothing to repair inside them, so leave them out rather than fail the
    // build. `registered.d.ts` holds the part that adds the default tags.
    if (
      fileName === FRAMEWORK_TYPES_FILENAME ||
      fileName === REGISTERED_TYPES_FILENAME
    ) {
      if (repairedNow.has(FRAMEWORK_TYPES_FILENAME)) continue;
      if (repairs.frameworkTypesError !== undefined) return false;
      const frameworkFiles = new Set(
        [FRAMEWORK_TYPES_FILENAME, REGISTERED_TYPES_FILENAME].map((name) =>
          path.join(outPath, name),
        ),
      );
      repairs.frameworkTypesError = formatErrors(
        errors.filter(
          (candidate) =>
            candidate.file !== undefined &&
            frameworkFiles.has(path.resolve(candidate.file.fileName)),
        ),
      );
      repairedNow.add(FRAMEWORK_TYPES_FILENAME);
      continue;
    }

    const slots = (fileName && rendered.get(fileName)?.slots) || [];
    const position = error.start ?? -1;
    const containing = slots.filter(
      (slot) => position >= slot.start && position < slot.end,
    );

    const type = containing.find((slot) => slot.kind === "type");
    const member = containing.find((slot) => slot.kind === "member");

    if (
      (type && repairedNow.has(type.key)) ||
      (member && repairedNow.has(member.key))
    ) {
      continue;
    }
    if (type && !repairs.anyTypes.has(type.key)) {
      repairs.anyTypes.set(type.key, type.label ?? type.key);
      repairedNow.add(type.key);
    } else if (member && !repairs.droppedMembers.has(member.key)) {
      repairs.droppedMembers.add(member.key);
      repairedNow.add(member.key);
    } else {
      return false;
    }
  }
  return true;
}
