/**
 * Preact and Solid compile tests for the JSX types.
 *
 * Preact and Solid took the tool's native handler types (`(event: MouseEvent) =>
 * void`), so `e.currentTarget` was `EventTarget | null`, a handler typed with the
 * framework's own type (`MouseEventHandler<T>`, `EventHandlerUnion<T, E>`) was
 * rejected, and so were Preact's capture handlers, signals, and many events, and
 * Solid's `class` objects and numeric `tabindex`. The Preact and Solid maps now
 * merge each framework's own `HTMLAttributes<T>` into every element
 * (`WithAttributes` in manifest.ts). This compiles strict consumers against a
 * freshly built artifact with the real types of Preact 10 and 11 and Solid 1 and
 * 2 (devDependencies; Preact 10 and Solid 1 aliased as `preact-10` and
 * `solid-js-1`), so it proves what each framework accepts, not just that the
 * text changed.
 *
 * Each consumer also checks parity: every key of the framework's own
 * `HTMLAttributes<T>` is accepted on an Auro element, with at least the
 * framework's type, except the globals the component declares itself, which keep
 * the component's type. The `@ts-expect-error` lines prove the merge loosens only
 * the globals: a component prop's union, a component's own narrower global
 * (`spellcheck`), an unknown prop, a handler for the wrong event, and a `dir`
 * outside its keywords are still rejected.
 */

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import path from "node:path";
import { test } from "node:test";
import { buildJsxTypes } from "../src/init/editors/jsxTypes.ts";
import type { ResolvedComponent } from "../src/init/resolver.ts";
import { BUTTON, RESOLVED_TAGS } from "./support.editors.ts";
import { tempCwd } from "./support.ts";

const require = createRequire(import.meta.url);
/** The project's own pinned `tsc` entry — no global/PATH dependency. */
const TSC = require.resolve("typescript/bin/tsc");

/** The installed directory of `name` (a devDependency, possibly an alias).
 * Found from its main entry, since `@solidjs/web` doesn't export its
 * `package.json`. */
function packageDir(name: string): string {
  let dir = path.dirname(require.resolve(name));
  while (
    !existsSync(path.join(dir, "package.json")) ||
    path.basename(path.dirname(dir)) === "dist"
  ) {
    dir = path.dirname(dir);
  }
  return dir;
}

/** Stand-in for the installed package's class types. */
const BUTTON_STUB = `export declare class AuroButton extends HTMLElement {
  variant: string;
  validate(): void;
}
`;

/** A field that declares globals the frameworks also type, as the real
 * `auro-input` does: `inputmode` as a plain string, `spellcheck` as `"true" |
 * "false"`, narrower than HTML's boolean, and `title`. */
const FIELD: ResolvedComponent = {
  pkg: "@aurodesignsystem/auro-field",
  version: "1.0.0",
  tagName: "auro-field",
  importPath: "@aurodesignsystem/auro-field",
  isMonorepo: false,
  declaration: {
    kind: "class",
    name: "AuroField",
    tagName: "auro-field",
    customElement: true,
    description: "A field that documents globals the frameworks also type.",
    superclass: { name: "LitElement" },
    attributes: [
      {
        name: "inputmode",
        fieldName: "inputmode",
        description: "Virtual keyboard hint.",
        type: { text: "string" },
      },
      {
        name: "spellcheck",
        fieldName: "spellcheck",
        description:
          "Whether the browser checks the value for spelling mistakes.",
        type: { text: '"true" | "false"' },
      },
      {
        name: "title",
        fieldName: "title",
        description: "Tooltip text.",
        type: { text: "string" },
      },
    ],
    slots: [],
    events: [],
  },
};

const FIELD_STUB = `export declare class AuroField extends HTMLElement {}
`;

const TAGS = new Map([...RESOLVED_TAGS, ["auro-field", "myapp-field"]]);

/** Asserts at compile time that the framework's own `HTMLAttributes<AuroField>`
 * (`H`) and the Auro element type (`A`) agree: every key of `H` is a key of `A`
 * that accepts at least `H`'s type. An error names each key that isn't, with
 * `"missing"` or `"narrower"`. Checked key by key, since a union of the keys is
 * too complex for TypeScript to represent. Checked on the field, which declares
 * no events: a component event named like a DOM event (the button's `click`)
 * keeps its own lowercase prop (`onclick`) in place of the framework's. The
 * field's own `inputmode` and `spellcheck` (`Own`) are left out: a global the
 * component declares itself keeps the component's type. */
