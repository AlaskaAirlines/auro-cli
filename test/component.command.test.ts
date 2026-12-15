import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import process from "node:process";
import { test } from "node:test";
import { runComponent } from "../src/commands/component.ts";
import {
  captureError,
  captureWrite,
  ExitError,
  elementManifest,
  installLocalPackage,
  installRealPackage,
  tempCwd,
} from "./support.ts";

const PKG = "@aurodesignsystem/auro-button";

/** A monorepo-style aggregate manifest documenting several elements at once. */
function aggregateManifest(...tagNames: string[]): unknown {
  return {
    schemaVersion: "1.0.0",
    modules: tagNames.map((tagName) => ({
      kind: "javascript-module",
      path: `${tagName}.js`,
      declarations: [
        {
          kind: "class",
          name: tagName
            .split("-")
            .map((p) => p.charAt(0).toUpperCase() + p.slice(1))
            .join(""),
          tagName,
          customElement: true,
          description: `The ${tagName} element.`,
        },
      ],
    })),
  };
}

test("prints the formatted API to stdout on an unpkg hit", async (t) => {
  const cwd = await tempCwd(t);
  t.mock.method(process, "cwd", () => cwd); // empty → forces network
  t.mock.method(process, "exit", () => {
    throw new Error("should not exit on success");
  });
  const stdout = captureWrite(t, process.stdout);
  t.mock.method(
    globalThis,
    "fetch",
    async () =>
      new Response(JSON.stringify(elementManifest("auro-button")), {
        status: 200,
      }),
  );

  await runComponent("button", {});

  const out = stdout();
  assert.match(out, /auro-button/);
  assert.match(out, /Attributes/);
});

test("--json writes a parseable JSON array to stdout", async (t) => {
  const cwd = await tempCwd(t);
  t.mock.method(process, "cwd", () => cwd);
  t.mock.method(process, "exit", () => {
    throw new Error("should not exit on success");
  });
  const stdout = captureWrite(t, process.stdout);
  t.mock.method(
    globalThis,
    "fetch",
    async () =>
      new Response(JSON.stringify(elementManifest("auro-button")), {
        status: 200,
      }),
  );

  await runComponent("button", { json: true });

  const parsed = JSON.parse(stdout());
  assert.ok(Array.isArray(parsed));
  assert.equal(parsed[0].tagName, "auro-button");
});

test("exits 1 with a not-published message on a genuine 404", async (t) => {
  const cwd = await tempCwd(t);
  t.mock.method(process, "cwd", () => cwd);
  captureError(t);
  t.mock.method(process, "exit", (code?: number): never => {
    throw new ExitError(code);
  });
  t.mock.method(
    globalThis,
    "fetch",
    async () => new Response(null, { status: 404 }),
  );

  await assert.rejects(runComponent("button", {}), (err: ExitError) => {
    assert.equal(err.code, 1);
    return true;
  });
});

test("exits 1 with a fetch-failed message on a transient error", async (t) => {
  const cwd = await tempCwd(t);
  t.mock.method(process, "cwd", () => cwd);
  captureError(t);
  t.mock.method(process, "exit", (code?: number): never => {
    throw new ExitError(code);
  });
  t.mock.method(globalThis, "fetch", async () => {
    throw new TypeError("fetch failed");
  });

  await assert.rejects(runComponent("button", {}), (err: ExitError) => {
    assert.equal(err.code, 1);
    return true;
  });
});

test("exits 1 when the manifest documents no registered elements", async (t) => {
  const cwd = await tempCwd(t);
  t.mock.method(process, "cwd", () => cwd);
  captureError(t);
  t.mock.method(process, "exit", (code?: number): never => {
    throw new ExitError(code);
  });
  // A manifest with a declaration that is not a registered custom element.
  const manifest = {
    schemaVersion: "1.0.0",
    modules: [
      {
        path: "base.js",
        declarations: [{ kind: "class", name: "BaseThing" }],
      },
    ],
  };
  t.mock.method(
    globalThis,
    "fetch",
    async () => new Response(JSON.stringify(manifest), { status: 200 }),
  );

  await assert.rejects(runComponent("button", {}), (err: ExitError) => {
    assert.equal(err.code, 1);
    return true;
  });
});

