/**
 * Imports of names a component module does not export (AB#1692900).
 *
 * `generateJsxTypes` imports an event's bare detail type, such as `Element` in
 * `CustomEvent<Element>`, from the component's own module. That module exports the
 * element class and little else, so the import failed (`TS2305`), became `any`
 * under `skipLibCheck`, collided when two components did it (`TS2300`), and made
 * the `cem-check` smoke stub `Element` as a class (`TS2506` for `HTMLElement`).
 * `dropUnexportedImports` removes the names a module does not export, so a
 * built-in resolves to the global type and a name the module does export stays
 * imported. `auro init --jsx`, the component build and the `cem-check` smoke share
 * it, so each is covered here.
 */

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import path from "node:path";
import { test } from "node:test";
import { runGenerationSmoke } from "../src/init/cem-check/smoke.ts";
import { buildJsxTypes } from "../src/init/editors/jsxTypes.ts";
import {
  dropUnexportedImports,
  exportedNamesByImportPath,
} from "../src/init/editors/manifest.ts";
import {
  type ResolvedComponent,
  resolveComponents,
} from "../src/init/resolver.ts";
import { buildFrameworkTypes } from "../src/scripts/build/frameworkTypes.ts";
import { tempCwd } from "./support.ts";

const require = createRequire(import.meta.url);
/** The project's own pinned `tsc` entry — no global/PATH dependency. */
const TSC = require.resolve("typescript/bin/tsc");

/** An element whose events use the given detail types. */
function element(
  name: string,
  tagName: string,
  importPath: string,
  moduleExports: string[] | undefined,
  events: { name: string; text: string }[],
): ResolvedComponent {
  return {
    pkg: "@aurodesignsystem/auro-things",
    version: "1.0.0",
    tagName,
    importPath,
    isMonorepo: true,
    moduleExports,
    declaration: {
      kind: "class",
      name,
      tagName,
      customElement: true,
      description: `${name} with events.`,
      superclass: { name: "LitElement" },
      attributes: [],
      slots: [],
      events: events.map((event) => ({
        name: event.name,
        description: event.name,
        type: { text: event.text },
      })),
    },
  };
}

/** A exports `PickDetail` itself; both components use the built-in `Element`. */
const A = element(
  "AuroA",
  "auro-a",
  "@aurodesignsystem/auro-things/auro-a",
  ["AuroA", "PickDetail"],
  [
    { name: "auroA-picked", text: "CustomEvent<PickDetail>" },
    { name: "auroA-activated", text: "CustomEvent<Element>" },
    { name: "auroA-focused", text: "CustomEvent<HTMLElement>" },
  ],
);
const B = element(
  "AuroB",
  "auro-b",
  "@aurodesignsystem/auro-things/auro-b",
  ["AuroB"],
  [{ name: "auroB-activated", text: "CustomEvent<Element>" }],
);
const TAGS = new Map([
  ["auro-a", "auro-a"],
  ["auro-b", "auro-b"],
]);

test("dropUnexportedImports drops the names a module does not export and nothing else", () => {
  const source = [
    'import type { AuroMenu, Element } from "@pkg/menu";',
    'import type { Element } from "@pkg/select";',
    'import type { AuroX as X, Node } from "@pkg/x";',
    'import type { Other } from "@pkg/unknown";',
    ' * import type { ScopedElements } from "path/to/library";',
    "export {};",
    "",
  ].join("\n");
  const exported = new Map<string, Set<string>>([
    ["@pkg/menu", new Set(["AuroMenu"])],
    ["@pkg/select", new Set(["AuroSelect"])],
    ["@pkg/x", new Set(["AuroX"])],
  ]);
  assert.equal(
    dropUnexportedImports(source, exported),
    [
      'import type { AuroMenu } from "@pkg/menu";',
      // @pkg/select imported only a built-in: the whole statement is gone.
      'import type { AuroX as X } from "@pkg/x";',
      // A path the caller knows nothing about is left as written.
      'import type { Other } from "@pkg/unknown";',
      // A comment that merely looks like an import is not touched.
      ' * import type { ScopedElements } from "path/to/library";',
      "export {};",
      "",
    ].join("\n"),
  );
  // Nothing to drop: the text is returned as it came.
  const clean = 'import type { AuroMenu } from "@pkg/menu";\n';
  assert.equal(dropUnexportedImports(clean, exported), clean);
});

