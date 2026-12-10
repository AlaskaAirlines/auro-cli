import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { test } from "node:test";
import ts from "typescript";
import type { AuroConfig } from "../src/init/config.ts";
import {
  emptyConfig,
  extractSvelteScripts,
  inferPrefixFromTag,
  loadConfig,
  planTagResolution,
  RegistryError,
  saveConfig,
  scanProject,
  scanSource,
  suggestDefaultPrefix,
} from "../src/init/registry.ts";
import type { ResolvedComponent } from "../src/init/resolver.ts";
import { tempCwd } from "./support.ts";

const BUTTON = "@aurodesignsystem/auro-button";
const FORMKIT = "@aurodesignsystem/auro-formkit";

/** A minimal ResolvedComponent — only the fields the registry reads. */
function component(
  tagName: string,
  className: string,
  extra: Partial<ResolvedComponent> = {},
): ResolvedComponent {
  return {
    pkg: BUTTON,
    version: "1.0.0",
    tagName,
    importPath: BUTTON,
    isMonorepo: false,
    declaration: {
      kind: "class",
      name: className,
      tagName,
      customElement: true,
    },
    ...extra,
  };
}

// ---------------------------------------------------------------------------
// AST scan
// ---------------------------------------------------------------------------

test("scanSource captures a static register() tag with its class name", () => {
  const scan = scanSource(
    "app.ts",
    `import { AuroButton } from "@aurodesignsystem/auro-button";
     AuroButton.register("myapp-button");`,
  );
  assert.deepEqual(scan.matches, [
    { className: "AuroButton", tag: "myapp-button" },
  ]);
  assert.deepEqual(scan.warnings, []);
});

test("scanSource parses JSX and a no-substitution template literal tag", () => {
  const scan = scanSource(
    "app.jsx",
    "AuroInput.register(`legacy-input`);\nconst el = <div />;",
  );
  assert.deepEqual(scan.matches, [
    { className: "AuroInput", tag: "legacy-input" },
  ]);
  assert.deepEqual(scan.warnings, []);
});

test("scanSource warns and skips a non-literal register() tag", () => {
  const scan = scanSource(
    "app.ts",
    // biome-ignore lint/suspicious/noTemplateCurlyInString: intentional — this is source-under-test containing a template literal the scanner must skip.
    "AuroButton.register(`${prefix}-button`);\nAuroInput.register(tagVar);",
  );
  assert.deepEqual(scan.matches, [], "neither tag is statically resolvable");
  assert.equal(scan.warnings.length, 2, "both are warned");
  assert.ok(scan.warnings.every((w) => w.includes("non-literal")));
});

test("scanSource warns rather than throwing on a syntax error", () => {
  const scan = scanSource("broken.ts", "AuroButton.register('x'  <<< ;;;");
  // The tolerant parser still recovers the call here; the point is it never
  // throws — matches or warnings, but no crash.
  assert.ok(Array.isArray(scan.matches) && Array.isArray(scan.warnings));
});

test("scanSource records a no-arg register() as a default registration, not a warning", () => {
  const scan = scanSource(
    "app.ts",
    `import { AuroButton } from "@aurodesignsystem/auro-button";
     AuroButton.register();`,
  );
  assert.deepEqual(scan.matches, [], "a no-arg call is not a static-tag match");
  assert.deepEqual(scan.defaultRegistrations, ["AuroButton"]);
  assert.deepEqual(scan.warnings, [], "the default tag is known, not guessed");
});

test("scanSource ignores Auro's auto-versioned dependency registration", () => {
  const scan = scanSource(
    "combobox.ts",
    `import { AuroDependencyVersioning } from "@aurodesignsystem/auro-library/scripts/runtime/dependencyTagVersioning.mjs";
     const versioning = new AuroDependencyVersioning();
     const inputTag = versioning.generateTag("auro-input", "3.0.0", AuroInput);
     customElements.define("auro-input-3_0_0", class extends AuroInput {});`,
  );
  // generateTag()/customElements.define() are not .register() — never matched,
  // never guessed, never warned (no false positive on the versioning internals).
  assert.deepEqual(scan.matches, []);
  assert.deepEqual(scan.defaultRegistrations, []);
  assert.deepEqual(scan.warnings, []);
});

// ---------------------------------------------------------------------------
// Svelte <script> extraction + cross-framework project scan
// ---------------------------------------------------------------------------

