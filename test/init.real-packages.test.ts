/**
 * `auro init` against the real published packages (AB#1694330).
 *
 * The other init tests feed the generator placeholder packages, or resolve the
 * generated imports through `paths` stubs, so they never noticed that the
 * import paths for multi-component packages (`auro-formkit`, `auro-icon`,
 * `auro-tail`, `auro-toast`) were not paths those packages export. These tests
 * install the vendored real packages (`test/fixtures/packages/`: each one's
 * published `package.json`, manifest, and the entry `.d.ts` files its `exports`
 * map points at), run `auro init`, and check the output against them with
 * TypeScript's own `exports`-map resolution.
 */

import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import process from "node:process";
import { type TestContext, test } from "node:test";
import ts from "typescript";
import { runComponent } from "../src/commands/component.ts";
import { runInit } from "../src/commands/init.ts";
import { API_LOOKUP_COMMAND } from "../src/init/layout.ts";
import { captureWrite, installRealPackage, tempCwd } from "./support.ts";

/** The vendored real packages, by fixture directory. */
const REAL_PACKAGES = [
  "auro-button",
  "auro-formkit",
  "auro-icon",
  "auro-tail",
  "auro-toast",
];

/** Install every real package and run `auro init --jsx --svelte` with a custom prefix.
 * Returns the project directory and a getter for what init wrote to stderr. */
async function initRealProject(
  t: TestContext,
): Promise<{ cwd: string; stderr: () => string }> {
  const cwd = await tempCwd(t);
  for (const name of REAL_PACKAGES) {
    await installRealPackage(cwd, name);
  }
  t.mock.method(process, "cwd", () => cwd);
  t.mock.method(process, "exit", () => {
    throw new Error("should not exit on success");
  });
  t.mock.method(globalThis, "fetch", async () => {
    throw new Error("init must not hit the network");
  });
  const stderr = captureWrite(t, process.stderr);

  await runInit({ prefix: "myapp-", jsx: true, svelte: true, offline: true });
  return { cwd, stderr };
}

/** Split `@scope/name/sub/path` into the package and its `exports` key. */
function splitSpecifier(specifier: string): { pkg: string; subpath: string } {
  const parts = specifier.split("/");
  const pkg = parts.slice(0, 2).join("/");
  const rest = parts.slice(2).join("/");
  return { pkg, subpath: rest ? `./${rest}` : "." };
}

/** The `exports` keys of an installed package. */
async function exportKeys(cwd: string, pkg: string): Promise<string[]> {
  const pkgJson = JSON.parse(
    await readFile(
      path.join(cwd, "node_modules", ...pkg.split("/"), "package.json"),
      "utf-8",
    ),
  ) as { exports?: Record<string, unknown> };
  return Object.keys(pkgJson.exports ?? {});
}

/** One row of the AGENTS.md "Installed Components" table. */
interface ComponentRow {
  tag: string;
  className: string;
  importPath: string;
  lookup: string;
}

/** The rows of the AGENTS.md "Installed Components" table. */
function componentRows(agents: string): ComponentRow[] {
  return [
    ...agents.matchAll(
      /^\| `<([^>]+)>` \| `(\w+)` \| `([^`]+)` \| [^|]+ \| `([^`]+)` \| .* \|$/gmu,
    ),
  ].map(([, tag, className, importPath, lookup]) => ({
    tag,
    className,
    importPath,
    lookup,
  }));
}

/**
 * The import + register lines an assistant writes from each table row, as rule 2
 * of the coding rules tells it to: the listed class, from the listed path,
 * registered under the listed tag.
 */
function installSnippets(agents: string): string[] {
  return componentRows(agents).map(
    ({ tag, className, importPath }) =>
      `import { ${className} } from "${importPath}";\n${className}.register('${tag}');`,
  );
}

