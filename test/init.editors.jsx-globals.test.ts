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
import { generateJsxTypes } from "@wc-toolkit/jsx-types";
import { buildJsxTypes } from "../src/init/editors/jsxTypes.ts";
import {
  adaptJsxBaseProps,
  buildManifest,
  importPathsByClass,
  injectGlobalAttributes,
  withNormalizedTypeNames,
  withTempDir,
} from "../src/init/editors/manifest.ts";
import type { ResolvedComponent } from "../src/init/resolver.ts";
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

/** A field that declares `inputmode` and `spellcheck` as plain strings, as the real
 * `auro-input` does. The added globals type those two as keyword unions, so the
 * component's own `string` must win or a wrapper forwarding a `string` breaks. */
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
    description: "A field that documents inputmode and spellcheck as strings.",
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
        description: "Spell checking behavior.",
        type: { text: "string" },
      },
      {
        name: "autofocus",
        fieldName: "autofocus",
        description: "Focuses the field on load.",
        type: { text: "boolean" },
      },
    ],
    slots: [],
    // Shares its name with a React event React never calls on a custom element
    // (`onToggle`), as auro-dialog's does.
    events: [{ name: "toggle", description: "Fired when the field toggles." }],
  },
};

const FIELD_STUB = `export declare class AuroField extends HTMLElement {}
`;

const TAGS = new Map([...RESOLVED_TAGS, ["auro-field", "myapp-field"]]);

/** A stand-in for the parts of React's types the generated file reaches through
 * `import("react")`: `DOMAttributes<T>`, whose handlers are React's synthetic
 * event types (a `MouseEvent` that is not the DOM's, and a bivariant handler).
 * Without it the import is unresolved and the element types collapse. It declares
 * `onToggle` as React 19 does; React 18 declares it only for `<details>`. */
const REACT_STUB = `export interface SyntheticEvent<T = Element, E = Event> {
  currentTarget: EventTarget & T;
  nativeEvent: E;
  target: EventTarget;
  type: string;
  preventDefault(): void;
}
export interface MouseEvent<T = Element, E = globalThis.MouseEvent> extends SyntheticEvent<T, E> {
  clientX: number;
  clientY: number;
}
export interface KeyboardEvent<T = Element> extends SyntheticEvent<T, globalThis.KeyboardEvent> {
  key: string;
}
export type EventHandler<E extends SyntheticEvent<any>> = { bivarianceHack(event: E): void }["bivarianceHack"];
export interface ToggleEvent<T = Element> extends SyntheticEvent<T> {
  newState: "open" | "closed";
}
export interface DOMAttributes<T> {
  children?: unknown;
  onClick?: EventHandler<MouseEvent<T>> | undefined;
  onKeyDown?: EventHandler<KeyboardEvent<T>> | undefined;
  onPointerDown?: EventHandler<MouseEvent<T>> | undefined;
  onScroll?: EventHandler<SyntheticEvent<T>> | undefined;
  onLoad?: EventHandler<SyntheticEvent<T>> | undefined;
  onLoadCapture?: EventHandler<SyntheticEvent<T>> | undefined;
  onToggle?: EventHandler<ToggleEvent<T>> | undefined;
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
import type { KeyboardEvent as ReactKeyboardEvent, MouseEvent as ReactMouseEvent } from "react";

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
/** Qwik's Signal<Element | undefined> (useSignal<Element>()) and one typed to the class. */
declare const qwikRef: { value: Element | undefined };
declare const qwikButtonRef: { value: AuroButton | undefined };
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
  // Qwik's signal ref.
  <myapp-button ref={qwikRef} />,
  <myapp-button ref={qwikButtonRef} />,
  // key: React also allows bigint and null.
  <myapp-button key="a" />,
  <myapp-button key={1} />,
  <myapp-button key={1n} />,
  <myapp-button key={null} />,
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
  // Event handlers: React's own synthetic event types, annotated and inferred.
  <myapp-button onClick={(e: ReactMouseEvent<HTMLButtonElement>) => void e.clientX} />,
  <myapp-button onClick={(e: ReactMouseEvent) => void e.clientX} />,
  <myapp-button onClick={(e) => void e.clientX} />,
  <myapp-button onKeyDown={(e) => void e.key} />,
  // Existing globals and component props are unchanged.
  <myapp-button aria-label="Save" data-test="x" variant="primary" disabled />,
];

export const rejected = [
  // @ts-expect-error a handler for a different event type
  <myapp-button onClick={(e: ReactKeyboardEvent) => void e.key} />,
  // @ts-expect-error a value outside the component's variant union
  <myapp-button variant="bogus" />,
  // @ts-expect-error an unknown prop
  <myapp-button notAProp="x" />,
  // @ts-expect-error a ref object that cannot hold an element
  <myapp-button ref={{ current: 42 }} />,
  // @ts-expect-error a signal that cannot hold an element
  <myapp-button ref={{ value: 42 }} />,
  // @ts-expect-error a ref object typed to a non-element
  <myapp-button ref={{ current: document }} />,
  // @ts-expect-error an inputMode outside the allowed keywords
  <myapp-button inputMode="qwerty" />,
];
`;

