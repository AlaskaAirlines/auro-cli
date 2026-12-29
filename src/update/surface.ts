/**
 * Read a published package folder into an `ApiDescription`: its
 * `custom-elements.json` (or nothing, for pre-auro-cli releases) plus its package
 * surface — files, `exports`, and the root module's named exports. The surface
 * covers what the manifest doesn't describe: deep imports, file paths and
 * functions like `registerComponent`.
 */

import { existsSync } from "node:fs";
import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import {
  type ApiDescription,
  type CemManifest,
  type PackageSurface,
  type RootExport,
  readCem,
} from "./api-model.ts";

async function listFiles(dir: string, prefix = ""): Promise<string[]> {
  const files: string[] = [];
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const relative = prefix ? `${prefix}/${entry.name}` : entry.name;
    if (entry.isDirectory()) {
      if (entry.name !== "node_modules") {
        files.push(...(await listFiles(path.join(dir, entry.name), relative)));
      }
    } else {
      files.push(relative);
    }
  }
  return files.sort();
}

/** Named exports of an ES module's source (handles minified `export{a as b}`). */
export function namedExports(source: string): string[] {
  const names = new Set<string>();
  for (const match of source.matchAll(/export\s*\{([^}]*)\}/gu)) {
    for (const part of match[1].split(",")) {
      const name = part
        .trim()
        .split(/\s+as\s+/u)
        .pop()
        ?.trim();
      if (name && name !== "default") {
        names.add(name);
      }
    }
  }
  for (const match of source.matchAll(
    /export\s+(?:async\s+)?(?:function\*?|const|let|var|class)\s+([A-Za-z_$][\w$]*)/gu,
  )) {
    names.add(match[1]);
  }
  return [...names].sort();
}

const CONDITIONS = ["browser", "import", "module", "default"];

function pickTarget(target: unknown): string | undefined {
  if (typeof target === "string") {
    return target;
  }
  if (Array.isArray(target)) {
    for (const item of target) {
      const picked = pickTarget(item);
      if (picked) {
        return picked;
      }
    }
    return undefined;
  }
  if (target && typeof target === "object") {
    const map = target as Record<string, unknown>;
    for (const condition of CONDITIONS) {
      if (condition in map) {
        const picked = pickTarget(map[condition]);
        if (picked) {
          return picked;
        }
      }
    }
  }
  return undefined;
}

function exportsMap(exports: unknown): Record<string, unknown> {
  if (
    exports &&
    typeof exports === "object" &&
    !Array.isArray(exports) &&
    Object.keys(exports).every((key) => key.startsWith("."))
  ) {
    return exports as Record<string, unknown>;
  }
  return { ".": exports };
}

function stripDot(file: string): string {
  return file.replace(/^\.\//u, "");
}

/**
 * The published file a package subpath (`.` or `./x`) loads, honouring
 * `exports` the way Node and bundlers do. `undefined` when it won't resolve.
 */
export function resolveSubpath(
  surface: PackageSurface,
  subpath: string,
): string | undefined {
  const files = new Set(surface.files);
  const exists = (file: string) => (files.has(file) ? file : undefined);
  if (surface.exports !== undefined) {
    const map = exportsMap(surface.exports);
    let target: string | undefined;
    if (subpath in map) {
      target = pickTarget(map[subpath]);
    } else {
      for (const [key, value] of Object.entries(map)) {
        const star = key.indexOf("*");
        if (star < 0) {
          continue;
        }
        const head = key.slice(0, star);
        const tail = key.slice(star + 1);
        if (
          subpath.startsWith(head) &&
          subpath.endsWith(tail) &&
          subpath.length >= key.length - 1
        ) {
          const middle = subpath.slice(
            head.length,
            subpath.length - tail.length,
          );
          target = pickTarget(value)?.replace("*", middle);
          break;
        }
      }
    }
    return target ? exists(stripDot(target)) : undefined;
  }
  if (subpath === ".") {
    const main = stripDot(surface.main ?? "index.js");
    return exists(main) ?? exists(`${main}.js`) ?? exists(`${main}/index.js`);
  }
  const file = stripDot(subpath);
  return exists(file) ?? exists(`${file}.js`) ?? exists(`${file}/index.js`);
}

export async function readSurface(
  dir: string,
  cemFunctions: RootExport[] = [],
): Promise<PackageSurface> {
  const pkg = JSON.parse(
    await readFile(path.join(dir, "package.json"), "utf8"),
  );
  const surface: PackageSurface = {
    main: pkg.main,
    exports: pkg.exports,
    files: await listFiles(dir),
    rootExports: [],
  };
  const root = resolveSubpath(surface, ".");
  if (root) {
    const deprecations = new Map(cemFunctions.map((fn) => [fn.name, fn]));
    surface.rootExports = namedExports(
      await readFile(path.join(dir, root), "utf8"),
    ).map((name) => ({ name, deprecated: deprecations.get(name)?.deprecated }));
  }
  return surface;
}

export async function loadApiDescription(
  dir: string,
  version: string,
): Promise<ApiDescription> {
  const cemFile = path.join(dir, "custom-elements.json");
  if (existsSync(cemFile)) {
    const manifest = JSON.parse(await readFile(cemFile, "utf8")) as CemManifest;
    const { elements, functions } = readCem(manifest);
    if (elements.length) {
      return {
        version,
        source: "cem",
        elements,
        surface: await readSurface(dir, functions),
      };
    }
  }
  // No manifest: the package predates the auro-cli toolchain. `auro init`
  // can't ground it either, so `update` doesn't support it (scope decision:
  // update runs only after `auro init`, on manifest-shipping versions).
  return {
    version,
    source: "none",
    elements: [],
    surface: await readSurface(dir),
  };
}