test("every generated import path is an entry the real package exports", async (t) => {
  const { cwd } = await initRealProject(t);
  const agents = await readFile(path.join(cwd, "AGENTS.md"), "utf-8");
  const jsx = await readFile(
    path.join(cwd, "auro-types/auro-jsx.d.ts"),
    "utf-8",
  );

  const tableImports = componentRows(agents).map((row) => row.importPath);
  const jsxImports = [
    ...jsx.matchAll(/^import type \{[^}]*\} from "([^"]+)";$/gmu),
  ].map((match) => match[1]);

  // One row per public component: button, 14 formkit, 2 each for
  // icon/tail/toast. Formkit 6.1's internal elements (`auro-bibtemplate`,
  // `auro-formkit-calendar`, …) are exported by no entry, so they are left out.
  assert.equal(tableImports.length, 21);
  assert.doesNotMatch(
    agents,
    /<myapp-(bibtemplate|formkit-calendar|counter-button|counter-wrapper)/u,
  );
  assert.ok(jsxImports.length > 0);

  for (const specifier of [...tableImports, ...jsxImports]) {
    const { pkg, subpath } = splitSpecifier(specifier);
    assert.ok(
      (await exportKeys(cwd, pkg)).includes(subpath),
      `${specifier}: ${pkg} does not export ${subpath}`,
    );
  }

  // Components that share a module share its entry, rather than a subpath
  // named after their own tag.
  const importOf = (tag: string): string | undefined =>
    componentRows(agents).find((row) => row.tag === tag)?.importPath;
  assert.equal(
    importOf("myapp-checkbox-group"),
    "@aurodesignsystem/auro-formkit/auro-checkbox/class",
  );
  assert.equal(importOf("myapp-alaska"), "@aurodesignsystem/auro-icon/class");

  // A formkit element is looked up by its canonical tag without `auro-`; any
  // other element by its package, since its tag needn't be a package name.
  // Never the custom tag.
  const lookupOf = (tag: string): string | undefined =>
    componentRows(agents).find((row) => row.tag === tag)?.lookup;
  assert.equal(lookupOf("myapp-checkbox-group"), "checkbox-group");
  assert.equal(lookupOf("myapp-alaska"), "icon");
  assert.equal(lookupOf("myapp-toaster"), "toast");
  assert.equal(lookupOf("myapp-tail-group"), "tail");
});

test("every row's lookup name resolves to a manifest that documents that row's tag", async (t) => {
  const { cwd } = await initRealProject(t);
  const agents = await readFile(path.join(cwd, "AGENTS.md"), "utf-8");
  const rows = componentRows(agents);
  assert.equal(rows.length, 21);

  // Run the lookup as an assistant would, offline: every package that
  // `auro init` grounded is installed, and nothing else is published.
  t.mock.method(
    globalThis,
    "fetch",
    async () => new Response(null, { status: 404 }),
  );
  const stdout = captureWrite(t, process.stdout);

  for (const { tag, lookup } of rows) {
    const before = stdout().length;
    await runComponent(lookup, { json: true });
    const declarations = JSON.parse(stdout().slice(before)) as {
      tagName?: string;
    }[];
    const canonical = tag.replace(/^myapp-/u, "auro-");
    assert.ok(
      declarations.some((decl) => decl.tagName === canonical),
      `${API_LOOKUP_COMMAND} ${lookup} documents <${canonical}>`,
    );
  }
});

