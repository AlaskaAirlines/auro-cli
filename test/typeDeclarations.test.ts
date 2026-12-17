/**
 * The type declarations `auro build` writes to `dist/` from the Custom Elements
 * Manifest ([typeDeclarations.ts](../src/scripts/build/typeDeclarations.ts)).
 *
 * Each test stages a fake component project in a temp folder, with the CLI's
 * own `node_modules` linked in so `lit` resolves, and checks the generated files
 * and that a consumer with `skipLibCheck: false` type-checks them cleanly.
 */

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { access, mkdir, readFile, symlink, writeFile } from "node:fs/promises";
import path from "node:path";
import process from "node:process";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import {
  buildFrameworkTypes,
  type CemManifest,
  componentTypePath,
  publishedModules,
  sourceStem,
  splitTagDeclarations,
} from "../src/scripts/build/frameworkTypes.ts";
import {
  emitTypeDeclarations,
  rootEntryTypes,
} from "../src/scripts/build/typeDeclarations.ts";
import { tempCwd } from "./support.ts";

const CLI_NODE_MODULES = fileURLToPath(
  new URL("../node_modules", import.meta.url),
);

/** `lit` and the packages its types import, linked from the CLI's install. */
const LIT_PACKAGES = [
  "lit",
  "lit-html",
  "lit-element",
  "@lit/reactive-element",
  "@lit-labs/ssr-dom-shim",
];

/** A manifest for one component, its `src/index.js`, and a WCA wrapper. */
function thingManifest() {
  return {
    schemaVersion: "1.0.0",
    modules: [
      {
        kind: "javascript-module",
        path: "src/auro-thing.js",
        declarations: [
          {
            kind: "class",
            name: "AuroThing",
            description: "A thing.",
            customElement: true,
            tagName: "auro-thing",
            members: [
              {
                kind: "field",
                name: "variant",
                privacy: "public",
                description: "The thing's look.",
                type: { text: "'primary' | 'secondary'" },
                attribute: "variant",
              },
              { kind: "field", name: "label", privacy: "public" },
              {
                kind: "field",
                name: "secret",
                privacy: "private",
                type: { text: "string" },
              },
              // Declared by HTMLElement, so not redeclared.
              { kind: "field", name: "hidden", type: { text: "boolean" } },
              // Declared by LitElement, so not redeclared.
              { kind: "method", name: "render" },
              // References a type that doesn't exist, so it's typed as any.
              {
                kind: "field",
                name: "config",
                privacy: "public",
                type: { text: "ThingConfig" },
              },
              {
                kind: "field",
                name: "onDark",
                privacy: "public",
                type: { text: "boolean" },
                deprecated: 'Use `appearance="inverse"` instead.',
              },
              {
                kind: "field",
                name: "count",
                readonly: true,
                return: { type: { text: "number" } },
              },
              {
                kind: "method",
                name: "register",
                static: true,
                parameters: [
                  {
                    name: "name",
                    optional: true,
                    default: '"auro-thing"',
                    type: { text: "string" },
                  },
                ],
              },
              {
                kind: "method",
                name: "reset",
                parameters: [{ name: "{ silent }", type: { text: "object" } }],
                return: { type: { text: "void" } },
              },
            ],
            attributes: [
              {
                name: "variant",
                fieldName: "variant",
                type: { text: "'primary' | 'secondary'" },
              },
            ],
          },
        ],
        exports: [
          {
            kind: "js",
            name: "AuroThing",
            declaration: { name: "AuroThing", module: "src/auro-thing.js" },
          },
        ],
      },
      {
        kind: "javascript-module",
        path: "src/index.js",
        declarations: [],
        exports: [
          {
            kind: "js",
            name: "AuroThing",
            declaration: { name: "AuroThing", module: "src/index.js" },
          },
          {
            kind: "js",
            name: "helper",
            declaration: { name: "helper", module: "src/index.js" },
          },
        ],
      },
      {
        kind: "javascript-module",
        path: "scripts/wca/auro-thing.js",
        declarations: [
          {
            kind: "class",
            name: "AuroThingWCA",
            customElement: true,
            tagName: "auro-thing",
            members: [],
          },
        ],
        exports: [],
      },
    ],
  };
}

async function stageProject(
  cwd: string,
  {
    dependencies = { lit: "^3.0.0" } as Record<string, string>,
    manifest = thingManifest() as unknown,
    packageFields = {} as Record<string, unknown>,
  } = {},
): Promise<void> {
  await writeFile(
    path.join(cwd, "package.json"),
    JSON.stringify({
      name: "@aurodesignsystem/auro-thing",
      dependencies,
      ...packageFields,
    }),
  );
  await writeFile(
    path.join(cwd, "custom-elements.json"),
    JSON.stringify(manifest),
  );
  for (const pkg of LIT_PACKAGES) {
    const link = path.join(cwd, "node_modules", ...pkg.split("/"));
    await mkdir(path.dirname(link), { recursive: true });
    // A junction, not a "dir" symlink, so Windows doesn't need admin rights.
    await symlink(
      path.join(CLI_NODE_MODULES, ...pkg.split("/")),
      link,
      "junction",
    );
  }
}

/** Type-checks a consumer file the way a project with `skipLibCheck: false` would. */
function consumerErrors(cwd: string, source: string): string[] {
  const file = path.join(cwd, "consumer.ts");
  ts.sys.writeFile(file, source);
  const program = ts.createProgram([file], {
    noEmit: true,
    strict: true,
    skipLibCheck: false,
    types: [],
    module: ts.ModuleKind.ESNext,
    moduleResolution: ts.ModuleResolutionKind.Bundler,
    target: ts.ScriptTarget.ES2022,
    lib: ["lib.es2022.d.ts", "lib.dom.d.ts"],
  });
  return ts
    .getPreEmitDiagnostics(program)
    .map((diagnostic) =>
      ts.flattenDiagnosticMessageText(diagnostic.messageText, "\n"),
    );
}

