/**
 * `auro update` prototype — the pure building blocks: the deprecation grammar
 * (TRD §11.2), reading a CEM into the API model, package-surface resolution,
 * the structured API diff, and CHANGELOG parsing.
 *
 * @see ../src/update/
 */

import assert from "node:assert/strict";
import { test } from "node:test";
import type {
  ApiDescription,
  PackageSurface,
} from "../src/update/api-model.ts";
import {
  type CemManifest,
  findField,
  readCem,
} from "../src/update/api-model.ts";
import { ownEntry, parseChangelog } from "../src/update/changelog.ts";
import {
  deprecatedFromDescription,
  firstSentence,
  parseDeprecation,
} from "../src/update/deprecation.ts";
import {
  diffApis,
  normaliseDefault,
  requiredBump,
  unionValues,
} from "../src/update/diff.ts";
import { namedExports, resolveSubpath } from "../src/update/surface.ts";
import { elementManifest } from "./support.ts";

// ─── deprecation grammar ────────────────────────────────────────────────────

test("parseDeprecation reads each replacement form of the grammar", () => {
  assert.deepEqual(parseDeprecation("Use `variant` instead.").replacement, {
    type: "attribute",
    name: "variant",
  });
  assert.deepEqual(
    parseDeprecation('Use `validation="required"` instead.').replacement,
    { type: "attribute-value", name: "validation", value: "required" },
  );
  assert.deepEqual(parseDeprecation('Use `slot="hint"` instead.').replacement, {
    type: "slot",
    name: "hint",
  });
  assert.deepEqual(
    parseDeprecation("Use `<auro-toggle>` instead.").replacement,
    {
      type: "tag",
      name: "auro-toggle",
    },
  );
});

test("parseDeprecation keeps free text without a replacement", () => {
  const free = parseDeprecation("Set the track colour with a design token.");
  assert.equal(free.replacement, undefined);
  assert.equal(free.text, "Set the track colour with a design token.");
  assert.deepEqual(parseDeprecation(true), { text: "" });
  assert.deepEqual(parseDeprecation(undefined), { text: "" });
});

test("parseDeprecation reads only the first sentence", () => {
  const parsed = parseDeprecation(
    "Use `variant` instead. It supports more themes.",
  );
  assert.equal(parsed.text, "Use `variant` instead.");
  assert.equal(parsed.replacement?.type, "attribute");
});

test("firstSentence ignores dots inside backticks", () => {
  assert.equal(
    firstSentence("Use `AuroX.register(name)` from /class. Then rebuild."),
    "Use `AuroX.register(name)` from /class.",
  );
});

test("deprecatedFromDescription reads a leading Deprecated: marker", () => {
  assert.equal(
    deprecatedFromDescription("Deprecated: use a token."),
    "use a token.",
  );
  assert.equal(deprecatedFromDescription("The track colour."), undefined);
});

// ─── CEM → API model ────────────────────────────────────────────────────────

const cem = elementManifest("auro-x", {
  members: [
    {
      kind: "field",
      name: "appearance",
      type: { text: "'default' | 'inverse'" },
      default: "'default'",
      deprecated: "Use `variant` instead.",
    },
    { kind: "field", name: "isOpen", type: { text: "boolean" } },
    { kind: "field", name: "secret", privacy: "private" },
  ],
  attributes: [
    { name: "appearance", fieldName: "appearance" },
    { name: "is-open", fieldName: "isOpen" },
  ],
  events: [{ name: "change" }],
  slots: [{ name: "" }, { name: "description" }],
  cssParts: [{ name: "track" }],
  cssProperties: [{ name: "--auro-x-color", deprecated: "Use a token." }],
}) as CemManifest;

