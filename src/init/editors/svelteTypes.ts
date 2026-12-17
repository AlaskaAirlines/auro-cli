/**
 * Build the Svelte type declarations (`auro-types/auro-svelte.d.ts`) that give
 * Svelte markup tag + prop IntelliSense through the Svelte language server.
 * Pure: `(components, resolvedTags) → EditorArtifact`.
 *
 * The Svelte tool has no per-tag rename hook (no `tagFormatter`), so, like the
 * HTML target, the resolved tags are baked in by pre-swapping the manifest
 * ({@link buildManifest} with `resolvedTags`). We deliberately do NOT pass
 * `componentTypePath`: the tool types each attribute as `Component['field']` only
 * when that hook is set, else it inlines the CEM's own `type.text`, and the
 * class-indexed form resolves to `any` because the shipped Auro packages ship
 * unresolvable class declarations (auro-button's `dist/index.d.ts` imports from a
 * non-published `src/`; auro-formkit subpaths carry no `types` condition). Inlining
 * the CEM type keeps real string-literal unions (`variant` →
 * `"primary" | "secondary" | …`) so values actually complete/validate. Unlike the
 * other two tools this one returns `void` and only writes a file, so we point it
 * at a scratch dir and read the result back.
 *
 * A CEM only declares a component's *own* events, so native DOM event handlers
 * (`on:click`, `on:focus`, …) would otherwise be absent from every element type.
 * Unlike the JSX tool there is no `includeDefaultDOMEvents` flag here; its only
 * lever is `globalEvents`, a string spliced verbatim into the shared
 * `type BaseEvents = { … }`. We pass the events Svelte's own `svelte/elements`
 * types on every element ({@link SVELTE_NATIVE_EVENTS}), each in the Svelte 4
 * `on:` directive, Svelte 5 property, and Svelte 5 capture form, so those
 * handlers type-check on every element. {@link parameterizeBaseEvents} makes
 * `BaseEvents` generic over the element, so `e.currentTarget` is the element as
 * in Svelte's own types, and {@link targetComponentEvents} does the same for a
 * component's own events.
 *
 * The tool's `BaseProps` omits `role`, `tabindex`, `aria-*`, and `data-*` (it spells
 * tab order as React's camelCase `tabIndex`), and the generated element type
 * *replaces* the tag's intrinsic type, so `<auro-button aria-label="Save" />` and
 * `<auro-button tabindex="0" />` are flagged as unknown props.
 * {@link injectGlobalAttributes} (`svelteGlobals: true`, since Svelte's `BaseProps`
 * lacks even the lowercase `role` / `tabindex` HTML globals) splices those plus the
 * standard ARIA / `data-*` set into `BaseProps`; the tool exposes no option for it.
 *
 * Post-processing passes fix what the community tool can't express on its own:
 * {@link labelComponentMembers} (mark component-owned members so IntelliSense
 * distinguishes them from inherited global HTML attributes),
 * {@link addSvelte5EventHandlers} (Svelte 4 *and* 5 syntax for a component's
 * own events),
 * {@link injectGlobalAttributes} (ARIA / `data-*` into `BaseProps`),
 * {@link normalizeEventTypes} (an event with no detail type is `CustomEvent<any>`,
 * not `CustomEvent<never>`; an event typed as an event is that event, not a
 * `CustomEvent` wrapping it),
 * {@link adaptSvelteBaseProps} (accept a string `style` and `null` on any prop;
 * accept Svelte's `class` arrays and objects, `dir="auto"`, and `translate=""`;
 * add the globals and element bindings the tool omits, such as `inert`,
 * `popovertarget`, and `bind:clientWidth`, so that a component's own declaration
 * of the same name still wins), and
 * {@link globalizeSvelteNamespace} (global vs module-scoped augmentation).
 *
 * The tool types props from CEM *attributes*, which are lowercase, so
 * {@link withPropertyAliases} also declares the camelCase property name where it
 * differs only by case (`multiselect` → `multiSelect`); Svelte 5 sets a property
 * when the name exists on the element, so `multiSelect={true}` works at runtime.
 *
 * @see docs/plan/auro_init_cem-check/pt-m2-completion-plan.md → build-order step 2.
 */

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { generateSvelteTypes } from "custom-element-svelte-integration";
import {
  SVELTE_TYPES_FILENAME,
  SVELTE_TYPES_PATH,
} from "#init/editors/layout.js";
import {
  adaptSvelteBaseProps,
  buildManifest,
  type EditorArtifact,
  ensureTrailingNewline,
  injectGlobalAttributes,
  withNormalizedTypeNames,
  withTempDir,
} from "#init/editors/manifest.js";
import type { ResolvedComponent } from "#init/resolver.js";
import type { CemAttribute, Manifest } from "#utils/cem.js";

