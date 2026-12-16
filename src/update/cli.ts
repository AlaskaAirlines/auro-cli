/**
 * Prototype entry point for `auro update --plan` (read-only).
 *
 *   node src/update/cli.ts [project] [--to pkg@version] [--json] [--report file]
 *                          [--cache dir] [--step-threshold n]
 *
 * Not wired into the `auro` command yet: this is the AB#1698396 evaluation
 * prototype for the `auro update` TRD (auro-cli Discussion 368).
 */

import { writeFile } from "node:fs/promises";
import path from "node:path";
import { parseArgs } from "node:util";
import { npmRegistry } from "./registry.ts";
import { renderReport, reportJson } from "./report.ts";
import { runUpdatePlan } from "./run.ts";

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    to: { type: "string", multiple: true },
    json: { type: "boolean" },
    report: { type: "string" },
    cache: { type: "string" },
    "step-threshold": { type: "string" },
  },
});

const root = path.resolve(positionals[0] ?? ".");
const to: Record<string, string> = {};
for (const target of values.to ?? []) {
  const at = target.lastIndexOf("@");
  to[target.slice(0, at)] = target.slice(at + 1);
}

async function main(): Promise<void> {
  const run = await runUpdatePlan(root, {
    registry: npmRegistry({ cacheDir: values.cache }),
    to,
    stepThreshold: values["step-threshold"]
      ? Number(values["step-threshold"])
      : undefined,
  });
  const output = values.json
    ? `${JSON.stringify(reportJson(run), null, 2)}\n`
    : renderReport(run);
  if (values.report) {
    await writeFile(values.report, output);
    console.log(`Wrote ${values.report}`);
  } else {
    process.stdout.write(output);
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