test("readCem merges fields with their attributes and drops private members", () => {
  const [element] = readCem(cem).elements;
  assert.equal(element.tag, "auro-x");
  const appearance = findField(element, "appearance");
  assert.equal(appearance?.attribute, "appearance");
  assert.equal(appearance?.deprecated, "Use `variant` instead.");
  assert.equal(findField(element, "is-open")?.name, "isOpen");
  assert.equal(findField(element, "secret"), undefined);
  const kinds = element.entries.map((entry) => `${entry.kind}:${entry.name}`);
  for (const expected of [
    "event:change",
    "slot:",
    "slot:description",
    "css-part:track",
    "css-property:--auro-x-color",
  ]) {
    assert.ok(kinds.includes(expected), `missing ${expected}`);
  }
});

test("findField is case-insensitive unless asked otherwise", () => {
  const [element] = readCem(cem).elements;
  assert.equal(findField(element, "ISOPEN")?.name, "isOpen");
  assert.equal(
    findField(element, "ISOPEN", { caseSensitive: true }),
    undefined,
  );
});

// ─── package surface ────────────────────────────────────────────────────────

test("namedExports reads declarations, lists and minified aliases", () => {
  const names = namedExports(
    "export function a(){}\nexport const b = 1;\nexport class C {}\nexport{d as e,f};",
  );
  assert.deepEqual(names.sort(), ["C", "a", "b", "e", "f"]);
});

test("resolveSubpath honours exports patterns and conditions", () => {
  const surface: PackageSurface = {
    main: "index.js",
    exports: {
      ".": { import: "./index.js" },
      "./class": "./src/class.js",
      "./dist/*": "./dist/*",
    },
    files: ["index.js", "src/class.js", "dist/registered.js", "src/hidden.js"],
    rootExports: [],
  };
  assert.equal(resolveSubpath(surface, "."), "index.js");
  assert.equal(resolveSubpath(surface, "./class"), "src/class.js");
  assert.equal(
    resolveSubpath(surface, "./dist/registered.js"),
    "dist/registered.js",
  );
  assert.equal(resolveSubpath(surface, "./dist/gone.js"), undefined);
  // Published but not exported: blocked.
  assert.equal(resolveSubpath(surface, "./src/hidden.js"), undefined);
});

test("resolveSubpath falls back to main and file lookups without exports", () => {
  const surface: PackageSurface = {
    main: "lib/main",
    files: ["lib/main.js", "dist/x.js"],
    rootExports: [],
  };
  assert.equal(resolveSubpath(surface, "."), "lib/main.js");
  assert.equal(resolveSubpath(surface, "./dist/x"), "dist/x.js");
});

// ─── diff ───────────────────────────────────────────────────────────────────

test("unionValues and normaliseDefault strip quotes", () => {
  assert.deepEqual(unionValues("'sm' | \"lg\" | `md`"), ["lg", "md", "sm"]);
  assert.deepEqual(unionValues("string"), []);
  assert.equal(normaliseDefault("'sm'"), "sm");
});

function description(
  version: string,
  members: unknown[],
  rootExports: string[] = ["registerComponent"],
  files: string[] = ["index.js", "dist/bundled.js"],
): ApiDescription {
  const manifest = elementManifest("auro-x", {
    members,
    attributes: members.map((m) => ({
      name: (m as { name: string }).name,
      fieldName: (m as { name: string }).name,
    })),
  }) as CemManifest;
  return {
    version,
    source: "cem",
    elements: readCem(manifest).elements,
    surface: {
      main: "index.js",
      files,
      rootExports: rootExports.map((name) => ({ name })),
    },
  };
}

test("diffApis reports removals, deprecations, defaults and narrowing", () => {
  const before = description("1.0.0", [
    { kind: "field", name: "loading", type: { text: "boolean" } },
    { kind: "field", name: "appearance", type: { text: "string" } },
    {
      kind: "field",
      name: "size",
      type: { text: "'sm' | 'md' | 'lg'" },
      default: "'sm'",
    },
  ]);
  const after = description(
    "2.0.0",
    [
      {
        kind: "field",
        name: "appearance",
        type: { text: "string" },
        deprecated: "Use `variant` instead.",
      },
      {
        kind: "field",
        name: "size",
        type: { text: "'sm' | 'md'" },
        default: "'md'",
      },
    ],
    [],
    ["index.js"],
  );
  const changes = diffApis(before, after).map(
    (c) => `${c.kind}:${c.name}:${c.change}:${c.breaking}`,
  );
  for (const expected of [
    "field:loading:removed:true",
    "field:appearance:deprecated:false",
    "field:size:default-changed:true",
    "field:size:type-narrowed:true",
    "export:registerComponent:removed:true",
    "file:dist/bundled.js:removed:true",
  ]) {
    assert.ok(changes.includes(expected), `missing ${expected} in ${changes}`);
  }
  assert.equal(requiredBump(diffApis(before, after)), "major");
});