/**
 * The exact module-scoped `svelteHTML` augmentation the community tool emits
 * (prettier-formatted, so this matches the bytes it writes). Because the
 * generated file has top-level `import`/`export`, it's a *module*: a plain
 * `declare namespace svelteHTML` inside it is module-scoped and never merges
 * into the global `svelteHTML` the Svelte language server actually reads, so
 * element completion silently does nothing. See {@link globalizeSvelteNamespace}.
 */
export const MODULE_SCOPED_SVELTE_NAMESPACE = `declare namespace svelteHTML {
  // eslint-disable-next-line @typescript-eslint/no-empty-interface
  interface IntrinsicElements extends CustomElements {}
}`;

/** The global-scoped replacement that merges into the language server's `svelteHTML`. */
const GLOBAL_SVELTE_NAMESPACE = `declare global {
  namespace svelteHTML {
    // eslint-disable-next-line @typescript-eslint/no-empty-interface
    interface IntrinsicElements extends CustomElements {}
  }
}`;

/**
 * The native events Svelte types on every element, grouped as in the
 * `DOMAttributes` interface of `svelte/elements`, as `[event name, event type]`.
 * Each becomes three `BaseEvents` members ({@link renderNativeEvents}): the Svelte
 * 4 directive (`"on:click"`), the Svelte 5 property (`"onclick"`), and the Svelte
 * 5 capture-phase property (`"onclickcapture"`). A test compares this table with
 * the installed `svelte/elements`, so a Svelte release that adds or retypes an
 * event fails the suite instead of drifting silently.
 *
 * The event types are lib.dom globals (plus `CustomEvent<null>` for Svelte's own
 * transition events), so the artifact needs no `svelte/elements` import: the
 * build writes these types into `dist/custom-element-jsx.d.ts`, which React and
 * Solid projects load too. Two are newer than some TypeScript releases' lib.dom
 * ({@link NEWER_DOM_EVENT_TYPES}).
 */
export const SVELTE_NATIVE_EVENTS: readonly (readonly [
  group: string,
  events: readonly (readonly [name: string, type: string])[],
])[] = [
  [
    "Clipboard events",
    [
      ["copy", "ClipboardEvent"],
      ["cut", "ClipboardEvent"],
      ["paste", "ClipboardEvent"],
    ],
  ],
  [
    "Composition events",
    [
      ["compositionend", "CompositionEvent"],
      ["compositionstart", "CompositionEvent"],
      ["compositionupdate", "CompositionEvent"],
    ],
  ],
  [
    "Focus events",
    [
      ["focus", "FocusEvent"],
      ["focusin", "FocusEvent"],
      ["focusout", "FocusEvent"],
      ["blur", "FocusEvent"],
    ],
  ],
  [
    "Form events",
    [
      ["change", "Event"],
      ["beforeinput", "InputEvent"],
      ["input", "Event"],
      ["reset", "Event"],
      ["submit", "SubmitEvent"],
      ["invalid", "Event"],
      ["formdata", "FormDataEvent"],
    ],
  ],
  [
    "Resource events",
    [
      ["load", "Event"],
      ["error", "Event"],
    ],
  ],
  [
    "Popover events",
    [
      ["beforetoggle", "ToggleEvent"],
      ["toggle", "ToggleEvent"],
    ],
  ],
  [
    "Content visibility events",
    [
      [
        "contentvisibilityautostatechange",
        "ContentVisibilityAutoStateChangeEvent",
      ],
    ],
  ],
  [
    "Keyboard events",
    [
      ["keydown", "KeyboardEvent"],
      ["keypress", "KeyboardEvent"],
      ["keyup", "KeyboardEvent"],
    ],
  ],
  [
    "Media events",
    [
      ["abort", "Event"],
      ["canplay", "Event"],
      ["canplaythrough", "Event"],
      ["cuechange", "Event"],
      ["durationchange", "Event"],
      ["emptied", "Event"],
      ["encrypted", "Event"],
      ["ended", "Event"],
      ["loadeddata", "Event"],
      ["loadedmetadata", "Event"],
      ["loadstart", "Event"],
      ["pause", "Event"],
      ["play", "Event"],
      ["playing", "Event"],
      ["progress", "Event"],
      ["ratechange", "Event"],
      ["seeked", "Event"],
      ["seeking", "Event"],
      ["stalled", "Event"],
      ["suspend", "Event"],
      ["timeupdate", "Event"],
      ["volumechange", "Event"],
      ["waiting", "Event"],
    ],
  ],
  [
    "Mouse and drag events",
    [
      ["auxclick", "MouseEvent"],
      ["click", "MouseEvent"],
      ["contextmenu", "MouseEvent"],
      ["dblclick", "MouseEvent"],
      ["drag", "DragEvent"],
      ["dragend", "DragEvent"],
      ["dragenter", "DragEvent"],
      ["dragexit", "DragEvent"],
      ["dragleave", "DragEvent"],
      ["dragover", "DragEvent"],
      ["dragstart", "DragEvent"],
      ["drop", "DragEvent"],
      ["mousedown", "MouseEvent"],
      ["mouseenter", "MouseEvent"],
      ["mouseleave", "MouseEvent"],
      ["mousemove", "MouseEvent"],
      ["mouseout", "MouseEvent"],
      ["mouseover", "MouseEvent"],
      ["mouseup", "MouseEvent"],
    ],
  ],
  [
    "Selection events",
    [
      ["select", "Event"],
      ["selectionchange", "Event"],
      ["selectstart", "Event"],
    ],
  ],
  [
    "Touch events",
    [
      ["touchcancel", "TouchEvent"],
      ["touchend", "TouchEvent"],
      ["touchmove", "TouchEvent"],
      ["touchstart", "TouchEvent"],
    ],
  ],
  [
    "Pointer events",
    [
      ["gotpointercapture", "PointerEvent"],
      ["pointercancel", "PointerEvent"],
      ["pointerdown", "PointerEvent"],
      ["pointerenter", "PointerEvent"],
      ["pointerleave", "PointerEvent"],
      ["pointermove", "PointerEvent"],
      ["pointerout", "PointerEvent"],
      ["pointerover", "PointerEvent"],
      ["pointerup", "PointerEvent"],
      ["lostpointercapture", "PointerEvent"],
    ],
  ],
  [
    "Gamepad events",
    [
      ["gamepadconnected", "GamepadEvent"],
      ["gamepaddisconnected", "GamepadEvent"],
    ],
  ],
  [
    "Scroll and resize events",
    [
      ["scroll", "UIEvent"],
      ["scrollend", "UIEvent"],
      ["resize", "UIEvent"],
    ],
  ],
  ["Wheel events", [["wheel", "WheelEvent"]]],
  [
    "Animation events",
    [
      ["animationstart", "AnimationEvent"],
      ["animationend", "AnimationEvent"],
      ["animationiteration", "AnimationEvent"],
    ],
  ],
  [
    "Transition events",
    [
      ["transitionstart", "TransitionEvent"],
      ["transitionrun", "TransitionEvent"],
      ["transitionend", "TransitionEvent"],
      ["transitioncancel", "TransitionEvent"],
    ],
  ],
  [
    "Svelte transition events",
    [
      ["outrostart", "CustomEvent<null>"],
      ["outroend", "CustomEvent<null>"],
      ["introstart", "CustomEvent<null>"],
      ["introend", "CustomEvent<null>"],
    ],
  ],
  [
    "Message events",
    [
      ["message", "MessageEvent"],
      ["messageerror", "MessageEvent"],
    ],
  ],
  ["Document events", [["visibilitychange", "Event"]]],
  [
    "Other global events",
    [
      ["beforematch", "Event"],
      ["cancel", "Event"],
      ["close", "Event"],
      ["fullscreenchange", "Event"],
      ["fullscreenerror", "Event"],
    ],
  ],
];

