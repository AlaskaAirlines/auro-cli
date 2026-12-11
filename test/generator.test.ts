import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import {
  generateAgentsMd,
  generateClaudeMd,
  groundingFiles,
} from "../src/init/generator.ts";
import { planAgentsMd, removeSection } from "../src/init/groundingMerge.ts";
import {
  AURO_SECTION_END,
  AURO_SECTION_START_PREFIX,
  GROUNDING_MARKER,
} from "../src/init/layout.ts";
import type { ResolvedComponent } from "../src/init/resolver.ts";

const fixture = (name: string): string =>
  readFileSync(
    fileURLToPath(new URL(`./fixtures/init/${name}`, import.meta.url)),
    "utf-8",
  );

/**
 * The two components the golden AGENTS.md fixture is assembled from: a standalone
 * `auro-button` prefixed to `myapp-button`, and a `auro-formkit` monorepo
 * component (`auro-input`) imported via its subpath export and overridden to
 * `legacy-input`. Rebuilding them here and asserting byte-equality is the step-4
 * golden test the format-freeze (step 1) deferred.
 */
const BUTTON: ResolvedComponent = {
  pkg: "@aurodesignsystem/auro-button",
  version: "12.3.0",
  tagName: "auro-button",
  importPath: "@aurodesignsystem/auro-button",
  isMonorepo: false,
  declaration: {
    kind: "class",
    name: "AuroButton",
    tagName: "auro-button",
    customElement: true,
    description: "A clickable button styled per the Auro Design System.",
    superclass: { name: "LitElement" },
    attributes: [
      {
        name: "disabled",
        description: "Disables the button.",
        type: { text: "boolean" },
      },
      {
        name: "fluid",
        description: "Stretches to full width.",
        type: { text: "boolean" },
      },
    ],
    slots: [{ name: "", description: "Button label content." }],
    events: [{ name: "click", description: "Fired on activation." }],
  },
};

const INPUT: ResolvedComponent = {
  pkg: "@aurodesignsystem/auro-formkit",
  version: "6.1.0",
  tagName: "auro-input",
  importPath: "@aurodesignsystem/auro-formkit/auro-input/class",
  isMonorepo: true,
  declaration: {
    kind: "class",
    name: "AuroInput",
    tagName: "auro-input",
    customElement: true,
    description: "A text input field with built-in validation.",
    superclass: { name: "LitElement" },
    attributes: [
      {
        name: "required",
        description: "Marks the field as required.",
        type: { text: "boolean" },
      },
    ],
    slots: [{ name: "label", description: "The field label." }],
    events: [],
  },
};

const RESOLVED_TAGS = new Map([
  ["auro-button", "myapp-button"],
  ["auro-input", "legacy-input"],
]);

test("generateAgentsMd reproduces the golden AGENTS.md byte-for-byte", () => {
  const output = generateAgentsMd([BUTTON, INPUT], RESOLVED_TAGS);
  assert.equal(output, fixture("AGENTS.md"));
});

test("generateClaudeMd reproduces the golden CLAUDE.md", () => {
  assert.equal(generateClaudeMd(), fixture("CLAUDE.md"));
});

test("groundingFiles returns AGENTS.md then CLAUDE.md with their contents", () => {
  const files = groundingFiles([BUTTON, INPUT], RESOLVED_TAGS);
  assert.deepEqual(
    files.map((f) => f.filename),
    ["AGENTS.md", "CLAUDE.md"],
  );
  assert.equal(files[0].contents, fixture("AGENTS.md"));
  assert.equal(files[1].contents, fixture("CLAUDE.md"));
});

test("a component with no resolved tag falls back to its bare auro-* tag", () => {
  const output = generateAgentsMd([BUTTON]); // no resolvedTags map
  assert.match(output, /<auro-button>/u, "bare tag used in the table");
  assert.match(
    output,
    /AuroButton\.register\('auro-button'\)/u,
    "register snippet uses the bare tag",
  );
});

test("generateAgentsMd emits a monorepo component's subpath import and register call", () => {
  const output = generateAgentsMd([INPUT], RESOLVED_TAGS);
  assert.match(
    output,
    /import \{ AuroInput \} from "@aurodesignsystem\/auro-formkit\/auro-input\/class";/u,
    "binds the class from the subpath export it resolved to",
  );
  assert.match(
    output,
    /npm i @aurodesignsystem\/auro-formkit\b/u,
    "installs the package",
  );
  assert.match(output, /AuroInput\.register\('legacy-input'\)/u);
});

test("generateAgentsMd yields a valid document with no installed components", () => {
  const output = generateAgentsMd([]);
  assert.ok(
    output.includes("## Installed Components"),
    "the section is still present",
  );
  assert.ok(
    output.includes("| Tag | Package | Version | Import |"),
    "the table header is still present",
  );
  assert.ok(!output.includes("### `<"), "but no per-component sections");
  assert.ok(output.endsWith("\n"), "ends with a single trailing newline");
});

/** The "Svelte Notes" section of a generated `AGENTS.md`, up to the next `##`. */
function svelteSection(output: string): string {
  const start = output.indexOf("## Svelte Notes");
  assert.notEqual(start, -1, "the Svelte notes are present");
  const end = output.indexOf("\n## ", start + 1);
  return output.slice(start, end);
}

test("generateAgentsMd leaves out the Svelte notes unless the project uses Svelte", () => {
  assert.equal(
    generateAgentsMd([BUTTON, INPUT], RESOLVED_TAGS, { svelte: false }),
    fixture("AGENTS.md"),
  );
  assert.ok(!generateAgentsMd([BUTTON]).includes("Svelte Notes"));
});

