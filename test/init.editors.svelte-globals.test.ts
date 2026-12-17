/**
 * Svelte global-attribute compile test (discussion #665, AB#1691563).
 *
 * The Svelte tool's `BaseProps` types `style` as `JSX.CSSProperties` only (Svelte
 * markup writes `style="color: red"`), omits the popover trio and globals such as
 * `inert`, and declares props by their lowercase CEM *attribute* names, so a
 * camelCase property form (`multiSelect`) was an unknown prop. `adaptSvelteBaseProps`
 * and `withPropertyAliases` (svelteTypes.ts) fix those. This compiles a consumer
 * against a freshly built artifact so it proves the values are accepted, not just
 * that the text changed. The `@ts-expect-error` lines prove the fixes loosen only
 * what they should: a value outside a keyword union, and an `on*` property name
 * (which Svelte 5 would read as an event handler), are still rejected.
 */

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import path from "node:path";
import { test } from "node:test";
import { adaptSvelteBaseProps } from "../src/init/editors/manifest.ts";
import { buildSvelteTypes } from "../src/init/editors/svelteTypes.ts";
import type { ResolvedComponent } from "../src/init/resolver.ts";
import { BUTTON, RESOLVED_TAGS } from "./support.editors.ts";
import { tempCwd } from "./support.ts";

const require = createRequire(import.meta.url);
/** The project's own pinned `tsc` entry — no global/PATH dependency. */
const TSC = require.resolve("typescript/bin/tsc");

/** A select whose property names differ from its attributes: by case only
 * (`multiselect` → `multiSelect`, aliased), and as an `on*` name (`ondark` →
 * `onDark`, deliberately not aliased). */
const SELECT: ResolvedComponent = {
  pkg: "@aurodesignsystem/auro-select",
  version: "1.0.0",
  tagName: "auro-select",
  importPath: "@aurodesignsystem/auro-select",
  isMonorepo: false,
  declaration: {
    kind: "class",
    name: "AuroSelect",
    tagName: "auro-select",
    customElement: true,
    description: "A select with multi-select support.",
    superclass: { name: "LitElement" },
    attributes: [
      {
        name: "multiselect",
        fieldName: "multiSelect",
        description: "Allows more than one option to be chosen.",
        type: { text: "boolean" },
      },
      {
        name: "inputmode",
        fieldName: "inputmode",
        description: "Virtual keyboard hint, as a plain string.",
        type: { text: "string" },
      },
      {
        name: "ondark",
        fieldName: "onDark",
        description: "Renders for a dark background.",
        type: { text: "boolean" },
      },
    ],
    slots: [],
    events: [],
  },
};

/** Events as real manifests declare them: untyped, typed as the event itself, and
 * with a real detail shape. The tool wraps each `type.text` as the detail type. */
const EVENTS: ResolvedComponent = {
  pkg: "@aurodesignsystem/auro-events",
  version: "1.0.0",
  tagName: "auro-events",
  importPath: "@aurodesignsystem/auro-events",
  isMonorepo: false,
  declaration: {
    kind: "class",
    name: "AuroEvents",
    tagName: "auro-events",
    customElement: true,
    description: "Events in the forms real manifests use.",
    superclass: { name: "LitElement" },
    attributes: [],
    slots: [],
    events: [
      { name: "plain", description: "No declared type." },
      {
        name: "auroMenu-loadingChange",
        description: "A long typed detail, so prettier wraps the signature.",
        type: {
          text: "CustomEvent<{ loading: boolean; hasLoadingPlaceholder: boolean }>",
        },
      },
      {
        name: "longShape",
        description: "A long plain detail shape, also wrapped.",
        type: {
          text: "{ aVeryLongPropertyName: string; anotherVeryLongPropertyName: number; yetAnotherVeryLongPropertyName: boolean }",
        },
      },
      {
        name: "evt",
        description: "Typed as CustomEvent.",
        type: { text: "CustomEvent" },
      },
      {
        name: "native",
        description: "Typed as Event.",
        type: { text: "Event" },
      },
      {
        name: "shaped",
        description: "A detail shape.",
        type: { text: "{ id: string }" },
      },
      {
        name: "typed",
        description: "A typed CustomEvent.",
        type: { text: "CustomEvent<{ n: number }>" },
      },
    ],
  },
};

const TAGS = new Map([
  ...RESOLVED_TAGS,
  ["auro-select", "myapp-select"],
  ["auro-events", "myapp-events"],
]);

