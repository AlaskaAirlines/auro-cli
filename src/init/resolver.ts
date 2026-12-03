/**
 * The single data module PT-M1 isolates behind one seam (per the ticket): detect
 * the installed Auro packages, resolve each at its installed version, and
 * normalise both single-component and aggregated multi-component (monorepo) CEMs
 * into one flat `ResolvedComponent[]`. Everything downstream — tag resolution
 * (`registry.ts`) and generation (`generator.ts`) — consumes that flat list, so a
 * Phase-2 shared core can replace this module without touching the generator.
 */

import type { CemDeclaration, Manifest } from "#utils/cem.js";
import {
  detectInstallation,
  type InstalledComponent,
  type InstalledWithoutManifest,
} from "#utils/detectInstalled.js";
import type { PackageEntryPoint } from "#utils/packageEntryPoints.js";

/** One installed Auro custom element, normalised for grounding-file generation. */
export interface ResolvedComponent {
  /** The npm package that ships this component. */
  pkg: string;
  /**
   * The installed version of {@link pkg}. A multi-component package shares one
   * version across every component it ships.
   */
  version: string;
  /**
   * The component's canonical, bare `auro-*` tag as declared in the manifest —
   * the stable identity used as the `auro.config.json` key and the subpath
   * segment. Any custom/prefixed tag is applied later by the generator using
   * `registry.ts` output; the resolver never renames a component.
   */
  tagName: string;
  /** The element's Custom Elements Manifest declaration (its full API surface). */
  declaration: CemDeclaration;
  /**
   * The module specifier to import this component's class from: an entry in the
   * package's `exports` map whose type declarations export the class, such as
   * `@aurodesignsystem/auro-formkit/auro-checkbox/class` for both
   * `auro-checkbox` and `auro-checkbox-group`, or `@aurodesignsystem/auro-icon/class`
   * for `auro-alaska`. When the package's entry points are unknown, or none of
   * them exports any of the package's classes, it falls back to the package root
   * for a standalone package, or `<pkg>/<tag>` for a multi-component package.
   */
  importPath: string;
  /** True when {@link pkg} ships more than one registered element. */
  isMonorepo: boolean;
  /**
   * The names {@link importPath} is taken to export: the entry point's declared
   * exports when an entry point exports the component's class, else the manifest
   * module's `js` exports (such as `AuroMenu`), which nothing checks against
   * `importPath`. The JSX generator imports an event's detail type from
   * `importPath`, so a built-in such as `Element` in `CustomEvent<Element>` is
   * imported from a module that doesn't export it; `dropUnexportedImports` uses
   * this list to drop those. Absent when no entry point exports the class and
   * the manifest module has no `exports` list; the class name is used instead.
   */
  moduleExports?: readonly string[];
  /**
   * The other installed packages that also register {@link tagName}, each with
   * the module specifier this component would import from there. A tag is
   * grounded once, from the first package that registers it, so this is how the
   * usage scan in `registry.ts` still recognizes an import of the same element
   * through another package (`auro-formkit/auro-checkbox` when the standalone
   * `auro-checkbox` package won). Absent when only one package registers it.
   */
  alsoShippedBy?: readonly ComponentSource[];
}

/** A package that registers a component, and the specifier to import it from. */
export interface ComponentSource {
  /** The installed npm package. */
  pkg: string;
  /** The module specifier to import the component's class from in {@link pkg}. */
  importPath: string;
}

/** A tag registered by more than one installed package (a dedupe conflict). */
export interface DuplicateTag {
  /** The canonical bare `auro-*` tag registered by multiple packages. */
  tagName: string;
  /** The installed packages that all register {@link tagName}, in resolve order. */
  packages: string[];
}

/**
 * The registered elements of one package that none of its entry points export,
 * so they were not grounded.
 */
export interface UnexportedElements {
  /** The installed package that registers {@link tagNames}. */
  pkg: string;
  /** The canonical bare `auro-*` tags left out, in manifest order. */
  tagNames: string[];
}