test("extractSvelteScripts returns instance and module blocks with their language", () => {
  const scripts = extractSvelteScripts(
    `<script context="module" lang="ts">
       let shared: number = 0;
     </script>
     <script>
       import "@aurodesignsystem/auro-button";
     </script>
     <main><auro-button>Go</auro-button></main>
     <style>main { color: red; }</style>`,
  );
  assert.equal(scripts.length, 2, "both script blocks are extracted");
  assert.ok(scripts[0].content.includes("let shared"));
  assert.ok(scripts[1].content.includes("auro-button"));
  assert.ok(
    scripts.some((s) => s.content.includes("let shared")),
    "the module block's body is captured",
  );
});

test("extractSvelteScripts returns nothing for a component with no <script>", () => {
  assert.deepEqual(
    extractSvelteScripts("<main><auro-button>Go</auro-button></main>"),
    [],
  );
});

/** Write `rel` under `cwd` (creating parents) — a source file for scanProject. */
async function writeSource(
  cwd: string,
  rel: string,
  source: string,
): Promise<void> {
  const abs = path.join(cwd, rel);
  await mkdir(path.dirname(abs), { recursive: true });
  await writeFile(abs, source);
}

test("scanProject detects a register() inside a Svelte <script> block", async (t) => {
  const cwd = await tempCwd(t);
  await writeSource(
    cwd,
    "src/App.svelte",
    `<script>
       import { AuroInput } from "@aurodesignsystem/auro-formkit/auro-input";
       AuroInput.register("legacy-input");
     </script>
     <auro-input></auro-input>
     {#if true}<p>markup the parser must never see</p>{/if}`,
  );
  const scan = scanProject(cwd);
  assert.deepEqual(scan.matches, [
    { className: "AuroInput", tag: "legacy-input" },
  ]);
  assert.deepEqual(
    scan.warnings,
    [],
    "template markup produced no parse error",
  );
});

test("scanProject reads a Svelte <script lang=ts> block as TypeScript", async (t) => {
  const cwd = await tempCwd(t);
  await writeSource(
    cwd,
    "src/App.svelte",
    `<script lang="ts">
       const tag: string = "legacy-button";
       AuroButton.register(tag as string);
     </script>
     <auro-button></auro-button>`,
  );
  const scan = scanProject(cwd);
  // The TS-only 'as string' assertion parses cleanly (proving TS kind), and the
  // identifier tag is warned/skipped — never guessed.
  assert.deepEqual(scan.matches, []);
  assert.equal(scan.warnings.length, 1);
  assert.ok(scan.warnings[0].includes("non-literal"));
});

test("scanProject scans a real-app Svelte component with side-effect imports without false positives", async (t) => {
  const cwd = await tempCwd(t);
  // Mirrors ai-tooling-test-svelte: registration is via side-effect import, the
  // markup uses runes ($state) and event handlers, and nothing calls register().
  await writeSource(
    cwd,
    "src/main.js",
    `import "@aurodesignsystem/auro-button";
     import "@aurodesignsystem/auro-formkit/auro-form";
     import "@aurodesignsystem/auro-formkit/auro-input";`,
  );
  await writeSource(
    cwd,
    "src/App.svelte",
    `<script>
       let submitted = $state(null);
       function handleSubmit(event) { submitted = event.detail ?? null; }
     </script>
     <auro-form onsubmit={handleSubmit}>
       <auro-input required><span slot="label">First name</span></auro-input>
       <auro-button type="submit">Submit</auro-button>
     </auro-form>`,
  );
  const scan = scanProject(cwd);
  assert.deepEqual(
    scan.matches,
    [],
    "side-effect imports are not registrations",
  );
  assert.deepEqual(scan.defaultRegistrations, []);
  assert.deepEqual(
    scan.warnings,
    [],
    "runes and markup caused no parse errors",
  );
});

test("scanProject detects a register() in a React .jsx file amid JSX markup", async (t) => {
  const cwd = await tempCwd(t);
  await writeSource(
    cwd,
    "src/register.jsx",
    `import { AuroInput } from "@aurodesignsystem/auro-formkit/auro-input";
     AuroInput.register("legacy-input");
     export const El = () => <auro-input class="x">{"hi"}</auro-input>;`,
  );
  const scan = scanProject(cwd);
  assert.deepEqual(scan.matches, [
    { className: "AuroInput", tag: "legacy-input" },
  ]);
  assert.deepEqual(scan.warnings, [], "JSX markup did not break the parse");
});

