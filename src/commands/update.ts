/**
 * `auro update --plan [project]` — EXPERIMENTAL, read-only. Works out what
 * updating the project's Auro packages to their latest releases would change,
 * and which of those changes affect the project's own code.
 *
 * It changes nothing: it installs no packages and edits no files. It's hidden
 * from `auro --help` until it has been tested and reviewed for release.
 *
 * Exit contract: `0` when the plan ran; `2` when it couldn't (for example, no
 * `package.json`, or the registry can't be reached).
 *
 * @see https://github.com/AlaskaAirlines/auro-cli/discussions/368
 */

import { writeFile } from "node:fs/promises";
import path from "node:path";
import process from "node:process";
import { program } from "commander";
import ora from "ora";
import { npmRegistry } from "../update/registry.ts";
import { renderReport, reportJson } from "../update/report.ts";
import { runUpdatePlan } from "../update/run.ts";

/** Options accepted by the `update` action. */
export interface UpdateCommandOptions {
  /** Plan only. Required while the command is experimental. */
  plan?: boolean;
  /** Target versions, as `package@version`. */
  to?: string[];
  /** Write the plan as JSON on stdout. */
  json?: boolean;
  /** Write the report to this file instead of stdout. */
  report?: string;
  /** Folder for downloaded package files. */
  cache?: string;
  /** Offer one major at a time when this many majors behind or more. */
  stepThreshold?: string;
}

const EXPERIMENTAL_NOTE =
  "⚠ `auro update` is experimental. It only plans: it installs nothing and changes no files.";

/** Parses `--to package@version` values into a map. */
export function parseTargets(
  values: readonly string[] = [],
): Record<string, string> {
  const targets: Record<string, string> = {};
  for (const value of values) {
    const at = value.lastIndexOf("@");
    if (at <= 0 || at === value.length - 1) {
      throw new Error(
        `--to needs package@version, such as @aurodesignsystem/auro-button@13.0.6 (got "${value}")`,
      );
    }
    targets[value.slice(0, at)] = value.slice(at + 1);
  }
  return targets;
}

/** Run the plan and report it per the exit contract. */
export async function runUpdateCommand(
  project: string | undefined,
  options: UpdateCommandOptions = {},
): Promise<void> {
  if (!options.plan) {
    console.error(
      "`auro update` can only plan for now. Run `auro update --plan` to see what an update would change.",
    );
    process.exit(2);
  }
  console.error(EXPERIMENTAL_NOTE);

  const root = path.resolve(project ?? ".");
  const spinner = options.json
    ? null
    : ora("Working out what an update would change...").start();

  let output: string;
  try {
    const run = await runUpdatePlan(root, {
      registry: npmRegistry({ cacheDir: options.cache }),
      to: parseTargets(options.to),
      stepThreshold: options.stepThreshold
        ? Number(options.stepThreshold)
        : undefined,
    });
    output = options.json
      ? `${JSON.stringify(reportJson(run), null, 2)}\n`
      : renderReport(run);
  } catch (error) {
    const message = `auro update failed: ${(error as Error).message}`;
    if (spinner) {
      spinner.fail(message);
    } else {
      console.error(message);
    }
    process.exit(2);
  }
  spinner?.stop();

  if (options.report) {
    await writeFile(options.report, output);
    console.error(`Wrote ${options.report}`);
  } else {
    process.stdout.write(output);
  }
}

export default program
  .command("update [project]", { hidden: true })
  .description(
    "EXPERIMENTAL. Plan an update of the project's Auro packages: what changes, and what in your code it affects. Read-only.",
  )
  .option("--plan", "Only plan the update; change nothing", false)
  .option(
    "--to <package@version...>",
    "Target version for a package (default: its latest release)",
  )
  .option("--json", "Output the plan as JSON on stdout", false)
  .option("--report <file>", "Write the report to a file instead of stdout")
  .option(
    "--cache <dir>",
    "Folder for downloaded package files (default: ~/.cache/auro-update)",
  )
  .option(
    "--step-threshold <n>",
    "Offer one major at a time when at least this many majors behind",
  )
  .action(runUpdateCommand);
