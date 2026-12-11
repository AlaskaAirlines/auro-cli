/**
 * Two things the generated types give an app with no setup of its own:
 *
 * - **Solid.** Solid type-checks TSX against the `JSX` namespace in
 *   `solid-js/jsx-runtime`. The JSX tool only augments `solid-js`, which
 *   re-exports that namespace rather than declaring it, so every Auro tag was an
 *   unknown element until the app added a `solid-js/jsx-runtime` augmentation
 *   itself. The stub package below has the same layout as `solid-js` 1.9: `JSX`
 *   is declared in `types/jsx.d.ts` (the `./jsx-runtime` types) and only
 *   re-exported from `types/index.d.ts`.
 * - **`HTMLElementTagNameMap`.** `document.querySelector("myapp-button")` returns
 *   the component class, from `auro-types/auro-elements.d.ts`. It's compiled
 *   here next to the JSX and Svelte files, as a project with both has them.
 *
 * Each compile runs the project's own `tsc` with `skipLibCheck: false`, offline.
 */

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import path from "node:path";
import { test } from "node:test";
import { buildElementTypes } from "../src/init/editors/elementTypes.ts";
import { buildJsxTypes } from "../src/init/editors/jsxTypes.ts";
import { ELEMENT_TYPES_PATH } from "../src/init/editors/layout.ts";
import { buildSvelteTypes } from "../src/init/editors/svelteTypes.ts";
import { BUTTON, COMPONENTS, INPUT, RESOLVED_TAGS } from "./support.editors.ts";
import { tempCwd } from "./support.ts";

const require = createRequire(import.meta.url);
const TSC = require.resolve("typescript/bin/tsc");

/** Class stubs with a distinct member each, so one isn't assignable to the other. */
const STUBS: Record<string, string> = {
  "stubs/auro-button.d.ts":
    "export declare class AuroButton extends HTMLElement { variant: string; }\n",
  "stubs/auro-input.d.ts":
    "export declare class AuroInput extends HTMLElement { required: boolean; }\n",
};

const PATHS = {
  "@aurodesignsystem/auro-button": ["./stubs/auro-button.d.ts"],
  "@aurodesignsystem/auro-formkit/auro-input/class": [
    "./stubs/auro-input.d.ts",
  ],
};

/** Write `files` under `cwd`, creating directories as needed. */
async function writeFiles(
  cwd: string,
  files: Record<string, string>,
): Promise<void> {
  for (const [name, contents] of Object.entries(files)) {
    await mkdir(path.join(cwd, path.dirname(name)), { recursive: true });
    await writeFile(path.join(cwd, name), contents, "utf-8");
  }
}

/** Run `tsc -p tsconfig.json` in `cwd`; fail the test with its output on errors. */
function compile(cwd: string, what: string): void {
  try {
    execFileSync(process.execPath, [TSC, "-p", "tsconfig.json"], {
      cwd,
      stdio: "pipe",
    });
  } catch (error) {
    const e = error as { stdout?: Buffer; stderr?: Buffer };
    assert.fail(
      `tsc rejected ${what}:\n${e.stdout?.toString() ?? ""}${e.stderr?.toString() ?? ""}`,
    );
  }
}

/** A minimal `solid-js` with the real package's `JSX` layout. */
const SOLID_STUB: Record<string, string> = {
  "node_modules/solid-js/package.json": JSON.stringify({
    name: "solid-js",
    version: "1.9.0",
    exports: {
      ".": { types: "./types/index.d.ts" },
      "./jsx-runtime": { types: "./types/jsx.d.ts" },
    },
  }),
  "node_modules/solid-js/types/jsx.d.ts": `export namespace JSX {
  type Element = Node | string | number | boolean | null | undefined;
  interface ElementChildrenAttribute { children: {} }
  interface IntrinsicElements { div: { children?: Element } }
}
`,
  "node_modules/solid-js/types/index.d.ts": `import type { JSX } from "./jsx.js";
export type { JSX };
`,
};

test("Solid recognizes the Auro tags with no setup in the app", async (t) => {
  const cwd = await tempCwd(t);
  const artifact = buildJsxTypes(COMPONENTS, RESOLVED_TAGS);
  await writeFiles(cwd, {
    ...SOLID_STUB,
    ...STUBS,
    [artifact.filename]: artifact.contents,
    "app.tsx": `export const ok = () => <myapp-button variant="primary">Save</myapp-button>;
export const field = () => <legacy-input required />;
// @ts-expect-error -- not one of the button's variants
export const badVariant = () => <myapp-button variant="huge" />;
// @ts-expect-error -- this project registers the button as myapp-button
export const unregistered = () => <auro-button />;
`,
    "tsconfig.json": JSON.stringify({
      compilerOptions: {
        noEmit: true,
        skipLibCheck: false,
        strict: true,
        target: "ES2020",
        module: "ESNext",
        moduleResolution: "bundler",
        jsx: "preserve",
        jsxImportSource: "solid-js",
        baseUrl: ".",
        paths: PATHS,
        lib: ["ES2020", "DOM"],
        types: [],
      },
      include: [artifact.filename, "stubs/*.d.ts", "app.tsx"],
    }),
  });
  compile(cwd, "a Solid app using the generated JSX types");
});