/** The normalised component set plus any cross-package tag conflicts. */
export interface ResolveResult {
  /**
   * Every installed component, flattened across single- and multi-component
   * packages, in package-detection order then manifest-declaration order.
   */
  components: ResolvedComponent[];
  /**
   * Tags registered by more than one installed package — the legacy-standalone
   * vs monorepo overlap the generator warns on (never silently drops).
   */
  duplicates: DuplicateTag[];
  /**
   * Per package, the registered elements left out because no entry point
   * exports their class. Usually internal elements (formkit's
   * `auro-bibtemplate`), but a class the entry-point reader missed lands here
   * too, so the command lists them instead of dropping them silently.
   */
  unexported: UnexportedElements[];
}

/**
 * Pull every registered custom element out of a single package's manifest. A
 * declaration counts only when it is a real registered element — `customElement`
 * with a `tagName` — since an internal base class can be `customElement: true`
 * yet carry no tag. Module and declaration order is preserved for deterministic
 * output.
 */
export function registeredElements(manifest: Manifest): CemDeclaration[] {
  return (manifest.modules ?? [])
    .flatMap((module) => module.declarations ?? [])
    .filter((decl) => decl.customElement && decl.tagName);
}

/**
 * The names each registered element's declaring module exports, from the
 * manifest's module `exports` (the `js` entries; `custom-element-definition`
 * entries name a tag, not a type). A module with no `exports` list is left out, so
 * its component keeps the class-name fallback.
 */
function moduleExportsByElement(
  manifest: Manifest,
): Map<CemDeclaration, string[]> {
  const byElement = new Map<CemDeclaration, string[]>();
  for (const mod of manifest.modules ?? []) {
    if (!Array.isArray(mod.exports)) {
      continue;
    }
    const names = (mod.exports as { kind?: string; name?: string }[])
      .filter((entry) => entry.kind === "js" && typeof entry.name === "string")
      .map((entry) => entry.name as string);
    for (const declaration of mod.declarations ?? []) {
      if (declaration.customElement && declaration.tagName) {
        byElement.set(declaration, names);
      }
    }
  }
  return byElement;
}

/**
 * The `exports` subpath to import `className` from: an entry whose type
 * declarations export it. A `…/class` entry wins, since it exports the class
 * without registering any tag; then the package root; then the shortest subpath,
 * so the choice is deterministic. Undefined when no entry exports the class.
 */
export function entryPointFor(
  entryPoints: readonly PackageEntryPoint[],
  className: string,
): PackageEntryPoint | undefined {
  const rank = (entry: PackageEntryPoint): number => {
    if (entry.subpath === "./class" || entry.subpath.endsWith("/class")) {
      return 0;
    }
    return entry.subpath === "." ? 1 : 2;
  };
  return entryPoints
    .filter((entry) => entry.names.includes(className))
    .sort(
      (a, b) =>
        rank(a) - rank(b) ||
        a.subpath.length - b.subpath.length ||
        a.subpath.localeCompare(b.subpath),
    )[0];
}

/** The module specifier for an `exports` subpath of `pkg`. */
function specifierFor(pkg: string, subpath: string): string {
  return subpath === "." ? pkg : `${pkg}/${subpath.replace(/^\.\//u, "")}`;
}

/**
 * Normalises the installed packages into a flat component list, deriving each
 * component's import specifier and flagging any tag registered by more than one
 * package. It's pure and has no side effects, since {@link detectInstallation}
 * does the network and file system work upstream, so it can be unit-tested
 * against synthetic manifests.
 *
 * A package is treated as multi-component ("monorepo") when its manifest registers
 * more than one element. Each component imports from the package entry point that
 * exports its class ({@link entryPointFor}); an element no entry point exports is
 * taken to be internal and is left out, as long as some other class in the
 * package matched. Each one left out is listed in `unexported`.
 * When the package's entry points are unknown, or none exports any of its
 * classes, a standalone package imports from its root and a multi-component
 * package from `<pkg>/<tag>`.
 *
 * A tag registered by more than one installed package (the legacy standalone vs
 * `auro-formkit` monorepo overlap) is **grounded once**, from the first package
 * detected. Every colliding package is recorded in `duplicates` so the command
 * warns which packages the tag came from, and each later package's import path
 * is kept on the winner as `alsoShippedBy`. Detection follows the installed
 * order, so the winner is deterministic.
 */
