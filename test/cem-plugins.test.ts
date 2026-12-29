/**
 * The inline-tag handling shared by the CEM analyzer plugins
 * ([propertyTagPlugin.mjs](../src/scripts/cem/propertyTagPlugin.mjs)), run
 * through the real analyzer: `{@relevantWhen …}`, `{@requiredWhen …}` and
 * `{@category …}` written inline in a `@slot`, `@csspart` or `@cssprop`
 * description become fields on that entry, and conditions are checked against
 * the element's fields. Conditions can join clauses with `&&`, and one that
 * can't be understood fails the analysis (AB#1703644).
 *
 * @see ../src/scripts/cem/conditionTagPlugin.mjs
 */

import assert from "node:assert/strict";
import { test } from "node:test";
import { create, ts } from "@custom-elements-manifest/analyzer";
// The plugins `litelement: true` adds in the real config, so Lit's `static get properties()` is read.
import { litPlugin } from "@custom-elements-manifest/analyzer/src/features/framework-plugins/lit/lit.js";
import { categoryPlugin } from "../src/scripts/cem/categoryPlugin.mjs";
import { relevantWhenPlugin } from "../src/scripts/cem/relevantWhenPlugin.mjs";
import { requiredWhenPlugin } from "../src/scripts/cem/requiredWhenPlugin.mjs";

/** A component whose slot, CSS part and CSS custom property carry inline tags. */
const SOURCE = `
/**
 * A thing.
 * @customElement auro-thing
 * @slot icon - The icon. {@requiredWhen hasIcon} {@category ui}
 * @csspart link - The inner link. {@relevantWhen type === 'cta'} {@category ui}
 * @cssprop --ds-auro-thing-color - Color of the thing. {@relevantWhen !plain}
 */
export class AuroThing extends HTMLElement {
  constructor() {
    super();
    /** Shows an icon. */
    this.hasIcon = false;
    /** Removes the styling. */
    this.plain = false;
    /** @type {'cta' | 'nav'} */
    this.type = undefined;
  }
}
customElements.define("auro-thing", AuroThing);
`;

type Entry = { name: string; description?: string; [key: string]: unknown };

/** Analyze `source` with the tag plugins; return the element and every plugin warning. */
function analyze(
  t: import("node:test").TestContext,
  source: string,
): {
  members: Entry[];
  attributes: Entry[];
  slots: Entry[];
  cssParts: Entry[];
  cssProperties: Entry[];
  warnings: string[];
} {
  const warn = t.mock.method(console, "warn", () => {});
  const manifest = create({
    modules: [
      ts.createSourceFile(
        "src/auro-thing.js",
        source,
        ts.ScriptTarget.ES2015,
        true,
      ),
    ],
    plugins: [
      ...litPlugin(),
      relevantWhenPlugin(),
      requiredWhenPlugin(),
      categoryPlugin(),
    ],
    context: { dev: false },
  });
  const [declaration] = manifest.modules[0]?.declarations ?? [];
  return {
    ...(declaration as unknown as {
      members: Entry[];
      attributes: Entry[];
      slots: Entry[];
      cssParts: Entry[];
      cssProperties: Entry[];
    }),
    warnings: warn.mock.calls.map((call) => String(call.arguments[0])),
  };
}

test("inline tags on a slot, CSS part and CSS custom property become fields and leave the description", (t) => {
  const { slots, cssParts, cssProperties, warnings } = analyze(t, SOURCE);

  assert.deepEqual(slots, [
    {
      name: "icon",
      description: "The icon.",
      requiredWhen: "hasIcon",
      category: "ui",
    },
  ]);
  assert.deepEqual(cssParts, [
    {
      name: "link",
      description: "The inner link.",
      relevantWhen: "type === 'cta'",
      category: "ui",
    },
  ]);
  assert.deepEqual(cssProperties, [
    {
      name: "--ds-auro-thing-color",
      description: "Color of the thing.",
      relevantWhen: "!plain",
    },
  ]);
  assert.deepEqual(warnings, []);
});

test("a condition on a CSS part or CSS custom property is checked against the element's fields", (t) => {
  const source = SOURCE.replace("type === 'cta'", "layout === 'cta'").replace(
    "!plain",
    "type",
  );
  const { warnings } = analyze(t, source);

  assert.equal(warnings.length, 2);
  assert.match(
    warnings[0] ?? "",
    /AuroThing CSS part "link" is @relevantWhen "layout === 'cta'", but AuroThing has no field named "layout"/u,
  );
  assert.match(
    warnings[1] ?? "",
    /AuroThing CSS custom property "--ds-auro-thing-color" is @relevantWhen "type", but/u,
  );
});

/**
 * A component shaped like auro-tail 2.1.0, whose compound conditions the plugin
 * used to corrupt: `size !== 'xs' && size !== 'sm'` was written to the manifest
 * as `size !== "xs' && size !== 'sm"`, and the slot's condition was dropped.
 */