/**
 * Events Svelte types without a capture-phase property. `mouseenter` and
 * `mouseleave` don't bubble, and the gamepad events fire on `window`.
 */
export const SVELTE_EVENTS_WITHOUT_CAPTURE: ReadonlySet<string> = new Set([
  "mouseenter",
  "mouseleave",
  "gamepadconnected",
  "gamepaddisconnected",
]);

/**
 * Event types in {@link SVELTE_NATIVE_EVENTS} that some TypeScript releases'
 * lib.dom lacks: `ToggleEvent` arrived in TypeScript 5.2, and
 * `ContentVisibilityAutoStateChangeEvent` later. Naming one directly would fail a
 * project on an older compiler with `skipLibCheck: false`, and the build's
 * `dist/custom-element-jsx.d.ts` reaches React and Solid projects too. These are
 * written as `DomEvent<"Name">` instead ({@link EVENT_HANDLER_TYPE}), which is the
 * lib.dom type where it exists and `Event` where it doesn't.
 */
const NEWER_DOM_EVENT_TYPES: ReadonlySet<string> = new Set([
  "ToggleEvent",
  "ContentVisibilityAutoStateChangeEvent",
]);

/**
 * Renders {@link SVELTE_NATIVE_EVENTS} as `BaseEvents` members, ready for the
 * tool's `globalEvents` option, which splices the string verbatim inside `type
 * BaseEvents = {…}`. Each handler is `EventHandler<Event, T>`, where `T` is the
 * element ({@link parameterizeBaseEvents}), so `e.currentTarget` is the element,
 * as in Svelte's own types. The tool's string has 2-space indentation and ends in
 * a newline so it slots between `type BaseEvents = {` and `};`.
 * {@link addSvelte5EventHandlers} only matches `=> void;` handlers, so it leaves
 * these alone.
 */