export function resolveComponents(
  installed: readonly InstalledComponent[],
): ResolveResult {
  const components: ResolvedComponent[] = [];
  // tag -> the packages that register it, insertion-ordered, for duplicate
  // detection. A package appears at most once per tag.
  const owningPackages = new Map<string, string[]>();
  // Tags already emitted to `components`, so a duplicate tag is grounded once.
  const grounded = new Map<string, ResolvedComponent>();
  const unexported: UnexportedElements[] = [];

  for (const { pkg, version, manifest, entryPoints } of installed) {
    const elements = registeredElements(manifest);
    // The import shape is per-package: >1 registered element means the package
    // ships per-component subpath exports (an aggregated monorepo CEM).
    const isMonorepo = elements.length > 1;
    const exportsOf = moduleExportsByElement(manifest);
    const entries = new Map(
      elements.map((declaration) => [
        declaration,
        entryPoints ? entryPointFor(entryPoints, declaration.name) : undefined,
      ]),
    );
    // When the package's entry points export some of its classes but not this
    // one, the element is taken to be internal (such as formkit 6.1's
    // `auro-bibtemplate`, which a parent registers): no consumer can import or
    // register it, so it is not grounded. The same happens when the reader
    // misses the class (a bare-specifier `export *`, a `typesVersions` redirect,
    // a class exported under another name), so each one is reported in
    // `unexported`. A package none of whose classes match keeps the fallback
    // paths, so a package whose declarations can't be read loses no component.
    const hasPublicEntries = [...entries.values()].some(Boolean);
    const leftOut: string[] = [];
    for (const declaration of elements) {
      const tagName = declaration.tagName as string;
      const entry = entries.get(declaration);
      if (hasPublicEntries && !entry) {
        leftOut.push(tagName);
        continue;
      }

      // Record every package that registers this tag (for the dedupe warning),
      // before deciding whether to ground it.
      const owners = owningPackages.get(tagName);
      if (owners) {
        if (!owners.includes(pkg)) {
          owners.push(pkg);
        }
      } else {
        owningPackages.set(tagName, [pkg]);
      }

      const importPath = entry
        ? specifierFor(pkg, entry.subpath)
        : isMonorepo
          ? `${pkg}/${tagName}`
          : pkg;

      // Ground each canonical tag exactly once: the first package to register it
      // wins. A later package's registration is flagged as a duplicate (above),
      // never grounded a second time, but its import path is kept on the winner
      // so an import through that package still counts as using the component.
      const winner = grounded.get(tagName);
      if (winner) {
        if (winner.pkg !== pkg) {
          winner.alsoShippedBy = [
            ...(winner.alsoShippedBy ?? []),
            { pkg, importPath },
          ];
        }
        continue;
      }
      const component: ResolvedComponent = {
        pkg,
        version,
        tagName,
        declaration,
        importPath,
        isMonorepo,
        moduleExports: entry ? entry.names : exportsOf.get(declaration),
      };
      grounded.set(tagName, component);
      components.push(component);
    }
    if (leftOut.length > 0) {
      unexported.push({ pkg, tagNames: leftOut });
    }
  }

  const duplicates: DuplicateTag[] = [];
  for (const [tagName, packages] of owningPackages) {
    if (packages.length > 1) {
      duplicates.push({ tagName, packages });
    }
  }

  return { components, duplicates, unexported };
}

/**
 * Detect the installed Auro packages in the current project and normalise them
 * into a {@link ResolveResult}, plus the packages installed at a version that
 * ships no manifest (reported, never grounded). Delegates detection to
 * {@link detectInstallation} (local-only, version-pinned) and normalisation to
 * {@link resolveComponents}. Pass an explicit package set to scope the scan;
 * defaults to the curated candidate list.
 */
export async function resolveInstalled(
  packages?: readonly string[],
): Promise<ResolveResult & { withoutManifest: InstalledWithoutManifest[] }> {
  const { installed, withoutManifest } = await detectInstallation(packages);
  return { ...resolveComponents(installed), withoutManifest };
}
