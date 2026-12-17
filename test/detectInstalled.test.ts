import assert from "node:assert/strict";
import process from "node:process";
import { test } from "node:test";
import type { Manifest } from "../src/utils/cem.ts";
import {
  detectInstallation,
  detectInstalled,
  installedFromOutcomes,
  withoutManifestFromOutcomes,
} from "../src/utils/detectInstalled.ts";
import type { ManifestFetchResult } from "../src/utils/fetchManifest.ts";
import { elementManifest, installLocalPackage, tempCwd } from "./support.ts";

const BUTTON = "@aurodesignsystem/auro-button";
const ACCORDION = "@aurodesignsystem/auro-accordion";
const ICON = "@aurodesignsystem/auro-icon";

const manifest = (tag: string): Manifest => elementManifest(tag) as Manifest;

test("installedFromOutcomes keeps only local reads with a version and manifest", () => {
  const outcomes: ManifestFetchResult[] = [
    {
      target: BUTTON,
      manifest: manifest("auro-button"),
      source: "local",
      version: "12.3.0",
    },
    // Resolved from unpkg — not installed, so excluded.
    {
      target: ACCORDION,
      manifest: manifest("auro-accordion"),
      source: "unpkg",
    },
    // Local but no version captured — excluded (can't pin a version).
    { target: ICON, manifest: manifest("auro-icon"), source: "local" },
    // No manifest at all — excluded.
    { target: "@aurodesignsystem/auro-badge", manifest: null, reason: "404" },
  ];

  const installed = installedFromOutcomes(outcomes);

  assert.deepEqual(
    installed.map((c) => c.pkg),
    [BUTTON],
    "only the versioned local read survives",
  );
  assert.equal(installed[0].version, "12.3.0");
  assert.ok(installed[0].manifest, "carries the parsed manifest");
});

test("detectInstalled scans node_modules and never hits the network", async (t) => {
  const cwd = await tempCwd(t);
  await installLocalPackage(
    cwd,
    BUTTON,
    "12.3.0",
    elementManifest("auro-button"),
  );
  await installLocalPackage(
    cwd,
    ACCORDION,
    "3.0.0",
    elementManifest("auro-accordion"),
  );
  t.mock.method(process, "cwd", () => cwd);
  const fetchMock = t.mock.method(globalThis, "fetch", async () => {
    throw new Error("detectInstalled must not touch the network");
  });

  const installed = await detectInstalled([BUTTON, ACCORDION, ICON]);

  assert.equal(fetchMock.mock.callCount(), 0, "local reads only");
  const byPkg = new Map(installed.map((c) => [c.pkg, c.version]));
  assert.deepEqual(
    [...byPkg.entries()].sort(),
    [
      [ACCORDION, "3.0.0"],
      [BUTTON, "12.3.0"],
    ],
    "returns installed packages with their pinned versions",
  );
  assert.ok(!byPkg.has(ICON), "a package that isn't installed is excluded");
});

test("detectInstalled pins the installed package.json version, never 'latest'", async (t) => {
  const cwd = await tempCwd(t);
  // The installed package.json carries an exact semver — that is what must be
  // captured. `latest` is an npm dist-tag, never a resolved installed version.
  await installLocalPackage(
    cwd,
    BUTTON,
    "12.3.0",
    elementManifest("auro-button"),
  );
  t.mock.method(process, "cwd", () => cwd);
  t.mock.method(globalThis, "fetch", async () => {
    throw new Error("detectInstalled must not touch the network");
  });

  const installed = await detectInstalled([BUTTON]);

  assert.equal(installed.length, 1);
  assert.equal(
    installed[0].version,
    "12.3.0",
    "the resolved version is the installed semver from package.json",
  );
  assert.notEqual(
    installed[0].version,
    "latest",
    "a resolved version is never the npm dist-tag",
  );
});

test("detectInstalled excludes a package installed without a manifest", async (t) => {
  const cwd = await tempCwd(t);
  // Installed (package.json present) but ships no custom-elements.json.
  await installLocalPackage(cwd, ICON, "6.1.0", null, { omitManifest: true });
  t.mock.method(process, "cwd", () => cwd);
  t.mock.method(
    globalThis,
    "fetch",
    async () => new Response(null, { status: 404 }),
  );

  const installed = await detectInstalled([ICON]);

  assert.deepEqual(installed, [], "no manifest → nothing to ground against");
});

test("detectInstallation classifies CEM, pre-CEM and not-installed packages offline", async (t) => {
  const cwd = await tempCwd(t);
  // CEM present.
  await installLocalPackage(
    cwd,
    BUTTON,
    "12.3.0",
    elementManifest("auro-button"),
  );
  // Installed at a release that predates CEM publishing.
  await installLocalPackage(cwd, ICON, "6.1.0", null, { omitManifest: true });
  // ACCORDION: not installed at all.
  t.mock.method(process, "cwd", () => cwd);
  const fetchMock = t.mock.method(globalThis, "fetch", async () => {
    throw new Error("detectInstallation must not touch the network");
  });

  const { installed, withoutManifest } = await detectInstallation([
    BUTTON,
    ICON,
    ACCORDION,
  ]);

  assert.equal(fetchMock.mock.callCount(), 0, "local reads only");
  assert.deepEqual(
    installed.map((c) => [c.pkg, c.version]),
    [[BUTTON, "12.3.0"]],
    "only the CEM-shipping package is groundable",
  );
  assert.ok(
    Array.isArray(installed[0].entryPoints),
    "installed packages carry their entry points, which the resolver imports from",
  );
  assert.deepEqual(
    withoutManifest,
    [{ pkg: ICON, version: "6.1.0" }],
    "the pre-CEM package is reported with its installed version; the missing one is omitted",
  );
});

test("withoutManifestFromOutcomes keeps only installed-without-manifest misses", () => {
  const outcomes: ManifestFetchResult[] = [
    {
      target: BUTTON,
      manifest: manifest("auro-button"),
      source: "local",
      version: "12.3.0",
    },
    {
      target: ICON,
      manifest: null,
      reason: "installed locally but ships no custom-elements.json",
      installedWithoutManifest: "6.1.0",
    },
    {
      target: ACCORDION,
      manifest: null,
      reason: "not installed locally and network fetching is disabled",
    },
  ];

  assert.deepEqual(withoutManifestFromOutcomes(outcomes), [
    { pkg: ICON, version: "6.1.0" },
  ]);
  assert.deepEqual(
    installedFromOutcomes(outcomes).map((c) => c.pkg),
    [BUTTON],
    "installedFromOutcomes is unchanged by the new field",
  );
});

test("detectInstallation flags a malformed custom-elements.json as unreadable, not missing", async (t) => {
  const cwd = await tempCwd(t);
  await installLocalPackage(cwd, BUTTON, "12.3.0", null, {
    rawManifest: '{"schemaVersion": "1.0.0", "modules": [',
  });
  await installLocalPackage(cwd, ICON, "6.1.0", null, { omitManifest: true });
  t.mock.method(process, "cwd", () => cwd);
  t.mock.method(globalThis, "fetch", async () => {
    throw new Error("detectInstallation must not touch the network");
  });

  const { installed, withoutManifest } = await detectInstallation([
    BUTTON,
    ICON,
  ]);

  assert.deepEqual(installed, [], "neither package can be grounded");
  assert.deepEqual(withoutManifest, [
    { pkg: BUTTON, version: "12.3.0", unreadable: true },
    { pkg: ICON, version: "6.1.0" },
  ]);
});