function renderNativeEvents(): string {
  const lines = SVELTE_NATIVE_EVENTS.flatMap(([group, events]) => [
    `  // ${group}`,
    ...events.flatMap(([name, type]) => {
      const event = NEWER_DOM_EVENT_TYPES.has(type)
        ? `DomEvent<"${type}">`
        : type;
      const handler = `EventHandler<${event}, T>;`;
      return [
        `  "on:${name}"?: ${handler}`,
        `  "on${name}"?: ${handler}`,
        ...(SVELTE_EVENTS_WITHOUT_CAPTURE.has(name)
          ? []
          : [`  "on${name}capture"?: ${handler}`]),
      ];
    }),
  ]);
  return `\n${lines.join("\n")}\n`;
}

/**
 * The community tool emits every event handler in Svelte 4 *directive* form only
 * — `"on:${event.name}"?: (e: CustomEvent<…>) => void;` (its index.js:295). Svelte
 * 5 replaced the `on:event` directive with plain event-handler **properties**
 * (`<el onclick={…}>`), so a Svelte 5 component that writes `onclick={…}` finds no
 * matching member on the element type and the language server flags it.
 *
 * For each emitted `"on:NAME"?: <handler>;` line, emit an additional sibling
 * `"onNAME"?: <handler>;` carrying the identical `CustomEvent` signature, so both
 * the Svelte 4 directive and the Svelte 5 property form resolve against the same
 * event type. A long signature is wrapped over several lines by prettier, so the
 * match crosses lines: matching only one line left such an event (for example
 * `auroMenu-loadingChange`) without its Svelte 5 property form. The `on` +
 * verbatim-name convention matches what the JSX tool already emits. Components with no events produce no matches and pass through
 * unchanged, so this is a safe no-op when there is nothing to augment.
 */
const SVELTE4_EVENT_HANDLER =
  /^([ \t]*)"on:([^"]+)"(\?:(?:(?!\n[ \t]*["/])[\s\S])*?=> void;)$/gmu;

function addSvelte5EventHandlers(contents: string): string {
  return contents.replace(
    SVELTE4_EVENT_HANDLER,
    (_match, indent, name, handler) =>
      `${indent}"on:${name}"${handler}\n${indent}"on${name}"${handler}`,
  );
}

/**
 * Resolve name collisions between a component's CEM members and the shared
 * `BaseProps`/`BaseEvents` blocks ASYMMETRICALLY, because the right winner
 * differs for events vs global attributes.
 *
 * The tool maps every element as `Partial<<Name>Props & BaseProps & BaseEvents>`.
 * `BaseProps` carries the inherited global HTML attributes (`tabindex`, `id`,
 * `role`, …) and {@link SVELTE_NATIVE_EVENTS} folds the native handlers into
 * `BaseEvents`. A TypeScript intersection of object types intersects SAME-NAMED
 * members, so any name a component redeclares collides with the base copy, and a
 * bare intersection breaks a legitimate value two different ways:
 *
 *   • Events: a CEM event named like a native one (`input`, `click`, `change`,
 *     `submit`, `load`, `error`, `scroll`, …) is in both `<Name>Props` (typed
 *     `EventHandler<CustomEvent<…>, Element>`) and `BaseEvents` (typed
 *     `EventHandler<Event | …, Element>`). The member becomes the intersection of
 *     the two handler types; a handler must satisfy BOTH, and the intended
 *     CustomEvent handler is rejected by the native half (parameter
 *     contravariance).
 *   • Attributes: a CEM attribute whose type differs from the injected global
 *     (auro-button documents `tabindex` as a `string` for its `.tabindex` property
 *     form, while the global `tabindex` is deliberately `number`, since svelte2tsx
 *     coerces the literal in `tabindex="0"` to a number; see {@link
 *     injectGlobalAttributes}). The member becomes `string & number` = `never`,
 *     which under `Partial<>` is `undefined`, so even a valid `tabindex="0"` is
 *     rejected.
 *
 * The winner differs by kind:
 *
 *   • For EVENTS the component wins: its CEM `CustomEvent` signature is strictly
 *     more precise than the generic native handler, so `BaseEvents` yields the
 *     colliding name: `Omit<BaseEvents<Element>, keyof <Name>Props>`.
 *   • For global ATTRIBUTES the base wins: the global carries the framework's
 *     coercion-aware typing (`tabindex: number`), which a CEM restating the
 *     attribute as a raw `string` would only degrade, so the component's props
 *     yield the colliding global names: `Omit<<Name>Props, keyof BaseProps>`.
 *
 * Net mapping:
 * `Partial<Omit<<Name>Props, keyof BaseProps> & BaseProps & Omit<BaseEvents<Element>, keyof <Name>Props>>`,
 * where `Element` is the element's type ({@link overrideCollidingBaseMembers}).
 * A component-only attribute (`variant`, `shape`, …) is in neither base block, so
 * it is untouched; a component that redeclares nothing collides on nothing.
 */
