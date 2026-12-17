/**
 * Svelte markup against the `auro init --svelte` artifact, checked by the real
 * `svelte-check` (AB#1700043 follow-up).
 *
 * The artifact keeps its own lists of native events, globals, and bindings rather
 * than importing `svelte/elements` (see `SVELTE_NATIVE_EVENTS` in svelteTypes.ts).
 * These tests cover the two ways those lists can fall short of Svelte's own
 * types: a markup pattern Svelte accepts on a native element that the artifact
 * rejects on an Auro element, and a Svelte release that adds or retypes an event
 * the table doesn't have yet.
 */

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import path from "node:path";
import { test } from "node:test";
import ts from "typescript";
import {
  buildSvelteTypes,
  SVELTE_EVENTS_WITHOUT_CAPTURE,
  SVELTE_NATIVE_EVENTS,
} from "../src/init/editors/svelteTypes.ts";
import { COMPONENTS, RESOLVED_TAGS } from "./support.editors.ts";
import { linkSvelte, svelteCheckErrors, tempCwd } from "./support.ts";

const require = createRequire(import.meta.url);

/** The members of an interface in the installed `svelte/elements`, by name. */
function svelteMembers(interfaceName: string): Map<string, string> {
  // `svelte/elements` exports only types, so find the file next to its package.json.
  const file = path.join(
    path.dirname(require.resolve("svelte/package.json")),
    "elements.d.ts",
  );
  const source = ts.createSourceFile(
    file,
    readFileSync(file, "utf-8"),
    ts.ScriptTarget.Latest,
    true,
  );
  const members = new Map<string, string>();
  source.forEachChild((node) => {
    if (!ts.isInterfaceDeclaration(node) || node.name.text !== interfaceName) {
      return;
    }
    for (const member of node.members) {
      if (ts.isPropertySignature(member) && member.type) {
        const name = ts.isStringLiteral(member.name)
          ? member.name.text
          : member.name.getText(source);
        members.set(name, member.type.getText(source).replace(/\s+/gu, " "));
      }
    }
  });
  assert.ok(members.size > 0, `svelte/elements declares ${interfaceName}`);
  return members;
}

/**
 * The event type a `svelte/elements` handler type takes: `MouseEventHandler<T>`
 * is `MouseEvent`, `EventHandler<InputEvent, T>` is `InputEvent`, and the form
 * handlers and a bare `EventHandler` take `Event`.
 */
function handledEvent(handlerType: string): string {
  const type = handlerType
    .replace(/\|\s*undefined\s*\|\s*null\s*$/u, "")
    .replace(/^\s*\|\s*/u, "")
    .trim();
  const generic = /^EventHandler<(.+), T>$/u.exec(type);
  if (generic) {
    return generic[1];
  }
  if (
    type === "EventHandler" ||
    /^(?:Form|Change)EventHandler<T>$/u.test(type)
  ) {
    return "Event";
  }
  const named = /^(\w+Event)Handler<T>$/u.exec(type);
  assert.ok(named, `unrecognized Svelte handler type: ${type}`);
  return named[1];
}

test("the native event table matches the installed svelte/elements DOMAttributes", () => {
  const members = svelteMembers("DOMAttributes");
  const expected = new Map<string, string>();
  const withoutCapture = new Set<string>();
  for (const [name, type] of members) {
    const directive = /^on:(\w+)$/u.exec(name);
    if (!directive) {
      continue;
    }
    const event = directive[1];
    expected.set(event, handledEvent(type));
    assert.equal(
      members.has(`on${event}`),
      true,
      `Svelte declares the on${event} property`,
    );
    if (!members.has(`on${event}capture`)) {
      withoutCapture.add(event);
    }
  }

  const table = new Map(
    SVELTE_NATIVE_EVENTS.flatMap(([, events]) => [...events]),
  );
  // A failure here means a Svelte upgrade added, removed, or retyped an event:
  // update SVELTE_NATIVE_EVENTS in svelteTypes.ts to match.
  assert.deepEqual(
    Object.fromEntries([...table].sort()),
    Object.fromEntries([...expected].sort()),
  );
  assert.deepEqual(
    [...SVELTE_EVENTS_WITHOUT_CAPTURE].sort(),
    [...withoutCapture].sort(),
  );
});

test("the artifact declares every element binding svelte/elements does", () => {
  const contents = buildSvelteTypes(COMPONENTS, RESOLVED_TAGS).contents;
  const bindings = [
    ...svelteMembers("DOMAttributes").keys(),
    ...svelteMembers("HTMLAttributes").keys(),
  ].filter((name) => name.startsWith("bind:"));
  assert.ok(bindings.length > 0);
  for (const binding of bindings) {
    assert.match(
      contents,
      new RegExp(`^ {2}"${binding}"\\?:`, "mu"),
      `${binding} is declared`,
    );
  }
});

/**
 * Svelte components a consumer writes against the `auro init` artifact. The
 * fixture's `legacy-input` declares no events, so these exercise the native
 * handlers; `myapp-button` declares its own `click` event.
 */