const TAIL_SOURCE = `
import { LitElement } from "lit";

/**
 * A tail.
 * @customElement auro-tail
 * @slot - Text label. {@relevantWhen href && size !== 'xs' && size !== 'sm'}
 */
export class AuroTail extends LitElement {
  static get properties() {
    return {
      /**
       * Badge content.
       * @relevantWhen size !== 'xs' && size !== 'sm'
       */
      badge: { type: String },

      /**
       * Link target.
       * @relevantWhen size !== 'xs' && size !== 'sm'
       */
      href: { type: String },

      /**
       * Size of the tail.
       * @type {'xs' | 'sm' | 'md' | 'lg'}
       */
      size: { type: String, reflect: true },

      /** Hides the label. */
      plain: { type: Boolean },
    };
  }
}
customElements.define("auro-tail", AuroTail);
`;

/** The condition fields on each named entry, so assertions ignore everything else. */
function conditions(entries: Entry[]): Record<string, unknown> {
  return Object.fromEntries(
    entries
      .filter((entry) => entry.relevantWhen || entry.requiredWhen)
      .map((entry) => [
        entry.name,
        entry.relevantWhen ?? `required: ${String(entry.requiredWhen)}`,
      ]),
  );
}

test("single-clause conditions are still normalized as before", (t) => {
  const source = TAIL_SOURCE.replace(
    "href && size !== 'xs' && size !== 'sm'",
    "!plain",
  )
    .replace(
      "@relevantWhen size !== 'xs' && size !== 'sm'",
      '@relevantWhen size === "md"',
    )
    .replace(
      "@relevantWhen size !== 'xs' && size !== 'sm'",
      "@relevantWhen: plain",
    );
  const { members, attributes, slots, warnings } = analyze(t, source);

  assert.deepEqual(conditions(members), {
    badge: "size === 'md'",
    href: "plain",
  });
  assert.deepEqual(conditions(attributes), {
    badge: "size === 'md'",
    href: "plain",
  });
  assert.deepEqual(conditions(slots), { "": "!plain" });
  assert.deepEqual(warnings, []);
});

test("auro-tail's compound conditions are written to the manifest as authored", (t) => {
  const { members, attributes, slots, warnings } = analyze(t, TAIL_SOURCE);

  const expected = {
    badge: "size !== 'xs' && size !== 'sm'",
    href: "size !== 'xs' && size !== 'sm'",
  };
  assert.deepEqual(conditions(members), expected);
  assert.deepEqual(conditions(attributes), expected);
  assert.deepEqual(conditions(slots), {
    "": "href && size !== 'xs' && size !== 'sm'",
  });
  assert.equal(slots[0]?.description, "Text label.");
  // A bare clause means "this boolean is true", so the string `href` is flagged,
  // as it would be on its own. It's a warning, so the analysis still succeeds.
  assert.deepEqual(warnings, [
    `[relevant-when] src/auro-thing.js: AuroTail slot "" is @relevantWhen "href && size !== 'xs' && size !== 'sm'", but that field is typed "string", not "boolean".`,
  ]);
});

test("each clause of an && condition is normalized and checked on its own", (t) => {
  const source = TAIL_SOURCE.replace(
    "href && size !== 'xs' && size !== 'sm'",
    '!plain&&size!=="md"  &&  href',
  ).replace(
    "@relevantWhen size !== 'xs' && size !== 'sm'",
    "@relevantWhen plain && size === 'xl' && missing",
  );
  const { members, slots, warnings } = analyze(t, source);

  assert.equal(
    members.find((m) => m.name === "badge")?.relevantWhen,
    "plain && size === 'xl' && missing",
  );
  assert.equal(slots[0]?.relevantWhen, "!plain && size !== 'md' && href");
  // `href` is a string, not a boolean, so the bare `href` clause is flagged too.
  assert.deepEqual(
    warnings.map((warning) => warning.replace(/^.*?, but /u, "")),
    [
      "'xl' is not one of 'xs' | 'sm' | 'md' | 'lg'.",
      'AuroTail has no field named "missing".',
      'that field is typed "string", not "boolean".',
    ],
  );
});

test("quoted values keep their quotes' contents, including && and apostrophes", (t) => {
  const source = TAIL_SOURCE.replace(
    "href && size !== 'xs' && size !== 'sm'",
    "badge === \"it's\" && badge !== 'a && b'",
  );
  const { slots } = analyze(t, source);

  assert.equal(
    slots[0]?.relevantWhen,
    "badge === \"it's\" && badge !== 'a && b'",
  );
});

test("all-|| conditions are written as authored, with each clause normalized and checked", (t) => {
  const source = TAIL_SOURCE.replace(
    "href && size !== 'xs' && size !== 'sm'",
    '!plain||size==="md"  ||  href',
  ).replace(
    "@relevantWhen size !== 'xs' && size !== 'sm'",
    "@relevantWhen plain || size === 'xl' || missing",
  );
  const { members, attributes, slots, warnings } = analyze(t, source);

  assert.equal(
    members.find((m) => m.name === "badge")?.relevantWhen,
    "plain || size === 'xl' || missing",
  );
  assert.equal(
    attributes.find((a) => a.name === "badge")?.relevantWhen,
    "plain || size === 'xl' || missing",
  );
  assert.equal(slots[0]?.relevantWhen, "!plain || size === 'md' || href");
  assert.deepEqual(
    warnings.map((warning) => warning.replace(/^.*?, but /u, "")),
    [
      "'xl' is not one of 'xs' | 'sm' | 'md' | 'lg'.",
      'AuroTail has no field named "missing".',
      'that field is typed "string", not "boolean".',
    ],
  );
});