const CUSTOM_ELEMENT_MAPPING =
  /^(\s*"[^"]+": Partial<)(\w+)Props & BaseProps & BaseEvents(>;)$/gm;

/**
 * Also passes each element's type to `BaseEvents` ({@link parameterizeBaseEvents}),
 * so a native handler's `e.currentTarget` is that element. `elementType` maps a
 * class name to the type; see {@link renderSvelteElementTypes}.
 */
function overrideCollidingBaseMembers(
  contents: string,
  elementType: (className: string) => string,
): string {
  let matched = false;
  const next = contents.replace(
    CUSTOM_ELEMENT_MAPPING,
    (_match, head, name, tail) => {
      matched = true;
      return (
        `${head}Omit<${name}Props, keyof BaseProps> & BaseProps &` +
        ` Omit<BaseEvents<${elementType(name)}>, keyof ${name}Props>${tail}`
      );
    },
  );
  // A silent no-op would ship the un-rewritten `Partial<<Name>Props & BaseProps &
  // BaseEvents>` form, whose same-named members collapse (a native-named CEM event
  // to an unsatisfiable intersection, a restated global attribute to `never`) —
  // invisibly, until a consumer hits it. Mirror globalizeSvelteNamespace: if the
  // expected element mapping isn't present, the upstream format drifted, so fail
  // loudly here rather than downstream in the tsc smoke.
  if (!matched) {
    throw new Error(
      "custom-element-svelte-integration no longer emits the expected " +
        "`Partial<<Name>Props & BaseProps & BaseEvents>` element mapping; the " +
        "base-member collision rewrite in svelteTypes.ts must be updated to " +
        "match the new output.",
    );
  }
  return next;
}

/** The tool's `BaseEvents` opening line. */
const BASE_EVENTS_OPEN = "type BaseEvents = {\n";

/**
 * The types the handlers use, declared in the artifact rather than imported, for
 * the reason given at {@link SVELTE_NATIVE_EVENTS}:
 *
 * - `EventHandler<E, T>`: Svelte's handler shape (`EventHandler` in
 *   `svelte/elements`), the event with `currentTarget` narrowed to the element
 *   the handler is on. Unconstrained, so an unusual event type in a manifest
 *   can't break the file.
 * - `DomEvent<Name>`: the lib.dom event type `Name`, read through `typeof
 *   globalThis` so that a compiler whose lib.dom lacks it gets `Event` instead of
 *   an error ({@link NEWER_DOM_EVENT_TYPES}).
 */
const EVENT_HANDLER_TYPE = `/**
 * An event handler whose \`currentTarget\` is the element it's on, the shape of
 * Svelte's own \`EventHandler\` type.
 */
type EventHandler<E, T> = (event: E & { currentTarget: EventTarget & T }) => any;

/**
 * The DOM event type \`Name\`, or \`Event\` when this TypeScript release's lib.dom
 * doesn't declare it.
 */
type DomEvent<Name extends string> = typeof globalThis extends Record<Name, { prototype: infer E }> ? E : Event;

`;

/**
 * Make `BaseEvents` generic over the element type `T` that its handlers
 * ({@link renderNativeEvents}) give `currentTarget`, and declare
 * {@link EVENT_HANDLER_TYPE} just before it. Without `T`, `e.currentTarget` was
 * `EventTarget | null`, so `onclick={(e) => e.currentTarget.closest("form")}`
 * failed, and so did a handler typed with Svelte's own `MouseEventHandler<…>`,
 * which wrapper components pass through.
 *
 * @throws If the tool no longer emits {@link BASE_EVENTS_OPEN}, for the same
 *   reason as {@link globalizeSvelteNamespace}.
 */
function parameterizeBaseEvents(contents: string): string {
  if (!contents.includes(BASE_EVENTS_OPEN)) {
    throw new Error(
      "custom-element-svelte-integration no longer emits the expected " +
        "`type BaseEvents = {` block; the handler typing in svelteTypes.ts " +
        "must be updated to match the new output.",
    );
  }
  return contents.replace(
    BASE_EVENTS_OPEN,
    `${EVENT_HANDLER_TYPE}type BaseEvents<T> = {\n`,
  );
}

/**
 * One component event handler after {@link normalizeEventTypes} and
 * {@link addSvelte5EventHandlers}: `"on:name"?: (e: Type) => void;` or
 * `"onname"?: …`, possibly wrapped over several lines by prettier. The lookahead
 * stops a match at the next entry or comment, as in {@link WRAPPED_EVENT_HANDLER}.
 */
const COMPONENT_EVENT_HANDLER =
  /^([ \t]*"on:?[^"]+"\?: )\(\s*e: ((?:(?!\n[ \t]*["/])[\s\S])*?),?\s*\) => void;$/gmu;