test("exportedNamesByImportPath uses the module's exports, or the class name when they are unknown", () => {
  const known = element("AuroK", "auro-k", "@p/k", ["AuroK", "KDetail"], []);
  const unknown = element("AuroU", "auro-u", "@p/u", undefined, []);
  const byPath = exportedNamesByImportPath([known, unknown]);
  assert.deepEqual([...(byPath.get("@p/k") ?? [])], ["AuroK", "KDetail"]);
  assert.deepEqual([...(byPath.get("@p/u") ?? [])], ["AuroU"]);
});

test("resolveComponents keeps the declaring module's exports", () => {
  const manifest = {
    modules: [
      {
        path: "components/menu/src/auro-menu.js",
        declarations: [
          {
            kind: "class",
            name: "AuroMenu",
            tagName: "auro-menu",
            customElement: true,
          },
        ],
        exports: [
          { kind: "js", name: "AuroMenu" },
          { kind: "js", name: "PickDetail" },
          { kind: "custom-element-definition", name: "auro-menu" },
        ],
      },
      {
        path: "components/menu/src/auro-menuoption.js",
        declarations: [
          {
            kind: "class",
            name: "AuroMenuOption",
            tagName: "auro-menuoption",
            customElement: true,
          },
        ],
      },
    ],
  };
  const { components } = resolveComponents([
    { pkg: "@aurodesignsystem/auro-formkit", version: "1.0.0", manifest },
  ]);
  // A tag definition names a tag, not a type, so it is not an export to import.
  assert.deepEqual(components[0].moduleExports, ["AuroMenu", "PickDetail"]);
  // A module with no `exports` list falls back to the class name later.
  assert.equal(components[1].moduleExports, undefined);
});

test("buildJsxTypes imports a name the module exports and no built-in", () => {
  const jsx = buildJsxTypes([A, B], TAGS).contents;
  const importLines = jsx
    .split("\n")
    .filter((line) => line.startsWith("import type"));
  const aLine = importLines.find((line) => line.includes("/auro-a")) ?? "";
  const bLine = importLines.find((line) => line.includes("/auro-b")) ?? "";

  // A detail type the module really exports is still imported, next to its class.
  assert.match(aLine, /\bAuroA\b/u);
  assert.match(aLine, /\bPickDetail\b/u);
  assert.equal(
    bLine,
    'import type { AuroB } from "@aurodesignsystem/auro-things/auro-b";',
  );
  // A built-in is not imported, from either module, so it cannot collide.
  assert.doesNotMatch(importLines.join("\n"), /\b(Element|HTMLElement)\b/u);
  // It is still the type of the event's detail.
  assert.match(
    jsx,
    /"onauroA-activated"\?: \(e: CustomEvent<Element>\) => void;/u,
  );
  assert.match(
    jsx,
    /"onauroA-focused"\?: \(e: CustomEvent<HTMLElement>\) => void;/u,
  );
});

/** Compile the JSX artifact for `components` with stubs that export only what the real
 * modules export, so a name imported from a module that lacks it is a real TS2305. */
async function compileJsx(
  t: import("node:test").TestContext,
  consumer: string,
  skipLibCheck: boolean,
): Promise<string> {
  const cwd = await tempCwd(t);
  const artifact = buildJsxTypes([A, B], TAGS);
  await mkdir(path.join(cwd, path.dirname(artifact.filename)), {
    recursive: true,
  });
  await writeFile(path.join(cwd, artifact.filename), artifact.contents);
  await mkdir(path.join(cwd, "stubs"), { recursive: true });
  await writeFile(
    path.join(cwd, "stubs", "a.d.ts"),
    "export declare class AuroA extends HTMLElement {}\nexport interface PickDetail { id: string }\n",
  );
  await writeFile(
    path.join(cwd, "stubs", "b.d.ts"),
    "export declare class AuroB extends HTMLElement {}\n",
  );
  await writeFile(path.join(cwd, "consumer.ts"), consumer);
  await writeFile(
    path.join(cwd, "tsconfig.json"),
    JSON.stringify({
      compilerOptions: {
        noEmit: true,
        strict: true,
        skipLibCheck,
        target: "ES2020",
        module: "ESNext",
        moduleResolution: "bundler",
        baseUrl: ".",
        paths: {
          "@aurodesignsystem/auro-things/auro-a": ["./stubs/a.d.ts"],
          "@aurodesignsystem/auro-things/auro-b": ["./stubs/b.d.ts"],
        },
        lib: ["ES2020", "DOM"],
        types: [],
      },
      include: [artifact.filename, "stubs/*.d.ts", "consumer.ts"],
    }),
  );
  try {
    execFileSync(process.execPath, [TSC, "-p", "tsconfig.json"], {
      cwd,
      stdio: "pipe",
    });
    return "";
  } catch (error) {
    const e = error as { stdout?: Buffer; stderr?: Buffer };
    return `${e.stdout?.toString() ?? ""}${e.stderr?.toString() ?? ""}`;
  }
}