test("scanProject on a vanilla side-effect-import entry finds no registrations", async (t) => {
  const cwd = await tempCwd(t);
  // Mirrors ai-tooling-test-vanilla src/main.js.
  await writeSource(
    cwd,
    "src/main.js",
    `import "@aurodesignsystem/auro-button";
     import "@aurodesignsystem/auro-formkit/auro-form";
     const form = document.querySelector("auro-form");
     form.addEventListener("submit", (e) => console.log(e.detail));`,
  );
  const scan = scanProject(cwd);
  assert.deepEqual(scan.matches, []);
  assert.deepEqual(scan.defaultRegistrations, []);
  assert.deepEqual(scan.warnings, []);
});

// ---------------------------------------------------------------------------
// Config IO
// ---------------------------------------------------------------------------

test("saveConfig then loadConfig round-trips the config", async (t) => {
  const cwd = await tempCwd(t);
  const config = emptyConfig("myapp-");
  config.init.prefix.overrides["auro-input"] = "legacy-input";
  saveConfig(cwd, config);

  const loaded = loadConfig(cwd);
  assert.deepEqual(loaded, config);
});

test("loadConfig returns null when no config file is present", async (t) => {
  const cwd = await tempCwd(t);
  assert.equal(loadConfig(cwd), null);
});

test("loadConfig throws RegistryError on malformed JSON", async (t) => {
  const cwd = await tempCwd(t);
  const { writeFile } = await import("node:fs/promises");
  await writeFile(`${cwd}/auro.config.json`, "{ not valid json", "utf-8");
  assert.throws(() => loadConfig(cwd), RegistryError);
});

test("loadConfig throws RegistryError on an unsupported version", async (t) => {
  const cwd = await tempCwd(t);
  const { writeFile } = await import("node:fs/promises");
  await writeFile(
    `${cwd}/auro.config.json`,
    JSON.stringify({
      version: 99,
      init: { prefix: { default: "", overrides: {} } },
    }),
    "utf-8",
  );
  assert.throws(() => loadConfig(cwd), RegistryError);
});

// ---------------------------------------------------------------------------
// Prefix inference
// ---------------------------------------------------------------------------

test("inferPrefixFromTag extracts the prefix from a prefixed tag", () => {
  assert.equal(inferPrefixFromTag("auro-input", "legacy-input"), "legacy-");
  assert.equal(inferPrefixFromTag("auro-button", "myapp-button"), "myapp-");
});

test("inferPrefixFromTag returns null for a full rename", () => {
  assert.equal(inferPrefixFromTag("auro-input", "text-field"), null);
});

test("suggestDefaultPrefix picks the majority and flags a conflict", () => {
  assert.deepEqual(suggestDefaultPrefix(["myapp-", "myapp-", "legacy-"]), {
    suggestion: "myapp-",
    mixed: true,
  });
  assert.deepEqual(suggestDefaultPrefix(["myapp-", "myapp-"]), {
    suggestion: "myapp-",
    mixed: false,
  });
  assert.deepEqual(suggestDefaultPrefix([null, "auro-", ""]), { mixed: false });
});

// ---------------------------------------------------------------------------
// planTagResolution
// ---------------------------------------------------------------------------

test("planTagResolution: config override wins over scan and default", () => {
  const components = [component("auro-input", "AuroInput")];
  const config: AuroConfig = {
    version: 1,
    init: {
      prefix: {
        default: "myapp-",
        overrides: { "auro-input": "config-input" },
      },
    },
  };
  const scan = {
    matches: [{ className: "AuroInput", tag: "scan-input" }],
    warnings: [],
  };

  const plan = planTagResolution(components, { config, scan, prefix: "cli-" });
  assert.equal(
    plan.resolvedTags.get("auro-input"),
    "config-input",
    "config precedence beats scan and --prefix",
  );
  assert.equal(plan.needsDefaultPrefix, false);
});

test("planTagResolution: a scan match is honored and persisted into the config", () => {
  const components = [component("auro-input", "AuroInput")];
  const scan = {
    matches: [{ className: "AuroInput", tag: "legacy-input" }],
    warnings: [],
  };

  const plan = planTagResolution(components, { scan, prefix: "myapp-" });
  assert.equal(plan.resolvedTags.get("auro-input"), "legacy-input");
  assert.equal(
    plan.config.init.prefix.overrides["auro-input"],
    "legacy-input",
    "the detected registration is persisted so regeneration honors it",
  );
});