/**
 * Types each component event handler as {@link EVENT_HANDLER_TYPE} on its
 * element, as the native handlers are, so `e.currentTarget` is the element in
 * component events too. A wrapper can then spread Svelte's `HTMLAttributes` onto
 * a component whose event shares a name with a native event that Svelte types as
 * a plain `Event`, such as the formkit `input`, `change`, and `reset` events:
 * Svelte's `oninput` handler expects that `currentTarget`. `submit` is the
 * exception. Svelte types `onsubmit` and `on:submit` with a `SubmitEvent`, which
 * auro-form's `CustomEvent` isn't, so a spread that includes them is rejected.
 * That error is correct: the handler would read a `submitter` that isn't there.
 * Blocks for classes `elementType` doesn't know (`BaseProps`) are left alone.
 */
function targetComponentEvents(
  contents: string,
  elementType: (className: string) => string | undefined,
): string {
  return contents.replace(PROPS_BLOCK, (whole, className, body) => {
    const element = elementType(className);
    if (element === undefined) {
      return whole;
    }
    const targeted = body.replace(
      COMPONENT_EVENT_HANDLER,
      (_match: string, head: string, type: string) =>
        `${head}EventHandler<${type.replace(/\s+/gu, " ").trim()}, ${element}>;`,
    );
    return `type ${className}Props = {\n${targeted}\n};`;
  });
}

/**
 * Matches one generated per-component props block —
 * `type <ClassName>Props = {\n …members… \n};` — capturing the class-name stem
 * (group 1, e.g. `AuroButton` from `AuroButtonProps`) and the block body (group
 * 2). The trailing `\n};` at column 0 bounds the block; member lines are indented
 * so the non-greedy body stops at the first closing brace. This also matches the
 * fixed `BaseProps` block, which {@link labelComponentMembers} filters out by
 * class name (`BaseEvents` has no `Props` suffix, so it never matches).
 */
const PROPS_BLOCK = /^type (\w+)Props = \{\n([\s\S]*?)\n\};$/gm;

/** Start of every single-line JSDoc the tool emits for a component member. */
const MEMBER_JSDOC_OPEN = /\/\*\* /g;

/**
 * The Svelte language server flattens each element's type
 * (`Partial<<Name>Props & BaseProps & BaseEvents>`) into one alphabetized
 * completion list with identical icons, so a component's own members (`variant`,
 * `shape`) are visually indistinguishable from the inherited global HTML
 * attributes (`id`, `class`, `title`). We can't change the icon or grouping (the
 * language server owns those), but we *can* prefix a marker into the JSDoc that
 * shows in the hover/completion docs pane.
 *
 * For every member inside a per-component `type <Name>Props` block, prefix
 * `【<label>】 ` onto its JSDoc. `<label>` is the tag the consumer actually
 * writes in markup — the registered tag when the project renamed it, falling back
 * to the component class name when it kept the default `auro-*` tag (so the marker
 * never just echoes the obvious default). `markerByClass` is keyed by class name
 * (`declaration.name`), which is exactly the `<Name>` stem of each props block.
 * Blocks whose stem is not a known component — `BaseProps` — are returned
 * untouched, so inherited attributes stay unmarked and remain the visual "other"
 * group. Members without JSDoc (e.g. the Svelte 5 `"onNAME"` handler sibling) have
 * nothing to prefix and pass through unchanged.
 */
function labelComponentMembers(
  contents: string,
  markerByClass: ReadonlyMap<string, string>,
): string {
  return contents.replace(PROPS_BLOCK, (whole, className, body) => {
    const label = markerByClass.get(className);
    if (label === undefined) {
      return whole;
    }
    const marked = body.replace(MEMBER_JSDOC_OPEN, `/** 【${label}】 `);
    return `type ${className}Props = {\n${marked}\n};`;
  });
}

/**
 * Build the class-name → marker-label map {@link labelComponentMembers} consumes.
 * The label is the registered tag (what the consumer writes in markup); when the
 * project kept the component's default `auro-*` tag we fall back to the class name
 * rather than repeat the obvious default. Keyed by `declaration.name` to match the
 * `<Name>Props` block stems the tool emits.
 */
function markerLabelsByClass(
  components: readonly ResolvedComponent[],
  resolvedTags: ReadonlyMap<string, string>,
): Map<string, string> {
  return new Map(
    components.map((component) => {
      const defaultTag = component.tagName;
      const resolvedTag = resolvedTags.get(defaultTag) ?? defaultTag;
      const label =
        resolvedTag === defaultTag ? component.declaration.name : resolvedTag;
      return [component.declaration.name, label];
    }),
  );
}

/**
 * Wraps the tool's module-scoped `declare namespace svelteHTML` in `declare
 * global { … }` so it augments the global `svelteHTML` namespace the Svelte
 * language server reads. `auro build` uses the same pattern in each
 * component's `dist/custom-element-jsx.d.ts`. Without the wrapper, the
 * augmentation has no effect in a module file and Svelte element completion
 * never appears.
 *
 * @throws If the expected block is missing, such as after
 *   `custom-element-svelte-integration` changes its output. Returning the
 *   string unchanged would silently ship the broken module-scoped form, so the
 *   drift fails loudly, where the tests catch it.
 */