test("the JSX types add the tags to solid-js/jsx-runtime once, after solid-js", () => {
  const { contents } = buildJsxTypes([BUTTON], RESOLVED_TAGS);
  const solid = contents.indexOf('declare module "solid-js" {');
  const runtime = contents.indexOf('declare module "solid-js/jsx-runtime" {');
  assert.ok(solid !== -1 && runtime > solid);
  assert.equal(contents.split("solid-js/jsx-runtime").length, 2, "one block");
  assert.match(
    contents.slice(runtime),
    /^declare module "solid-js\/jsx-runtime" \{\n {2}namespace JSX \{\n {4}interface IntrinsicElements extends CustomElementsSolidJs \{\}\n {2}\}\n\}\n/u,
  );
});

test("querySelector and createElement return the class for each registered tag", async (t) => {
  const cwd = await tempCwd(t);
  const elements = buildElementTypes(COMPONENTS, RESOLVED_TAGS);
  assert.ok(elements, "expected element types");
  const jsx = buildJsxTypes(COMPONENTS, RESOLVED_TAGS);
  const svelte = buildSvelteTypes(COMPONENTS, RESOLVED_TAGS);
  await writeFiles(cwd, {
    ...STUBS,
    [elements.filename]: elements.contents,
    [jsx.filename]: jsx.contents,
    [svelte.filename]: svelte.contents,
    // svelte2tsx's global JSX namespace, which the Svelte file refers to.
    "stubs/jsx-shim.d.ts":
      "declare namespace JSX {\n  type Element = unknown;\n  interface CSSProperties {}\n}\n",
    // Each result is read with no type annotation on the call: querySelector's
    // generic overload would otherwise infer any element type from the target.
    "app.ts": `const button = document.querySelector("myapp-button");
const input = document.querySelector("legacy-input");
const created = document.createElement("myapp-button");
export const variant: string | undefined = button?.variant;
export const required: boolean | undefined = input?.required;
export const createdVariant: string = created.variant;
// @ts-expect-error -- legacy-input is an AuroInput, which has no variant
export const wrong = input?.variant;
const unregistered = document.querySelector("auro-button");
// @ts-expect-error -- the default tag isn't registered, so it's a plain Element
export const plain = unregistered?.variant;
`,
    "tsconfig.json": JSON.stringify({
      compilerOptions: {
        noEmit: true,
        skipLibCheck: false,
        strict: true,
        target: "ES2020",
        module: "ESNext",
        moduleResolution: "bundler",
        baseUrl: ".",
        paths: PATHS,
        lib: ["ES2020", "DOM"],
        types: [],
      },
      include: [
        elements.filename,
        jsx.filename,
        svelte.filename,
        "stubs/*.d.ts",
        "app.ts",
      ],
    }),
  });
  compile(cwd, "an app using the generated HTMLElementTagNameMap");
});

test("the JSX and Svelte types stay free of the element map", () => {
  // The Svelte types are self-contained, with no package imports; the map lives
  // in its own file.
  for (const { contents } of [
    buildJsxTypes(COMPONENTS, RESOLVED_TAGS),
    buildSvelteTypes(COMPONENTS, RESOLVED_TAGS),
  ]) {
    assert.ok(!contents.includes("HTMLElementTagNameMap"));
  }
});

test("buildElementTypes writes auro-types/auro-elements.d.ts with one entry per registered tag", () => {
  const artifact = buildElementTypes(COMPONENTS, RESOLVED_TAGS);
  assert.ok(artifact);
  assert.equal(artifact.filename, ELEMENT_TYPES_PATH);
  assert.equal(ELEMENT_TYPES_PATH, "auro-types/auro-elements.d.ts");
  assert.match(
    artifact.contents,
    /export \{\};\n\ndeclare global \{\n {2}interface HTMLElementTagNameMap \{\n {4}"myapp-button": import\("@aurodesignsystem\/auro-button"\)\.AuroButton;\n {4}"legacy-input": import\("@aurodesignsystem\/auro-formkit\/auro-input\/class"\)\.AuroInput;\n {2}\}\n\}\n$/u,
  );
});

test("buildElementTypes skips a class its import path doesn't export", () => {
  const artifact = buildElementTypes(
    [BUTTON, { ...INPUT, moduleExports: ["somethingElse"] }],
    RESOLVED_TAGS,
  );
  assert.ok(artifact?.contents.includes('"myapp-button"'));
  assert.ok(!artifact?.contents.includes("legacy-input"));
});

test("buildElementTypes uses the default tag when none is registered, and returns null with nothing to declare", () => {
  assert.match(
    buildElementTypes([BUTTON], new Map())?.contents ?? "",
    /"auro-button": import\("@aurodesignsystem\/auro-button"\)\.AuroButton;/u,
  );
  assert.equal(buildElementTypes([], RESOLVED_TAGS), null);
  assert.equal(
    buildElementTypes([{ ...BUTTON, moduleExports: [] }], RESOLVED_TAGS),
    null,
  );
});