const CONSUMER = `type Button = svelteHTML.IntrinsicElements["myapp-button"];
type Select = svelteHTML.IntrinsicElements["myapp-select"];
type Events = svelteHTML.IntrinsicElements["myapp-events"];

// style: the string form Svelte markup uses, and the object form.
export const styleString: Button = { style: "color: red; --ds-size: 4px" };
export const styleObject: Button = { style: {} as JSX.CSSProperties };

// Globals the tool omitted, in the lowercase spelling Svelte markup uses.
export const globals: Button = {
  inert: true,
  autofocus: true,
  draggable: true,
  contenteditable: "plaintext-only",
  spellcheck: false,
  inputmode: "numeric",
  enterkeyhint: "go",
  accesskey: "s",
  is: "x-y",
  nonce: "abc",
};

// The popover trio: the empty-string form and an element ID as the target.
export const popover: Button = {
  popover: "",
  popovertarget: "my-popover",
  popovertargetaction: "toggle",
};

// Property-name form alongside the attribute name.
export const props: Select = { multiselect: true, multiSelect: true };

// An event the manifest declares without a detail type is CustomEvent<any>, so a
// handler can read e.detail; it used to be CustomEvent<never> and fail to compile.
type OnClick = NonNullable<Button["on:click"]>;
export const detail: OnClick = (e) => { void e.detail.anything; };

// A component's own 'inputmode: string' wins over the added keyword union, so a
// string forwarded by a wrapper still compiles.
declare const text: string;
export const wrapper: Select = { inputmode: text };
// @ts-expect-error the component's own type is string, not number
export const numeric: Select = { inputmode: 1 };

// Event types: untyped is CustomEvent<any>; an event typed as an event is that
// event, not a CustomEvent wrapping it; a real detail shape stays the detail.
export const plain: Events["on:plain"] = (e) => { void e.detail.anything; };
export const asCustom: Events["on:evt"] = (e) => { void e.detail.anything; };
export const asNative: Events["on:native"] = (e) => { void e.target; };
// @ts-expect-error a plain Event has no detail
export const nativeDetail: Events["on:native"] = (e) => { void e.detail; };
export const shaped: Events["on:shaped"] = (e) => { const id: string = e.detail.id; void id; };
export const typed: Events["on:typed"] = (e) => { const n: number = e.detail.n; void n; };
// @ts-expect-error the detail's n is a number
export const typedBad: Events["on:typed"] = (e) => { const t: string = e.detail.n; void t; };
// A long signature, which prettier wraps over several lines, still gets its Svelte 5
// property form, and an event typed as an event is normalized in that form too.
export const wrapped4: Events["on:auroMenu-loadingChange"] = (e) => { const loading: boolean = e.detail.loading; void loading; };
export const wrapped5: Events["onauroMenu-loadingChange"] = (e) => { const loading: boolean = e.detail.loading; void loading; };
// @ts-expect-error the detail is the shape, not an event
export const wrappedBad: Events["onauroMenu-loadingChange"] = (e) => { const t: string = e.detail.type; void t; };
export const longShape: Events["onlongShape"] = (e) => { const n: string = e.detail.aVeryLongPropertyName; void n; };
// The Svelte 5 property form has the same type.
export const property: Events["onevt"] = (e) => { void e.detail.anything; };

// null is Svelte's way to say "no value", and Svelte's own attribute types allow it.
// The tool's Partial allowed only undefined, so a string | null value was rejected.
declare const maybeMessage: string | null;
export const nullable: Button = {
  id: maybeMessage,
  variant: null,
  disabled: null,
  style: null,
  inputmode: null,
};
export const nullableComponentProps: Select = { multiselect: null, multiSelect: null };
// @ts-expect-error null does not widen the allowed values: a bogus variant is still rejected
export const stillChecked: Button = { variant: "bogus" };

// @ts-expect-error an inputmode outside the allowed keywords
export const badInputMode: Button = { inputmode: "qwerty" };
// @ts-expect-error a popover action outside the allowed keywords
export const badAction: Button = { popovertargetaction: "open" };
// @ts-expect-error onDark is not aliased: Svelte 5 would read it as an event handler
export const noAlias: Select = { onDark: true };
`;