test("an || or && inside a quoted value doesn't split the condition", (t) => {
  const source = TAIL_SOURCE.replace(
    "href && size !== 'xs' && size !== 'sm'",
    "badge === 'a || b' || badge === \"it's && more\"",
  ).replace(
    "@relevantWhen size !== 'xs' && size !== 'sm'",
    '@relevantWhen badge !== "x || y" && plain',
  );
  const { members, slots } = analyze(t, source);

  assert.equal(
    slots[0]?.relevantWhen,
    "badge === 'a || b' || badge === \"it's && more\"",
  );
  assert.equal(
    members.find((m) => m.name === "badge")?.relevantWhen,
    "badge !== 'x || y' && plain",
  );
});

test("@requiredWhen accepts the same compound conditions, and always on its own", (t) => {
  const source = TAIL_SOURCE.replace(
    "{@relevantWhen href && size !== 'xs' && size !== 'sm'}",
    "{@requiredWhen href && !plain}",
  ).replace(
    "@relevantWhen size !== 'xs' && size !== 'sm'",
    "@requiredWhen always",
  );
  const { members, slots, warnings } = analyze(t, source);

  assert.equal(members.find((m) => m.name === "badge")?.requiredWhen, "always");
  assert.equal(slots[0]?.requiredWhen, "href && !plain");
  assert.equal(warnings.length, 1, "only the string-typed href clause warns");

  const anyOf = analyze(
    t,
    TAIL_SOURCE.replace(
      "{@relevantWhen href && size !== 'xs' && size !== 'sm'}",
      "{@requiredWhen plain || size === 'lg'}",
    ),
  );
  assert.equal(anyOf.slots[0]?.requiredWhen, "plain || size === 'lg'");
});

test("a condition that can't be understood fails the analysis, naming where and what", (t) => {
  const cases: Array<[string, RegExp]> = [
    [
      "@relevantWhen plain && size !== 'xs' || size !== 'sm'",
      /\[relevant-when\] src\/auro-thing\.js: AuroTail\.badge has an invalid @relevantWhen "plain && size !== 'xs' \|\| size !== 'sm'": it mixes "&&" and "\|\|", which is not supported; split it into separate conditions, or simplify it so it uses only "&&" or only "\|\|"/u,
    ],
    [
      "@relevantWhen plain || size === 'xs' && size !== 'sm'",
      /AuroTail\.badge has an invalid @relevantWhen "plain \|\| size === 'xs' && size !== 'sm'": it mixes "&&" and "\|\|"/u,
    ],
    [
      "@requiredWhen plain || (size === 'xs' && href)",
      /\[required-when\] .*AuroTail\.badge has an invalid @requiredWhen "plain \|\| \(size === 'xs' && href\)": parentheses are not supported; split it/u,
    ],
    [
      "@relevantWhen || plain",
      /AuroTail\.badge has an invalid @relevantWhen "\|\| plain": "\|\|" needs a clause on each side/u,
    ],
    [
      "@requiredWhen always || plain",
      /AuroTail\.badge has an invalid @requiredWhen "always \|\| plain": "always" can't be combined/u,
    ],
    [
      "@relevantWhen size !== 'xs",
      /AuroTail\.badge has an invalid @relevantWhen "size !== 'xs": it has a ' quote with no closing '/u,
    ],
    [
      "@relevantWhen size == 'xs'",
      /AuroTail\.badge has an invalid @relevantWhen "size == 'xs'": "size == 'xs'" is not a supported clause\. Expected "prop"/u,
    ],
    [
      "@relevantWhen size !== 'xs' &&",
      /AuroTail\.badge has an invalid @relevantWhen "size !== 'xs' &&": "&&" needs a clause on each side/u,
    ],
    [
      "@requiredWhen always && plain",
      /\[required-when\] .*AuroTail\.badge has an invalid @requiredWhen "always && plain": "always" can't be combined/u,
    ],
    [
      "@relevantWhen",
      /AuroTail\.badge has an invalid @relevantWhen "": it is empty/u,
    ],
  ];

  for (const [tag, message] of cases) {
    const source = TAIL_SOURCE.replace(
      "@relevantWhen size !== 'xs' && size !== 'sm'",
      tag,
    );
    assert.throws(() => analyze(t, source), message, tag);
  }

  assert.throws(
    () =>
      analyze(
        t,
        TAIL_SOURCE.replace("href && size !== 'xs' && size !== 'sm'", "(href)"),
      ),
    /AuroTail slot "" has an invalid @relevantWhen "\(href\)": parentheses are not supported/u,
  );
});