const PARITY = `type Own = "inputmode" | "spellcheck";
type Parity = { [K in Exclude<keyof H, Own>]-?: K extends keyof A ? (NonNullable<H[K]> extends NonNullable<A[K]> ? true : "narrower") : "missing" };
export const parity: { [K in Exclude<keyof H, Own>]-?: true } = null as unknown as Parity;
`;

/** Values outside the types every framework still rejects. */
const REJECTED = `export const rejected = [
  // @ts-expect-error a value outside the component's variant union
  <myapp-button variant="bogus" />,
  // @ts-expect-error an unknown prop
  <myapp-button notAProp="x" />,
  // @ts-expect-error a handler for a different event type
  <myapp-button onKeyDown={(e: MouseEvent) => void e.button} />,
  // @ts-expect-error a dir outside the allowed keywords
  <myapp-button dir="sideways" />,
  // @ts-expect-error the component's own inputmode is a string, not a number
  <myapp-field inputmode={1} />,
  // @ts-expect-error the component's own spellcheck takes "true" or "false", not a boolean
  <myapp-field spellcheck={false} />,
];
`;

const PREACT_CONSUMER = `import type { AuroButton } from "@aurodesignsystem/auro-button";
import type { AuroField } from "@aurodesignsystem/auro-field";
import type { HTMLAttributes, JSX, MouseEventHandler, SignalLike } from "preact";

declare const forwarded: MouseEventHandler<HTMLElement>;
declare const rest: HTMLAttributes<HTMLElement>;
declare const withoutSpellcheck: Omit<HTMLAttributes<HTMLElement>, "spellcheck">;
declare const label: SignalLike<string>;
declare const variant: SignalLike<"primary" | "ghost">;
declare const checked: SignalLike<boolean>;
declare const text: string;
declare const ref: { current: AuroButton | null };

export const accepted = [
  // Handlers take Preact's types, with the element class as currentTarget.
  <myapp-button onClick={(e) => e.currentTarget.validate()} />,
  <myapp-button onClick={forwarded} />,
  <myapp-button onClickCapture={(e) => e.currentTarget.validate()} onKeyDownCapture={(e) => void e.key} />,
  <myapp-button onAuxClick={(e) => void e.button} onBeforeInput={(e) => void e.data} onCompositionStart={(e) => void e.data} />,
  <myapp-button onTransitionEnd={(e) => void e.propertyName} onPointerDown={(e) => void e.pointerId} onDblClick={() => {}} />,
  // Preact's own global attributes, spread from a wrapper's props.
  <myapp-button {...rest} />,
  // Globals take signals and Preact's values, including a BaseProps global the
  // component also declares (title). A global the component declares outside
  // BaseProps (inputmode, spellcheck) keeps the component's value type, and
  // takes a signal of it.
  <myapp-button aria-label={label} dir="auto" tabIndex={-1} inert popover="" />,
  <myapp-field title={label} inputmode={text} spellcheck="false" />,
  <myapp-field inputmode={label} />,
  // Component props take a signal of their own type, as Preact's elements do.
  <myapp-button variant={variant} disabled={checked} />,
  // A spread whose values fit the field's own types, including a signal on its
  // own inputmode (auro-combobox's case).
  <myapp-field {...withoutSpellcheck} />,
  // Refs, class, and style.
  <myapp-button ref={ref} />,
  <myapp-button ref={(el) => el?.validate()} />,
  <myapp-button class="a" className="b" style={{ color: "red" }} />,
  <myapp-button style="color: red" />,
  // Component props are unchanged.
  <myapp-button variant="primary" disabled />,
];

${REJECTED}
export const rejectedSpread = [
  // @ts-expect-error Preact's spellcheck takes a boolean, which the field's own type doesn't
  <myapp-field {...rest} />,
  // @ts-expect-error a signal takes the component's own type, so not a boolean spellcheck
  <myapp-field spellcheck={checked} />,
  // @ts-expect-error a signal of a value outside the component's variant union
  <myapp-button variant={label} />,
];

type H = HTMLAttributes<AuroField>;
type A = JSX.IntrinsicElements["myapp-field"];
${PARITY}`;

