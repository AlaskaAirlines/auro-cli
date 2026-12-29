/**
 * `auro update --plan`, end to end and read-only: detect → plan → scan →
 * classify. Returns one row per package; `report.ts` renders it.
 */

import { scanProject } from "../scanner/index.ts";
import type { ScanResult } from "../scanner/types.ts";
import { type Classification, classify } from "./classify.ts";
import { aliasesFor, detectProject, type ProjectInfo } from "./detect.ts";
import { planUpdate, type UpdatePlan } from "./plan.ts";
import type { Registry } from "./registry.ts";

export interface PackageRow {
  plan: UpdatePlan;
  result: Classification;
  /** Same package, stepping one major only (TRD §7.3), when offered. */
  step?: { plan: UpdatePlan; result: Classification };
}

export interface UpdateRun {
  project: ProjectInfo;
  scan: ScanResult;
  rows: PackageRow[];
  /** Packages that couldn't be planned, with why. */
  skipped: { name: string; reason: string }[];
}

export interface RunOptions {
  registry: Registry;
  /** Target per package; default is npm `latest` minus deprecated versions. */
  to?: Record<string, string>;
  stepThreshold?: number;
  /** Only these packages. */
  only?: string[];
  /**
   * Pretend these versions are installed. The evaluation uses this to score
   * single hops (2.2.0 → 3.0.0) against apps that install 2.1.0.
   */
  installed?: Record<string, string>;
}

export async function runUpdatePlan(
  root: string,
  options: RunOptions,
): Promise<UpdateRun> {
  const project = await detectProject(root);
  const skipped: UpdateRun["skipped"] = [];
  const plans: UpdatePlan[] = [];
  for (const pkg of project.packages) {
    if (options.only && !options.only.includes(pkg.name)) {
      continue;
    }
    pkg.installed = options.installed?.[pkg.name] ?? pkg.installed;
    if (!pkg.installed) {
      skipped.push({
        name: pkg.name,
        reason: "not installed (run your package manager's install)",
      });
      continue;
    }
    try {
      plans.push(
        await planUpdate(options.registry, pkg.name, pkg.installed, {
          to: options.to?.[pkg.name],
          stepThreshold: options.stepThreshold,
        }),
      );
    } catch (error) {
      skipped.push({ name: pkg.name, reason: (error as Error).message });
    }
  }

  // Tags and custom properties from both sides, so usages that only one
  // version knows about are still found.
  const packages = plans.map((plan) => ({
    name: plan.package,
    tags: [
      ...new Set(
        [...plan.before.elements, ...plan.after.elements].map(
          (element) => element.tag,
        ),
      ),
    ],
  }));
  const cssProperties = plans.flatMap((plan) =>
    [
      ...plan.before.elements,
      ...plan.after.elements,
      ...plan.hops.flatMap((hop) => hop.api.elements),
    ]
      .flatMap((element) => element.entries)
      .filter((entry) => entry.kind === "css-property")
      .map((entry) => entry.name),
  );
  const aliases = aliasesFor(
    packages.flatMap((pkg) => pkg.tags),
    project.prefix,
  );
  const scan = await scanProject(root, { packages, cssProperties, aliases });

  const rows: PackageRow[] = [];
  for (const plan of plans) {
    const tags = new Set(
      packages.find((pkg) => pkg.name === plan.package)?.tags,
    );
    const usages = scan.usages.filter(
      (usage) =>
        usage.package === plan.package ||
        (usage.tag && tags.has(usage.tag) && !usage.package),
    );
    const row: PackageRow = { plan, result: classify(plan, usages) };
    if (plan.step && plan.step !== plan.target) {
      const stepPlan = await planUpdate(
        options.registry,
        plan.package,
        plan.installed,
        {
          to: plan.step,
          stepThreshold: Number.POSITIVE_INFINITY,
        },
      );
      row.step = { plan: stepPlan, result: classify(stepPlan, usages) };
    }
    rows.push(row);
  }
  return { project, scan, rows, skipped };
}
