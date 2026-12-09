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

/**
 * The `exports` and declaration shapes that decide which classes an entry point
 * exports. A class the reader misses here is left out of the generated files
 * (see `unexported` in the resolver), so each branch is pinned down.
 */
const ENTRY_POINT_CASES: {
  name: string;
  files: Record<string, string | object>;
  expected: [string, string[]][];
}[] = [
  {
    name: "a bare string exports map is the root",
    files: {
      "package.json": { name: "pkg", exports: "./dist/index.js" },
      "dist/index.d.ts": "export declare class AuroRoot {}\n",
    },
    expected: [[".", ["AuroRoot"]]],
  },
  {
    name: "a bare condition object is the root",
    files: {
      "package.json": { name: "pkg", exports: { import: "./dist/index.js" } },
      "dist/index.d.ts": "export declare class AuroRoot {}\n",
    },
    expected: [[".", ["AuroRoot"]]],
  },
  {
    name: "an array target uses its first entry with declarations",
    files: {
      "package.json": {
        name: "pkg",
        exports: { ".": ["./missing.js", "./dist/index.js"] },
      },
      "dist/index.d.ts": "export declare class AuroArray {}\n",
    },
    expected: [[".", ["AuroArray"]]],
  },
  {
    name: "nested conditions are followed to a types target",
    files: {
      "package.json": {
        name: "pkg",
        exports: {
          ".": { node: { import: { types: "./types/node.d.ts" } } },
        },
      },
      "types/node.d.ts": "export declare class AuroNested {}\n",
    },
    expected: [[".", ["AuroNested"]]],
  },
  {
    name: "an .mjs target is typed by its .d.mts sibling",
    files: {
      "package.json": { name: "pkg", exports: { ".": "./dist/index.mjs" } },
      "dist/index.d.mts": "export declare class AuroEsm {}\n",
    },
    expected: [[".", ["AuroEsm"]]],
  },
  {
    name: "an extensionless target falls back to its index.d.ts",
    files: {
      "package.json": { name: "pkg", exports: { "./x": "./dist/x" } },
      "dist/x/index.d.ts": "export declare class AuroDir {}\n",
    },
    expected: [["./x", ["AuroDir"]]],
  },
  {
    name: "a renamed export is listed under its exported name",
    files: {
      "package.json": { name: "pkg", exports: { ".": "./index.js" } },
      "index.d.ts": [
        "declare class AuroTabWCA {}",
        "export { AuroTabWCA as AuroTab };",
        "",
      ].join("\n"),
    },
    expected: [[".", ["AuroTab"]]],
  },
  {
    name: "type-only exports and every declaration kind are listed",
    files: {
      "package.json": { name: "pkg", exports: { ".": "./index.js" } },
      "index.d.ts": [
        'export type { AuroTypeOnly } from "./other.js";',
        "export declare function auroFn(): void;",
        "export declare enum AuroEnum { A }",
        "export interface AuroInterface {}",
        "export type AuroAlias = string;",
        "export declare namespace AuroNs {}",
        "export declare const a: number, b: number;",
        "",
      ].join("\n"),
    },
    expected: [
      [
        ".",
        [
          "AuroAlias",
          "AuroEnum",
          "AuroInterface",
          "AuroNs",
          "AuroTypeOnly",
          "a",
          "auroFn",
          "b",
        ],
      ],
    ],
  },
  {
    name: "a bare-specifier export * is not followed",
    files: {
      "package.json": { name: "pkg", exports: { ".": "./index.js" } },
      "index.d.ts": [
        'export * from "other-pkg";',
        "export declare class AuroOwn {}",
        "",
      ].join("\n"),
    },
    expected: [[".", ["AuroOwn"]]],
  },
  {
    name: "with no exports map, typings is used when types is absent",
    files: {
      "package.json": { name: "pkg", typings: "lib/t.d.ts" },
      "lib/t.d.ts": "export declare class AuroTypings {}\n",
    },
    expected: [[".", ["AuroTypings"]]],
  },
  {
    name: "with no exports map or types, the declaration beside main is used",
    files: {
      "package.json": { name: "pkg", main: "lib/main.js" },
      "lib/main.d.ts": "export declare class AuroMain {}\n",
    },
    expected: [[".", ["AuroMain"]]],
  },
  {
    name: "with no exports map, types, or main, index.d.ts is used",
    files: {
      "package.json": { name: "pkg" },
      "index.d.ts": "export declare class AuroIndex {}\n",
    },
    expected: [[".", ["AuroIndex"]]],
  },
  {
    name: "an exports key unsafe in a module specifier is left out",
    files: {
      "package.json": {
        name: "pkg",
        exports: {
          ".": "./index.js",
          './x";\nalert(1);//': "./index.js",
          "./a b": "./index.js",
          "./../up": "./index.js",
          "./ok/sub-path_1.2@x": "./index.js",
        },
      },
      "index.d.ts": "export declare class AuroSafe {}\n",
    },
    expected: [
      [".", ["AuroSafe"]],
      ["./ok/sub-path_1.2@x", ["AuroSafe"]],
    ],
  },
  {
    name: "conditions nested past the depth limit are not followed",
    files: {
      // Written as a string: JSON.stringify recurses and overflows the stack
      // on Node 22 and 24 at this depth, while JSON.parse does not.
      "package.json":
        '{"name":"pkg","exports":{"./shallow":{"a":{"b":{"types":"./index.d.ts"}}},"./deep":' +
        '{"c":'.repeat(100_000) +
        '{"types":"./index.d.ts"}' +
        "}".repeat(100_000) +
        "}}",
      "index.d.ts": "export declare class AuroDeep {}\n",
    },
    expected: [["./shallow", ["AuroDeep"]]],
  },
  {
    name: "a root with no declaration file has no entry point",
    files: {
      "package.json": { name: "pkg", exports: { ".": "./dist/index.js" } },
      "dist/index.js": "export class AuroUntyped {}\n",
    },
    expected: [],
  },
];

for (const { name, files, expected } of ENTRY_POINT_CASES) {
  test(`entry points: ${name}`, async (t) => {
    const dir = await tempCwd(t);
    await writeTree(dir, files);
    assert.deepEqual(
      readPackageEntryPoints(dir)?.map((e) => [e.subpath, [...e.names].sort()]),
      expected,
    );
  });
}