/** Solid 1 and 2 share most of their consumer. Solid 2 takes a \`class\` object
 * and \`false\` to remove an attribute; Solid 1 uses \`classList\` instead. */
function solidConsumer(version: 1 | 2): string {
  const source = version === 2 ? "@solidjs/web" : "solid-js";
  const versionOnly =
    version === 2
      ? "  <myapp-button class={{ active: true }} hidden={false} />,\n"
      : "  <myapp-button classList={{ active: true }} />,\n";
  return `import type { AuroButton } from "@aurodesignsystem/auro-button";
import type { AuroField } from "@aurodesignsystem/auro-field";
import type { JSX } from "${source}";

declare const forwarded: JSX.EventHandlerUnion<HTMLElement, MouseEvent>;
// A ref typed HTMLElement fits no element's ref in Solid, built-in or not.
declare const rest: Omit<JSX.HTMLAttributes<HTMLElement>, "ref">;
declare const withoutOwn: Omit<JSX.HTMLAttributes<HTMLElement>, "ref" | "inputmode" | "spellcheck">;
declare const text: string;
let el!: AuroButton;

export const accepted = [
  // Handlers take Solid's types, with the element class as currentTarget.
  <myapp-button onClick={(e) => e.currentTarget.validate()} />,
  <myapp-button onClick={forwarded} />,
  <myapp-button onAuxClick={(e) => void e.button} onBeforeInput={(e) => void e.data} onCompositionStart={(e) => void e.data} />,
  <myapp-button onTransitionEnd={(e) => void e.propertyName} onPointerDown={(e) => void e.pointerId} />,
  // Solid's own global attributes, spread from a wrapper's props, without the
  // globals the field declares itself. (On an element with a component event named like a
  // DOM event, such as myapp-button's click, the component's own lowercase prop
  // wins, so Solid 1's onclick from the spread would be rejected there.)
  <myapp-field {...withoutOwn} />,
  // Solid's values for the globals.
  <myapp-button dir="auto" tabindex={-1} inert popover="" style="color: red" />,
  <myapp-field title={text} inputmode={text} spellcheck="false" />,
${versionOnly}  // Refs.
  <myapp-button ref={el} />,
  <myapp-button ref={(node) => node.validate()} />,
  // Component props are unchanged.
  <myapp-button variant="primary" disabled />,
];

${REJECTED}
export const rejectedSpread = [
  // @ts-expect-error Solid's spellcheck takes a boolean (in Solid 2, false removes the attribute), which the field's own type doesn't
  <myapp-field {...rest} />,
];

type H = JSX.HTMLAttributes<AuroField>;
type A = JSX.IntrinsicElements["myapp-field"];
${PARITY}`;
}

/** A consumer of the global `JSX` namespace in a project with no React. Its
 * element types came from React's handler types through an unresolved
 * `import("react")`, which made each one `any`, so nothing was checked. They
 * now fall back to the native handlers. */
const GLOBAL_CONSUMER = `export const accepted = [
  <myapp-button variant="primary" disabled onClick={(e) => void e.clientX} />,
  <myapp-button dir="auto" aria-label="Save" />,
];

export const rejected = [
  // @ts-expect-error a value outside the component's variant union
  <myapp-button variant="bogus" />,
  // @ts-expect-error an unknown prop
  <myapp-button notAProp="x" />,
  // @ts-expect-error a handler for a different event type
  <myapp-button onKeyDown={(e: MouseEvent) => void e.button} />,
];
`;

/** The minimum global JSX namespace a JSX setup without React supplies; the
 * artifact supplies `IntrinsicElements` through its `declare global` block. */
const GLOBAL_JSX_STUB = `export {};
declare global {
  namespace JSX {
    interface Element {}
    interface ElementChildrenAttribute { children: {} }
  }
}
`;

type Framework = "none" | "preact-10" | "preact-11" | "solid-1" | "solid-2";

/** The `jsxImportSource` and module paths that point a framework's imports at
 * its installed devDependency. Nothing else resolves from the scratch project,
 * so the other frameworks stay unresolved, as in a real app. */