test("the Svelte notes name the project's tags and give the ignore comment", () => {
  const output = generateAgentsMd([BUTTON, INPUT], RESOLVED_TAGS, {
    svelte: true,
  });
  const notes = svelteSection(output);

  assert.match(
    notes,
    /<!-- svelte-ignore a11y_click_events_have_key_events a11y_no_static_element_interactions -->\n<myapp-button onclick=\{save\}>Save<\/myapp-button>/u,
    "the comment sits on the line above the project's button tag",
  );
  assert.match(notes, /themselves: `<myapp-button>`\./u, "lists the control");
  assert.match(
    notes,
    /Don't add `role`, `tabindex` or `onkeydown` to the Auro element/u,
  );
  assert.match(
    notes,
    /The warning is real on a non-interactive element: a `<div>`, a `<span>`,\n {2}or an Auro element that isn't a control, such as `<legacy-input>`\. Don't silence it/u,
    "names a non-control from the project",
  );
  assert.ok(
    !notes.includes("auro-button"),
    "no default tag where a custom one is registered",
  );
});

test("the Svelte notes sit between the coding rules and the installed components", () => {
  const output = generateAgentsMd([BUTTON], new Map(), { svelte: true });
  const rules = output.indexOf("## Auro Coding Rules");
  const notes = output.indexOf("## Svelte Notes");
  const installed = output.indexOf("## Installed Components");
  assert.ok(
    rules < notes && notes < installed,
    "rules → Svelte notes → components",
  );
  assert.match(
    output,
    /<auro-button onclick=\{save\}>Save<\/auro-button>/u,
    "falls back to the default tag when none is registered",
  );
  assert.ok(output.endsWith("\n") && !output.endsWith("\n\n"));
});

test("the Svelte notes list every installed control, in input order", () => {
  const control = (tag: string, name: string): ResolvedComponent => ({
    ...BUTTON,
    pkg: `@aurodesignsystem/${tag}`,
    tagName: tag,
    importPath: `@aurodesignsystem/${tag}`,
    declaration: { ...BUTTON.declaration, name, tagName: tag },
  });
  const notes = svelteSection(
    generateAgentsMd(
      [
        control("auro-hyperlink", "AuroHyperlink"),
        INPUT,
        control("auro-checkbox", "AuroCheckbox"),
        BUTTON,
      ],
      RESOLVED_TAGS,
      { svelte: true },
    ),
  );
  assert.match(
    notes,
    /themselves: `<auro-hyperlink>`, `<auro-checkbox>`, and `<myapp-button>`\./u,
  );
  assert.match(
    notes,
    /<auro-hyperlink onclick=\{save\}>/u,
    "the first control is the example",
  );
});

test("with no Auro control installed, the Svelte notes say the warning is real and give no ignore comment", () => {
  const notes = svelteSection(
    generateAgentsMd([INPUT], RESOLVED_TAGS, { svelte: true }),
  );
  assert.ok(!notes.includes("svelte-ignore"), "nothing to silence");
  assert.match(notes, /the warning is\nreal, as it is on a `<div>`/u);
  assert.match(notes, /don't add `role`,\n`tabindex` or `onkeydown`/u);
});

test("groundingFiles passes the Svelte option to AGENTS.md only", () => {
  const [agents, claude] = groundingFiles([BUTTON], RESOLVED_TAGS, {
    svelte: true,
  });
  assert.ok(agents.contents.includes("## Svelte Notes"));
  assert.equal(claude.contents, fixture("CLAUDE.md"));
});

test("the Svelte notes survive the Auro-section merge into AGENTS.md", () => {
  const plain = generateAgentsMd([BUTTON, INPUT], RESOLVED_TAGS);
  const svelte = generateAgentsMd([BUTTON, INPUT], RESOLVED_TAGS, {
    svelte: true,
  });
  const notes = svelteSection(svelte);

  // Nothing in the notes reads as a section marker or the legacy marker.
  for (const line of notes.split("\n")) {
    assert.ok(!line.trim().startsWith(AURO_SECTION_START_PREFIX), line);
    assert.notEqual(line.trim(), AURO_SECTION_END);
  }
  assert.ok(!svelte.includes(GROUNDING_MARKER));

  // Created fresh.
  const created = planAgentsMd(null, svelte);
  assert.equal(created.action, "create");
  assert.ok(created.contents?.includes(notes));

  // Added to a team's file, then taken out again by --reset.
  const team = "# Our team rules\n\nUse tabs.\n";
  const appended = planAgentsMd(team, svelte);
  assert.equal(appended.action, "append");
  assert.ok(appended.contents?.includes(notes));
  assert.ok(appended.contents?.startsWith(team));
  assert.equal(removeSection(appended.contents ?? ""), team);

  // A re-run on a section written without the notes adds them, and a re-run
  // without Svelte takes them back out, leaving the team's text alone.
  const before = planAgentsMd(team, plain).contents ?? "";
  const refreshed = planAgentsMd(before, svelte);
  assert.equal(refreshed.action, "refresh");
  assert.equal(refreshed.contents, appended.contents);
  const reverted = planAgentsMd(refreshed.contents ?? "", plain);
  assert.equal(reverted.action, "refresh");
  assert.equal(reverted.contents, before);

  // CRLF files keep their line endings through the notes.
  const crlf =
    planAgentsMd(team.replace(/\n/gu, "\r\n"), svelte).contents ?? "";
  assert.ok(crlf.includes(notes.replace(/\n/gu, "\r\n")));
  assert.ok(!/[^\r]\n/u.test(crlf), "no bare LF");
});
