import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { test } from "node:test";
import { readPackageEntryPoints } from "../src/utils/packageEntryPoints.ts";
import { tempCwd } from "./support.ts";

/** Write `files` (relative path → contents) under `dir`. */
async function writeTree(
  dir: string,
  files: Record<string, string | object>,
): Promise<void> {
  for (const [rel, contents] of Object.entries(files)) {
    const file = path.join(dir, rel);
    await mkdir(path.dirname(file), { recursive: true });
    await writeFile(
      file,
      typeof contents === "string" ? contents : JSON.stringify(contents),
    );
  }
}

test("reads each exports entry's declared names, following relative re-exports", async (t) => {
  const dir = await tempCwd(t);
  await writeTree(dir, {
    "package.json": {
      name: "pkg",
      exports: {
        ".": {
          module: "./dist/registered.js",
          types: "./dist/index.d.ts",
          default: "./dist/registered.js",
        },
        "./class": "./dist/index.js",
        "./readme.md": "./README.md",
        "./demo/*.js": "./demo/*.min.js",
        "./custom-elements.json": "./custom-elements.json",
      },
    },
    "dist/index.d.ts": [
      'export { AuroAlaska } from "./auro-alaska.js";',
      'export * from "./jsx.js";',
      'export * as utils from "./utils.js";',
      "export declare const VERSION: string;",
      "export default class Ignored {}",
      "",
    ].join("\n"),
    "dist/jsx.d.ts": [
      "export type CustomElements = {};",
      'export * from "./index.js";', // a cycle must not loop
      "interface Local {}",
      "",
    ].join("\n"),
    "README.md": "# readme",
    "custom-elements.json": "{}",
  });

  const entries = readPackageEntryPoints(dir);
  assert.deepEqual(
    entries?.map((e) => [e.subpath, [...e.names].sort()]),
    [
      [".", ["AuroAlaska", "CustomElements", "VERSION", "utils"]],
      ["./class", ["AuroAlaska", "CustomElements", "VERSION", "utils"]],
    ],
    "entries without declarations (readme, manifest) and wildcards are skipped",
  );
});

test("a package with no exports map exposes its root, typed by its types field", async (t) => {
  const dir = await tempCwd(t);
  await writeTree(dir, {
    "package.json": { name: "pkg", main: "lib/main.js", types: "types/x.d.ts" },
    "types/x.d.ts": "export declare class AuroLegacy extends HTMLElement {}\n",
  });
  assert.deepEqual(readPackageEntryPoints(dir), [
    { subpath: ".", names: ["AuroLegacy"] },
  ]);
});

test("returns undefined when package.json is missing", async (t) => {
  const dir = await tempCwd(t);
  assert.equal(readPackageEntryPoints(dir), undefined);
});

test("never reads a declaration outside the package directory", async (t) => {
  const root = await tempCwd(t);
  const dir = path.join(root, "pkg");
  await writeTree(root, {
    "outside.d.ts": "export declare class Leaked {}\n",
    "pkg/package.json": { name: "pkg", exports: { ".": "../outside.js" } },
  });
  assert.deepEqual(readPackageEntryPoints(dir), []);
});
