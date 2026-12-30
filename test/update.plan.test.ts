/**
 * `auro update` prototype, end to end against a fake registry: plan the
 * update (target, step option, avoided versions, hops and their notes),
 * classify the project's usages, and render the report.
 *
 * @see ../src/update/plan.ts
 * @see ../src/update/classify.ts
 */

import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, before, test } from "node:test";
import { classify } from "../src/update/classify.ts";
import { planUpdate } from "../src/update/plan.ts";
import type { Registry } from "../src/update/registry.ts";
import { renderReport } from "../src/update/report.ts";
import { runUpdatePlan } from "../src/update/run.ts";
import { elementManifest } from "./support.ts";

const PKG = "@aurodesignsystem/auro-x";

type Member = { name: string; type?: string; deprecated?: string };

/** One published version: its fields, root exports and changelog entry. */
interface Version {
  members: Member[];
  exports: string[];
  notes: string;
  npmDeprecated?: string;
}

const field = (name: string, deprecated?: string): Member => ({
  name,
  type: "boolean",
  deprecated,
});

const VERSIONS: Record<string, Version> = {
  "1.0.0": {
    members: [
      field("checked"),
      field("appearance"),
      field("required"),
      field("loading"),
    ],
    exports: ["registerComponent"],
    notes: "* first release",
  },
  "1.1.0": {
    members: [
      field("checked"),
      field("appearance", "Use `variant` instead."),
      field("variant"),
      field("required", 'Use `validation="required"` instead.'),
      field("validation"),
      field("loading"),
    ],
    exports: ["registerComponent"],
    notes: "### Features\n\n* add variant and validation",
  },
  "1.1.1": {
    members: [
      field("checked"),
      field("appearance", "Use `variant` instead."),
      field("variant"),
      field("required", 'Use `validation="required"` instead.'),
      field("validation"),
      field("loading"),
    ],
    exports: ["registerComponent"],
    notes: "* focus fix",
    npmDeprecated: "Focus regression — use 1.1.2",
  },
  "1.1.2": {
    members: [
      field("checked"),
      field("appearance", "Use `variant` instead."),
      field("variant"),
      field("required", 'Use `validation="required"` instead.'),
      field("validation"),
      field("loading"),
    ],
    exports: ["registerComponent"],
    notes: "* focus fix, again",
  },
  "2.0.0": {
    members: [field("checked"), field("variant"), field("validation")],
    exports: [],
    notes:
      "### ⚠ BREAKING CHANGES\n\n* appearance, required and loading are removed",
  },
  "3.0.0": {
    members: [field("checked"), field("variant"), field("validation")],
    exports: [],
    notes: "### ⚠ BREAKING CHANGES\n\n* nothing in the API",
  },
};

let root: string;
let registry: Registry;
let project: string;

async function publish(version: string, spec: Version): Promise<void> {
  const dir = path.join(root, "registry", version);
  await mkdir(dir, { recursive: true });
  const manifest = elementManifest("auro-x", {
    members: spec.members.map((m) => ({
      kind: "field",
      name: m.name,
      type: { text: m.type },
      deprecated: m.deprecated,
    })),
    attributes: spec.members.map((m) => ({ name: m.name, fieldName: m.name })),
  });
  await writeFile(
    path.join(dir, "custom-elements.json"),
    JSON.stringify(manifest),
  );
  await writeFile(
    path.join(dir, "package.json"),
    JSON.stringify({ name: PKG, version, main: "index.js" }),
  );
  await writeFile(
    path.join(dir, "index.js"),
    `export class AuroX {}\n${spec.exports.map((n) => `export function ${n}() {}`).join("\n")}\n`,
  );
  await writeFile(
    path.join(dir, "CHANGELOG.md"),
    `# Semantic Release Automated Changelog\n\n## ${version} (2026-01-01)\n\n${spec.notes}\n`,
  );
}

before(async () => {
  root = await mkdtemp(path.join(tmpdir(), "auro-update-test-"));
  for (const [version, spec] of Object.entries(VERSIONS)) {
    await publish(version, spec);
  }
  registry = {
    packument: async (name) => {
      assert.equal(name, PKG);
      return {
        name,
        "dist-tags": { latest: "3.0.0" },
        versions: Object.fromEntries(
          Object.entries(VERSIONS).map(([version, spec]) => [
            version,
            { version, deprecated: spec.npmDeprecated },
          ]),
        ),
      };
    },
    packageDir: async (_name, version) => path.join(root, "registry", version),
  };

  project = path.join(root, "app");
  await mkdir(
    path.join(project, "node_modules", "@aurodesignsystem", "auro-x"),
    {
      recursive: true,
    },
  );
  await mkdir(path.join(project, "src"), { recursive: true });
  await writeFile(
    path.join(project, "package.json"),
    JSON.stringify({ name: "app", dependencies: { [PKG]: "1.0.0" } }),
  );
  await writeFile(
    path.join(
      project,
      "node_modules",
      "@aurodesignsystem",
      "auro-x",
      "package.json",
    ),
    JSON.stringify({ name: PKG, version: "1.0.0" }),
  );
  await writeFile(
    path.join(project, "auro.config.json"),
    JSON.stringify({
      version: 1,
      init: { prefix: { default: "", overrides: { "auro-x": "acme-x" } } },
    }),
  );
  await writeFile(
    path.join(project, "src", "index.html"),
    `<acme-x appearance="inverse" required></acme-x>
<acme-x loading tone="brand"></acme-x>
<acme-x appearance="{{mode}}"></acme-x>`,
  );
  await writeFile(
    path.join(project, "src", "main.js"),
    `import { registerComponent } from "${PKG}";\nregisterComponent("acme-x");\n`,
  );
});