function globalizeSvelteNamespace(contents: string): string {
  if (!contents.includes(MODULE_SCOPED_SVELTE_NAMESPACE)) {
    throw new Error(
      "custom-element-svelte-integration no longer emits the expected " +
        "`declare namespace svelteHTML` block; the global-augmentation rewrite " +
        "in svelteTypes.ts must be updated to match the new output.",
    );
  }
  return contents.replace(
    MODULE_SCOPED_SVELTE_NAMESPACE,
    GLOBAL_SVELTE_NAMESPACE,
  );
}

/**
 * The DOM event types a manifest may name as an event's type. A closed list, not a
 * `…Event` pattern: a detail type that merely ends in `Event` (`PickEvent`) is a
 * detail shape, not the event itself.
 */
const DOM_EVENT_TYPES = [
  "Event",
  "UIEvent",
  "MouseEvent",
  "PointerEvent",
  "KeyboardEvent",
  "FocusEvent",
  "InputEvent",
  "WheelEvent",
  "TouchEvent",
  "DragEvent",
  "ClipboardEvent",
  "AnimationEvent",
  "TransitionEvent",
  "CompositionEvent",
  "SubmitEvent",
  "ErrorEvent",
  "ProgressEvent",
  "StorageEvent",
  "ToggleEvent",
  "MessageEvent",
  "PopStateEvent",
  "HashChangeEvent",
  "BeforeUnloadEvent",
  "FormDataEvent",
];

/** An event type name: `CustomEvent`, `CustomEvent<…>`, or a DOM event type. */
const EVENT_TYPE_NAME = new RegExp(
  `^(?:CustomEvent(?:<.+>)?|${DOM_EVENT_TYPES.join("|")})$`,
  "u",
);

/**
 * One handler entry the tool writes for a component event:
 * `"on:name"?: (e: CustomEvent<T>) => void;`. A long one is wrapped by prettier
 * over several lines (`(` newline `e: …,` newline `) => void;`), so the match
 * crosses lines. The lookahead stops it at the next entry or comment, so one match
 * never swallows its neighbour.
 */
const WRAPPED_EVENT_HANDLER =
  /^([ \t]*"on:?[^"]+"\?: )\(\s*e: CustomEvent<((?:(?!\n[ \t]*["/])[\s\S])*?)>,?\s*\) => void;$/gmu;

/**
 * Correct the event handler types the tool writes for component events. It wraps
 * the manifest's event `type.text` as the *detail* type, which is wrong in two
 * ways:
 *
 *  - No type: `CustomEvent<never>`, so a handler reading `e.detail` (or any field)
 *    fails to compile even when the event carries data. Real formkit manifests
 *    leave 13 of 65 events untyped. It becomes `CustomEvent<any>`, as the JSX tool
 *    emits for the same events.
 *  - A type that names the event itself (`CustomEvent`, `Event`, `InputEvent`,
 *    `CustomEvent<{ … }>`): it becomes `CustomEvent<CustomEvent>`, typing `detail`
 *    as an event. Real manifests do this for most events (`auro-checkbox`
 *    `auroCheckbox-input` is `CustomEvent`). The event type itself is the handler
 *    argument, as in the JSX output: `(e: CustomEvent)`, `(e: Event)`.
 *
 * A type that really is a detail shape (`{ id: string }`) is left alone. A handler
 * written for an unrelated event type is still rejected, because `CustomEvent`
 * lacks that event's fields.
 */
function normalizeEventTypes(contents: string): string {
  return contents.replace(
    WRAPPED_EVENT_HANDLER,
    (match: string, head: string, inner: string) => {
      // A wrapped entry may spread its type over several lines.
      const type = inner.replace(/\s+/gu, " ").trim();
      if (type === "never") {
        return `${head}(e: CustomEvent<any>) => void;`;
      }
      return EVENT_TYPE_NAME.test(type)
        ? `${head}(e: ${type}) => void;`
        : match;
    },
  );
}

/**
 * Add a camelCase property-name sibling for each attribute whose `fieldName`
 * differs from its `name` only by case. Svelte markup may set the property
 * (`<auro-select multiSelect />`) as well as the attribute (`multiselect`), but
 * the tool only declares the attribute names, so the property form was flagged
 * as an unknown prop. Skipped on purpose:
 *
 *  - `on*` names (`ondark` → `onDark`): Svelte 5 reads a prop named `on…` as an
 *    event handler, so declaring it would mislead.
 *  - Names that differ by more than case (`open` → `isPopoverVisible`,
 *    `data-active` → `onActive`): not a spelling of the same attribute.
 *  - Names that are already declared on the component.
 *
 * The sibling keeps the attribute's type; a name that collides with a global
 * (`tabindex` → `tabIndex`) yields to it through the collision rule.
 */
