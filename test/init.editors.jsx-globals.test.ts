/**
 * JSX global-attribute compile test (discussion #665, AB#1691563).
 *
 * The JSX tool's `BaseProps` mistyped several globals (`ref` rejected a React
 * `useRef()` object; `style` rejected `CSSProperties` and strings; `popover=""`
 * and popover IDs were rejected) and omitted others (`inert`, `autoFocus`, …).
 * `adaptJsxBaseProps` corrects them. This compiles a strict `.tsx` consumer
 * against a freshly built artifact, so it proves the values are accepted, not
 * just that the text changed. React's types are stood in for structurally, so
 * the test stays offline: React 18's `RefObject` (readonly `current`) and React
 * 19's (mutable `current`) both reduce to the shapes below.
 *
 * The `@ts-expect-error` lines prove component-prop validation still works, so
 * the fixes loosen only the globals, not the whole element type.
 */

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import path from "node:path";
import { test } from "node:test";
import { buildJsxTypes } from "../src/init/editors/jsxTypes.ts";
import {
  adaptJsxBaseProps,
  buildManifest,
} from "../src/init/editors/manifest.ts";
import { buildFrameworkTypes } from "../src/scripts/build/frameworkTypes.ts";
import { BUTTON, RESOLVED_TAGS } from "./support.editors.ts";
import { tempCwd } from "./support.ts";

const require = createRequire(import.meta.url);
/** The project's own pinned `tsc` entry — no global/PATH dependency. */
const TSC = require.resolve("typescript/bin/tsc");

/** Stand-in for the installed package's class types. Its own members make it
 * stricter than `HTMLElement`, as the real class is, so the `HTMLElement` ref
 * checks below are meaningful. */
const BUTTON_STUB = `export declare class AuroButton extends HTMLElement {
  variant: string;
  validate(): void;
}
`;

/** The minimum JSX namespace a framework would supply; the artifact supplies
 * `IntrinsicElements` through its \`declare global\` block. */
const JSX_STUB = `export {};
declare global {
  namespace JSX {
    interface Element {}
    interface ElementChildrenAttribute { children: {} }
  }
}
`;

const CONSUMER = `import type { AuroButton } from "@aurodesignsystem/auro-button";

/** Shaped like React's CSSProperties: an interface with optional members. */
interface CSSProperties {
  color?: string;
  marginTop?: number | string;
}

declare const react18Ref: { readonly current: AuroButton | null };
declare const react19Ref: { current: AuroButton | null };
declare const htmlElementRef: { current: HTMLElement | null };
declare const optionalHtmlElementRef: { readonly current: HTMLElement | null } | undefined;
declare const css: CSSProperties;
let solidRef!: AuroButton;

export const accepted = [
  // ref: every member of React's Ref<T> (object refs, callback refs with and
  // without a React 19 cleanup function, null), refs typed to HTMLElement (a
  // wrapper component's optional RefObject<HTMLElement> prop), plus Solid's
  // callback ref and element assignment.
  <myapp-button ref={react18Ref} />,
  <myapp-button ref={react19Ref} />,
  <myapp-button ref={htmlElementRef} />,
  <myapp-button ref={optionalHtmlElementRef} />,
  <myapp-button ref={(el: AuroButton | null) => el?.validate()} />,
  <myapp-button ref={(el: AuroButton | null) => () => el?.validate()} />,
  <myapp-button ref={(el) => el.validate()} />,
  <myapp-button ref={solidRef} />,
  <myapp-button ref={null} />,
  // style: React CSSProperties, an object literal, and a plain string.
  <myapp-button style={css} />,
  <myapp-button style={{ color: "red", marginTop: 4 }} />,
  <myapp-button style="color: red" />,
  // popover: the empty-string form and an element ID as the target.
  <myapp-button popover="" />,
  <myapp-button popovertarget="my-popover" popovertargetaction="toggle" />,
  <myapp-button popoverTarget="my-popover" popoverTargetAction="show" />,
  // Globals the tool omitted, in both React and lowercase spellings.
  <myapp-button inert />,
  <myapp-button draggable autoFocus autofocus />,
  <myapp-button contentEditable="plaintext-only" contenteditable />,
  <myapp-button spellCheck={false} spellcheck="true" />,
  <myapp-button inputMode="numeric" inputmode="email" />,
  <myapp-button enterKeyHint="send" enterkeyhint="go" />,
  <myapp-button accessKey="s" accesskey="s" is="x-y" nonce="abc" />,
  <myapp-button suppressHydrationWarning dangerouslySetInnerHTML={{ __html: "<b>Hi</b>" }} />,
  // Existing globals and component props are unchanged.
  <myapp-button aria-label="Save" data-test="x" variant="primary" disabled />,
];

export const rejected = [
  // @ts-expect-error a value outside the component's variant union
  <myapp-button variant="bogus" />,
  // @ts-expect-error an unknown prop
  <myapp-button notAProp="x" />,
  // @ts-expect-error a ref object that cannot hold an element
  <myapp-button ref={{ current: 42 }} />,
  // @ts-expect-error a ref object typed to a non-element
  <myapp-button ref={{ current: document }} />,
  // @ts-expect-error an inputMode outside the allowed keywords
  <myapp-button inputMode="qwerty" />,
];
`;