test("the emitted Svelte types accept a string style, the added globals and property-name forms", async (t) => {
  const cwd = await tempCwd(t);

  const artifact = buildSvelteTypes([BUTTON, SELECT, EVENTS], TAGS);
  await mkdir(path.join(cwd, path.dirname(artifact.filename)), {
    recursive: true,
  });
  await writeFile(path.join(cwd, artifact.filename), artifact.contents);

  // Stand in for svelte2tsx's global JSX namespace (the artifact's only external
  // reference), as the sibling Svelte tests do.
  await mkdir(path.join(cwd, "stubs"), { recursive: true });
  await writeFile(
    path.join(cwd, "stubs", "jsx-shim.d.ts"),
    "declare namespace JSX {\n  type Element = unknown;\n  interface CSSProperties { color?: string }\n}\n",
  );
  await writeFile(path.join(cwd, "consumer.ts"), CONSUMER);

  await writeFile(
    path.join(cwd, "tsconfig.json"),
    JSON.stringify(
      {
        compilerOptions: {
          noEmit: true,
          skipLibCheck: false,
          strict: false,
          // A real Svelte project is strict about null. Without this, null is assignable
          // to anything and the null checks below prove nothing.
          strictNullChecks: true,
          strictFunctionTypes: true,
          target: "ES2020",
          module: "ESNext",
          moduleResolution: "bundler",
          lib: ["ES2020", "DOM"],
          types: [],
        },
        include: [artifact.filename, "stubs/jsx-shim.d.ts", "consumer.ts"],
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
    assert.fail(`tsc rejected the consumer of the Svelte types:\n${output}`);
  }
});

/** Attributes the property-name aliasing must leave alone. */
const GUARDS: ResolvedComponent = {
  pkg: "@aurodesignsystem/auro-guards",
  version: "1.0.0",
  tagName: "auro-guards",
  importPath: "@aurodesignsystem/auro-guards",
  isMonorepo: false,
  declaration: {
    kind: "class",
    name: "AuroGuards",
    tagName: "auro-guards",
    customElement: true,
    description: "Attributes whose property names must not be aliased.",
    superclass: { name: "LitElement" },
    attributes: [
      // Aliased: the property name differs from the attribute only by case.
      {
        name: "nomatch",
        fieldName: "noMatch",
        description: "Hides the no-match message.",
        type: { text: "boolean" },
      },
      // Not aliased: differs by more than case.
      {
        name: "open",
        fieldName: "isPopoverVisible",
        description: "Whether the popover is open.",
        type: { text: "boolean" },
      },
      // Not aliased: hyphenated attribute, property is a different word.
      {
        name: "data-active",
        fieldName: "onActive",
        description: "Marks the element active.",
        type: { text: "boolean" },
      },
      // Not aliased: no property name to alias.
      {
        name: "nofield",
        description: "An attribute with no fieldName.",
        type: { text: "string" },
      },
      // Not aliased: the property name is already declared as an attribute.
      {
        name: "dup",
        fieldName: "Dup",
        description: "Lowercase form.",
        type: { text: "string" },
      },
      {
        name: "Dup",
        fieldName: "Dup",
        description: "Already declared under the property name.",
        type: { text: "string" },
      },
    ],
    slots: [],
    events: [],
  },
};

test("property-name aliases are added only for case-only differences", () => {
  const tags = new Map([["auro-guards", "myapp-guards"]]);
  const contents = buildSvelteTypes([GUARDS], tags).contents;
  const declaresMember = (name: string): number =>
    contents.match(new RegExp(`^\\s+${name}\\?:`, "gmu"))?.length ?? 0;

  assert.equal(declaresMember("noMatch"), 1, "case-only difference is aliased");
  assert.equal(declaresMember("isPopoverVisible"), 0, "different word is not");
  assert.equal(declaresMember("onActive"), 0, "different word is not");
  assert.equal(
    declaresMember("Dup"),
    1,
    "an already-declared name is not doubled",
  );
});

/** The Svelte tool's output, reduced to what `adaptSvelteBaseProps` reads, in the
 * form it has after the collision override. */
const SVELTE_TOOL_OUTPUT = [
  "type BaseProps = {",
  "  /** The tool already emits this one. */",
  "  inert?: boolean;",
  "  children?: JSX.Element;",
  "  class?: string;",
  '  dir?: "ltr" | "rtl";',
  "  style?: JSX.CSSProperties;",
  '  translate?: "yes" | "no";',
  "};",
  "type BaseEvents<T> = {};",
  "type CustomElements = {",
  '  "x-y": Partial<Omit<XProps, keyof BaseProps> & BaseProps & Omit<BaseEvents<HTMLElement>, keyof XProps>>;',
  "};",
  "",
].join("\n");

test("adaptSvelteBaseProps skips a global the tool already emits and keeps the rest", () => {
  const result = adaptSvelteBaseProps(SVELTE_TOOL_OUTPUT);
  const added = result.slice(result.indexOf("type AddedGlobals"));

  assert.equal(
    result.match(/^\s+inert\?:/gmu)?.length,
    1,
    "inert is not duplicated",
  );
  assert.ok(!/^\s+inert\?:/mu.test(added), "inert stays out of AddedGlobals");
  assert.match(added, /^\s+autofocus\?: boolean;/mu, "other globals are added");
  assert.match(
    result,
    /Omit<AddedGlobals, keyof XProps> & Omit<BaseEvents<HTMLElement>, keyof XProps>/u,
    "the element type maps AddedGlobals so the component wins",
  );
  assert.match(result, /style\?: string \| Record<string, any>;/u);
  assert.match(result, /children\?: any;/u);
  // Widened to what Svelte's own HTMLAttributes accepts.
  assert.match(result, /\n {2}class\?: ClassValue;/u);
  assert.match(result, /^type ClassValue = ClassValue\[\] \| /mu);
  assert.match(result, /dir\?: "ltr" \| "rtl" \| "auto";/u);
  assert.match(result, /translate\?: "yes" \| "no" \| "";/u);
  // Svelte-only globals and element bindings.
  assert.match(added, /^\s+itemscope\?: boolean;/mu);
  assert.match(added, /^\s+"bind:clientWidth"\?: number;/mu);
  assert.match(added, /^\s+"bind:focused"\?: boolean;/mu);
  // Every element is mapped with Nullable, which also accepts null.
  assert.match(
    result,
    /type Nullable<T> = \{ \[K in keyof T\]\?: T\[K\] \| null \| undefined \};/u,
  );
  assert.match(
    result,
    /"x-y": Nullable<Omit<XProps, keyof BaseProps> & BaseProps & Omit<AddedGlobals, keyof XProps>/u,
  );
  assert.doesNotMatch(
    result,
    /JSX\./u,
    "no dependency on a global JSX namespace",
  );
});

test("adaptSvelteBaseProps fails loudly when the tool's output drifts", () => {
  // Baseline: the unmodified input adapts cleanly, so each throw below is caused by
  // its mutation and by nothing else.
  assert.doesNotThrow(() => adaptSvelteBaseProps(SVELTE_TOOL_OUTPUT));
  assert.throws(
    () =>
      adaptSvelteBaseProps(
        SVELTE_TOOL_OUTPUT.replace("  style?: JSX.CSSProperties;\n", ""),
      ),
    /no longer emits the expected line `style\?: JSX\.CSSProperties;`/u,
  );
  assert.throws(
    () =>
      adaptSvelteBaseProps(
        SVELTE_TOOL_OUTPUT.replace("  children?: JSX.Element;\n", ""),
      ),
    /no longer emits the expected line `children\?: JSX\.Element;`/u,
  );
  assert.throws(
    () =>
      adaptSvelteBaseProps(
        SVELTE_TOOL_OUTPUT.replace("  class?: string;\n", ""),
      ),
    /no longer emits the expected line `class\?: string;`/u,
  );
  assert.throws(
    () =>
      adaptSvelteBaseProps(
        SVELTE_TOOL_OUTPUT.replace(
          "keyof BaseProps> & BaseProps &",
          "keyof BaseProps> & Other &",
        ),
      ),
    /element types in the form/u,
  );
});

/** A detail shape whose name merely ends in "Event" is a detail, not the event. */
const LOOKALIKE: ResolvedComponent = {
  pkg: "@aurodesignsystem/auro-lookalike",
  version: "1.0.0",
  tagName: "auro-lookalike",
  importPath: "@aurodesignsystem/auro-lookalike",
  isMonorepo: false,
  declaration: {
    kind: "class",
    name: "AuroLookalike",
    tagName: "auro-lookalike",
    customElement: true,
    description: "Events whose detail type name ends in Event.",
    superclass: { name: "LitElement" },
    attributes: [],
    slots: [],
    events: [
      {
        name: "pick",
        description: "A detail shape.",
        type: { text: "PickEvent" },
      },
      {
        name: "real",
        description: "A DOM event.",
        type: { text: "MouseEvent" },
      },
    ],
  },
};

test("an event type is the event itself only when it names a DOM event type", () => {
  const tags = new Map([["auro-lookalike", "myapp-lookalike"]]);
  const contents = buildSvelteTypes([LOOKALIKE], tags).contents;
  assert.match(
    contents,
    /"on:pick"\?: EventHandler<CustomEvent<PickEvent>, HTMLElement>;/u,
  );
  assert.match(
    contents,
    /"on:real"\?: EventHandler<MouseEvent, HTMLElement>;/u,
  );
});