after(async () => {
  await rm(root, { recursive: true, force: true });
});

test("planUpdate picks latest, offers a one-major step and walks every hop", async () => {
  const plan = await planUpdate(registry, PKG, "1.0.0");
  assert.equal(plan.target, "3.0.0");
  assert.equal(plan.majorsBehind, 2);
  assert.equal(plan.step, "2.0.0");
  assert.deepEqual(plan.avoided, [
    { version: "1.1.1", message: "Focus regression — use 1.1.2" },
  ]);
  assert.deepEqual(
    plan.hops.map((hop) => `${hop.from}→${hop.to}:${hop.label}`),
    [
      "1.0.0→1.1.0:minor",
      "1.1.0→1.1.1:patch",
      "1.1.1→1.1.2:patch",
      "1.1.2→2.0.0:major",
      "2.0.0→3.0.0:major",
    ],
  );
  // Each hop reads its own version's CHANGELOG entry.
  assert.match(plan.hops[0].notes?.body ?? "", /add variant and validation/u);
  assert.equal(plan.hops[3].notes?.breaking.length, 1);
  // The deprecation from 1.1.0 survives into the net plan for the fix.
  assert.equal(
    plan.deprecations.get("auro-x|field|appearance")?.since,
    "1.1.0",
  );
  assert.equal(plan.unsupported, undefined);
});

test("planUpdate skips a deprecated latest", async (t) => {
  const deprecatedLatest: Registry = {
    ...registry,
    packument: async (name) => {
      const packument = await registry.packument(name);
      packument.versions["3.0.0"].deprecated = "Broken build";
      return packument;
    },
  };
  t.diagnostic("latest 3.0.0 marked deprecated");
  const plan = await planUpdate(deprecatedLatest, PKG, "1.0.0");
  assert.equal(plan.target, "2.0.0");
  assert.match(plan.targetNote ?? "", /Broken build/u);
});

test("runUpdatePlan classifies usages through the auro.config.json alias", async () => {
  const run = await runUpdatePlan(project, { registry });
  assert.deepEqual(run.skipped, []);
  const [row] = run.rows;
  const affects = row.result.findings.filter((f) => f.bucket === "affects");
  const byName = (name: string) => affects.filter((f) => f.usage.name === name);

  const [inverse, bound] = byName("appearance");
  assert.equal(inverse.changedIn, "2.0.0");
  assert.equal(inverse.fix?.type, "attribute-rename");
  assert.equal(inverse.fix?.to, "variant");
  assert.equal(inverse.fix?.automatic, true);
  assert.ok(bound, "the second appearance usage is reported too");

  const [required] = byName("required");
  assert.equal(required.fix?.type, "attribute-to-value");
  assert.equal(required.fix?.to, 'validation="required"');
  assert.equal(required.fix?.automatic, true);

  const [loading] = byName("loading");
  assert.equal(loading.fix?.automatic ?? false, false);

  assert.ok(
    affects.some(
      (f) => f.usage.kind === "import" || f.usage.kind === "registration",
    ),
    "registerComponent removal not reported",
  );

  const tone = row.result.findings.find((f) => f.usage.name === "tone");
  assert.equal(tone?.bucket, "already-not-in-api");

  // The one-major step stops at 2.0.0 and still has the same breaking changes.
  assert.equal(row.step?.plan.target, "2.0.0");
});

test("classify returns nothing for an unsupported plan", async () => {
  const plan = await planUpdate(registry, PKG, "1.0.0");
  plan.unsupported = "no manifest";
  const result = classify(plan, []);
  assert.deepEqual(result.findings, []);
});

test("renderReport names the target, the skipped version and the fixes", async () => {
  const report = renderReport(await runUpdatePlan(project, { registry }));
  assert.match(report, /1\.0\.0 → 3\.0\.0/u);
  assert.match(report, /1\.1\.1/u);
  assert.match(report, /Focus regression/u);
  assert.match(report, /attribute `appearance` is removed/u);
  assert.match(report, /variant/u);
  assert.match(report, /Release notes/u);
});