test("a locally installed but outdated component warns on stderr, API on stdout", async (t) => {
  const cwd = await tempCwd(t);
  await installLocalPackage(cwd, PKG, "12.3.0", elementManifest("auro-button"));
  t.mock.method(process, "cwd", () => cwd);
  t.mock.method(process, "exit", () => {
    throw new Error("should not exit on success");
  });
  const stdout = captureWrite(t, process.stdout);
  const stderr = captureError(t);
  // Only the registry latest lookup should hit the network (manifest is local).
  const fetchMock = t.mock.method(
    globalThis,
    "fetch",
    async () =>
      new Response(JSON.stringify({ version: "13.0.0" }), { status: 200 }),
  );

  await runComponent("button", {});

  assert.match(stdout(), /auro-button/, "API renders on stdout");
  const err = stderr();
  assert.match(err, /NOT on the latest release/, "outdated banner on stderr");
  assert.match(err, /12\.3\.0/);
  assert.match(err, /13\.0\.0/);
  assert.equal(
    fetchMock.mock.callCount(),
    1,
    "only the registry lookup fetched",
  );
});

test("a legacy form component not installed locally resolves from the monorepo", async (t) => {
  const cwd = await tempCwd(t); // empty → nothing installed
  t.mock.method(process, "cwd", () => cwd);
  t.mock.method(process, "exit", () => {
    throw new Error("should not exit on success");
  });
  const stdout = captureWrite(t, process.stdout);
  const stderr = captureError(t);
  // The only network fetch is the monorepo aggregate CEM (which ships several
  // form elements); serving it also proves the request targets auro-formkit.
  const fetchMock = t.mock.method(globalThis, "fetch", async (url: string) => {
    assert.match(
      String(url),
      /auro-formkit/,
      "fetches the monorepo, not the standalone",
    );
    return new Response(
      JSON.stringify(aggregateManifest("auro-input", "auro-select")),
      { status: 200 },
    );
  });

  await runComponent("input", {});

  const out = stdout();
  assert.match(out, /auro-input/, "the requested element renders");
  assert.match(
    out,
    /import "@aurodesignsystem\/auro-formkit\/auro-input";/,
    "install snippet imports the formkit subpath",
  );
  assert.match(out, /npm i @aurodesignsystem\/auro-formkit\n/);
  assert.doesNotMatch(
    out,
    /auro-select/,
    "the aggregate CEM is filtered down to the one requested tag",
  );
  assert.match(
    stderr(),
    /now ships in @aurodesignsystem\/auro-formkit/,
    "a redirect note explains the monorepo source",
  );
  assert.equal(
    fetchMock.mock.callCount(),
    1,
    "only the monorepo manifest fetched",
  );
});

test("a legacy form component installed as a standalone is read locally, not redirected", async (t) => {
  const cwd = await tempCwd(t);
  await installLocalPackage(
    cwd,
    "@aurodesignsystem/auro-input",
    "9.0.0",
    elementManifest("auro-input"),
  );
  t.mock.method(process, "cwd", () => cwd);
  t.mock.method(process, "exit", () => {
    throw new Error("should not exit on success");
  });
  const stdout = captureWrite(t, process.stdout);
  const stderr = captureError(t);
  // Manifest is read locally; the only fetch is the registry staleness check.
  const fetchMock = t.mock.method(
    globalThis,
    "fetch",
    async () =>
      new Response(JSON.stringify({ version: "9.0.0" }), { status: 200 }),
  );

  await runComponent("input", {});

  const out = stdout();
  assert.match(
    out,
    /npm i @aurodesignsystem\/auro-input/,
    "an installed standalone is shown as-is",
  );
  assert.match(out, /import "@aurodesignsystem\/auro-input";/);
  assert.doesNotMatch(out, /auro-formkit/, "no monorepo redirect");
  assert.doesNotMatch(stderr(), /now ships in/, "no redirect note");
  for (const call of fetchMock.mock.calls) {
    assert.doesNotMatch(
      String(call.arguments[0]),
      /unpkg|auro-formkit/,
      "no manifest fetch — the local copy was used",
    );
  }
});

test("a legacy form component resolves from a locally installed monorepo, filtered to its tag", async (t) => {
  const cwd = await tempCwd(t);
  await installRealPackage(cwd, "auro-formkit"); // 20 elements, no standalone
  t.mock.method(process, "cwd", () => cwd);
  t.mock.method(process, "exit", () => {
    throw new Error("should not exit on success");
  });
  const stdout = captureWrite(t, process.stdout);
  const stderr = captureError(t);
  // Local read for the manifest; registry latest kept below the installed 6.1.0
  // so no outdated banner clouds the assertions.
  const fetchMock = t.mock.method(
    globalThis,
    "fetch",
    async () =>
      new Response(JSON.stringify({ version: "0.0.0" }), { status: 200 }),
  );

  await runComponent("input", {});

  const out = stdout();
  assert.match(
    out,
    /auro-input/,
    "the requested element renders from local formkit",
  );
  assert.doesNotMatch(
    out,
    /auro-select/,
    "the 20-element aggregate is filtered to the one requested tag",
  );
  assert.match(stderr(), /now ships in @aurodesignsystem\/auro-formkit/);
  for (const call of fetchMock.mock.calls) {
    assert.doesNotMatch(
      String(call.arguments[0]),
      /unpkg/,
      "the manifest came from the local install, not unpkg",
    );
  }
});