const CONSUMER = `import type { CustomElements } from "./auro-types/auro-jsx";
type Handler<K extends keyof CustomElements["auro-a"]> = NonNullable<CustomElements["auro-a"][K]>;

// A detail type the module exports keeps its real shape.
export const picked: Handler<"onauroA-picked"> = (e) => { const id: string = e.detail.id; void id; };
// A built-in detail is the built-in type, not any: Element has an id, and no such property.
export const activated: Handler<"onauroA-activated"> = (e) => { const id: string = e.detail.id; void id; };
// @ts-expect-error Element has no property called nosuchprop (it would be any if the import broke)
export const notAny: Handler<"onauroA-activated"> = (e) => { void e.detail.nosuchprop; };
export const focused: Handler<"onauroA-focused"> = (e) => { void e.detail.focus; };
`;

test("the JSX artifact type-checks with skipLibCheck off when two components use built-in details", async (t) => {
  const errors = await compileJsx(t, CONSUMER, false);
  assert.equal(errors, "", `tsc rejected the generated file:\n${errors}`);
});

test("with skipLibCheck on, a built-in event detail is that type and not any", async (t) => {
  // skipLibCheck hides errors inside the generated file, so a broken import would
  // quietly make `Element` an `any`, and the `@ts-expect-error` above would go unused.
  const errors = await compileJsx(t, CONSUMER, true);
  assert.equal(errors, "", `tsc rejected the consumer:\n${errors}`);
});

test("the component build imports a class the module declares and no built-in", () => {
  const manifest = {
    modules: [
      {
        path: "src/auro-a.js",
        declarations: [
          {
            kind: "class",
            name: "AuroA",
            tagName: "auro-a",
            customElement: true,
            events: [
              {
                name: "auroA-activated",
                type: { text: "CustomEvent<Element>" },
              },
              // The module declares AuroA itself, so this detail stays imported.
              { name: "auroA-self", type: { text: "CustomEvent<AuroA>" } },
            ],
          },
        ],
        exports: [
          {
            kind: "js",
            name: "AuroA",
            declaration: { name: "AuroA", module: "src/auro-a.js" },
          },
        ],
      },
      {
        path: "src/auro-b.js",
        declarations: [
          {
            kind: "class",
            name: "AuroB",
            tagName: "auro-b",
            customElement: true,
            events: [
              {
                name: "auroB-activated",
                type: { text: "CustomEvent<Element>" },
              },
            ],
          },
        ],
        exports: [
          {
            kind: "js",
            name: "AuroB",
            declaration: { name: "AuroB", module: "src/auro-b.js" },
          },
        ],
      },
    ],
  };
  const jsx = buildFrameworkTypes(manifest as never) ?? "";
  const importLines = jsx
    .split("\n")
    .filter((line) => line.startsWith("import type"));
  assert.deepEqual(importLines, [
    'import type { AuroA } from "./auro-a.js";',
    'import type { AuroB } from "./auro-b.js";',
  ]);
  assert.match(jsx, /\(e: CustomEvent<Element>\) => void;/u);
  // The old workaround wrote every bare detail as globalThis.<Name>, even a class
  // the module declares.
  assert.match(jsx, /\(e: CustomEvent<AuroA>\) => void;/u);
  assert.doesNotMatch(jsx, /globalThis\./u);
});

test("the cem-check smoke passes when two components use a built-in event detail", () => {
  // The smoke also compiles the Svelte output, which imports nothing from a
  // component module, so a module-only type such as PickDetail would not resolve
  // there. These components use built-ins only.
  const a = element(
    "AuroA",
    "auro-a",
    "@aurodesignsystem/auro-things/auro-a",
    ["AuroA"],
    [
      { name: "auroA-activated", text: "CustomEvent<Element>" },
      { name: "auroA-focused", text: "CustomEvent<HTMLElement>" },
    ],
  );
  assert.deepEqual(runGenerationSmoke([a, B]), []);
});