test("diffApis on identical APIs needs only a patch", () => {
  const api = description("1.0.0", [{ kind: "field", name: "checked" }]);
  assert.deepEqual(diffApis(api, { ...api, version: "1.0.1" }), []);
  assert.equal(requiredBump([]), "patch");
});

/** An API description built straight from one element's CEM declaration. */
function fromDeclaration(
  version: string,
  declaration: Record<string, unknown>,
): ApiDescription {
  return {
    version,
    source: "cem",
    elements: readCem(elementManifest("auro-x", declaration) as CemManifest)
      .elements,
    surface: { main: "index.js", files: ["index.js"], rootExports: [] },
  };
}

// Real shapes from auro-hyperlink 8.x, auro-drawer 5.x and auro-formkit 6.4.0.
test("readCem pairs an attribute with its field when fieldName differs in case", () => {
  const api = fromDeclaration("8.1.0", {
    members: [
      { kind: "field", name: "onDark", attribute: "ondark", deprecated: "x" },
    ],
    attributes: [{ name: "ondark", fieldName: "ondark", deprecated: "x" }],
  });
  const entries = api.elements[0].entries.filter((e) =>
    [e.name, e.attribute].some((n) => n?.toLowerCase() === "ondark"),
  );
  assert.deepEqual(
    entries.map((e) => [e.name, e.attribute]),
    [["onDark", "ondark"]],
  );
  assert.deepEqual(diffApis(api, { ...api, version: "8.1.1" }), []);
});

test("diffApis pairs a property with its own name before an attribute alias", () => {
  const drawer = (version: string) =>
    fromDeclaration(version, {
      members: [
        { kind: "field", name: "isPopoverVisible", attribute: "open" },
        { kind: "field", name: "open" },
      ],
      attributes: [{ name: "open", fieldName: "isPopoverVisible" }],
    });
  assert.deepEqual(diffApis(drawer("5.3.1"), drawer("5.4.0")), []);
});

test('diffApis treats a default slot named "default" as the same slot as ""', () => {
  const before = fromDeclaration("6.3.1", { slots: [{ name: "default" }] });
  const after = fromDeclaration("6.4.0", { slots: [{ name: "" }] });
  assert.deepEqual(diffApis(before, after), []);
  assert.deepEqual(
    diffApis(before, fromDeclaration("7.0.0", { slots: [] })).map(
      (c) => `${c.kind}:${c.change}:${c.breaking}`,
    ),
    ["slot:removed:true"],
  );
});

// ─── CHANGELOG ──────────────────────────────────────────────────────────────

const changelog = `# Semantic Release Automated Changelog

## [3.0.0](https://example.com) (2026-01-01)

### ⚠ BREAKING CHANGES

* \`required\` is removed; use \`validation="required"\`.

### Features

* new form behaviour

# Older history

## 2.0.0

* old entry
`;

test("parseChangelog splits entries and stops at a new title", () => {
  const entries = parseChangelog(changelog);
  assert.deepEqual(
    entries.map((e) => e.version),
    ["3.0.0", "2.0.0"],
  );
  assert.equal(entries[0].breaking.length, 1);
  assert.match(entries[0].breaking[0], /validation="required"/u);
  assert.doesNotMatch(entries[0].body, /Older history/u);
});

test("ownEntry finds only the requested version", () => {
  assert.equal(ownEntry(changelog, "3.0.0")?.version, "3.0.0");
  assert.equal(ownEntry(changelog, "2.5.0"), undefined);
});