test("planTagResolution: an explicit prefix is applied to every un-overridden component", () => {
  const components = [
    component("auro-button", "AuroButton"),
    component("auro-input", "AuroInput", {
      pkg: FORMKIT,
      isMonorepo: true,
      importPath: `${FORMKIT}/auro-input`,
    }),
  ];

  const plan = planTagResolution(components, { prefix: "myapp-" });
  assert.deepEqual(
    [...plan.resolvedTags.entries()],
    [
      ["auro-button", "myapp-button"],
      ["auro-input", "myapp-input"],
    ],
    "the prefix replaces auro- for both standalone and monorepo tags",
  );
  assert.equal(plan.needsDefaultPrefix, false);
  // Each prefix-grounded tag has no register() in source corroborating it, so
  // each gets a reconciliation advisory naming the call the app must make.
  assert.equal(plan.reconciliationWarnings.length, 2);
  assert.ok(
    plan.reconciliationWarnings.every((w) =>
      w.includes("was found in your source"),
    ),
    "both components advise verifying the registration",
  );
  assert.ok(
    plan.reconciliationWarnings.some((w) =>
      w.includes("AuroButton.register('myapp-button')"),
    ),
    "the advisory names the exact register() call",
  );
});

test("planTagResolution: a bare default keeps auro-* tags and warns", () => {
  const components = [component("auro-button", "AuroButton")];

  const plan = planTagResolution(components, { prefix: "" });
  assert.equal(plan.resolvedTags.get("auro-button"), "auro-button");
  assert.equal(plan.warnings.length, 0);
  assert.equal(plan.noPrefixWarnings.length, 1);
  assert.ok(plan.noPrefixWarnings[0].includes("bare 'auro-*'"));
});

test("planTagResolution: mixed inferred prefixes suggest the majority and preserve overrides", () => {
  const components = [
    component("auro-button", "AuroButton"),
    component("auro-input", "AuroInput"),
    component("auro-select", "AuroSelect"),
  ];
  const scan = {
    matches: [
      { className: "AuroButton", tag: "myapp-button" },
      { className: "AuroInput", tag: "myapp-input" },
      { className: "AuroSelect", tag: "legacy-select" },
    ],
    warnings: [],
  };

  const plan = planTagResolution(components, { scan });
  assert.equal(plan.mixedPrefixes, true);
  assert.equal(
    plan.suggestedDefault,
    "myapp-",
    "the majority prefix is suggested",
  );
  // Every existing registration is grounded under its actual tag...
  assert.equal(plan.resolvedTags.get("auro-select"), "legacy-select");
  // ...and preserved as a per-component override for deterministic regen.
  assert.equal(
    plan.config.init.prefix.overrides["auro-select"],
    "legacy-select",
  );
  assert.equal(
    plan.needsDefaultPrefix,
    false,
    "every component was covered by a scan match",
  );
});

test("planTagResolution: no determinable default flags needsDefaultPrefix", () => {
  const components = [
    component("auro-button", "AuroButton"),
    component("auro-input", "AuroInput"),
  ];
  const scan = {
    matches: [{ className: "AuroButton", tag: "myapp-button" }],
    warnings: [],
  };

  const plan = planTagResolution(components, { scan });
  assert.equal(
    plan.needsDefaultPrefix,
    true,
    "auro-input has no override/default",
  );
  assert.deepEqual(plan.needingDefault, ["auro-input"]);
  assert.equal(plan.resolvedTags.get("auro-button"), "myapp-button");
  assert.equal(
    plan.resolvedTags.has("auro-input"),
    false,
    "left for phase two",
  );
  assert.equal(
    plan.suggestedDefault,
    "myapp-",
    "inferred from the one registration",
  );
});

test("planTagResolution: a register() that ties to no component is warned and ignored", () => {
  const components = [component("auro-button", "AuroButton")];
  const scan = {
    matches: [{ className: "SomeOtherThing", tag: "x-widget" }],
    warnings: [],
  };

  const plan = planTagResolution(components, { scan, prefix: "myapp-" });
  assert.equal(plan.resolvedTags.get("auro-button"), "myapp-button");
  assert.ok(
    plan.warnings.some((w) => w.includes("could not tie it to an installed")),
    "the unattributable registration is warned",
  );
  // auro-button itself has no matching registration, so it also draws the
  // prefix-vs-registration reconciliation advisory.
  assert.ok(
    plan.reconciliationWarnings.some((w) =>
      w.includes("was found in your source"),
    ),
    "the prefixed component with no corroborating registration is advised",
  );
});

