/**
 * Lowercase JS type words in a manifest (discussion #665, AB#1691563).
 *
 * Real manifests write some types as `array` and `function`, which are not
 * TypeScript types. The JSX and Svelte tools paste a manifest's `type.text` into
 * the generated file verbatim, so `auro init` wrote `Cannot find name 'array'`
 * (14 times for the formkit manifest, plus `function`). `skipLibCheck` hid it for
 * most projects; a project that checks its dependencies' declarations got Auro
 * errors it could not fix. `withNormalizedTypeNames` rewrites them before the
 * tools run.
 *
 * Also covers the Svelte artifact's dependency on a global `JSX` namespace, which
 * Svelte 5 does not provide: it must compile with no such shim.
 */

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import path from "node:path";
import { test } from "node:test";
import { buildJsxTypes } from "../src/init/editors/jsxTypes.ts";
import { withNormalizedTypeNames } from "../src/init/editors/manifest.ts";
import { buildSvelteTypes } from "../src/init/editors/svelteTypes.ts";
import type { ResolvedComponent } from "../src/init/resolver.ts";
import type { Manifest } from "../src/utils/cem.ts";
import { tempCwd } from "./support.ts";

const require = createRequire(import.meta.url);
/** The project's own pinned `tsc` entry — no global/PATH dependency. */
const TSC = require.resolve("typescript/bin/tsc");

const LISTS: ResolvedComponent = {
  pkg: "@aurodesignsystem/auro-lists",
  version: "1.0.0",
  tagName: "auro-lists",
  importPath: "@aurodesignsystem/auro-lists",
  isMonorepo: false,
  declaration: {
    kind: "class",
    name: "AuroLists",
    tagName: "auro-lists",
    customElement: true,
    description: "Attributes typed with lowercase JS type words.",
    superclass: { name: "LitElement" },
    attributes: [
      {
        name: "items",
        fieldName: "items",
        description: "Items.",
        type: { text: "array" },
      },
      {
        name: "typed",
        fieldName: "typed",
        description: "Typed items.",
        type: { text: "array<string>" },
      },
      {
        name: "onpick",
        fieldName: "onpick",
        description: "A callback.",
        type: { text: "function" },
      },
      {
        name: "mixed",
        fieldName: "mixed",
        description: "Either.",
        type: { text: "string | array" },
      },
      {
        name: "mode",
        fieldName: "mode",
        description: "Keeps its quoted words.",
        type: { text: '"array" | "function"' },
      },
      {
        name: "mixedfn",
        fieldName: "mixedFn",
        description: "A string or a function.",
        type: { text: "string | function" },
      },
      {
        name: "nullablefn",
        fieldName: "nullableFn",
        description: "A function or null.",
        type: { text: "function | null" },
      },
      {
        name: "fnlist",
        fieldName: "fnList",
        description: "Functions.",
        type: { text: "function[]" },
      },
    ],
    slots: [],
    events: [
      {
        name: "listed",
        description: "Fires with a list.",
        type: { text: "CustomEvent<array>" },
      },
    ],
  },
};

test("withNormalizedTypeNames rewrites lowercase type words and nothing else", () => {
  const cases: Array<[string, string]> = [
    ["array", "any[]"],
    ["array<string>", "Array<string>"],
    ["Map<string, array>", "Map<string, any[]>"],
    ["function", "((...args: any[]) => any)"],
    // Parenthesized: unparenthesized it is a syntax error in a union, and swallows
    // what follows it.
    ["string | function", "string | ((...args: any[]) => any)"],
    ["function | null", "((...args: any[]) => any) | null"],
    ["function[]", "((...args: any[]) => any)[]"],
    ["string | array", "string | any[]"],
    // Left alone: quoted words, object keys, and method names.
    ['"array" | "function"', '"array" | "function"'],
    [
      "{ function: string; array?: number }",
      "{ function: string; array?: number }",
    ],
    ["{ array(): void }", "{ array(): void }"],
    ["{ array<T>(x: T): void }", "{ array<T>(x: T): void }"],
    ["string[]", "string[]"],
  ];
  const manifest: Manifest = {
    modules: [
      {
        declarations: [
          {
            name: "X",
            attributes: [
              ...cases.map(([text], i) => ({ name: `a${i}`, type: { text } })),
              { name: "notype" },
            ],
            members: [{ kind: "field", name: "m", type: { text: "array" } }],
            events: [{ name: "ev", type: { text: "CustomEvent<array>" } }],
          },
        ],
      },
    ],
  };
  const out = withNormalizedTypeNames(manifest);
  const decl = out.modules?.[0].declarations?.[0];
  assert.deepEqual(
    decl?.attributes?.map((a) => a.type?.text),
    [...cases.map(([, expected]) => expected), undefined],
  );
  assert.equal(decl?.members?.[0].type?.text, "any[]");
  assert.equal(decl?.events?.[0].type?.text, "CustomEvent<any[]>");
  // The input is not mutated.
  assert.equal(
    manifest.modules?.[0].declarations?.[0].attributes?.[0].type?.text,
    "array",
  );
});