test("index.d.ts re-exports the component class and framework types, with no self re-export", async (t) => {
  const cwd = await tempCwd(t);
  await stageProject(cwd);

  const result = emitTypeDeclarations({ cwd });
  // No exports map or types field, so the root entry isn't registered.d.ts.
  assert.equal(result.tagsOnRegisteredEntry, false);

  const index = await readFile(path.join(cwd, "dist/index.d.ts"), "utf-8");
  assert.equal(
    index,
    [
      'export { AuroThing } from "./auro-thing.js";',
      "export declare const helper: any;",
      'export * from "./custom-element-jsx.js";',
      "",
    ].join("\n"),
  );
});

/** The `package.json` fields of a component whose root entry registers the default tag. */
const REGISTERED_ENTRY = {
  types: "dist/registered.d.ts",
  exports: {
    ".": {
      types: "./dist/registered.d.ts",
      default: "./dist/registered.js",
    },
    "./class": { types: "./dist/index.d.ts", default: "./dist/index.js" },
  },
};

/**
 * A consumer that imports one entry's declarations and uses the default tag in
 * the global JSX namespace, which it declares itself so the namespace exists
 * even when the entry adds nothing to it.
 */
function tagConsumer(entry: string): string {
  return [
    `import { AuroThing } from "${entry}";`,
    "declare global {",
    "  namespace JSX {",
    "    interface IntrinsicElements {",
    "      div: {};",
    "    }",
    "  }",
    "}",
    'export const tag: keyof JSX.IntrinsicElements = "auro-thing";',
    "export type Thing = AuroThing;",
    "",
  ].join("\n");
}