/** A component's own declaration of a name the added globals also type wins, so
 * a `string` forwarded to `inputmode` / `spellcheck` still compiles. A component
 * event named like a React event keeps its own lowercase prop, the one React 19
 * attaches as a listener on a custom element. React's camelCase handler for an
 * event it does not delegate (`onToggle`) never runs there, so it is rejected;
 * its capture form (`onToggleCapture`) runs, so it is kept. */
const CONSUMER_COLLISION = `declare const text: string;
declare const onClose: () => void;

export const accepted = [
  // As auro-input declares them: plain strings.
  <myapp-field inputmode={text} spellcheck={text} autofocus />,
  // The React spelling is not a component attribute, so it keeps its keywords.
  <myapp-field inputMode="numeric" />,
  // A delegated React handler the tool's BaseEvents lacks is kept, with React's
  // type, and so is onScroll, which React listens for on any element.
  <myapp-field onPointerDown={(e) => void e.clientX} />,
  <myapp-field onScroll={onClose} />,
  // The component's own event props are kept.
  <myapp-field ontoggle={onClose} />,
  <myapp-field ontoggle={(e: Event) => void e.type} />,
  <myapp-button onclick={onClose} />,
  // The capture form of an undelegated handler runs, through React's root
  // capture listener. React declares no onToggleCapture, so it is typed like
  // onToggle.
  <myapp-field onToggleCapture={(e) => void e.newState} />,
  <myapp-field onLoadCapture={onClose} />,
];

export const rejected = [
  // @ts-expect-error React never calls onToggle on a custom element
  <myapp-field onToggle={onClose} />,
  // @ts-expect-error React never calls onToggle on a custom element
  <myapp-button onToggle={onClose} />,
  // @ts-expect-error nor onCancel, which React 18 declares only for <dialog>
  <myapp-field onCancel={onClose} />,
  // @ts-expect-error nor onLoad, which the tool's BaseEvents declares
  <myapp-field onLoad={onClose} />,
  // @ts-expect-error only React's on* handlers are taken, not its other attributes
  <myapp-field open />,
  // @ts-expect-error the component's event prop keeps its native event type
  <myapp-field ontoggle={(e: KeyboardEvent) => void e.key} />,
  // @ts-expect-error the component's own type is string, not number
  <myapp-field inputmode={1} />,
  // @ts-expect-error the React-spelled global still rejects a non-keyword
  <myapp-field inputMode="qwerty" />,
];
`;

/** Props that may be `undefined`, passed to optional props. Under
 * `exactOptionalPropertyTypes`, `prop?: T` rejects an explicit `undefined`
 * unless the type spells it out, which the tool's `Partial<…>` did not. */
