import { generateJsxTypes } from "@wc-toolkit/jsx-types";
import {
  adaptJsxBaseProps,
  dropUnexportedImports,
} from "#init/editors/manifest.js";

/**
 * A type in the Custom Elements Manifest, such as a field's or an event's type.
 * Like the other `Cem*` interfaces, it lists only the parts of the manifest the
 * type generation reads.
 */
export interface CemType {
  text?: string;
  /**
   * Named types the text refers to, with the module or package each comes
   * from. With `useCemTypes`, `generateJsxTypes` imports each one.
   */
  references?: { name?: string; module?: string; package?: string }[];
}

export interface CemParameter {
  name: string;
  type?: CemType;
  optional?: boolean;
  default?: string;
  rest?: boolean;
}

export interface CemMember {
  kind: string;
  name: string;
  static?: boolean;
  privacy?: string;
  readonly?: boolean;
  description?: string;
  summary?: string;
  deprecated?: boolean | string;
  type?: CemType;
  return?: { type?: CemType };
  parameters?: CemParameter[];
}

export interface CemDeclaration {
  kind: string;
  name: string;
  description?: string;
  summary?: string;
  deprecated?: boolean | string;
  customElement?: boolean;
  tagName?: string;
  members?: CemMember[];
  attributes?: { name: string; type?: CemType }[];
  events?: { name: string; type?: CemType }[];
}

export interface CemExport {
  kind: string;
  name: string;
  declaration?: { name: string; module?: string };
}

export interface CemModule {
  path: string;
  declarations?: CemDeclaration[];
  exports?: CemExport[];
}

export interface CemManifest {
  modules?: CemModule[];
}

/** Folder the component's source lives in; its module paths start with this. */
const SOURCE_DIR = "src/";

/**
 * Converts a manifest module path to its path relative to `src/` without the
 * extension, such as `auro-alert` for `src/auro-alert.js`. Returns `undefined`
 * for a module outside `src/`, including a path that leaves `src/` through a
 * `..` segment. `emitTypeDeclarations` writes that module's declarations to
 * `dist/<stem>.d.ts`.
 */
