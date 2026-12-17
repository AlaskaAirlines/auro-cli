/**
 * Render an `auro update --plan` run as the review report (`auro update` TRD
 * §12): one section per package, "affects you" first, then "worth a look",
 * breaking changes not found in the code, release notes, and the
 * informational "already not part of the API" list.
 */

import type { Classification, Finding } from "./classify.ts";
import { describeChange } from "./diff.ts";
import type { UpdatePlan } from "./plan.ts";
import type { PackageRow, UpdateRun } from "./run.ts";

function group(findings: Finding[]): Finding[][] {
  const groups = new Map<string, Finding[]>();
  for (const finding of findings) {
    const list = groups.get(finding.key) ?? [];
    list.push(finding);
    groups.set(finding.key, list);
  }
  return [...groups.values()];
}

function location(finding: Finding): string {
  const { usage } = finding;
  const text = usage.text.replace(/\s+/gu, " ").trim();
  const shown = text.length > 70 ? `${text.slice(0, 67)}...` : text;
  return `\`${usage.file}:${usage.line}\` \`${shown}\``;
}

function renderGroup(findings: Finding[]): string[] {
  const first = findings[0];
  const lines: string[] = [];
  const since = first.changedIn ? ` (in ${first.changedIn})` : "";
  const automatic = findings.filter((finding) => finding.fix?.automatic).length;
  const fixNote = first.fix
    ? automatic === findings.length
      ? " · fix available"
      : automatic
        ? ` · fix available for ${automatic} of ${findings.length}`
        : " · fix by hand"
    : "";
  lines.push(
    `- **${first.summary}**${since} — ${findings.length} usage${findings.length === 1 ? "" : "s"}${fixNote}`,
  );
  if (first.deprecation) {
    lines.push(`  - Deprecation note: ${first.deprecation}`);
  }
  for (const finding of findings) {
    const fix = finding.fix
      ? ` → ${finding.fix.automatic ? "auto-fix: " : ""}${finding.fix.note}`
      : "";
    const reason = finding.reason ? ` _(${finding.reason})_` : "";
    lines.push(`  - ${location(finding)}${fix}${reason}`);
  }
  return lines;
}

function headline(plan: UpdatePlan, result: Classification): string {
  const affects = group(
    result.findings.filter((f) => f.bucket === "affects"),
  ).length;
  const jump =
    plan.majorsBehind > 0
      ? `${plan.majorsBehind} major${plan.majorsBehind === 1 ? "" : "s"}`
      : plan.hops.some((hop) => hop.label === "minor")
        ? "minor"
        : "patch";
  const impact = plan.unsupported
    ? "can't check"
    : affects
      ? `⚠ ${affects} affect${affects === 1 ? "s" : ""} you`
      : "no impact found";
  return `${plan.package} ${plan.installed} → ${plan.target} · ${jump} · ${impact}`;
}