const CONSUMER_EXACT_OPTIONAL = `import type { AuroButton } from "@aurodesignsystem/auro-button";

declare const maybeString: string | undefined;
declare const maybeNumber: number | undefined;
declare const maybeBoolean: boolean | undefined;
declare const maybeNull: string | null;
declare const maybeVariant: "primary" | "secondary" | undefined;
declare const maybeRef: { current: AuroButton | null } | undefined;

export const accepted = [
  // A component prop, tool-emitted globals, an injected ARIA global, an added
  // global, and ref, each given a possibly-undefined value.
  <myapp-button variant={maybeVariant} disabled={maybeBoolean} />,
  <myapp-button id={maybeString} tabIndex={maybeNumber} aria-label={maybeString} />,
  <myapp-button inert={maybeBoolean} ref={maybeRef} />,
  // null is accepted too: a prop takes null | undefined.
  <myapp-button id={maybeNull} variant={null} disabled={null} />,
  <myapp-button style={null} aria-label={null} inputmode={null} />,
];

export const rejected = [
  // @ts-expect-error a value outside the component's variant union
  <myapp-button variant="bogus" />,
];
`;

/** Build the JSX artifact into a scratch project and compile `consumer` against
 * it with strict tsc. `extra` adds compiler options, such as
 * `exactOptionalPropertyTypes`. `react` picks React's types: the offline stub,
 * or the real `@types/react` 18 or 19 (devDependencies aliased as
 * `react-types-18`/`-19`). Fails the test with tsc's output on any error. */
async function compileJsxConsumer(
  t: import("node:test").TestContext,
  consumer: string,
  extra: Record<string, unknown> = {},
  react: "stub" | 18 | 19 = "stub",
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
  await writeFile(path.join(cwd, "stubs", "react.d.ts"), REACT_STUB);
  await writeFile(path.join(cwd, "stubs", "jsx.d.ts"), JSX_STUB);
  await writeFile(path.join(cwd, "consumer.tsx"), consumer);

  const reactTypes =
    react === "stub"
      ? undefined
      : path.dirname(require.resolve(`react-types-${react}/package.json`));
  const reactOptions = reactTypes
    ? {
        jsx: "react-jsx",
        paths: {
          "@aurodesignsystem/auro-button": ["./stubs/auro-button.d.ts"],
          "@aurodesignsystem/auro-field": ["./stubs/auro-field.d.ts"],
          react: [path.join(reactTypes, "index.d.ts")],
          "react/*": [path.join(reactTypes, "*")],
        },
      }
    : {};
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
            "@aurodesignsystem/auro-field": ["./stubs/auro-field.d.ts"],
            react: ["./stubs/react.d.ts"],
          },
          lib: ["ES2020", "DOM"],
          types: [],
          ...reactOptions,
          ...extra,
        },
        include: reactTypes
          ? [
              artifact.filename,
              "stubs/auro-button.d.ts",
              "stubs/auro-field.d.ts",
              "consumer.tsx",
            ]
          : [artifact.filename, "stubs/*.d.ts", "consumer.tsx"],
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
}

test("the emitted JSX types accept React refs, CSSProperties, popover IDs and the added globals under strict tsc", async (t) => {
  await compileJsxConsumer(t, CONSUMER);
});

test("a component's own inputmode and spellcheck types win over the added globals", async (t) => {
  await compileJsxConsumer(t, CONSUMER_COLLISION);
});

test("the emitted JSX types accept null and explicit undefined for props under exactOptionalPropertyTypes", async (t) => {
  await compileJsxConsumer(t, CONSUMER_EXACT_OPTIONAL, {
    exactOptionalPropertyTypes: true,
  });
});

/** A consumer of the JSX types under the real `@types/react` for `version`. The
 * handlers of events React never dispatches to a custom element are rejected:
 * the undelegated ones in both versions, and `onChange` in React 18. Their
 * capture forms, which React's root capture listener does call, are accepted,
 * though React declares most of them on no element (no `onToggleCapture`). */