test("an explicit --tag on a legacy form component pins the standalone, not the monorepo", async (t) => {
  const cwd = await tempCwd(t); // empty → nothing installed locally
  t.mock.method(process, "cwd", () => cwd);
  t.mock.method(process, "exit", () => {
    throw new Error("should not exit on success");
  });
  const stdout = captureWrite(t, process.stdout);
  const stderr = captureError(t);
  // A version pin bypasses the monorepo redirect and fetches the standalone at
  // that exact version; the request URL proves it targets auro-input, not formkit.
  const fetchMock = t.mock.method(globalThis, "fetch", async (url: string) => {
    assert.match(
      String(url),
      /auro-input@9\.0\.0/,
      "fetches the pinned standalone version",
    );
    assert.doesNotMatch(
      String(url),
      /auro-formkit/,
      "an explicit --tag is not redirected to the monorepo",
    );
    return new Response(JSON.stringify(elementManifest("auro-input")), {
      status: 200,
    });
  });

  await runComponent("input", { tag: "9.0.0" });

  const out = stdout();
  assert.match(out, /auro-input/, "the pinned standalone renders");
  assert.match(out, /npm i @aurodesignsystem\/auro-input/);
  assert.match(out, /import "@aurodesignsystem\/auro-input";/);
  assert.doesNotMatch(out, /auro-formkit/, "no monorepo package in the output");
  assert.doesNotMatch(stderr(), /now ships in/, "no redirect note when pinned");
  assert.equal(fetchMock.mock.callCount(), 1, "only the pinned lookup fetched");
});

test("--json on a redirected legacy component keeps stdout parseable, note on stderr", async (t) => {
  const cwd = await tempCwd(t); // empty → redirects to the monorepo
  t.mock.method(process, "cwd", () => cwd);
  t.mock.method(process, "exit", () => {
    throw new Error("should not exit on success");
  });
  const stdout = captureWrite(t, process.stdout);
  const stderr = captureError(t);
  t.mock.method(
    globalThis,
    "fetch",
    async () =>
      new Response(
        JSON.stringify(aggregateManifest("auro-input", "auro-select")),
        { status: 200 },
      ),
  );

  await runComponent("input", { json: true });

  // stdout is a clean JSON array filtered to the one requested tag — the redirect
  // note must not leak onto it.
  const parsed = JSON.parse(stdout());
  assert.ok(Array.isArray(parsed));
  assert.equal(parsed.length, 1, "the aggregate is filtered to one element");
  assert.equal(parsed[0].tagName, "auro-input");
  assert.match(
    stderr(),
    /now ships in @aurodesignsystem\/auro-formkit/,
    "the redirect note goes to stderr, off the machine-parseable stream",
  );
});

test("a redirected component whose tag is absent from the aggregate exits 1", async (t) => {
  const cwd = await tempCwd(t); // empty → redirects to the monorepo
  t.mock.method(process, "cwd", () => cwd);
  captureError(t);
  t.mock.method(process, "exit", (code?: number): never => {
    throw new ExitError(code);
  });
  // The monorepo CEM resolves, but its declarations do not include the requested
  // tag (e.g. a stale/partial aggregate) — the tag filter leaves nothing to show.
  t.mock.method(
    globalThis,
    "fetch",
    async () =>
      new Response(
        JSON.stringify(aggregateManifest("auro-select", "auro-combobox")),
        { status: 200 },
      ),
  );

  await assert.rejects(runComponent("input", {}), (err: ExitError) => {
    assert.equal(err.code, 1);
    return true;
  });
});