test("the JSX and Svelte types and AGENTS.md install snippets type-check against the real packages", async (t) => {
  const { cwd } = await initRealProject(t);
  const agents = await readFile(path.join(cwd, "AGENTS.md"), "utf-8");

  // Write every component's import + register lines into a module, as an
  // assistant would from the table.
  const snippets = installSnippets(agents);
  assert.equal(snippets.length, 21);
  const snippetFile = path.join(cwd, "snippets.ts");
  await writeFile(snippetFile, `${snippets.join("\n")}\nexport {};\n`, "utf-8");
  const jsxFile = path.join(cwd, "auro-types/auro-jsx.d.ts");
  // The Svelte types import nothing from the packages (they inline each
  // attribute's manifest type), so this checks those inlined types.
  const svelteFile = path.join(cwd, "auro-types/auro-svelte.d.ts");

  // Resolve through the packages' real `exports` maps — no `paths` stubs.
  const program = ts.createProgram([snippetFile, jsxFile, svelteFile], {
    noEmit: true,
    strict: true,
    skipLibCheck: false,
    target: ts.ScriptTarget.ES2022,
    module: ts.ModuleKind.ESNext,
    moduleResolution: ts.ModuleResolutionKind.Bundler,
    lib: ["lib.es2022.d.ts", "lib.dom.d.ts"],
    types: [],
  });

  // Only the generated output is checked here; the vendored packages carry just
  // their entry declarations, so the files those re-export are absent.
  const diagnostics = [snippetFile, jsxFile, svelteFile].flatMap((file) => {
    const source = program.getSourceFile(file);
    assert.ok(source, `${file} is in the program`);
    return [
      ...program.getSyntacticDiagnostics(source),
      ...program.getSemanticDiagnostics(source),
    ];
  });
  assert.deepEqual(
    diagnostics.map(
      (d) =>
        `${path.basename(d.file?.fileName ?? "")} TS${d.code}: ${ts.flattenDiagnosticMessageText(d.messageText, "\n")}`,
    ),
    [],
  );

  // No global DOM type is imported from a package. `auro-menu`'s
  // `auroMenu-activatedOption` is a `CustomEvent<Element>`, which the JSX tool
  // used to turn into `import type { AuroMenu, Element } from "…"`.
  const jsxSource = program.getSourceFile(jsxFile) as ts.SourceFile;
  const imported = jsxSource.statements
    .filter(ts.isImportDeclaration)
    .flatMap((statement) => {
      const bindings = statement.importClause?.namedBindings;
      return bindings && ts.isNamedImports(bindings)
        ? bindings.elements.map((element) => element.name.text)
        : [];
    });
  assert.ok(imported.includes("AuroMenu"), "the menu class is imported");
  // The names the default libs (DOM, ES) declare globally. Read from the lib
  // files themselves: an import of the same name would shadow the global in
  // the generated file's own scope.
  const globals = new Set(
    program
      .getSourceFiles()
      .filter((file) => program.isSourceFileDefaultLibrary(file))
      .flatMap((file) =>
        file.statements.flatMap((statement) =>
          ts.isVariableStatement(statement)
            ? statement.declarationList.declarations.map((d) =>
                d.name.getText(file),
              )
            : (ts.isInterfaceDeclaration(statement) ||
                  ts.isTypeAliasDeclaration(statement) ||
                  ts.isClassDeclaration(statement) ||
                  ts.isFunctionDeclaration(statement)) &&
                statement.name
              ? [statement.name.text]
              : [],
        ),
      ),
  );
  assert.ok(globals.has("HTMLElement") && globals.has("Element"));
  assert.deepEqual(
    imported.filter((name) => globals.has(name)),
    [],
    "no imported name is a global DOM type",
  );
});

test("the elements a real package registers but does not export are listed, not silently dropped", async (t) => {
  const { cwd, stderr } = await initRealProject(t);
  const lines = stderr()
    .split("\n")
    .filter((line) => line.startsWith("ℹ Not grounded:"));
  // formkit 6.1 registers these internal elements without exporting their
  // classes; every other vendored package exports all of its elements.
  assert.deepEqual(lines, [
    `ℹ Not grounded: <auro-bibtemplate>, <auro-counter-button>, <auro-counter-wrapper>, <auro-formkit-calendar-cell>, <auro-formkit-calendar-month>, <auro-formkit-calendar> from @aurodesignsystem/auro-formkit. No entry in its package.json "exports" exports their classes, so they are treated as internal. If you import one directly, report it as an auro init bug.`,
  ]);
  const agents = await readFile(path.join(cwd, "AGENTS.md"), "utf-8");
  assert.doesNotMatch(agents, /auro-bibtemplate/u);
});