function realReactConsumer(version: 18 | 19): string {
  const change =
    version === 18
      ? `  // @ts-expect-error React 18 never calls onChange on a custom element
  <myapp-field onChange={handler} />,
  // @ts-expect-error nor its capture form
  <myapp-field onChangeCapture={handler} />,
`
      : "";
  return `import type { KeyboardEvent as ReactKeyboardEvent, MouseEvent as ReactMouseEvent, PointerEvent as ReactPointerEvent, SyntheticEvent, TouchEvent as ReactTouchEvent } from "react";

declare const handler: () => void;

export const accepted = [
  <myapp-button onClick={(e: ReactMouseEvent) => void e.clientX} />,
  <myapp-button onClick={(e) => void e.clientX} />,
  <myapp-field onPointerDown={(e) => void e.pointerId} />,
  // React's own pointer and touch types win over the native ones.
  <myapp-button onPointerDown={(e: ReactPointerEvent) => void e.pointerId} />,
  <myapp-button onGotPointerCapture={(e: ReactPointerEvent) => void e.pointerId} />,
  <myapp-button onTouchStart={(e: ReactTouchEvent) => void e.touches.length} />,
  <myapp-button onDoubleClick={(e) => void e.clientX} />,
  <myapp-field onInput={handler} />,
  <myapp-field onToggleCapture={handler} />,
  <myapp-field onToggleCapture={(e: SyntheticEvent) => void e.type} />,
  <myapp-field onLoadCapture={handler} />,
  <myapp-field onCancelCapture={handler} />,
  <myapp-field ontoggle={handler} />,
${version === 19 ? "  <myapp-field onChange={handler} />,\n  <myapp-field onChangeCapture={handler} />,\n" : ""}];

export const rejected = [
  // @ts-expect-error React never calls onToggle on a custom element
  <myapp-field onToggle={handler} />,
  // @ts-expect-error nor onLoad
  <myapp-field onLoad={handler} />,
  // @ts-expect-error nor onCancel
  <myapp-field onCancel={handler} />,
  // @ts-expect-error React spells double-click onDoubleClick; onDblClick never runs
  <myapp-button onDblClick={handler} />,
  // @ts-expect-error there is no keypressed event
  <myapp-button onKeyPressed={handler} />,
  // @ts-expect-error React has no focusin handler; onFocusIn never runs
  <myapp-button onFocusIn={handler} />,
  // @ts-expect-error nor a focusout handler
  <myapp-button onFocusOut={handler} />,
  // @ts-expect-error a handler for a different event type
  <myapp-button onClick={(e: ReactKeyboardEvent) => void e.key} />,
${change}];
`;
}

for (const version of [18, 19] as const) {
  test(`under the real @types/react ${version}, only the handlers React calls on a custom element are accepted`, async (t) => {
    await compileJsxConsumer(t, realReactConsumer(version), {}, version);
  });
}

/** The JSX tool's output exactly as `buildJsxTypes` feeds it to `adaptJsxBaseProps`:
 * before the adaptation, so a mutation of it is the only thing a drift test changes. */
function rawJsxOutput(): string {
  const manifest = withNormalizedTypeNames(buildManifest([BUTTON]));
  const importPaths = importPathsByClass([BUTTON]);
  const contents = withTempDir((outdir) =>
    generateJsxTypes(
      manifest as unknown as Parameters<typeof generateJsxTypes>[0],
      {
        outdir,
        fileName: "auro-jsx.d.ts",
        tagFormatter: (tagName) => RESOLVED_TAGS.get(tagName) ?? tagName,
        componentTypePath: (name) => importPaths.get(name) ?? name,
        useCemTypes: true,
        includeDefaultDOMEvents: true,
      },
    ),
  );
  assert.equal(typeof contents, "string");
  return injectGlobalAttributes(contents as string, { svelteGlobals: false });
}