function frameworkOptions(framework: Framework): Record<string, unknown> {
  switch (framework) {
    case "none":
      return { jsx: "preserve", paths: {} };
    case "preact-10":
    case "preact-11": {
      const dir = packageDir(
        framework === "preact-10" ? "preact-10" : "preact",
      );
      return {
        jsx: "react-jsx",
        jsxImportSource: "preact",
        paths: {
          preact: [path.join(dir, "src/index.d.ts")],
          "preact/jsx-runtime": [path.join(dir, "jsx-runtime/src/index.d.ts")],
        },
      };
    }
    case "solid-1": {
      const dir = packageDir("solid-js-1");
      return {
        jsx: "preserve",
        jsxImportSource: "solid-js",
        paths: {
          "solid-js": [path.join(dir, "types/index.d.ts")],
          "solid-js/jsx-runtime": [path.join(dir, "types/jsx.d.ts")],
        },
      };
    }
    case "solid-2": {
      const web = packageDir("@solidjs/web");
      return {
        jsx: "preserve",
        jsxImportSource: "@solidjs/web",
        paths: {
          "@solidjs/web": [path.join(web, "types/index.d.ts")],
          "@solidjs/web/jsx-runtime": [path.join(web, "types/jsx.d.ts")],
          "solid-js": [path.join(packageDir("solid-js"), "types/index.d.ts")],
        },
      };
    }
  }
}

/** Build the JSX artifact into a scratch project and compile `consumer` against
 * it and `framework`'s real types with strict tsc. Fails the test with tsc's
 * output on any error. */
async function compileFrameworkConsumer(
  t: import("node:test").TestContext,
  framework: Framework,
  consumer: string,
): Promise<void> {
  const cwd = await tempCwd(t);

  const artifact = buildJsxTypes([BUTTON, FIELD], TAGS);
  await mkdir(path.join(cwd, path.dirname(artifact.filename)), {
    recursive: true,
  });
  await writeFile(path.join(cwd, artifact.filename), artifact.contents);
  await mkdir(path.join(cwd, "stubs"), { recursive: true });
  await writeFile(path.join(cwd, "stubs", "auro-button.d.ts"), BUTTON_STUB);
  await writeFile(path.join(cwd, "stubs", "auro-field.d.ts"), FIELD_STUB);
  if (framework === "none") {
    await writeFile(path.join(cwd, "stubs", "jsx.d.ts"), GLOBAL_JSX_STUB);
  }
  await writeFile(path.join(cwd, "consumer.tsx"), consumer);

  const options = frameworkOptions(framework);
  await writeFile(
    path.join(cwd, "tsconfig.json"),
    JSON.stringify(
      {
        compilerOptions: {
          noEmit: true,
          skipLibCheck: false,
          noErrorTruncation: true,
          strict: true,
          target: "ES2022",
          module: "ESNext",
          moduleResolution: "bundler",
          lib: ["ES2022", "DOM", "DOM.Iterable"],
          types: [],
          ...options,
          paths: {
            "@aurodesignsystem/auro-button": ["./stubs/auro-button.d.ts"],
            "@aurodesignsystem/auro-field": ["./stubs/auro-field.d.ts"],
            ...(options.paths as Record<string, string[]>),
          },
        },
        include: [artifact.filename, "stubs/*.d.ts", "consumer.tsx"],
      },
      null,
      2,
    ),
  );

  try {
    execFileSync(process.execPath, [TSC, "-p", "tsconfig.json"], {
      cwd,
      stdio: "pipe",
    });
  } catch (error) {
    const e = error as { stdout?: Buffer; stderr?: Buffer };
    const output = `${e.stdout?.toString() ?? ""}${e.stderr?.toString() ?? ""}`;
    assert.fail(`tsc rejected the ${framework} consumer:\n${output}`);
  }
}

test("without React, the global JSX namespace still checks Auro elements", async (t) => {
  await compileFrameworkConsumer(t, "none", GLOBAL_CONSUMER);
});

for (const version of [10, 11] as const) {
  test(`under Preact ${version}, Auro elements take Preact's own attribute and handler types`, async (t) => {
    await compileFrameworkConsumer(t, `preact-${version}`, PREACT_CONSUMER);
  });
}

for (const version of [1, 2] as const) {
  test(`under Solid ${version}, Auro elements take Solid's own attribute and handler types`, async (t) => {
    await compileFrameworkConsumer(
      t,
      `solid-${version}`,
      solidConsumer(version),
    );
  });
}