test("planTagResolution: a prefix-grounded tag with no registration in source is advised", () => {
  const components = [component("auro-button", "AuroButton")];

  // No scan evidence at all (the auto-registration / side-effect-import case):
  // the prefix grounds <myapp-button> but nothing confirms the app uses it.
  const plan = planTagResolution(components, { prefix: "myapp-" });
  assert.equal(plan.resolvedTags.get("auro-button"), "myapp-button");
  const advisory = plan.reconciliationWarnings.find((w) =>
    w.includes("was found in your source"),
  );
  assert.ok(advisory, "the unverified prefix grounding is surfaced");
  assert.ok(advisory?.includes("<myapp-button>"), "names the grounded tag");
  assert.ok(advisory?.includes("<auro-button>"), "names the default tag");
  assert.ok(
    advisory?.includes("AuroButton.register('myapp-button')"),
    "names the exact register() call the app must make",
  );
});

test("planTagResolution: a detected no-arg register() draws only the mismatch warning, not the advisory", () => {
  const components = [component("auro-button", "AuroButton")];
  const scan = {
    matches: [],
    defaultRegistrations: ["AuroButton"],
    warnings: [],
  };

  // The default register() IS detected, so the specific app-vs-grounding
  // mismatch warning fires — the generic "no registration found" advisory must
  // not also fire (no double-warning for the same component).
  const plan = planTagResolution(components, { scan, prefix: "myapp-" });
  assert.ok(
    plan.reconciliationWarnings.some((w) =>
      w.includes("AuroButton.register()"),
    ),
    "the specific mismatch warning fires",
  );
  assert.ok(
    !plan.reconciliationWarnings.some((w) =>
      w.includes("was found in your source"),
    ),
    "the generic advisory is suppressed when a default register is detected",
  );
});

test("planTagResolution: a default register() grounded under a prefix warns about the mismatch", () => {
  const components = [component("auro-button", "AuroButton")];
  const scan = {
    matches: [],
    defaultRegistrations: ["AuroButton"],
    warnings: [],
  };

  const plan = planTagResolution(components, { scan, prefix: "myapp-" });
  assert.equal(plan.resolvedTags.get("auro-button"), "myapp-button");
  const warning = plan.reconciliationWarnings.find((w) =>
    w.includes("AuroButton.register()"),
  );
  assert.ok(warning, "the app-vs-grounding mismatch is surfaced");
  assert.ok(warning?.includes("<auro-button>"), "names the default tag");
  assert.ok(warning?.includes("<myapp-button>"), "names the grounded tag");
});

test("planTagResolution: a default register() at the bare canonical tag does not warn", () => {
  const components = [component("auro-button", "AuroButton")];
  const scan = {
    matches: [],
    defaultRegistrations: ["AuroButton"],
    warnings: [],
  };

  // No prefix — the component keeps its bare auro-button tag, so the no-arg
  // register() already matches the grounding and there is nothing to fix.
  const plan = planTagResolution(components, { scan, prefix: "" });
  assert.equal(plan.resolvedTags.get("auro-button"), "auro-button");
  assert.ok(
    !plan.reconciliationWarnings.some((w) =>
      w.includes("AuroButton.register()"),
    ),
    "no mismatch warning when the default tag is what we grounded",
  );
});

// ---------------------------------------------------------------------------
// Usage-scoped reconciliation advisories (AB#1696075)
// ---------------------------------------------------------------------------

/** A formkit-member ResolvedComponent, importable from `<FORMKIT>/<dir>/class`. */
function formkitComponent(
  tagName: string,
  className: string,
  dir = tagName,
): ResolvedComponent {
  return component(tagName, className, {
    pkg: FORMKIT,
    importPath: `${FORMKIT}/${dir}/class`,
    isMonorepo: true,
  });
}

const FORMKIT_SET = [
  formkitComponent("auro-input", "AuroInput"),
  formkitComponent("auro-radio", "AuroRadio"),
  formkitComponent("auro-radio-group", "AuroRadioGroup", "auro-radio"),
  formkitComponent("auro-datepicker", "AuroDatePicker"),
];

/** The canonical tags named by the "no register() found" advisories. */
function advisedTags(plan: ReturnType<typeof planTagResolution>): string[] {
  return plan.reconciliationWarnings
    .filter((w) => w.includes("was found in your source"))
    .map((w) => w.slice(0, w.indexOf(":")));
}