test("adaptJsxBaseProps accepts the tool's raw output and fails loudly when it drifts", () => {
  const raw = rawJsxOutput();
  // Baseline: the unmodified raw output adapts cleanly, so each throw below is
  // caused by its mutation and by nothing else.
  assert.doesNotThrow(() => adaptJsxBaseProps(raw));

  const ref = /\n {2}ref\?: [^\n]*\n/u;
  assert.match(raw, ref, "the tool still emits the ref line this test mutates");
  assert.throws(
    () => adaptJsxBaseProps(raw.replace(ref, "\n  ref?: T;\n")),
    /no longer emits the expected line `ref\?: T \| \(\(e: T\) => void\);`/u,
  );
  assert.throws(
    () =>
      adaptJsxBaseProps(
        raw.replace(
          "declare module 'react/jsx-runtime'",
          "declare module 'react/other'",
        ),
      ),
    /`react`, `react\/jsx-runtime`, `react\/jsx-dev-runtime` and global `JSX` augmentations/u,
  );
  assert.throws(
    () =>
      adaptJsxBaseProps(
        raw.replace(
          "export type CustomElementsSolidJs = {",
          "export type Renamed = {",
        ),
      ),
    /`CustomElements` and `CustomElementsSolidJs` type maps/u,
  );
});

test("the component build still works for a package whose custom elements have no tag name", () => {
  // `hasElements` in the build only checks `customElement`, so such a package reaches
  // the adapter with an empty element map. That is valid, and used to be an error.
  const build = buildFrameworkTypes({
    modules: [
      {
        kind: "javascript-module",
        path: "src/base.js",
        declarations: [
          {
            kind: "class",
            name: "Base",
            customElement: true,
            attributes: [],
            events: [],
          },
        ],
        exports: [],
      },
    ],
  } as never);
  assert.equal(typeof build, "string");
  assert.match(
    build ?? "",
    /export type CustomElements = CustomElementsOf<BaseEvents>;/u,
  );
});

test("adaptJsxBaseProps lets a global win a name collision with a component prop", () => {
  const jsx = buildJsxTypes([BUTTON], RESOLVED_TAGS).contents;
  // Each element also merges a framework's own attributes: the one the map's
  // type parameter names, and Solid's in the Solid map, except the names the
  // component declares outside BaseProps.
  assert.match(
    jsx,
    /"myapp-button": WithAttributes<Loose<Omit<AuroButtonProps, keyof BaseProps<AuroButton>> & BaseProps<AuroButton> & Omit<AddedGlobals, keyof AuroButtonProps> & E>, FrameworkAttributes<AuroButton>\[F\], Omit<AuroButtonProps, keyof BaseProps<AuroButton>>, F>;/u,
  );
  assert.match(
    jsx,
    /"myapp-button": WithAttributes<Loose<Omit<AuroButtonProps & AuroButtonSolidJsProps, keyof BaseProps<AuroButton>> & BaseProps<AuroButton> & Omit<AddedGlobals, keyof \(AuroButtonProps & AuroButtonSolidJsProps\)> & BaseEvents>, SolidAttributes<AuroButton>, Omit<AuroButtonProps & AuroButtonSolidJsProps, keyof BaseProps<AuroButton>>>;/u,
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
    "ref?: T | ((e: T) => void) | { current: T | null } | { current: HTMLElement | null } | { value: Element | undefined } | null;",
  );
  assert.equal(refLine(build), refLine(init));
});

