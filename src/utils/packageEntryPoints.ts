/**
 * Read where an installed package actually provides its code: each public
 * subpath in its `package.json` `exports` map, and the names that subpath's type
 * declarations export. `auro init` uses this to import each component from a
 * path the package really exports, instead of guessing one from the tag name
 * (`auro-formkit` exports `./auro-checkbox/class`, not `./auro-checkbox-group`;
 * `auro-icon` exports `.` and `./class`, not `./auro-alaska`).
 *
 * Reads only the local install, and never outside the package directory.
 */

import { readFileSync, statSync } from "node:fs";
import path from "node:path";
import ts from "typescript";

/** One public subpath of a package and the names its type declarations export. */
export interface PackageEntryPoint {
  /** The `exports` key: `.` for the package root, else `./<subpath>`. */
  subpath: string;
  /** Every name the subpath's `.d.ts` exports, following relative re-exports. */
  names: string[];
}

/** Conditions tried, in order, when an export target has no `types` condition. */
const RUNTIME_CONDITIONS = ["import", "module", "default", "node", "require"];

/**
 * How deeply nested conditions are followed. Real packages nest two or three
 * levels (`node` → `import` → `types`); the limit only stops a malformed or
 * hostile `exports` map from exhausting the stack.
 */
const MAX_CONDITION_DEPTH = 16;

/**
 * Whether an `exports` key is safe to write into generated source as part of a
 * module specifier: `.` or `./` followed by `/`-separated segments of letters,
 * digits, and `@ . _ ~ + -`, with no `.` or `..` segment. A key with quotes,
 * spaces, or newlines would otherwise reach the generated `import` lines.
 */
export function isSafeSubpath(key: string): boolean {
  return (
    key === "." ||
    (key.startsWith("./") &&
      key
        .slice(2)
        .split("/")
        .every(
          (segment) =>
            /^[\w@.~+-]+$/u.test(segment) &&
            segment !== "." &&
            segment !== "..",
        ))
  );
}

/**
 * Whether `child` resolves to `parent` itself or a path nested inside it — keeps
 * every read confined to the package directory.
 */
function isInside(parent: string, child: string): boolean {
  const rel = path.relative(parent, child);
  return rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel));
}

/**
 * The declaration file for a module path: the path itself when it is a `.d.ts`,
 * else the sibling declaration (`x.js` → `x.d.ts`), else `<path>.d.ts` or
 * `<path>/index.d.ts`. Undefined when none exists inside the package.
 */
function declarationFileFor(
  pkgDir: string,
  modulePath: string,
): string | undefined {
  const candidates: string[] = [];
  if (/\.d\.[cm]?ts$/u.test(modulePath)) {
    candidates.push(modulePath);
  } else {
    const ext = path.extname(modulePath);
    const base = ext ? modulePath.slice(0, -ext.length) : modulePath;
    if (ext === ".mjs") {
      candidates.push(`${base}.d.mts`);
    } else if (ext === ".cjs") {
      candidates.push(`${base}.d.cts`);
    }
    candidates.push(
      `${base}.d.ts`,
      `${modulePath}.d.ts`,
      path.join(modulePath, "index.d.ts"),
    );
  }
  return candidates.find((file) => isInside(pkgDir, file) && isFile(file));
}

/** Whether `file` exists and is a regular file. */
function isFile(file: string): boolean {
  try {
    return statSync(file).isFile();
  } catch {
    return false;
  }
}

/**
 * The declaration file an `exports` target points at: its `types` condition
 * when it has one, else the declaration beside its runtime file. Conditions
 * nested deeper than {@link MAX_CONDITION_DEPTH} are not followed.
 */
function typesFileForTarget(
  pkgDir: string,
  target: unknown,
  depth = 0,
): string | undefined {
  if (depth > MAX_CONDITION_DEPTH) {
    return undefined;
  }
  if (typeof target === "string") {
    return target.includes("*")
      ? undefined
      : declarationFileFor(pkgDir, path.resolve(pkgDir, target));
  }
  if (Array.isArray(target)) {
    for (const entry of target) {
      const file = typesFileForTarget(pkgDir, entry, depth + 1);
      if (file) {
        return file;
      }
    }
    return undefined;
  }
  if (target && typeof target === "object") {
    const conditions = target as Record<string, unknown>;
    const ordered = [
      "types",
      ...RUNTIME_CONDITIONS,
      ...Object.keys(conditions).filter(
        (key) => key !== "types" && !RUNTIME_CONDITIONS.includes(key),
      ),
    ];
    for (const key of ordered) {
      if (key in conditions) {
        const file = typesFileForTarget(pkgDir, conditions[key], depth + 1);
        if (file) {
          return file;
        }
      }
    }
  }
  return undefined;
}