test("planTagResolution: formkit components the project never imports are not advised", async (t) => {
  const cwd = await tempCwd(t);
  // SeatsUI shape: one formkit component imported and registered under the
  // team prefix; the rest of the installed formkit set is never imported.
  await writeSource(
    cwd,
    "src/register.ts",
    `import { AuroInput } from "@aurodesignsystem/auro-formkit/auro-input/class";
     AuroInput.register("seats-input");`,
  );
  const plan = planTagResolution(FORMKIT_SET, {
    scan: scanProject(cwd),
    prefix: "seats-",
  });
  assert.equal(plan.resolvedTags.get("auro-radio"), "seats-radio");
  assert.equal(plan.resolvedTags.get("auro-datepicker"), "seats-datepicker");
  assert.deepEqual(advisedTags(plan), [], "unused components are not advised");
});

test("planTagResolution: a used formkit component with no register() is still advised", async (t) => {
  const cwd = await tempCwd(t);
  // auro-input is registered; auro-datepicker is loaded by class import and
  // auro-radio by side-effect import, but neither calls register('seats-*').
  await writeSource(
    cwd,
    "src/register.ts",
    `import { AuroInput } from "@aurodesignsystem/auro-formkit/auro-input/class";
     import { AuroDatePicker } from "@aurodesignsystem/auro-formkit/auro-datepicker/class";
     import "@aurodesignsystem/auro-formkit/auro-radio";
     AuroInput.register("seats-input");
     export { AuroDatePicker };`,
  );
  const plan = planTagResolution(FORMKIT_SET, {
    scan: scanProject(cwd),
    prefix: "seats-",
  });
  // The auro-radio subpath registers both auro-radio and auro-radio-group.
  assert.deepEqual(advisedTags(plan), [
    "auro-radio",
    "auro-radio-group",
    "auro-datepicker",
  ]);
});

test("planTagResolution: a standalone package's root side-effect import counts as use", async (t) => {
  const cwd = await tempCwd(t);
  await writeSource(cwd, "src/main.js", `import "${BUTTON}";`);
  const components = [
    component("auro-button", "AuroButton"),
    formkitComponent("auro-input", "AuroInput"),
  ];
  const plan = planTagResolution(components, {
    scan: scanProject(cwd),
    prefix: "myapp-",
  });
  assert.deepEqual(advisedTags(plan), ["auro-button"]);
});

test("planTagResolution: a deep import into a multi-element package counts as using all of it", async (t) => {
  const cwd = await tempCwd(t);
  const MENU = "@aurodesignsystem/auro-menu";
  // auro-menu ships two elements from one root entry. A deep path such as
  // <pkg>/dist/index.js names no component, so it can't be tied to one: both
  // still load, so both are still advised. The formkit import makes usage
  // knowable, so this isn't the "no Auro import" fallback.
  await writeSource(
    cwd,
    "src/main.js",
    `import "${MENU}/dist/index.js";
     import "@aurodesignsystem/auro-formkit/auro-input";`,
  );
  const menu = { pkg: MENU, importPath: MENU, isMonorepo: true };
  const components = [
    component("auro-menu", "AuroMenu", menu),
    component("auro-menuoption", "AuroMenuOption", menu),
    formkitComponent("auro-input", "AuroInput"),
    formkitComponent("auro-radio", "AuroRadio"),
  ];
  const plan = planTagResolution(components, {
    scan: scanProject(cwd),
    prefix: "myapp-",
  });
  assert.deepEqual(advisedTags(plan), [
    "auro-menu",
    "auro-menuoption",
    "auro-input",
  ]);
});

test("planTagResolution: dynamic import(), require() and import = require() count as use; type-only imports do not", () => {
  const scan = scanSource(
    "src/lazy.ts",
    `import type { AuroRadio } from "@aurodesignsystem/auro-formkit/auro-radio/class";
     import type Group = require("@aurodesignsystem/auro-formkit/auro-radio");
     const load = () => import("@aurodesignsystem/auro-formkit/auro-input");
     const { AuroDatePicker } = require("@aurodesignsystem/auro-formkit/auro-datepicker/class");
     import Legacy = require("@aurodesignsystem/auro-formkit/auro-input/class");`,
  );
  assert.deepEqual(scan.importedModules, [
    "@aurodesignsystem/auro-formkit/auro-input",
    "@aurodesignsystem/auro-formkit/auro-datepicker/class",
    "@aurodesignsystem/auro-formkit/auro-input/class",
  ]);
  const plan = planTagResolution(FORMKIT_SET, { scan, prefix: "seats-" });
  assert.deepEqual(advisedTags(plan), ["auro-input", "auro-datepicker"]);
});

/** A scan that saw only `specifiers` imported. */
function importsOnly(...specifiers: string[]) {
  return { matches: [], importedModules: specifiers, warnings: [] };
}