function withPropertyAliases(manifest: Manifest): Manifest {
  const aliasesFor = (attributes: CemAttribute[]): CemAttribute[] => {
    const declared = new Set(attributes.map((attribute) => attribute.name));
    const aliases: CemAttribute[] = [];
    for (const attribute of attributes) {
      const field = attribute.fieldName;
      if (
        !field ||
        field === attribute.name ||
        field.toLowerCase() !== attribute.name.toLowerCase() ||
        /^on[A-Z]/u.test(field) ||
        declared.has(field)
      ) {
        continue;
      }
      declared.add(field);
      aliases.push({
        ...attribute,
        name: field,
        fieldName: field,
        description:
          `${attribute.description ?? ""} (Property-name form of the \`${attribute.name}\` attribute.)`.trim(),
      });
    }
    return aliases;
  };

  return {
    ...manifest,
    modules: manifest.modules?.map((mod) => ({
      ...mod,
      declarations: mod.declarations?.map((declaration) =>
        declaration.attributes
          ? {
              ...declaration,
              attributes: [
                ...declaration.attributes,
                ...aliasesFor(declaration.attributes),
              ],
            }
          : declaration,
      ),
    })),
  };
}

/**
 * Renders the Svelte `.d.ts` for the resolved component set. Returns the
 * artifact's project-root-relative path plus its contents; writing is the
 * caller's job.
 */
export function buildSvelteTypes(
  components: readonly ResolvedComponent[],
  resolvedTags: ReadonlyMap<string, string>,
): EditorArtifact {
  return {
    filename: SVELTE_TYPES_PATH,
    contents: ensureTrailingNewline(
      globalizeSvelteNamespace(
        renderSvelteElementTypes(
          withNormalizedTypeNames(buildManifest(components, resolvedTags)),
          markerLabelsByClass(components, resolvedTags),
        ),
      ),
    ),
  };
}

/**
 * Generates the Svelte element types for `manifest` and applies the fixes
 * `auro init` makes to the generator's output: native DOM handlers in Svelte 4
 * and 5 syntax, the ARIA, `data-*`, `role`, and `tabindex` globals, Svelte's
 * element bindings, the collision rules, and `null` on every prop.
 * `markerByClass` maps a class name to the label shown in front of its members'
 * docs. `elementTypeByClass` maps a class name to the type a handler's
 * `e.currentTarget` gets on that element; a class it doesn't list gets
 * `HTMLElement`. `auro init` passes none, since its artifact imports no classes.
 *
 * The result still ends in the tool's module-scoped `declare namespace
 * svelteHTML` block ({@link MODULE_SCOPED_SVELTE_NAMESPACE}), which has no effect in a
 * module file. `auro init` wraps it in `declare global`; `auro build` replaces
 * it with its own.
 */
export function renderSvelteElementTypes(
  manifest: Manifest,
  markerByClass: ReadonlyMap<string, string>,
  elementTypeByClass: ReadonlyMap<string, string> = new Map(),
): string {
  const contents = withTempDir((outdir) => {
    generateSvelteTypes(withPropertyAliases(manifest), {
      outdir,
      fileName: SVELTE_TYPES_FILENAME,
      hideLogs: true,
      // Fold native DOM event handlers into the shared BaseEvents type; a CEM
      // only declares a component's own events, so without this native handlers
      // are absent. All three Svelte forms are rendered here.
      globalEvents: renderNativeEvents(),
      // No `componentTypePath`: inline the CEM's `type.text` (real unions) instead
      // of `Component['field']`, which resolves to `any` against the packages'
      // unresolvable class .d.ts. See the module header for the full rationale.
    });
    return readFileSync(join(outdir, SVELTE_TYPES_FILENAME), "utf-8");
  });

  // Only component classes get a type; `BaseProps` matches the props-block
  // pattern too and must be left alone.
  const elementType = (className: string): string | undefined =>
    markerByClass.has(className)
      ? (elementTypeByClass.get(className) ?? "HTMLElement")
      : undefined;
  const elementTypeOf = (className: string): string =>
    elementType(className) ?? "HTMLElement";

  // After the collision override: it extends the element mapping that
  // override writes.
  return adaptSvelteBaseProps(
    overrideCollidingBaseMembers(
      injectGlobalAttributes(
        parameterizeBaseEvents(
          targetComponentEvents(
            addSvelte5EventHandlers(
              labelComponentMembers(
                normalizeEventTypes(contents),
                markerByClass,
              ),
            ),
            elementType,
          ),
        ),
        // Svelte's BaseProps lacks the lowercase `role` / `tabindex` HTML
        // globals too, so add them alongside the ARIA set.
        { svelteGlobals: true },
      ),
      elementTypeOf,
    ),
  );
}