export function renderPackage(row: PackageRow): string[] {
  const { plan, result } = row;
  const lines = [`## ${headline(plan, result)}`, ""];
  if (plan.unsupported) {
    lines.push(plan.unsupported, "");
    return lines;
  }
  const byBucket = (bucket: Finding["bucket"]) =>
    group(result.findings.filter((finding) => finding.bucket === bucket));

  if (plan.installedDeprecated) {
    lines.push(
      `> Your installed version is marked on npm: "${plan.installedDeprecated}".`,
      "",
    );
  }
  if (plan.targetNote) {
    lines.push(`> ${plan.targetNote}.`, "");
  }
  for (const avoided of plan.avoided) {
    lines.push(`> Skipping ${avoided.version}: "${avoided.message}".`);
  }
  for (const hop of plan.hops.filter((h) => h.labelHidesBreaking)) {
    lines.push(
      `> ${hop.to} is labelled ${hop.label}, but its API changes need a major: ${hop.changes
        .filter((c) => c.breaking)
        .map(describeChange)
        .join("; ")}.`,
    );
  }
  if (plan.avoided.length || plan.hops.some((h) => h.labelHidesBreaking)) {
    lines.push("");
  }

  const affects = byBucket("affects");
  lines.push("### Affects you", "");
  lines.push(
    ...(affects.length ? affects.flatMap(renderGroup) : ["None found."]),
    "",
  );

  const worth = byBucket("worth-a-look");
  if (worth.length) {
    lines.push("### Worth a look", "", ...worth.flatMap(renderGroup), "");
  }

  if (result.notFound.length) {
    lines.push(
      "### Breaking changes not found in your code",
      "",
      ...result.notFound.map((change) => `- ${describeChange(change)}`),
      "",
    );
  }

  const notes = plan.hops.filter((hop) => hop.notes);
  lines.push(
    `### Release notes (${plan.hops[0]?.to ?? plan.target} – ${plan.target})`,
    "",
  );
  lines.push(
    "API changes can't show behaviour changes; check these notes for anything that affects how your app behaves.",
    "",
  );
  for (const hop of plan.hops) {
    const breaking = hop.notes?.breaking ?? [];
    const flag = hop.deprecated ? ` (npm: "${hop.deprecated}")` : "";
    if (!hop.notes) {
      lines.push(`- **${hop.to}**${flag}: no release notes found.`);
    } else if (breaking.length) {
      lines.push(
        `- **${hop.to}**${flag}: BREAKING — ${breaking
          .join(" ")
          .replace(/\s+/gu, " ")
          .replace(/^\*\s*/u, "")}`,
      );
    } else {
      const summary = hop.notes.body
        .split("\n")
        .filter((line) => line.startsWith("* "))
        .map((line) => line.slice(2).replace(/\s*\(\[[0-9a-f]{7}\].*$/u, ""))
        .join("; ");
      lines.push(`- **${hop.to}**${flag}: ${summary || "no entries."}`);
    }
  }
  if (!notes.length) {
    lines.push("", "No release notes were found for this range.");
  }
  lines.push("");

  const already = [
    ...byBucket("already-not-in-api"),
    ...byBucket("already-deprecated"),
  ];
  if (already.length) {
    lines.push(
      "### Not caused by this update",
      "",
      ...already.flatMap((findings) => [
        `- ${findings[0].summary} — ${findings.length} usage${findings.length === 1 ? "" : "s"}: ${findings.map((f) => `\`${f.usage.file}:${f.usage.line}\``).join(", ")}`,
      ]),
      "",
    );
  }

  if (row.step) {
    const stepAffects = group(
      row.step.result.findings.filter((f) => f.bucket === "affects"),
    ).length;
    lines.push(
      `↳ **Option: step to ${row.step.plan.target} only** — ${stepAffects} change${stepAffects === 1 ? "" : "s"} affect${stepAffects === 1 ? "s" : ""} you at that step.`,
      "",
    );
  }
  return lines;
}

export function renderReport(run: UpdateRun): string {
  const behind = run.rows.filter(
    (row) => row.plan.target !== row.plan.installed,
  );
  const decide = behind.filter((row) =>
    row.result.findings.some((finding) => finding.bucket === "affects"),
  );
  const lines = [
    `# auro update — ${behind.length} package${behind.length === 1 ? "" : "s"} behind (${decide.length} need${decide.length === 1 ? "s" : ""} a decision)`,
    "",
  ];
  if (!run.project.initialised) {
    lines.push(
      "> No `auro.config.json` found. Run `auro init` first so custom tag names are known.",
      "",
    );
  }
  for (const row of behind) {
    lines.push(...renderPackage(row));
  }
  for (const skipped of run.skipped) {
    lines.push(`- Skipped ${skipped.name}: ${skipped.reason}`);
  }
  return `${lines.join("\n").trim()}\n`;
}

/** The report as JSON, without the bulky API descriptions. */
export function reportJson(run: UpdateRun): unknown {
  const slim = (plan: UpdatePlan) => ({
    package: plan.package,
    installed: plan.installed,
    target: plan.target,
    latest: plan.latest,
    step: plan.step,
    majorsBehind: plan.majorsBehind,
    avoided: plan.avoided,
    unsupported: plan.unsupported,
    changes: plan.changes.map(({ before, after, ...change }) => change),
    hops: plan.hops.map(({ api, changes, ...hop }) => ({
      ...hop,
      changes: changes.map(({ before, after, ...change }) => change),
    })),
  });
  return {
    initialised: run.project.initialised,
    skipped: run.skipped,
    aliases: run.scan.aliases,
    rows: run.rows.map((row) => ({
      plan: slim(row.plan),
      findings: row.result.findings,
      notFound: row.result.notFound.map(
        ({ before, after, ...change }) => change,
      ),
      step: row.step
        ? { plan: slim(row.step.plan), findings: row.step.result.findings }
        : undefined,
    })),
  };
}