test("React and Preact modules use their own handler types; every other framework keeps the native ones", () => {
  const jsx = buildJsxTypes([BUTTON], RESOLVED_TAGS).contents;

  // The element map is generic over its event types and the framework whose
  // attributes it merges; the default is the native set and none.
  assert.match(
    jsx,
    /export type CustomElementsOf<E, F extends keyof FrameworkAttributes<HTMLElement> = "none"> = \{/u,
  );
  assert.match(
    jsx,
    /export type CustomElements = CustomElementsOf<BaseEvents>;/u,
  );
  // React's non-delegated event handlers, which never run on a custom element.
  const unfired = jsx.match(/type UnfiredHandlers = ([^;]*);/u)?.[1];
  for (const name of [
    "onToggle",
    "onBeforeToggle",
    "onCancel",
    "onClose",
    "onLoad",
    "onError",
    "onPlay",
  ]) {
    assert.ok(unfired?.includes(`"${name}"`), `${name} is unfired`);
  }
  for (const name of ["onScroll", "onScrollEnd", "onClick"]) {
    assert.ok(!unfired?.includes(`"${name}"`), `${name} fires`);
  }
  // Native handlers when the framework's attributes are unavailable (any, or an
  // unresolved import, which `0 extends 1 & D` doesn't detect).
  assert.match(
    jsx,
    /type Unresolved<T> = \[T\] extends \[\{ "auro:unresolved": true \}\] \? true : false;/u,
  );
  assert.match(
    jsx,
    /type HandlersOf<D> = Unresolved<D> extends true \? never : Exclude<Extract<keyof D, `on\$\{string\}`>, UnfiredHandlers \| React18UnfiredHandlers<D>>;/u,
  );
  // React 18 (no onToggle in DOMAttributes) never calls onChange on a custom element.
  assert.match(
    jsx,
    /type React18UnfiredHandlers<D> = "onToggle" extends keyof D \? never : "onChange" \| "onChangeCapture";/u,
  );
  // The capture forms of the undelegated handlers run, so they are added.
  assert.match(
    jsx,
    /type UnfiredCaptures<D> = \{ \[K in UnfiredHandlers as `\$\{K\}Capture`\]\?: K extends keyof D \? D\[K\] : D extends \{ onLoad\?: infer H \} \? H : never \};/u,
  );
  // Every other React handler is kept, not only those in the tool's BaseEvents list.
  assert.match(
    jsx,
    /type EventsFrom<D> = Unresolved<D> extends true \? BaseEvents : Pick<D, HandlersOf<D>> & Omit<UnfiredCaptures<D>, keyof D> & Omit<BaseEvents, keyof D \| UnfiredHandlers \| NonReactHandlers>;/u,
  );
  // React spells double-click onDoubleClick, so the Preact and Solid name stays out.
  assert.match(
    jsx,
    /type NonReactHandlers = "onDblClick" \| "onFocusIn" \| "onFocusOut";/u,
  );
  assert.match(
    jsx,
    /\/\/ @ts-ignore[^\n]*\ntype ReactAttributes = import\("react"\)\.DOMAttributes<HTMLElement>;/u,
  );
  // The component's lowercase event props are kept: React 19 attaches a listener
  // for them on a custom element.
  assert.match(
    jsx,
    /type CustomElementsFrom<D> = CustomElementsOf<EventsFrom<D>>;/u,
  );

  // The three React modules and the global JSX block point at React's DOMAttributes.
  // The global block matters because React 18's JSX.IntrinsicElements extends it:
  // two bases that type the same tag differently are an error.
  const reactBlocks = jsx.match(
    /declare (?:module '(?:react|react\/jsx-runtime|react\/jsx-dev-runtime)'|global) \{[^}]*\}[^}]*\}/gu,
  );
  assert.equal(
    reactBlocks?.length,
    4,
    "three React modules plus the global JSX block",
  );
  for (const block of reactBlocks ?? []) {
    assert.match(
      block,
      /interface IntrinsicElements extends CustomElementsFrom<ReactAttributes> \{\}/u,
    );
    assert.match(
      block,
      /@ts-ignore/u,
      "the file must type-check without React installed",
    );
  }

  // Preact merges its own attributes, behind the same ignore directive.
  assert.match(
    jsx,
    /declare module 'preact' \{\n\s*namespace JSX \{\n\s*interface IntrinsicElements extends CustomElementsPreact \{\}/u,
  );
  assert.match(
    jsx,
    /export type CustomElementsPreact = CustomElementsOf<BaseEvents, "preact">;/u,
  );
  assert.match(
    jsx,
    /\/\/ @ts-ignore[^\n]*\ntype PreactAttributes<T> = import\("preact"\)\.HTMLAttributes<T>;/u,
  );

  // Qwik, Stencil, Hono and React Native are untouched.
  for (const mod of [
    "@builder.io/qwik",
    "@stencil/core",
    "hono/jsx",
    "react-native",
  ]) {
    const block = jsx.match(
      new RegExp(
        `declare module '${mod.replace(/[/.]/gu, "\\$&")}' \\{[^}]*\\}[^}]*\\}`,
        "u",
      ),
    )?.[0];
    assert.match(
      block ?? "",
      /extends CustomElements \{\}/u,
      `${mod} keeps the native handler types`,
    );
  }
});