test("a formkit-only component with no package of its own resolves from the monorepo", async (t) => {
  const cwd = await tempCwd(t); // empty → nothing installed
  t.mock.method(process, "cwd", () => cwd);
  t.mock.method(process, "exit", () => {
    throw new Error("should not exit on success");
  });
  const stdout = captureWrite(t, process.stdout);
  const stderr = captureError(t);
  // `auro-counter` was never published on its own: its package 404s, and the
  // element is documented only in the monorepo aggregate.
  const fetchMock = t.mock.method(globalThis, "fetch", async (url: string) =>
    /auro-formkit/.test(String(url))
      ? new Response(
          JSON.stringify(aggregateManifest("auro-counter", "auro-select")),
          { status: 200 },
        )
      : new Response(null, { status: 404 }),
  );

  await runComponent("counter", {});

  const out = stdout();
  assert.match(out, /auro-counter/, "the requested element renders");
  assert.match(
    out,
    /import "@aurodesignsystem\/auro-formkit\/auro-counter";/,
    "install snippet imports the formkit subpath",
  );
  assert.match(out, /npm i @aurodesignsystem\/auro-formkit\n/);
  assert.doesNotMatch(
    out,
    /auro-select/,
    "the aggregate CEM is filtered down to the one requested tag",
  );
  assert.doesNotMatch(
    stderr(),
    /legacy standalone/,
    "no legacy-redirect note for a component that never had a standalone",
  );
  assert.equal(
    fetchMock.mock.callCount(),
    2,
    "own package tried first, then the monorepo",
  );
});

test("a component in neither its own package nor formkit still exits 1 as not published", async (t) => {
  const cwd = await tempCwd(t);
  t.mock.method(process, "cwd", () => cwd);
  captureError(t);
  t.mock.method(process, "exit", (code?: number): never => {
    throw new ExitError(code);
  });
  const fetchMock = t.mock.method(globalThis, "fetch", async (url: string) =>
    /auro-formkit/.test(String(url))
      ? new Response(
          JSON.stringify(aggregateManifest("auro-counter", "auro-select")),
          { status: 200 },
        )
      : new Response(null, { status: 404 }),
  );

  await assert.rejects(runComponent("nonexistent", {}), (err: ExitError) => {
    assert.equal(err.code, 1);
    return true;
  });
  assert.equal(
    fetchMock.mock.callCount(),
    2,
    "own package tried, then the monorepo, before giving up",
  );
});

test("a formkit group or option element imports from its parent component's subpath", async (t) => {
  // formkit exports one subpath per component folder (`./auro-checkbox`,
  // `./auro-menu`, …), never one per child element, so the import comes from the
  // folder the manifest puts the element in.
  const formkitManifest = await readFile(
    new URL(
      "./fixtures/packages/auro-formkit/custom-elements.json",
      import.meta.url,
    ),
    "utf-8",
  );
  for (const [name, tag, parent] of [
    ["checkbox-group", "auro-checkbox-group", "auro-checkbox"],
    ["radio-group", "auro-radio-group", "auro-radio"],
    ["counter-group", "auro-counter-group", "auro-counter"],
    ["menuoption", "auro-menuoption", "auro-menu"],
  ]) {
    await t.test(name, async (t) => {
      const cwd = await tempCwd(t); // empty → nothing installed
      t.mock.method(process, "cwd", () => cwd);
      t.mock.method(process, "exit", () => {
        throw new Error("should not exit on success");
      });
      const stdout = captureWrite(t, process.stdout);
      captureError(t);
      t.mock.method(globalThis, "fetch", async (url: string) =>
        /auro-formkit/.test(String(url))
          ? new Response(formkitManifest, { status: 200 })
          : new Response(null, { status: 404 }),
      );

      await runComponent(name, {});

      const out = stdout();
      assert.match(out, new RegExp(`^${tag} `, "mu"), "the element renders");
      assert.match(
        out,
        new RegExp(`import "@aurodesignsystem/auro-formkit/${parent}";`),
        "the import is the parent component's subpath",
      );
      assert.doesNotMatch(
        out,
        new RegExp(`auro-formkit/${tag}"`),
        "no import of a subpath formkit doesn't export",
      );
    });
  }
});

test("a formkit-only element resolves offline from a locally installed formkit", async (t) => {
  const cwd = await tempCwd(t);
  await installRealPackage(cwd, "auro-formkit");
  t.mock.method(process, "cwd", () => cwd);
  t.mock.method(process, "exit", () => {
    throw new Error("should not exit on success");
  });
  const stdout = captureWrite(t, process.stdout);
  captureError(t);
  // No network at all: every request fails.
  const fetchMock = t.mock.method(globalThis, "fetch", async () => {
    throw new TypeError("fetch failed");
  });

  await runComponent("counter-group", {});

  const out = stdout();
  assert.match(out, /^auro-counter-group /mu);
  assert.match(out, /import "@aurodesignsystem\/auro-formkit\/auro-counter";/);
  for (const call of fetchMock.mock.calls) {
    assert.doesNotMatch(
      String(call.arguments[0]),
      /unpkg/,
      "the manifest came from the local install, not unpkg",
    );
  }
});