test("planTagResolution: a tag two packages ship counts as used through either package", () => {
  const CHECKBOX = "@aurodesignsystem/auro-checkbox";
  // The standalone auro-checkbox package was detected first, so it won the
  // grounding of both tags; auro-formkit ships them too, under auro-checkbox/.
  const standalone = { pkg: CHECKBOX, importPath: CHECKBOX, isMonorepo: true };
  const viaFormkit = (importPath: string) => ({
    ...standalone,
    alsoShippedBy: [{ pkg: FORMKIT, importPath }],
  });
  const components = [
    component(
      "auro-checkbox",
      "AuroCheckbox",
      viaFormkit(`${FORMKIT}/auro-checkbox/class`),
    ),
    component(
      "auro-checkbox-group",
      "AuroCheckboxGroup",
      viaFormkit(`${FORMKIT}/auro-checkbox/class`),
    ),
    ...FORMKIT_SET,
  ];

  // Imported through formkit: both checkbox elements are used, and no other
  // formkit component is (the subpath still resolves, so no package fallback).
  let plan = planTagResolution(components, {
    scan: importsOnly(`${FORMKIT}/auro-checkbox`),
    prefix: "seats-",
  });
  assert.deepEqual(advisedTags(plan), ["auro-checkbox", "auro-checkbox-group"]);

  // Imported through the standalone root: the same two elements.
  plan = planTagResolution(components, {
    scan: importsOnly(CHECKBOX),
    prefix: "seats-",
  });
  assert.deepEqual(advisedTags(plan), ["auro-checkbox", "auro-checkbox-group"]);
});

test("planTagResolution: a package inside a node_modules path or CDN URL counts as use", () => {
  const plan = planTagResolution(FORMKIT_SET, {
    scan: importsOnly(
      `../node_modules/${FORMKIT}/auro-input/class.js`,
      `https://cdn.jsdelivr.net/npm/${FORMKIT}@6.2.4/auro-datepicker/+esm`,
      // A different package whose name only starts with the formkit name.
      `${FORMKIT}-extras/auro-radio`,
    ),
    prefix: "seats-",
  });
  assert.deepEqual(advisedTags(plan), ["auro-input", "auro-datepicker"]);
});

test("planTagResolution: a versioned root specifier loads the whole package", () => {
  const plan = planTagResolution(
    [component("auro-button", "AuroButton"), ...FORMKIT_SET],
    {
      scan: importsOnly(`https://esm.sh/${BUTTON}@13.0.5?bundle`),
      prefix: "seats-",
    },
  );
  assert.deepEqual(advisedTags(plan), ["auro-button"]);
});

test("scanProject counts Auro references in HTML and Astro markup as use", async (t) => {
  const cwd = await tempCwd(t);
  await writeSource(cwd, "src/main.ts", `import "${BUTTON}";`);
  await writeSource(
    cwd,
    "index.html",
    `<script type="module">import "${FORMKIT}/auro-input";</script>
     <script type="module" src="https://cdn.jsdelivr.net/npm/${FORMKIT}@6.2.4/auro-datepicker/+esm"></script>`,
  );
  await writeSource(
    cwd,
    "src/pages/index.astro",
    `---\nimport "${FORMKIT}/auro-radio";\n---\n<auro-radio></auro-radio>`,
  );
  const plan = planTagResolution(
    [component("auro-button", "AuroButton"), ...FORMKIT_SET],
    { scan: scanProject(cwd), prefix: "seats-" },
  );
  assert.deepEqual(advisedTags(plan), [
    "auro-button",
    "auro-input",
    "auro-radio",
    "auro-radio-group",
    "auro-datepicker",
  ]);
});

test("planTagResolution: a computed import() counts as loading the package its fixed part names", () => {
  const scan = scanSource(
    "src/lazy.ts",
    `const name = "auro-input";
     const a = import(\`@aurodesignsystem/auro-formkit/\${name}\`);
     const b = require("./locales/" + name);
     const c = import(\`\${base}/x\`);`,
  );
  assert.deepEqual(scan.importedModules, [
    "@aurodesignsystem/auro-formkit/*",
    "./locales/*",
  ]);
  // The path names no formkit component, so every formkit component counts.
  const plan = planTagResolution(FORMKIT_SET, { scan, prefix: "seats-" });
  assert.deepEqual(advisedTags(plan), [
    "auro-input",
    "auro-radio",
    "auro-radio-group",
    "auro-datepicker",
  ]);
});