/** Compile `files` with strict tsc and `skipLibCheck: false`, so an error inside the
 * generated artifact itself fails the test. */
async function compileStrict(
  t: import("node:test").TestContext,
  files: Record<string, string>,
  include: string[],
): Promise<void> {
  const cwd = await tempCwd(t);
  for (const [name, contents] of Object.entries(files)) {
    await mkdir(path.join(cwd, path.dirname(name)), { recursive: true });
    await writeFile(path.join(cwd, name), contents);
  }
  await writeFile(
    path.join(cwd, "tsconfig.json"),
    JSON.stringify({
      compilerOptions: {
        noEmit: true,
        strict: true,
        skipLibCheck: false,
        target: "ES2020",
        module: "ESNext",
        moduleResolution: "bundler",
        baseUrl: ".",
        paths: { "@aurodesignsystem/auro-lists": ["./stubs/auro-lists.d.ts"] },
        lib: ["ES2020", "DOM"],
        types: [],
      },
      include,
    }),
  );
  try {
    execFileSync(process.execPath, [TSC, "-p", "tsconfig.json"], {
      cwd,
      stdio: "pipe",
    });
  } catch (error) {
    const e = error as { stdout?: Buffer; stderr?: Buffer };
    assert.fail(
      `tsc rejected the generated file:\n${e.stdout?.toString() ?? ""}${e.stderr?.toString() ?? ""}`,
    );
  }
}

const LISTS_STUB = "export declare class AuroLists extends HTMLElement {}\n";
const TAGS = new Map([["auro-lists", "myapp-lists"]]);

test("the JSX artifact has no type errors of its own when the manifest uses array and function", async (t) => {
  const jsx = buildJsxTypes([LISTS], TAGS);
  await compileStrict(
    t,
    { [jsx.filename]: jsx.contents, "stubs/auro-lists.d.ts": LISTS_STUB },
    [jsx.filename, "stubs/auro-lists.d.ts"],
  );
  assert.doesNotMatch(jsx.contents, /\?: array\b|: function\b|<array>/u);
  assert.match(jsx.contents, /"?items"?\?: any\[\];/u);
  assert.match(
    jsx.contents,
    /"?onpick"?\?: \(?\(\.\.\.args: any\[\]\) => any\)?;/u,
  );
  // A union of a function and a string is valid TypeScript (generation used to fail on it).
  assert.match(
    jsx.contents,
    /"?mixed[Ff]n"?\?: string \| \(\(\.\.\.args: any\[\]\) => any\);/u,
  );
  assert.match(
    jsx.contents,
    /"onlisted"\?: \(e: CustomEvent<any\[\]>\) => void;/u,
  );
});

test("the Svelte artifact has no type errors of its own, and needs no global JSX namespace", async (t) => {
  const svelte = buildSvelteTypes([LISTS], TAGS);
  // No JSX shim is supplied: Svelte 5 has no global JSX namespace.
  await compileStrict(t, { [svelte.filename]: svelte.contents }, [
    svelte.filename,
  ]);
  assert.doesNotMatch(svelte.contents, /JSX\./u);
  assert.match(svelte.contents, /"?items"?\?: any\[\];/u);
});