test("when the root entry's types are registered.d.ts, only that entry declares the default tag", async (t) => {
  const cwd = await tempCwd(t);
  await stageProject(cwd, { packageFields: REGISTERED_ENTRY });

  const result = emitTypeDeclarations({ cwd });
  assert.equal(result.tagsOnRegisteredEntry, true);
  assert.equal(result.frameworkTypesError, undefined);

  const jsx = await readFile(
    path.join(cwd, "dist/custom-element-jsx.d.ts"),
    "utf-8",
  );
  assert.doesNotMatch(jsx, /^declare (module|global)\b/m);
  assert.match(jsx, /export type CustomElements\b/);

  const registered = await readFile(
    path.join(cwd, "dist/registered.d.ts"),
    "utf-8",
  );
  assert.match(
    registered,
    /^import type \{ [^}]*\bCustomElements\b[^}]*\} from "\.\/custom-element-jsx\.js";/,
  );
  assert.match(registered, /^export \* from "\.\/index\.js";$/m);
  assert.match(registered, /^declare module 'react' \{/m);
  assert.match(registered, /declare global \{\n {2}namespace svelteHTML \{/);

  // The class entry still exports every type, but adds no tag.
  const index = await readFile(path.join(cwd, "dist/index.d.ts"), "utf-8");
  assert.match(index, /^export \* from "\.\/custom-element-jsx\.js";$/m);
  assert.deepEqual(
    consumerErrors(cwd, tagConsumer("./dist/registered.js")),
    [],
  );
  const classErrors = consumerErrors(cwd, tagConsumer("./dist/index.js"));
  assert.equal(classErrors.length, 1);
  assert.match(classErrors[0], /"auro-thing"/);
  assert.deepEqual(
    consumerErrors(
      cwd,
      'import type { AuroThingProps, CustomElements } from "./dist/index.js";\nexport type T = [AuroThingProps, CustomElements["auro-thing"]];\n',
    ),
    [],
  );
});

test("a root entry given as a string to registered.js takes its types from registered.d.ts", async (t) => {
  const cwd = await tempCwd(t);
  await stageProject(cwd, {
    packageFields: {
      exports: { ".": "./dist/registered.js", "./class": "./dist/index.js" },
    },
  });

  const result = emitTypeDeclarations({ cwd });

  assert.equal(result.tagsOnRegisteredEntry, true);
  assert.ok(result.files.some((file) => file.endsWith("registered.d.ts")));
});

test("when the root entry's types are index.d.ts, index.d.ts keeps declaring the default tag", async (t) => {
  const cwd = await tempCwd(t);
  await stageProject(cwd, {
    packageFields: {
      types: "dist/index.d.ts",
      exports: {
        ".": { types: "./dist/index.d.ts", default: "./dist/registered.js" },
        "./class": { types: "./dist/index.d.ts", default: "./dist/index.js" },
      },
    },
  });

  const result = emitTypeDeclarations({ cwd });

  assert.equal(result.tagsOnRegisteredEntry, false);
  assert.equal(
    result.files.some((file) => file.endsWith("registered.d.ts")),
    false,
  );
  await assert.rejects(
    readFile(path.join(cwd, "dist/registered.d.ts"), "utf-8"),
    { code: "ENOENT" },
  );
  assert.deepEqual(consumerErrors(cwd, tagConsumer("./dist/index.js")), []);
});

/**
 * `package.json` shapes and the declaration file `rootEntryTypes` reads for the
 * root entry, relative to the project, or `undefined` when it names none.
 */
const ROOT_ENTRY_CASES: [
  string,
  Record<string, unknown>,
  string | undefined,
][] = [
  ["no exports map, types field", { types: "dist/a.d.ts" }, "dist/a.d.ts"],
  [
    "no exports map, typings field",
    { typings: "dist/a.d.ts", main: "dist/b.js" },
    "dist/a.d.ts",
  ],
  ["no exports map, main field", { main: "dist/b.js" }, "dist/b.d.ts"],
  ["no exports map, .mjs main", { main: "dist/b.mjs" }, "dist/b.d.mts"],
  ["no exports map, .cjs main", { main: "dist/b.cjs" }, "dist/b.d.cts"],
  [
    "exports: null falls back to the fields",
    { exports: null, types: "dist/a.d.ts" },
    "dist/a.d.ts",
  ],
  ["no entry at all", {}, undefined],
  ["exports as a string", { exports: "./dist/a.js" }, "dist/a.d.ts"],
  [
    "a conditions-only root with types",
    { exports: { types: "./dist/a.d.ts", default: "./dist/b.js" } },
    "dist/a.d.ts",
  ],
  [
    "a conditions-only root with no types",
    { exports: { import: "./dist/b.js", require: "./dist/c.cjs" } },
    "dist/b.d.ts",
  ],
  [
    "nested conditions",
    {
      exports: {
        ".": {
          import: { types: "./dist/a.d.mts", default: "./dist/a.mjs" },
          require: { types: "./dist/a.d.cts", default: "./dist/a.cjs" },
        },
      },
    },
    "dist/a.d.mts",
  ],
  [
    "types wins over an earlier runtime condition",
    {
      exports: {
        ".": { default: "./dist/b.js", types: "./dist/a.d.ts" },
      },
    },
    "dist/a.d.ts",
  ],
  [
    "an array target takes the first entry that resolves",
    {
      exports: {
        ".": [{ worker: "./dist/w.js" }, "./dist/registered.js"],
      },
    },
    "dist/registered.d.ts",
  ],
  [
    "a condition that resolves to nothing falls through to the next",
    {
      exports: {
        ".": { types: { browser: "./x.d.ts" }, default: "./dist/b.js" },
      },
    },
    "dist/b.d.ts",
  ],
  [
    "a wildcard target names no file",
    { exports: { ".": "./dist/*.js" } },
    undefined,
  ],
  [
    "an exports map with no root entry",
    { exports: { "./class": "./dist/index.js" } },
    undefined,
  ],
  [
    "unknown conditions only",
    { exports: { ".": { browser: "./dist/b.js" } } },
    undefined,
  ],
];

for (const [name, fields, expected] of ROOT_ENTRY_CASES) {
  test(`rootEntryTypes: ${name}`, async (t) => {
    const cwd = await tempCwd(t);
    await writeFile(path.join(cwd, "package.json"), JSON.stringify(fields));

    assert.equal(
      rootEntryTypes(cwd),
      expected === undefined ? undefined : path.resolve(cwd, expected),
    );
  });
}

test("rootEntryTypes returns undefined when package.json is missing or invalid", async (t) => {
  const cwd = await tempCwd(t);
  assert.equal(rootEntryTypes(cwd), undefined);

  await writeFile(path.join(cwd, "package.json"), "{ not json");
  assert.equal(rootEntryTypes(cwd), undefined);
});

test("rootEntryTypes stops following conditions nested too deep", async (t) => {
  const cwd = await tempCwd(t);
  let target: unknown = "./dist/registered.js";
  for (let depth = 0; depth < 20; depth++) target = { default: target };
  await writeFile(
    path.join(cwd, "package.json"),
    JSON.stringify({ exports: { ".": target } }),
  );

  assert.equal(rootEntryTypes(cwd), undefined);
});

test("splitTagDeclarations splits the framework types into the types and the tag blocks", () => {
  const frameworkTypes = buildFrameworkTypes(
    thingManifest() as unknown as CemManifest,
  );
  assert.ok(frameworkTypes);

  const split = splitTagDeclarations(frameworkTypes);

  assert.ok(split);
  assert.doesNotMatch(split.types, /^declare (module|global)\b/m);
  assert.match(split.tagDeclarations, /^declare (module|global)\b/);
  assert.ok(split.referencedTypes.includes("CustomElements"));
  assert.ok(split.referencedTypes.includes("SvelteElements"));
  assert.match(split.types, /^export declare namespace SvelteElements \{/m);
  // Nothing is lost or duplicated, only the whitespace between the halves.
  const squash = (text: string) => text.replace(/\s+/g, " ").trim();
  assert.equal(
    squash(`${split.types}\n${split.tagDeclarations}`),
    squash(frameworkTypes),
  );
});

test("splitTagDeclarations returns undefined when there are no tag blocks", () => {
  assert.equal(
    splitTagDeclarations("export type CustomElements = {};\n"),
    undefined,
  );
});

test("the component class extends LitElement and declares its public API from the manifest", async (t) => {
  const cwd = await tempCwd(t);
  await stageProject(cwd);

  const result = emitTypeDeclarations({ cwd });
  const dts = await readFile(path.join(cwd, "dist/auro-thing.d.ts"), "utf-8");

  assert.match(dts, /^import \{ LitElement \} from "lit";/);
  assert.match(dts, /export declare class AuroThing extends LitElement \{/);
  assert.match(
    dts,
    /\* The thing's look\.\n {3}\*\/\n {2}variant: 'primary' \| 'secondary';/,
  );
  assert.match(dts, /\n {2}label: any;/);
  assert.match(
    dts,
    /@deprecated Use `appearance="inverse"` instead\.\n {3}\*\/\n {2}onDark: boolean;/,
  );
  assert.match(dts, /\n {2}readonly count: number;/);
  assert.match(dts, /\n {2}static register\(name\?: string\): any;/);
  assert.match(dts, /\n {2}reset\(arg0: object\): void;/);
  assert.match(dts, /@customElement auro-thing/);

  // Private members and members the base class already declares stay out.
  assert.doesNotMatch(dts, /secret/);
  assert.doesNotMatch(dts, /hidden/);
  assert.doesNotMatch(dts, /render/);

  // A manifest type that doesn't resolve is written as any and reported.
  assert.match(dts, /\n {2}config: any;/);
  assert.deepEqual(result.anyTypes, ["AuroThing.config: ThingConfig"]);
});

test("the framework types import the class from its declaration file and skip the WCA wrappers", async (t) => {
  const cwd = await tempCwd(t);
  await stageProject(cwd);

  emitTypeDeclarations({ cwd });
  const jsx = await readFile(
    path.join(cwd, "dist/custom-element-jsx.d.ts"),
    "utf-8",
  );

  assert.match(jsx, /import type \{ AuroThing \} from "\.\/auro-thing\.js";/);
  assert.doesNotMatch(jsx, /scripts\/wca|AuroThingWCA/);
  assert.doesNotMatch(jsx, /from "\.\/index\.js"/);
  assert.match(jsx, /declare global \{\n {2}namespace svelteHTML \{/);
});

test("a consumer with skipLibCheck: false type-checks the package with no errors", async (t) => {
  const cwd = await tempCwd(t);
  await stageProject(cwd);

  emitTypeDeclarations({ cwd });

  const errors = consumerErrors(
    cwd,
    [
      'import { AuroThing, type AuroThingProps, type CustomElements } from "./dist/index.js";',
      "declare const thing: AuroThing;",
      'thing.variant = "secondary";',
      "const element: HTMLElement = thing;",
      'const props: AuroThingProps = { variant: "primary" };',
      'type Tag = CustomElements["auro-thing"];',
      'AuroThing.register("my-thing");',
      "export { element, props };",
      "export type { Tag };",
      "",
    ].join("\n"),
  );

  assert.deepEqual(errors, []);
});

/**
 * A consumer that sets standard handlers and global attributes on `auro-thing`
 * in Svelte markup and in the JSX element maps Preact and Solid use, and checks
 * that a component attribute keeps its own type and that handlers those
 * frameworks never fire are rejected. Imports the package from
 * `entry`.
 */
function markupConsumer(entry: string): string {
  return [
    `import type { CustomElements, CustomElementsSolidJs } from "${entry}";`,
    'type Svelte = svelteHTML.IntrinsicElements["auro-thing"];',
    "export const svelte: Svelte = {",
    "  onclick: (e: MouseEvent) => e.button,",
    '  "on:click": (e: MouseEvent) => e.button,',
    "  onkeydown: (e: KeyboardEvent) => e.key,",
    '  "aria-label": "Save",',
    "  tabindex: 0,",
    '  role: "button",',
    '  "data-test": "save",',
    "  id: null,",
    '  variant: "secondary",',
    "};",
    "// @ts-expect-error A component attribute keeps its own type.",
    'export const badSvelte: Svelte = { variant: "bogus" };',
    // Svelte accepts the pointer, focusin/focusout, and touch events in both
    // the Svelte 5 property and the Svelte 4 directive form.
    "export const inputSvelte: Svelte[] = [",
    "  { onpointerdown: (e: PointerEvent) => e.pointerId },",
    '  { "on:pointerdown": (e: PointerEvent) => e.pointerId },',
    "  { onpointercancel: (e: PointerEvent) => e.pointerId },",
    "  { ongotpointercapture: (e: PointerEvent) => e.pointerId },",
    '  { "on:lostpointercapture": (e: PointerEvent) => e.pointerId },',
    "  { onfocusin: (e: FocusEvent) => e.relatedTarget },",
    '  { "on:focusout": (e: FocusEvent) => e.relatedTarget },',
    "  { ontouchstart: (e: TouchEvent) => e.touches.length },",
    '  { "on:touchend": (e: TouchEvent) => e.touches.length },',
    "];",
    "export const wrongSvelteEvent: Svelte[] = [",
    "  // @ts-expect-error A pointer handler takes a PointerEvent.",
    "  { onpointerdown: (e: KeyboardEvent) => e.key },",
    "  // @ts-expect-error A touch handler takes a TouchEvent.",
    '  { "on:touchstart": (e: KeyboardEvent) => e.key },',
    "];",
    'type Jsx = CustomElements["auro-thing"];',
    "export const jsx: Jsx = {",
    "  onClick: (e: MouseEvent) => e.button,",
    "  onKeyDown: (e: KeyboardEvent) => e.key,",
    '  "aria-label": "Save",',
    "  tabIndex: 0,",
    '  variant: "primary",',
    "};",
    "// @ts-expect-error A component attribute keeps its own type.",
    'export const badJsx: Jsx = { variant: "bogus" };',
    // Preact and Solid fire `onDblClick` (`dblclick`) on a custom element, and
    // never fire `onDoubleClick` or `onKeyPressed`.
    'type Solid = CustomElementsSolidJs["auro-thing"];',
    "export const dblClick: [Jsx, Solid] = [",
    "  { onDblClick: (e: MouseEvent) => e.button },",
    "  { onDblClick: (e: MouseEvent) => e.button },",
    "];",
    // Both fire the pointer, focusin/focusout, and touch events on a custom
    // element, typed with their native events.
    // Each is a fresh object literal, so an unknown handler is an error.
    "export const inputJsx: Jsx[] = [",
    "  { onPointerDown: (e: PointerEvent) => e.pointerId },",
    "  { onPointerUp: (e: PointerEvent) => e.pointerId },",
    "  { onPointerCancel: (e: PointerEvent) => e.pointerId },",
    "  { onGotPointerCapture: (e: PointerEvent) => e.pointerId },",
    "  { onLostPointerCapture: (e: PointerEvent) => e.pointerId },",
    "  { onFocusIn: (e: FocusEvent) => e.relatedTarget },",
    "  { onFocusOut: (e: FocusEvent) => e.relatedTarget },",
    "  { onTouchStart: (e: TouchEvent) => e.touches.length },",
    "  { onTouchEnd: (e: TouchEvent) => e.touches.length },",
    "];",
    "export const inputSolid: Solid[] = [",
    "  { onPointerDown: (e: PointerEvent) => e.pointerId },",
    "  { onPointerUp: (e: PointerEvent) => e.pointerId },",
    "  { onPointerCancel: (e: PointerEvent) => e.pointerId },",
    "  { onGotPointerCapture: (e: PointerEvent) => e.pointerId },",
    "  { onLostPointerCapture: (e: PointerEvent) => e.pointerId },",
    "  { onFocusIn: (e: FocusEvent) => e.relatedTarget },",
    "  { onFocusOut: (e: FocusEvent) => e.relatedTarget },",
    "  { onTouchStart: (e: TouchEvent) => e.touches.length },",
    "  { onTouchEnd: (e: TouchEvent) => e.touches.length },",
    "];",
    "export const wrongEvent: [Jsx, Solid] = [",
    "  // @ts-expect-error A pointer handler takes a PointerEvent.",
    "  { onPointerDown: (e: KeyboardEvent) => e.key },",
    "  // @ts-expect-error A touch handler takes a TouchEvent.",
    "  { onTouchStart: (e: KeyboardEvent) => e.key },",
    "];",
    "export const deadPreact: Jsx[] = [",
    "  // @ts-expect-error Preact never fires onDoubleClick on a custom element.",
    "  { onDoubleClick: (e: MouseEvent) => e.button },",
    "  // @ts-expect-error There is no keypressed event.",
    "  { onKeyPressed: (e: KeyboardEvent) => e.key },",
    "];",
    "export const deadSolid: Solid[] = [",
    "  // @ts-expect-error Solid never fires onDoubleClick on a custom element.",
    "  { onDoubleClick: (e: MouseEvent) => e.button },",
    "  // @ts-expect-error There is no keypressed event.",
    "  { onKeyPressed: (e: KeyboardEvent) => e.key },",
    "];",
    "",
  ].join("\n");
}

test("Svelte and JSX markup can use standard handlers and global attributes on an element", async (t) => {
  const cwd = await tempCwd(t);
  await stageProject(cwd);

  const result = emitTypeDeclarations({ cwd });
  assert.equal(result.frameworkTypesError, undefined);

  const jsx = await readFile(
    path.join(cwd, "dist/custom-element-jsx.d.ts"),
    "utf-8",
  );
  assert.match(jsx, /^export declare namespace SvelteElements \{/m);
  assert.match(
    jsx,
    /interface IntrinsicElements extends SvelteElements\.CustomElements \{\}/,
  );
  assert.deepEqual(consumerErrors(cwd, markupConsumer("./dist/index.js")), []);
});

test("the registered entry adds the Svelte tag with standard handlers and global attributes", async (t) => {
  const cwd = await tempCwd(t);
  await stageProject(cwd, { packageFields: REGISTERED_ENTRY });

  const result = emitTypeDeclarations({ cwd });
  assert.equal(result.frameworkTypesError, undefined);

  const registered = await readFile(
    path.join(cwd, "dist/registered.d.ts"),
    "utf-8",
  );
  assert.match(
    registered,
    /^import type \{ [^}]*\bSvelteElements\b[^}]*\} from "\.\/custom-element-jsx\.js";/,
  );
  assert.deepEqual(
    consumerErrors(cwd, markupConsumer("./dist/registered.js")),
    [],
  );
  // The class entry adds no Svelte tag.
  const classErrors = consumerErrors(
    cwd,
    'import "./dist/index.js";\nexport type T = svelteHTML.IntrinsicElements["auro-thing"];\n',
  );
  assert.equal(classErrors.length, 1);
});

/**
 * The Svelte components a consumer writes, keyed by file name. They use the
 * markup from the AB#1700043 repro. Svelte 5 doesn't allow `on:click` and
 * `onclick` in one component, so the Svelte 4 directive gets its own file.
 */
const SVELTE_MARKUP = {
  "App.svelte": [
    '<script lang="ts">',
    '  import "../dist/index.js";',
    "  const save = (event: MouseEvent) => event.button;",
    "</script>",
    "",
    "<auro-thing onclick={save}>Save</auro-thing>",
    '<auro-thing aria-label="Save" aria-pressed="true">Save</auro-thing>',
    '<auro-thing data-testid="status">New</auro-thing>',
    '<auro-thing tabindex="0" role="button">New</auro-thing>',
    '<auro-thing variant="secondary">Save</auro-thing>',
    "<auro-thing onpointerdown={(e) => e.pointerId}>Save</auro-thing>",
    "<auro-thing ontouchstart={(e) => e.touches.length}>Save</auro-thing>",
    "<auro-thing onfocusin={(e) => e.relatedTarget}>Save</auro-thing>",
    "",
  ].join("\n"),
  "Legacy.svelte": [
    '<script lang="ts">',
    '  import "../dist/index.js";',
    "  const save = (event: MouseEvent) => event.button;",
    "</script>",
    "",
    "<auro-thing on:click={save}>Save</auro-thing>",
    "<auro-thing on:pointerdown={(e) => e.pointerId}>Save</auro-thing>",
    "<auro-thing on:touchstart={(e) => e.touches.length}>Save</auro-thing>",
    "<auro-thing on:focusin={(e) => e.relatedTarget}>Save</auro-thing>",
    "",
  ].join("\n"),
  "Bad.svelte": [
    '<script lang="ts">',
    '  import "../dist/index.js";',
    "</script>",
    "",
    '<auro-thing variant="bogus">Save</auro-thing>',
    "",
  ].join("\n"),
};

/**
 * Runs `svelte-check` over the Svelte components in `cwd/src` and returns each
 * error as `<file>: <message>`. Unlike {@link consumerErrors}, this merges the
 * generated types with Svelte's own `svelteHTML` declarations, as a consumer's
 * editor and CI do.
 */
function svelteCheckErrors(cwd: string): string[] {
  const result = spawnSync(
    process.execPath,
    [
      path.join(CLI_NODE_MODULES, "svelte-check", "bin", "svelte-check"),
      "--workspace",
      cwd,
      "--tsconfig",
      "./tsconfig.json",
      "--output",
      "machine-verbose",
    ],
    { cwd, encoding: "utf-8" },
  );
  if (!result.stdout.includes("COMPLETED")) {
    throw new Error(`svelte-check didn't finish:\n${result.stderr}`);
  }
  return result.stdout
    .split("\n")
    .map((line) => line.match(/^\d+ (\{.*\})$/)?.[1])
    .filter((json): json is string => json !== undefined)
    .map((json) => JSON.parse(json))
    .filter((diagnostic) => diagnostic.type === "ERROR")
    .map((diagnostic) => `${diagnostic.filename}: ${diagnostic.message}`);
}

test("svelte-check accepts standard handlers and global attributes on an element in Svelte markup", async (t) => {
  const cwd = await tempCwd(t);
  await stageProject(cwd);
  await symlink(
    path.join(CLI_NODE_MODULES, "svelte"),
    path.join(cwd, "node_modules", "svelte"),
    "junction",
  );
  await writeFile(
    path.join(cwd, "tsconfig.json"),
    JSON.stringify({
      compilerOptions: {
        strict: true,
        module: "esnext",
        moduleResolution: "bundler",
        target: "es2022",
        skipLibCheck: false,
        noEmit: true,
        types: [],
      },
      include: ["src"],
    }),
  );
  await mkdir(path.join(cwd, "src"), { recursive: true });
  for (const [name, source] of Object.entries(SVELTE_MARKUP)) {
    await writeFile(path.join(cwd, "src", name), source);
  }

  const result = emitTypeDeclarations({ cwd });
  assert.equal(result.frameworkTypesError, undefined);

  const errors = svelteCheckErrors(cwd);
  // A component attribute keeps its own type.
  assert.equal(errors.length, 1, errors.join("\n"));
  assert.match(errors[0], /^src[\\/]Bad\.svelte: .*"bogus"/s);
});

test("without a lit dependency the class extends HTMLElement", async (t) => {
  const cwd = await tempCwd(t);
  await stageProject(cwd, { dependencies: {} });

  emitTypeDeclarations({ cwd });
  const dts = await readFile(path.join(cwd, "dist/auro-thing.d.ts"), "utf-8");

  assert.doesNotMatch(dts, /from "lit"/);
  assert.match(dts, /export declare class AuroThing extends HTMLElement \{/);
});

test("writes nothing when there's no manifest", async (t) => {
  const cwd = await tempCwd(t);
  await mkdir(path.join(cwd, "src"), { recursive: true });

  const result = emitTypeDeclarations({ cwd });
  assert.deepEqual(result.files, []);
  assert.equal(result.manifestFound, false);
});

test("componentTypePath maps a src module to its declaration file in dist", () => {
  assert.equal(
    componentTypePath("AuroAlert", "auro-alert", "src/auro-alert.js"),
    "./auro-alert.js",
  );
  assert.equal(
    componentTypePath("AuroTab", "auro-tab", "./src/tabs/auro-tab.js"),
    "./tabs/auro-tab.js",
  );
});

test("sourceStem rejects a module path that leaves src/ through ..", () => {
  assert.equal(sourceStem("src/tabs/auro-tab.js"), "tabs/auro-tab");
  assert.equal(sourceStem("src/../../target.js"), undefined);
  assert.equal(sourceStem("src/tabs/../../target.js"), undefined);
  assert.equal(sourceStem("./src/..\\target.js"), undefined);
});

test("a component whose module path leaves src/ isn't written outside dist", async (t) => {
  const cwd = await tempCwd(t);
  const manifest = thingManifest();
  manifest.modules[0].path = "src/../../escaped.js";
  await stageProject(cwd, { manifest });

  const result = emitTypeDeclarations({ cwd });

  for (const file of result.files) {
    assert.ok(
      file.startsWith(path.join(cwd, "dist") + path.sep),
      `${file} is outside dist/`,
    );
  }
  await assert.rejects(access(path.join(cwd, "..", "escaped.d.ts")), {
    code: "ENOENT",
  });
});

test("publishedModules keeps only src modules", () => {
  const paths = (publishedModules(thingManifest()).modules ?? []).map(
    (mod) => mod.path,
  );
  assert.deepEqual(paths, ["src/auro-thing.js", "src/index.js"]);
});

test("only reports manifest types from members the declarations include", async (t) => {
  const cwd = await tempCwd(t);
  const manifest = thingManifest();
  const thing = manifest.modules[0].declarations[0];
  thing.members.push(
    // Private, so not written; its type doesn't matter.
    {
      kind: "field",
      name: "_cache",
      privacy: "private",
      type: { text: "Missing" },
    },
    // A method's own `type` is its whole signature, which isn't written.
    {
      kind: "method",
      name: "open",
      type: { text: 'open(name?: string = "x") => void' },
      return: { type: { text: "void" } },
    },
  );
  await stageProject(cwd, { manifest });

  const result = emitTypeDeclarations({ cwd });

  assert.deepEqual(result.anyTypes, ["AuroThing.config: ThingConfig"]);
});

test("a manifest type that spans lines doesn't hide a later invalid type", async (t) => {
  const cwd = await tempCwd(t);
  const manifest = thingManifest();
  const thing = manifest.modules[0].declarations[0];
  thing.members.unshift(
    {
      kind: "field",
      name: "shape",
      privacy: "public",
      type: { text: "{\n  width: number;\n  height: number;\n}" },
    },
    {
      kind: "field",
      name: "broken",
      privacy: "public",
      type: { text: "Missing" },
    },
  );
  await stageProject(cwd, { manifest });

  const result = emitTypeDeclarations({ cwd });
  const dts = await readFile(path.join(cwd, "dist/auro-thing.d.ts"), "utf-8");

  assert.match(dts, /\n {2}shape: \{\n {2}width: number;/);
  assert.match(dts, /\n {2}broken: any;/);
  assert.deepEqual(result.anyTypes.sort(), [
    "AuroThing.broken: Missing",
    "AuroThing.config: ThingConfig",
  ]);
});

test("index.d.ts handles aliased exports, export *, and classes declared in src/index.js", async (t) => {
  const cwd = await tempCwd(t);
  const manifest = thingManifest();
  manifest.modules.push({
    kind: "javascript-module",
    path: "src/more.js",
    declarations: [
      { kind: "class", name: "Other", members: [] },
      { kind: "class", name: "Extra", members: [] },
    ],
    exports: [],
  } as (typeof manifest.modules)[number]);
  // What the analyzer writes for these forms of export in src/index.js.
  manifest.modules[1] = {
    kind: "javascript-module",
    path: "src/index.js",
    declarations: [
      {
        kind: "class",
        name: "Local",
        customElement: true,
        tagName: "auro-local",
        members: [],
      },
    ],
    exports: [
      {
        kind: "js",
        name: "Thing",
        declaration: { name: "AuroThing", module: "src/index.js" },
      },
      {
        kind: "js",
        name: "*",
        declaration: { name: "*", module: "src/more.js" },
      },
      {
        kind: "js",
        name: "Renamed",
        declaration: { name: "Other", module: "./more.js" },
      },
      {
        kind: "js",
        name: "Local",
        declaration: { name: "Local", module: "src/index.js" },
      },
    ],
  } as (typeof manifest.modules)[number];
  await stageProject(cwd, { manifest });

  emitTypeDeclarations({ cwd });
  const index = await readFile(path.join(cwd, "dist/index.d.ts"), "utf-8");

  assert.match(index, /export declare class Local extends LitElement \{/);
  assert.match(
    index,
    /export \{ AuroThing as Thing \} from "\.\/auro-thing\.js";/,
  );
  assert.match(index, /export \* from "\.\/more\.js";/);
  assert.match(index, /export \{ Other as Renamed \} from "\.\/more\.js";/);
  assert.doesNotMatch(index, /export \{ Local \}/);

  const errors = consumerErrors(
    cwd,
    [
      'import { Thing, Renamed, Other, Extra, Local } from "./dist/index.js";',
      "declare const thing: Thing;",
      'thing.variant = "primary";',
      "export type All = [Renamed, Other, Extra, Local];",
      "",
    ].join("\n"),
  );
  assert.deepEqual(errors, []);
});

test("a member that fails the type check is left out and reported", async (t) => {
  const cwd = await tempCwd(t);
  const manifest = thingManifest();
  const thing = manifest.modules[0].declarations[0];
  thing.members.push({
    kind: "field",
    name: "constructor",
    privacy: "public",
    type: { text: "string" },
  });
  await stageProject(cwd, { manifest });

  const result = emitTypeDeclarations({ cwd });
  const dts = await readFile(path.join(cwd, "dist/auro-thing.d.ts"), "utf-8");

  assert.doesNotMatch(dts, /constructor/);
  assert.deepEqual(result.droppedMembers, ["auro-thing#AuroThing.constructor"]);
});

test("a member with several errors in one pass is left out instead of failing the build", async (t) => {
  const cwd = await tempCwd(t);
  const manifest = thingManifest();
  const thing = manifest.modules[0].declarations[0];
  thing.members.push(
    // Duplicate parameter names: one error on each declaration.
    {
      kind: "method",
      name: "pair",
      parameters: [
        { name: "a", type: { text: "string" } },
        { name: "a", type: { text: "string" } },
      ],
    },
    // A reserved word as a parameter name: several syntax errors.
    {
      kind: "method",
      name: "toggle",
      parameters: [{ name: "class", type: { text: "string" } }],
    },
  );
  await stageProject(cwd, { manifest });

  const result = emitTypeDeclarations({ cwd });
  const dts = await readFile(path.join(cwd, "dist/auro-thing.d.ts"), "utf-8");

  assert.doesNotMatch(dts, /pair|toggle/);
  assert.deepEqual(result.droppedMembers.sort(), [
    "auro-thing#AuroThing.pair",
    "auro-thing#AuroThing.toggle",
  ]);
  assert.deepEqual(
    consumerErrors(
      cwd,
      'import { AuroThing } from "./dist/index.js";\nexport type T = AuroThing;\n',
    ),
    [],
  );
});

test("an error outside anything the manifest describes fails the build and removes the files", async (t) => {
  const cwd = await tempCwd(t);
  const manifest = thingManifest();
  // Two classes with the same name in one module: the duplicate class name
  // isn't in a type or member, so there's nothing to repair.
  manifest.modules[0].declarations.push({
    ...structuredClone(manifest.modules[0].declarations[0]),
    tagName: "auro-thing-two",
  });
  await stageProject(cwd, { manifest });

  assert.throws(
    () => emitTypeDeclarations({ cwd }),
    /The generated type declarations don't type-check:[\s\S]*Duplicate identifier 'AuroThing'/,
  );
  // The files that failed the check aren't left behind in dist/.
  for (const file of ["auro-thing.d.ts", "index.d.ts"]) {
    await assert.rejects(access(path.join(cwd, "dist", file)), {
      code: "ENOENT",
    });
  }
});

test("the framework types import only the element classes from a component module", async (t) => {
  const cwd = await tempCwd(t);
  const manifest = thingManifest();
  const mod = manifest.modules[0] as unknown as {
    declarations: object[];
    exports: object[];
  };
  mod.declarations.push(
    { kind: "variable", name: "SIZES" },
    { kind: "class", name: "ThingHelper", members: [] },
  );
  mod.exports.push(
    {
      kind: "js",
      name: "SIZES",
      declaration: { name: "SIZES", module: "src/auro-thing.js" },
    },
    {
      kind: "js",
      name: "ThingHelper",
      declaration: { name: "ThingHelper", module: "src/auro-thing.js" },
    },
  );
  await stageProject(cwd, { manifest });

  emitTypeDeclarations({ cwd });
  const jsx = await readFile(
    path.join(cwd, "dist/custom-element-jsx.d.ts"),
    "utf-8",
  );

  assert.match(jsx, /import type \{ AuroThing \} from "\.\/auro-thing\.js";/);
  assert.doesNotMatch(jsx, /SIZES|ThingHelper/);
});

test("an event with a global detail type isn't imported from the component module", async (t) => {
  const cwd = await tempCwd(t);
  const manifest = thingManifest();
  const thing = manifest.modules[0].declarations[0] as {
    events?: { name: string; type?: { text: string } }[];
  };
  thing.events = [
    { name: "auroThing-activated", type: { text: "CustomEvent<Element>" } },
    { name: "auroThing-changed", type: { text: "CustomEvent<string>" } },
  ];
  await stageProject(cwd, { manifest });

  emitTypeDeclarations({ cwd });
  const jsx = await readFile(
    path.join(cwd, "dist/custom-element-jsx.d.ts"),
    "utf-8",
  );

  // The import is dropped, so `Element` resolves to the global type.
  assert.match(jsx, /CustomEvent<Element>/);
  assert.doesNotMatch(jsx, /import type \{[^}]*\bElement\b[^}]*\}/);
  assert.deepEqual(
    consumerErrors(
      cwd,
      'import type { CustomElements } from "./dist/index.js";\nexport type Tag = CustomElements["auro-thing"];\n',
    ),
    [],
  );
});

test("a type written as any doesn't import its references, and no reference is imported from a src or global: path", async (t) => {
  const cwd = await tempCwd(t);
  const manifest = thingManifest();
  const thing = manifest.modules[0].declarations[0] as unknown as {
    members: object[];
    attributes: object[];
  };
  const variant = {
    text: "ButtonVariant",
    references: [{ name: "ButtonVariant", module: "src/types.js" }],
  };
  thing.members.push(
    {
      kind: "field",
      name: "kind",
      privacy: "public",
      attribute: "kind",
      type: structuredClone(variant),
    },
    {
      kind: "field",
      name: "anchor",
      privacy: "public",
      type: {
        text: "HTMLElement",
        references: [{ name: "HTMLElement", package: "global:" }],
      },
    },
  );
  thing.attributes.push({
    name: "kind",
    fieldName: "kind",
    type: structuredClone(variant),
  });
  await stageProject(cwd, { manifest });

  const result = emitTypeDeclarations({ cwd });
  const jsx = await readFile(
    path.join(cwd, "dist/custom-element-jsx.d.ts"),
    "utf-8",
  );

  assert.doesNotMatch(jsx, /src\/types\.js|global:/);
  assert.ok(result.anyTypes.includes("AuroThing.kind: ButtonVariant"));
  assert.deepEqual(
    consumerErrors(
      cwd,
      'import type { CustomElements } from "./dist/index.js";\nexport type Tag = CustomElements["auro-thing"];\n',
    ),
    [],
  );
});

test("framework types that don't type-check are left out instead of failing the build", async (t) => {
  const cwd = await tempCwd(t);
  const manifest = thingManifest();
  // A second module declaring an element with the same class name: the
  // framework types import AuroThing from both.
  manifest.modules.push({
    kind: "javascript-module",
    path: "src/auro-thing-two.js",
    declarations: [
      {
        ...structuredClone(manifest.modules[0].declarations[0]),
        tagName: "auro-thing-two",
      },
    ],
    exports: [
      {
        kind: "js",
        name: "AuroThing",
        declaration: { name: "AuroThing", module: "src/auro-thing-two.js" },
      },
    ],
  });
  await stageProject(cwd, { manifest });

  const result = emitTypeDeclarations({ cwd });
  const index = await readFile(path.join(cwd, "dist/index.d.ts"), "utf-8");

  assert.match(
    result.frameworkTypesError ?? "",
    /Duplicate identifier 'AuroThing'/,
  );
  assert.equal(
    result.files.some((file) => file.endsWith("custom-element-jsx.d.ts")),
    false,
  );
  await assert.rejects(
    readFile(path.join(cwd, "dist/custom-element-jsx.d.ts"), "utf-8"),
    { code: "ENOENT" },
  );
  assert.doesNotMatch(index, /custom-element-jsx/);
  assert.deepEqual(
    consumerErrors(
      cwd,
      'import { AuroThing } from "./dist/index.js";\nexport type T = AuroThing;\n',
    ),
    [],
  );
});

test("framework types that don't type-check leave registered.d.ts re-exporting only the classes", async (t) => {
  const cwd = await tempCwd(t);
  const manifest = thingManifest();
  manifest.modules.push({
    kind: "javascript-module",
    path: "src/auro-thing-two.js",
    declarations: [
      {
        ...structuredClone(manifest.modules[0].declarations[0]),
        tagName: "auro-thing-two",
      },
    ],
    exports: [
      {
        kind: "js",
        name: "AuroThing",
        declaration: { name: "AuroThing", module: "src/auro-thing-two.js" },
      },
    ],
  });
  await stageProject(cwd, { manifest, packageFields: REGISTERED_ENTRY });

  const result = emitTypeDeclarations({ cwd });

  assert.match(
    result.frameworkTypesError ?? "",
    /Duplicate identifier 'AuroThing'/,
  );
  assert.equal(
    await readFile(path.join(cwd, "dist/registered.d.ts"), "utf-8"),
    'export * from "./index.js";\n',
  );
  assert.deepEqual(
    consumerErrors(
      cwd,
      'import { AuroThing } from "./dist/registered.js";\nexport type T = AuroThing;\n',
    ),
    [],
  );
});

test("a parameter with a default before a required one is written as required, accepting undefined", async (t) => {
  const cwd = await tempCwd(t);
  const manifest = thingManifest();
  manifest.modules[0].declarations[0].members.push({
    kind: "method",
    name: "setRange",
    parameters: [
      { name: "start", default: "0", type: { text: "number" } },
      { name: "end", type: { text: "number" } },
      { name: "step", optional: true, type: { text: "number" } },
    ],
    return: { type: { text: "void" } },
  });
  await stageProject(cwd, { manifest });

  const result = emitTypeDeclarations({ cwd });
  const dts = await readFile(path.join(cwd, "dist/auro-thing.d.ts"), "utf-8");

  assert.match(
    dts,
    /setRange\(start: \(number\) \| undefined, end: number, step\?: number\): void;/,
  );
  assert.deepEqual(result.droppedMembers, []);
  assert.deepEqual(
    consumerErrors(
      cwd,
      'import { AuroThing } from "./dist/index.js";\ndeclare const thing: AuroThing;\nthing.setRange(undefined, 5);\n',
    ),
    [],
  );
});