test("planTagResolution: a computed import() that stops partway through a package name counts as loading every package it could be", () => {
  const button = component("auro-button", "AuroButton");
  const scan = scanSource(
    "src/lazy.ts",
    `const name = "button";
     const m = import(\`@aurodesignsystem/auro-\${name}\`);`,
  );
  assert.deepEqual(scan.importedModules, ["@aurodesignsystem/auro-*"]);
  const plan = planTagResolution([button, ...FORMKIT_SET], {
    scan,
    prefix: "seats-",
  });
  assert.deepEqual(advisedTags(plan), [
    "auro-button",
    "auro-input",
    "auro-radio",
    "auro-radio-group",
    "auro-datepicker",
  ]);
});

test("planTagResolution: a computed path that names only the scope doesn't count as use", () => {
  const scan = scanSource(
    "src/lazy.ts",
    `import "./app.css";
     const m = import(\`@aurodesignsystem/\${name}\`);`,
  );
  assert.deepEqual(scan.importedModules, ["./app.css", "@aurodesignsystem/*"]);
  // Nothing names an installed package, so usage is unknown and all are advised.
  const plan = planTagResolution(FORMKIT_SET, { scan, prefix: "seats-" });
  assert.equal(advisedTags(plan).length, 4);
});

test("scanSource: a concatenation of fixed strings is a complete path", () => {
  const scan = scanSource(
    "src/lazy.ts",
    `const a = require("@aurodesignsystem/" + "auro-formkit/auro-input");
     const b = import("@aurodesignsystem/auro-formkit/" + ("auro-" + kind));`,
  );
  assert.deepEqual(scan.importedModules, [
    "@aurodesignsystem/auro-formkit/auro-input",
    "@aurodesignsystem/auro-formkit/auro-*",
  ]);
  const plan = planTagResolution(FORMKIT_SET, {
    scan: importsOnly("@aurodesignsystem/auro-formkit/auro-input"),
    prefix: "seats-",
  });
  assert.deepEqual(advisedTags(plan), ["auro-input"]);
});

test("planTagResolution: an npm: specifier counts as use", () => {
  const plan = planTagResolution(FORMKIT_SET, {
    scan: importsOnly(`npm:${FORMKIT}@6/auro-input`),
    prefix: "seats-",
  });
  assert.deepEqual(advisedTags(plan), ["auro-input"]);
});

test("extractSvelteScripts reads a <script> whose generics attribute contains >", () => {
  const [script] = extractSvelteScripts(
    `<script lang="ts" generics="T extends Record<string, unknown>">import "x";</script>`,
  );
  assert.equal(script.content, `import "x";`);
  assert.equal(script.scriptKind, ts.ScriptKind.TS);
});

test("scanProject reads imports from Vue, .mts and .cts files", async (t) => {
  const cwd = await tempCwd(t);
  await writeSource(
    cwd,
    "src/Seat.vue",
    `<template><auro-input></auro-input></template>
     <script setup lang="ts">
       import { AuroInput } from "${FORMKIT}/auro-input/class";
       const x: number = 1;
       AuroInput.register("seats-input");
     </script>
     <script lang="tsx">
       import "${FORMKIT}/auro-radio";
       export const El = () => <div />;
     </script>`,
  );
  await writeSource(cwd, "src/a.mts", `import "${FORMKIT}/auro-datepicker";`);
  await writeSource(cwd, "src/b.cts", `const b = require("${BUTTON}");`);
  const scan = scanProject(cwd);
  assert.deepEqual(
    scan.warnings,
    [],
    "the Vue template never reached the parser",
  );
  assert.deepEqual(scan.matches, [
    { className: "AuroInput", tag: "seats-input" },
  ]);
  assert.deepEqual([...(scan.importedModules ?? [])].sort(), [
    BUTTON,
    `${FORMKIT}/auro-datepicker`,
    `${FORMKIT}/auro-input/class`,
    `${FORMKIT}/auro-radio`,
  ]);
});

test("planTagResolution: with no Auro import in source, every prefixed component is still advised", async (t) => {
  const cwd = await tempCwd(t);
  // Nothing imports an installed Auro package (e.g. they load from a CDN), so
  // usage can't be told statically: keep advising every component.
  await writeSource(cwd, "src/main.js", `import "./styles.css";`);
  const plan = planTagResolution(FORMKIT_SET, {
    scan: scanProject(cwd),
    prefix: "seats-",
  });
  assert.deepEqual(advisedTags(plan), [
    "auro-input",
    "auro-radio",
    "auro-radio-group",
    "auro-datepicker",
  ]);
});