const MARKUP = {
  "Good.svelte": [
    '<script lang="ts">',
    '  import type { HTMLAttributes, MouseEventHandler } from "svelte/elements";',
    "  let { ...rest }: HTMLAttributes<HTMLElement> = $props();",
    "  const focus: MouseEventHandler<HTMLElement> = (e) => e.currentTarget.focus();",
    "  let width = $state(0);",
    "  let rect = $state<DOMRectReadOnly>();",
    "  let focused = $state(false);",
    '  let text = $state("");',
    "  let active = $state(false);",
    "</script>",
    "",
    "<legacy-input {...rest}></legacy-input>",
    '<legacy-input onclick={(e) => e.currentTarget.closest("form")}></legacy-input>',
    "<legacy-input onclick={focus}></legacy-input>",
    '<legacy-input class={["x", active && "y"]}></legacy-input>',
    "<legacy-input class={{ x: active }}></legacy-input>",
    '<legacy-input dir="auto" translate=""></legacy-input>',
    "<legacy-input onclickcapture={focus} onkeydowncapture={(e) => e.key}></legacy-input>",
    "<legacy-input onauxclick={(e) => e.button} onbeforeinput={(e) => e.data}></legacy-input>",
    "<legacy-input oncompositionstart={(e) => e.data} onscrollend={(e) => e.type}></legacy-input>",
    "<legacy-input ontoggle={(e) => e.newState} onbeforetoggle={(e) => e.oldState}></legacy-input>",
    "<legacy-input onselect={(e) => e.type} oninvalid={(e) => e.type}></legacy-input>",
    "<legacy-input ontransitionrun={(e) => e.propertyName} ontransitioncancel={(e) => e.elapsedTime}></legacy-input>",
    "<legacy-input onintrostart={(e) => e.detail} onoutroend={(e) => e.detail}></legacy-input>",
    "<legacy-input bind:clientWidth={width} bind:contentRect={rect} bind:focused={focused}></legacy-input>",
    '<legacy-input contenteditable="true" bind:innerText={text} bind:textContent={text}></legacy-input>',
    '<legacy-input autocapitalize="words" autocorrect="on" writingsuggestions="true"></legacy-input>',
    '<legacy-input itemprop="name" itemscope itemtype="https://schema.org/Thing" itemid="a" itemref="b"></legacy-input>',
    '<myapp-button onclick={(e) => e.currentTarget.closest("form")}>Save</myapp-button>',
    "",
  ].join("\n"),
  "Legacy.svelte": [
    '<script lang="ts">',
    '  import type { MouseEventHandler } from "svelte/elements";',
    "  const focus: MouseEventHandler<HTMLElement> = (e) => e.currentTarget.focus();",
    "</script>",
    "",
    "<legacy-input on:click={focus}></legacy-input>",
    '<legacy-input on:click={(e) => e.currentTarget.closest("form")}></legacy-input>',
    "<myapp-button on:click={(e) => e.detail}>Save</myapp-button>",
    "",
  ].join("\n"),
  // One error per markup line, so each line is an assertion. The empty
  // `lang="ts"` script makes svelte-check type-check the file as TypeScript.
  "Bad.svelte": [
    '<script lang="ts"></script>',
    "",
    "<legacy-input onclick={(e) => e.currentTarget.notAThing}></legacy-input>",
    '<legacy-input dir="sideways"></legacy-input>',
    '<legacy-input translate="maybe"></legacy-input>',
    "<legacy-input onkeydowncapture={(e) => e.button}></legacy-input>",
    '<legacy-input autocorrect="sometimes"></legacy-input>',
    "",
  ].join("\n"),
};

test("svelte-check accepts Svelte's handler, attribute, and binding forms on an Auro element", async (t) => {
  const cwd = await tempCwd(t);
  const artifact = buildSvelteTypes(COMPONENTS, RESOLVED_TAGS);
  await mkdir(path.join(cwd, path.dirname(artifact.filename)), {
    recursive: true,
  });
  await writeFile(path.join(cwd, artifact.filename), artifact.contents);
  await linkSvelte(cwd);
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
      include: ["src", path.dirname(artifact.filename)],
    }),
  );
  await mkdir(path.join(cwd, "src"), { recursive: true });
  for (const [name, source] of Object.entries(MARKUP)) {
    await writeFile(path.join(cwd, "src", name), source);
  }

  const errors = svelteCheckErrors(cwd);
  const bad = (pattern: RegExp): boolean =>
    errors.some(
      (error) => /^src[\\/]Bad\.svelte: /u.test(error) && pattern.test(error),
    );

  assert.deepEqual(
    errors.filter((error) => !/^src[\\/]Bad\.svelte: /u.test(error)),
    [],
  );
  assert.ok(
    bad(/'notAThing' does not exist on type 'EventTarget & HTMLElement'/u),
  );
  assert.ok(bad(/"sideways"/u));
  assert.ok(bad(/"maybe"/u));
  assert.ok(bad(/'button' does not exist on type 'KeyboardEvent/u));
  assert.ok(bad(/"sometimes"/u));
  assert.equal(errors.length, 5, errors.join("\n"));
});
