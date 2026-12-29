/**
 * `auro update` prototype — the usage scanner, one test per markup flavour
 * plus scripts, CSS, imports, registrations and wrappers.
 *
 * @see ../src/scanner/
 */

import assert from "node:assert/strict";
import { test } from "node:test";
import { scanSources, type Usage } from "../src/scanner/index.ts";

const PKG = "@aurodesignsystem/auro-x";
const packages = [{ name: PKG, tags: ["auro-x"] }];

function scan(
  file: string,
  text: string,
  options: {
    aliases?: Record<string, string>;
    extra?: { file: string; text: string }[];
  } = {},
) {
  return scanSources([{ file, text }, ...(options.extra ?? [])], {
    packages,
    aliases: options.aliases,
    cssProperties: ["--auro-x-color"],
  });
}

/** `kind:name` for each usage, optionally with `@via`. */
function summary(usages: Usage[], withVia = false): string[] {
  return usages.map((u) => `${u.kind}:${u.name}${withVia ? `@${u.via}` : ""}`);
}

function includesAll(actual: string[], expected: string[]) {
  for (const item of expected) {
    assert.ok(
      actual.includes(item),
      `missing ${item} in ${JSON.stringify(actual)}`,
    );
  }
}

test("html: tags, attributes, slots and comments", () => {
  const { usages } = scan(
    "index.html",
    `<!-- <auro-x ondark> is not code -->
<auro-x checked appearance="inverse" class="a">
  <span slot="description">Hi</span>
</auro-x>`,
  );
  const names = summary(usages, true);
  includesAll(names, [
    "tag:auro-x@static",
    "attribute:checked@static",
    "attribute:appearance@static",
    "slot:description@static",
  ]);
  assert.ok(!names.includes("attribute:ondark@static"), "comment was scanned");
  assert.ok(
    !names.includes("attribute:class@static"),
    "global attribute reported",
  );
  const appearance = usages.find((u) => u.name === "appearance");
  assert.equal(appearance?.value, "inverse");
  assert.equal(appearance?.line, 2);
});

test("lit: property, boolean and event bindings", () => {
  const { usages } = scan(
    "src/el.js",
    // biome-ignore lint/suspicious/noTemplateCurlyInString: Lit source as text
    "html`<auro-x .checked=${on} ?loading=${busy} appearance=${a} @change=${h}></auro-x>`;",
  );
  const byName = new Map(usages.map((u) => [u.name, u]));
  assert.equal(byName.get("checked")?.kind, "property");
  assert.equal(byName.get("checked")?.caseSensitive, true);
  assert.equal(byName.get("loading")?.kind, "attribute");
  assert.equal(byName.get("appearance")?.valueDynamic, true);
  assert.equal(byName.get("change")?.kind, "event");
});

test("jsx: props are case-sensitive and spreads are reported", () => {
  const { usages } = scan(
    "src/App.jsx",
    `const extra = { tone: "x" };
export const App = () => <auro-x appearance={dark ? "inverse" : "default"} onClick={go} onMyEvent={h} {...extra} />;`,
  );
  const names = summary(usages);
  includesAll(names, ["tag:auro-x", "property:appearance"]);
  assert.ok(
    usages.some((u) => u.kind === "spread"),
    "spread not reported",
  );
  assert.ok(
    !names.some((n) => n.endsWith(":onClick")),
    "native handler reported",
  );
  assert.ok(names.includes("event:MyEvent"), "custom event handler missing");
});

test("vue: bound, event and v-bind usages", () => {
  const { usages } = scan(
    "src/App.vue",
    `<template>
  <auro-x :appearance="mode" :ondark="true" @change="save" v-bind="extra"></auro-x>
</template>
<style scoped>
:deep(auro-x::part(track)) { color: red; }
</style>`,
  );
  const names = summary(usages);
  includesAll(names, [
    "attribute:appearance",
    "attribute:ondark",
    "event:change",
    "css-part:track",
  ]);
  assert.ok(
    usages.some((u) => u.kind === "spread"),
    "v-bind object not reported",
  );
});

test("svelte: on: directives and $$restProps wrappers", () => {
  const wrapper = `<script>export let label;</script>
<auro-x {...$$restProps} on:change>{label}</auro-x>`;
  const { usages, wrappers } = scan(
    "src/App.svelte",
    `<script>import Alert from "./Alert.svelte";</script>
<Alert label="Hi" loading={busy} tone="info" />`,
    { extra: [{ file: "src/Alert.svelte", text: wrapper }] },
  );
  assert.equal(wrappers.length, 1);
  assert.deepEqual(wrappers[0].consumed, ["label"]);
  const forwarded = usages
    .filter((u) => u.via === "wrapper")
    .map((u) => u.name);
  assert.ok(forwarded.includes("loading"));
  assert.ok(!forwarded.includes("label"), "consumed prop was forwarded");
  assert.ok(usages.some((u) => u.kind === "event" && u.name === "change"));
});

test("react: {...rest} wrappers forward props the wrapper doesn't consume", () => {
  const wrapper = `export function Sw({ label, ...rest }) {
  return <auro-x {...rest}>{label}</auro-x>;
}`;
  const { usages, wrappers } = scan(
    "src/App.jsx",
    `import { Sw } from "./Sw.jsx";
export const App = () => <Sw label="Hi" appearance="inverse" />;`,
    { extra: [{ file: "src/Sw.jsx", text: wrapper }] },
  );
  assert.equal(wrappers[0]?.component, "Sw");
  const appearance = usages.find((u) => u.name === "appearance");
  assert.equal(appearance?.via, "wrapper");
  assert.equal(appearance?.writtenAs, "Sw");
  assert.ok(!usages.some((u) => u.name === "label" && u.via === "wrapper"));
});

test("script: imports, registrations and traced element refs", () => {
  const { usages, aliases } = scan(
    "src/main.js",
    `import { registerComponent } from "${PKG}";
import "${PKG}/dist/bundled.js";
registerComponent("acme-x");
const el = document.createElement("auro-x");
el.setAttribute("required", "");
el.appearance = "inverse";
el.addEventListener("change", onChange);
const form = document.querySelector("form");
form.addEventListener("submit", onSubmit);`,
  );
  assert.equal(aliases["acme-x"], "auro-x");
  const names = summary(usages, true);
  includesAll(names, [
    "import:.@static",
    "import:./dist/bundled.js@static",
    "registration:registerComponent@script",
    "attribute:required@script",
    "property:appearance@script",
    "event:change@script",
  ]);
  assert.ok(
    !names.some((n) => n.startsWith("event:submit")),
    "untracked element reported",
  );
});

test("aliases from auro.config.json map custom tags to the package tag", () => {
  const { usages } = scan(
    "index.html",
    '<acme-x appearance="inverse"></acme-x>',
    {
      aliases: { "acme-x": "auro-x" },
    },
  );
  const tag = usages.find((u) => u.kind === "tag");
  assert.equal(tag?.tag, "auro-x");
  assert.equal(tag?.writtenAs, "acme-x");
  assert.ok(usages.some((u) => u.kind === "attribute" && u.tag === "auro-x"));
});

test("css: parts and known or prefixed custom properties", () => {
  const { usages } = scan(
    "src/styles.css",
    `auro-x::part(track) { color: red; }
:root { --auro-x-color: red; --app-color: blue; }
.a { color: var(--auro-x-thumb); }`,
  );
  const names = summary(usages);
  includesAll(names, [
    "css-part:track",
    "css-property:--auro-x-color",
    "css-property:--auro-x-thumb",
  ]);
  assert.ok(!names.includes("css-property:--app-color"));
});