/**
 * Every name a declaration file exports: its exported declarations, its
 * `export { … }` lists, and, for a relative `export * from "…"`, the names of
 * the module it re-exports. A default export is not named, so it is left out.
 */
export function exportedNames(
  pkgDir: string,
  file: string,
  seen: Set<string> = new Set(),
): Set<string> {
  const names = new Set<string>();
  if (seen.has(file)) {
    return names;
  }
  seen.add(file);

  let text: string;
  try {
    text = readFileSync(file, "utf-8");
  } catch {
    return names;
  }
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest);

  for (const statement of source.statements) {
    if (ts.isExportDeclaration(statement)) {
      const clause = statement.exportClause;
      if (clause && ts.isNamedExports(clause)) {
        for (const element of clause.elements) {
          names.add(element.name.text);
        }
      } else if (clause && ts.isNamespaceExport(clause)) {
        names.add(clause.name.text);
      } else if (
        !clause &&
        statement.moduleSpecifier &&
        ts.isStringLiteral(statement.moduleSpecifier) &&
        statement.moduleSpecifier.text.startsWith(".")
      ) {
        const target = declarationFileFor(
          pkgDir,
          path.resolve(path.dirname(file), statement.moduleSpecifier.text),
        );
        if (target) {
          for (const name of exportedNames(pkgDir, target, seen)) {
            names.add(name);
          }
        }
      }
      continue;
    }

    const modifiers = ts.canHaveModifiers(statement)
      ? ts.getModifiers(statement)
      : undefined;
    const isExported = modifiers?.some(
      (m) => m.kind === ts.SyntaxKind.ExportKeyword,
    );
    const isDefault = modifiers?.some(
      (m) => m.kind === ts.SyntaxKind.DefaultKeyword,
    );
    if (!isExported || isDefault) {
      continue;
    }
    if (ts.isVariableStatement(statement)) {
      for (const declaration of statement.declarationList.declarations) {
        if (ts.isIdentifier(declaration.name)) {
          names.add(declaration.name.text);
        }
      }
    } else if (
      (ts.isClassDeclaration(statement) ||
        ts.isInterfaceDeclaration(statement) ||
        ts.isTypeAliasDeclaration(statement) ||
        ts.isFunctionDeclaration(statement) ||
        ts.isEnumDeclaration(statement) ||
        ts.isModuleDeclaration(statement)) &&
      statement.name &&
      ts.isIdentifier(statement.name)
    ) {
      names.add(statement.name.text);
    }
  }
  return names;
}

/**
 * The public entry points of the package installed at `pkgDir`, each with the
 * names its type declarations export. Subpaths with a wildcard, with characters
 * that aren't safe in a module specifier (see {@link isSafeSubpath}), or with no
 * declaration file (a readme, a manifest, a demo), are left out.
 *
 * A package with no `exports` map exposes only its root, typed by its `types`
 * (or `typings`) field, else the declaration beside `main`, else `index.d.ts`.
 * Returns undefined when the package's `package.json` can't be read.
 */
export function readPackageEntryPoints(
  pkgDir: string,
): PackageEntryPoint[] | undefined {
  let pkgJson: Record<string, unknown>;
  try {
    pkgJson = JSON.parse(
      readFileSync(path.join(pkgDir, "package.json"), "utf-8"),
    );
  } catch {
    return undefined;
  }

  const targets = new Map<string, unknown>();
  const { exports } = pkgJson;
  if (exports === undefined || exports === null) {
    const typesField = pkgJson.types ?? pkgJson.typings;
    targets.set(
      ".",
      typeof typesField === "string"
        ? typesField
        : typeof pkgJson.main === "string"
          ? pkgJson.main
          : "./index.js",
    );
  } else if (
    typeof exports === "object" &&
    !Array.isArray(exports) &&
    Object.keys(exports).some((key) => key.startsWith("."))
  ) {
    for (const [key, value] of Object.entries(exports)) {
      if (isSafeSubpath(key)) {
        targets.set(key, value);
      }
    }
  } else {
    // `"exports": "./x.js"` or a bare condition object — the root only.
    targets.set(".", exports);
  }

  const entryPoints: PackageEntryPoint[] = [];
  for (const [subpath, target] of targets) {
    const file = typesFileForTarget(pkgDir, target);
    if (file) {
      entryPoints.push({
        subpath,
        names: [...exportedNames(pkgDir, file)],
      });
    }
  }
  return entryPoints;
}