export function sourceStem(modulePath: string): string | undefined {
  const normalized = modulePath.replace(/^\.?\//, "");
  if (!normalized.startsWith(SOURCE_DIR)) return undefined;
  const stem = normalized.slice(SOURCE_DIR.length).replace(/\.[cm]?[jt]s$/, "");
  // A `..` segment would put the declaration file outside `dist/`.
  if (stem.split(/[\\/]/).includes("..")) return undefined;
  return stem;
}

/**
 * Returns the import path, relative to `dist/`, of a manifest module's
 * declaration file, such as `./auro-alert.js` for `src/auro-alert.js`.
 */
export function componentTypePath(
  _name: string,
  _tag?: string,
  modulePath = "",
): string {
  return `./${sourceStem(modulePath) ?? modulePath}.js`;
}

/**
 * Keeps only the modules that ship in the package, and in each one only the
 * exports of the custom elements the module declares itself.
 *
 * The analyzer also reads `scripts/wca/**`, which holds wrapper classes for the
 * VS Code analyzer. Those aren't published, and they register the same tags as
 * the `src/` classes, so including them would add unresolvable imports and
 * duplicate tag keys.
 *
 * `generateJsxTypes` imports every export of a module that declares a custom
 * element from that module. A module that both declares an element and
 * re-exports others, such as a `src/index.js` with its own element, would
 * otherwise import the re-exported classes from itself, under their original
 * names. It leaves out other exports, such as a constant or a helper class,
 * because the module's `.d.ts` only declares the classes `emitTypeDeclarations`
 * writes, so importing them would fail.
 */
export function publishedModules(manifest: CemManifest): CemManifest {
  return {
    ...manifest,
    modules: (manifest.modules ?? [])
      .filter((mod) => sourceStem(mod.path) !== undefined)
      .map((mod) => {
        const elements = new Set(
          (mod.declarations ?? [])
            .filter((declaration) => declaration.customElement)
            .map((declaration) => declaration.name),
        );
        return {
          ...mod,
          exports: mod.exports?.filter(
            (entry) =>
              entry.declaration?.name !== undefined &&
              elements.has(entry.declaration.name),
          ),
        };
      }),
  };
}

/**
 * Returns a copy of the manifest with the `references` removed from every
 * member, attribute, and event type.
 *
 * With `useCemTypes`, `generateJsxTypes` writes an `import type` for each
 * reference, from the reference's `module` or `package` as written. Those are
 * `src/` paths or `global:`, which don't resolve from `dist/`.
 * `replaceInvalidTypes` has already written any type text that doesn't resolve
 * on its own as `any`, so the text that's left needs no imports.
 */
export function stripTypeReferences(manifest: CemManifest): CemManifest {
  const strip = <T extends { type?: CemType }>(entry: T): T => {
    if (!entry.type?.references) return entry;
    const { references: _references, ...type } = entry.type;
    return { ...entry, type };
  };
  return {
    ...manifest,
    modules: manifest.modules?.map((mod) => ({
      ...mod,
      declarations: mod.declarations?.map((declaration) => ({
        ...declaration,
        members: declaration.members?.map(strip),
        attributes: declaration.attributes?.map(strip),
        events: declaration.events?.map(strip),
      })),
    })),
  };
}

/**
 * Puts the `CustomElements` map into Svelte's global `svelteHTML` namespace so
 * Svelte templates type-check Auro elements. The file imports the component
 * classes, which makes it a module, so the augmentation needs `declare global`.
 */
const SVELTE_AUGMENTATION = `
declare global {
  namespace svelteHTML {
    interface IntrinsicElements extends CustomElements {}
  }
}
`;

/**
 * The names each module's declaration file declares, keyed by the import path the
 * generated types use for it. `publishedModules` has already pruned each module's
 * exports to the element classes it declares itself, because `emitTypeDeclarations`
 * writes only those into `dist/<stem>.d.ts`.
 */
function declaredNamesByTypePath(
  manifest: CemManifest,
): Map<string, Set<string>> {
  return new Map(
    (manifest.modules ?? []).map((mod) => [
      componentTypePath("", undefined, mod.path),
      new Set((mod.exports ?? []).map((entry) => entry.name)),
    ]),
  );
}

/**
 * Builds the contents of `dist/custom-element-jsx.d.ts`: the JSX, Solid, and
 * Svelte element types for the package's custom elements. Returns `undefined`
 * when the package defines none.
 */
export function buildFrameworkTypes(manifest: CemManifest): string | undefined {
  const published = stripTypeReferences(publishedModules(manifest));
  const hasElements = (published.modules ?? []).some((mod) =>
    (mod.declarations ?? []).some((declaration) => declaration.customElement),
  );
  if (!hasElements) {
    return undefined;
  }

  const jsxTypes = generateJsxTypes(
    // The tool types its parameter as the strict `custom-elements-manifest`
    // Package; the manifest read from disk has that shape at runtime.
    published as unknown as Parameters<typeof generateJsxTypes>[0],
    {
      // No fileName, so the tool returns the file contents instead of writing it.
      fileName: undefined,
      componentTypePath,
      // Type props from the manifest (such as `"primary" | "secondary"`) rather than
      // `AuroButton["variant"]`, so they stand on their own. `auro init` does the
      // same.
      useCemTypes: true,
      excludeCssCustomProperties: true,
    },
  );

  if (!jsxTypes) {
    return undefined;
  }
  // The tool imports a bare event detail, such as `Element` in `CustomEvent<Element>`,
  // from the component's module, which declares only the element classes. Drop the
  // names a module does not declare, as `auro init --jsx` does, so a built-in
  // resolves to the global type and a class the module does declare stays imported.
  // Then correct the tool's mistyped globals (`ref`, `style`, `popover*`), add the
  // ones it omits, and let globals win name collisions, as `auro init --jsx` does.
  return `${adaptJsxBaseProps(
    dropUnexportedImports(jsxTypes, declaredNamesByTypePath(published)),
  )}${SVELTE_AUGMENTATION}`;
}

/** The framework types split into the types and the declarations that add the tags. */
export interface SplitFrameworkTypes {
  /**
   * The imports and types, such as `CustomElements` and `AuroButtonProps`,
   * with no declaration that adds a tag.
   */
  types: string;
  /**
   * The `declare module` and `declare global` blocks that add each element's tag
   * to the React, Preact, Solid, global JSX, and Svelte element maps.
   */
  tagDeclarations: string;
  /** The names from `types` that `tagDeclarations` refers to. */
  referencedTypes: string[];
}

/** The start of the first block that adds the tags to a framework's element map. */
const FIRST_TAG_DECLARATION = /^declare (?:module|global)\b/m;

/** A type, interface, or class declared at the top level of the types. */
const TOP_LEVEL_TYPE =
  /^(?:export\s+)?(?:declare\s+)?(?:type|interface|class)\s+([A-Za-z_$][\w$]*)/gm;

/**
 * Splits the output of {@link buildFrameworkTypes} at its first `declare module`
 * or `declare global` block. Every type comes before the blocks, so the types
 * can ship from a file that adds no tag, and the blocks from one that only an
 * app registering the default tags loads.
 *
 * Returns `undefined` when the contents have no such block.
 */
export function splitTagDeclarations(
  contents: string,
): SplitFrameworkTypes | undefined {
  const start = contents.search(FIRST_TAG_DECLARATION);
  if (start === -1) {
    return undefined;
  }
  const types = contents.slice(0, start).trimEnd();
  const tagDeclarations = contents.slice(start).trim();
  const declared = new Set(
    [...types.matchAll(TOP_LEVEL_TYPE)].map((match) => match[1]),
  );
  const referencedTypes = [...declared]
    .filter((name) =>
      new RegExp(`(?<![\\w$])${name.replace(/\$/g, "\\$")}(?![\\w$])`).test(
        tagDeclarations,
      ),
    )
    .sort();
  return {
    types: `${types}\n`,
    tagDeclarations: `${tagDeclarations}\n`,
    referencedTypes,
  };
}