test("the emitted JSX types accept React refs, CSSProperties, popover IDs and the added globals under strict tsc", async (t) => {
  const cwd = await tempCwd(t);

  const artifact = buildJsxTypes([BUTTON], RESOLVED_TAGS);
  await mkdir(path.join(cwd, path.dirname(artifact.filename)), {
    recursive: true,
  });
  await writeFile(path.join(cwd, artifact.filename), artifact.contents);
  await mkdir(path.join(cwd, "stubs"), { recursive: true });
  await writeFile(path.join(cwd, "stubs", "auro-button.d.ts"), BUTTON_STUB);
  await writeFile(path.join(cwd, "stubs", "jsx.d.ts"), JSX_STUB);
  await writeFile(path.join(cwd, "consumer.tsx"), CONSUMER);

  await writeFile(
    path.join(cwd, "tsconfig.json"),
    JSON.stringify(
      {
        compilerOptions: {
          noEmit: true,
          skipLibCheck: false,
          strict: true,
          jsx: "preserve",
          target: "ES2020",
          module: "ESNext",
          moduleResolution: "bundler",
          baseUrl: ".",
          paths: {
            "@aurodesignsystem/auro-button": ["./stubs/auro-button.d.ts"],
          },
          lib: ["ES2020", "DOM"],
          types: [],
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
    assert.fail(`tsc rejected the consumer of the JSX types:\n${output}`);
  }
});

test("adaptJsxBaseProps fails loudly when an expected BaseProps line is missing", () => {
  const artifact = buildJsxTypes([BUTTON], RESOLVED_TAGS).contents;
  // Simulate an upstream change to the tool's `ref` line.
  const drifted = artifact.replace(/\n {2}ref\?: [^\n]*\n/u, "\n  ref?: T;\n");
  assert.throws(
    () => adaptJsxBaseProps(drifted),
    /no longer emits the expected line `ref\?: T \| \(\(e: T\) => void\);`/u,
  );
});

test("adaptJsxBaseProps lets a global win a name collision with a component prop", () => {
  const jsx = buildJsxTypes([BUTTON], RESOLVED_TAGS).contents;
  assert.match(
    jsx,
    /"myapp-button": Partial<Omit<AuroButtonProps, keyof BaseProps<AuroButton>> & BaseProps<AuroButton> & BaseEvents>;/u,
  );
  assert.match(
    jsx,
    /"myapp-button": Partial<Omit<AuroButtonProps & AuroButtonSolidJsProps, keyof BaseProps<AuroButton>> & BaseProps<AuroButton> & BaseEvents>;/u,
  );
});

test("auro init and the component build emit the same React-compatible ref type", () => {
  // A consumer with a custom-registered tag gets its types from `auro init`,
  // while the default tag uses the component's bundled custom-element-jsx.d.ts,
  // so the two must agree on `ref` (and on every other BaseProps member).
  const refLine = (contents: string | undefined): string | undefined =>
    contents?.match(/\n {2}ref\?: [^\n]*/u)?.[0].trim();
  const init = buildJsxTypes([BUTTON], RESOLVED_TAGS).contents;
  // The build reads the component repo's own manifest, whose modules live under
  // `src/`; it skips modules outside it.
  const manifest = buildManifest([BUTTON]);
  const build = buildFrameworkTypes({
    modules: manifest.modules.map((mod) => ({
      ...mod,
      path: "src/auro-button.js",
    })),
  });
  assert.equal(
    refLine(init),
    "ref?: T | ((e: T) => void) | { current: T | null } | { current: HTMLElement | null } | null;",
  );
  assert.equal(refLine(build), refLine(init));
});
