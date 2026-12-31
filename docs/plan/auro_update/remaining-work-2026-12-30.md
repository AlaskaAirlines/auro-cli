# Remaining work: `auro update` and Auro coding standards

Status as of 2026-12-30, updated after the second review call with Jason the same day. For each project: what's done, then what's left in order, what blocks each step, and who needs to be involved. "Ask" means no one is named yet.

**Priority (Jason, 12-30):** finish `auro update` first, then come back to coding standards.

---

## 1. `auro update`

**Goal.** A CLI command that updates an app's Auro components and flags what the update breaks or deprecates in that app's own code, with safe fixes where possible.

### Done

- **Design.** TRD in [auro-cli Discussion 368](https://github.com/AlaskaAirlines/auro-cli/discussions/368) (v5, parked 2026-12-17). Feature AB#1699932.
- **Mock component.** `@aurodesignsystem/auro-update-sandbox`, a test-only switch with 14 planned releases (0.9.0–5.0.0) and an answer key for every change. Plan: [Discussion 390](https://github.com/AlaskaAirlines/auro-cli/discussions/390).
- **Sample apps.** Five apps in the sandbox repo (`consumers/`): plain HTML/JS, Lit, React, Svelte and Vue. All start on 2.1.0.
- **Prototype and evaluation.** [auro-cli PR 394](https://github.com/AlaskaAirlines/auro-cli/pull/394) (draft, not meant to merge). It was run against every app for the full update and each single release step:
  - **Usages found:** 102/102
  - **Usages put in the right section:** 815/816
  - **Fixes correct:** 79/79
  - **False alarms:** 0

  React, Svelte and vanilla JS were all covered. Results: `auro-update-sandbox/evaluation/results.md`.
- **Real-code spot-check.** Two internal apps, each run across its formkit 5 → 6 upgrade (TRD §6).
- **`auro init` warns about packages it can't read** (auro-cli 5.9.2, [PR 366](https://github.com/AlaskaAirlines/auro-cli/pull/366)).
- **Releases since the TRD was parked.** All 31 were checked on 12-29. None removed or renamed an API, so there's still no real release to test against. Running the tools on them found two false alarms:
  - **`api-diff` default slot:** fixed in draft [PR 407](https://github.com/AlaskaAirlines/auro-cli/pull/407) (AB#1705258).
  - **Prototype field/attribute mismatch:** fixed in draft [PR 408](https://github.com/AlaskaAirlines/auro-cli/pull/408), together with the prototype's own copy of the default-slot bug.

### What the evaluation did *not* cover

- **`auro init` was never run on the sample apps.** `init` only knew a fixed list of Auro packages and the sandbox wasn't on it, so each app's `auro.config.json` was written by hand. ✅ **Since fixed in PR 408:** `init` now grounds the sandbox, and a run on a copy of the Svelte app wrote `auro.config.json` itself.
- **The prototype only plans.** It doesn't install updates or apply fixes, and the apps were never rebuilt on the new versions (TRD §6, "P1"). PR 408 keeps it that way: `update --plan` is read-only.
- **`auro update` wasn't a command.** The prototype ran as a script from the PR 394 branch. ✅ **Since fixed in PR 408:** it's now `auro update --plan`, installable from that PR's prerelease build.
- **The `ai-tooling-test-*` repos weren't used.** They aren't the sandbox's sample apps. They become the demo in A4.

### Next: release `auro update`, with a self-serve demo

**Goal (12-30 call).** Release `auro update`. Consumers try the *released* version in the `ai-tooling-test-*` demo repos, so they never have to try it out in their own production apps. Each place has one job:
- **The demo repos** hold everything hands-on: app code that uses the sandbox at 2.1.0, and a README walkthrough of what `update` reports at each step.
- **A docs-site page** holds the short how-to that rarely changes: what `auro update` is, how to run it on your own app, and links to the demo repos to try it first.
- **Every component's README** points to that docs page.

| # | Step | Blocked by | Who |
| --- | --- | --- | --- |
| A1 | ✅ **Decided 12-30 (call):** `auro update` gets a **real release** once Jason has tested and reviewed it. The prerelease build is only for that testing. The self-serve demo uses the released version. | – | Jordan + Jason |
| A2 | 🔄 **Built, in review:** [auro-cli PR 408](https://github.com/AlaskaAirlines/auro-cli/pull/408) (draft) adds a read-only `update --plan` with both prototype false alarms fixed. Jason tests it from the PR's prerelease build. **Before release:** the command is hidden from `--help` and labelled experimental today. Decide whether to unhide it and drop the label in PR 408 or in a follow-up. | Jason's testing and review | Jordan builds; Jason tests and reviews |
| A3 | ✅ **Decided 12-30 (call):** `init` grounds every installed `@aurodesignsystem/*` package that ships a CEM, not only those on the built-in list. That covers the sandbox and any future component without a list change. Jason had suggested adding the sandbox to the list and agreed with this approach instead. 🔄 Built in PR 408. | Jason's review | Jordan builds; Jason reviews |
| A4 | Update the three demo repos (`ai-tooling-test-react`, `-svelte`, `-vanilla`; on button 12.4 and formkit 6.1 today, and vanilla uses a formkit PR build): move to the minimum versions (button 13.0.5, formkit 6.3.1), add the sandbox at 2.1.0 to the existing app code so `update` has something to flag, add auro-cli, and run `auro init`. Add a walkthrough to each repo's README: the commands to run and what `update` should report at each step (3.0.1 skipped, the 4 usages that affect you, the `tone` attribute, the 3.0.2 step option). 🔄 **Built 12-31, in review:** draft PRs [react 1](https://github.com/AlaskaAirlines/ai-tooling-test-react/pull/1), [svelte 1](https://github.com/AlaskaAirlines/ai-tooling-test-svelte/pull/1) and [vanilla 1](https://github.com/AlaskaAirlines/ai-tooling-test-vanilla/pull/1), using the `pr408.0` build. | A2 released (to swap the prerelease commands for the released package) | Jordan; Jason reviews |
| A5 | Add a README section to the component README template in `auro-templates` ("for future updates, use `auro update` for a guided update instead of `npm i`"), linking to the docs page. Every component picks it up through `auro sync`. | A2 released, A7 page URL | Jordan; Jason reviews |
| A6 | ✅ **Decided 12-30 (call):** change the three repos from **private** to **internal**, so everyone in the org can use them. (The org no longer allows new public repos.) | Repo admin | Jason / repo admin |
| A7 | **A new docs-site page**: what `auro update` does, how to run it, and links to the demo repos (A4) to try it first. The step-by-step walkthrough stays in the repos, next to the code it describes, so the two can't drift apart. **Not** part of [AuroDocsSite PR 485](https://github.com/AlaskaAirlines/AuroDocsSite/pull/485); it gets added whenever it's ready (Jason, 12-30). Context: Jason is getting PR 485 out first. The Azure staging server is waiting on another group, so a GitHub Pages version comes first. | A2 released, A4, A6 | Jordan writes; Jason reviews and merges |

### Then: after the release

| # | Step | Blocked by | Who |
| --- | --- | --- | --- |
| B1 | Merge the `api-diff` default-slot fix ([PR 407](https://github.com/AlaskaAirlines/auro-cli/pull/407), AB#1705258). | Review | Jordan; auro-cli reviewer |
| B2 | **Retire deprecated APIs by migrating consumers first.** ✅ **Decided 12-30 (call): not a blocker** for releasing `update`. Before any component removes a deprecated API, find the consumer repos still using it and help them move off it, so the removal surprises nobody even though it ships as a major. Jason's research: most remaining use is the old `onDark` attribute (about 48 deprecated APIs are published across 12 packages). Also check which version each repo is on: a repo far behind should update first, and updating may bring other changes beyond the deprecation. Needs more research. | – | Jason + Jordan; consumer teams |
| B3 | Seed adoption. AuroDocsSite is already on the minimum versions: run `auro init` there. Then offer 1–2 teams a ready-made pull request that bumps them and runs `init` (`Alaska-ECommerce/contact-forms` is already on formkit 6.3.x). | – | Jordan; the consumer teams (ask) |
| B4 | Optional: a read-only `update --check` that lists the deprecated APIs an app uses. It would help B2 find who still uses what. | A2 | Jordan |
| B5 | Build the rest of v1 from the TRD (install, safe fixes, rollback, re-run `init`) and test end to end on a copy of a real app (TRD §6 "P1"). | A2 released | Jordan + reviewer (ask) |
| B6 | Pilot with 2–3 teams; widen once at least 19 in 20 of its "this affects you" calls are right on real code. | B3, B5 | Consumer teams (ask) |

### Housekeeping

- **ADO tickets:** ✅ updated 12-30.
  - AB#1698394, AB#1698395 and AB#1698396 are Closed.
  - AB#1698393 and AB#1699931 are Ready For Acceptance, waiting on the lead.
- **TRD 368:** ✅ updated to v5.1 on 12-30 (status check, demo plan, release check, two new risks, the `init` decision).
- **Draft PR 394:** keep it as the evaluation record. Close it once PR 408 merges.
- **TRD 368:** this summary is posted as a comment there (12-30). Fold the call decisions into the TRD body at the next version: real release, demo in the repos, short docs page, README template, deprecations by migrating consumers.

---

## 2. Auro coding standards (auro-ai)

**Goal.** Turn post-mortem lessons into numbered coding rules (`CS-A11Y-001`, …):
- the `coding-standards` skill loads them before code work;
- `capture-standard` proposes new rules from each release's post-mortems;
- `/auro:code-review` cites any rule a change breaks.

The aim is fewer repeat bugs. Feature AB#1642023. Live plan: auro-ai Discussion #46.

**Parked until `auro update` is done (Jason, 12-30).** The work is close. What's needed now is mostly review of the existing stack (AB#1705602); the later phases come after that.

### Done

- **Phases built:** 1a, 1b, 2a, 2b, 4, 5a, release prep and 5b. They sit in an **11-PR stack** in `AlaskaAirlines/auro-ai`: #50 → #51 → #55 → #60 → #63 → #72 → #73 → #74 → #76 → #82, plus draft #70, a real capture run for formkit 6.2.2.
- **Stack state:** CI passes. It was last updated **2026-11-04**.
- **5b result:** the code review cited every planted rule in 6 of 6 runs, at about $0.20 and 36 s extra per review.
- **Project record** (plans, evidence, decisions, handoff): `auro-workbook/projects/coding-standards/`.

### Where it stands

- **No PR is merged, and no person has reviewed any of them.** Only the Sourcery bot approved #72 and #74. The "Auro Engineers" team was asked to review every PR and never responded.
- **The stack is behind `main`.** `main` is at 1.30.1 and includes Jason's #85–#88.
- **Phase 3 never started:** 3a is the mode that backfills rules from old post-mortems, 3b the backfill run itself. The "done by end of 2026" target was missed.
- **ADO:** the phase stories were closed for sprint tracking (six of them by Joshua Pothier) while their PRs are still unmerged. Rather than reopen them, the remaining review and merge is tracked in **AB#1705602** (added 12-30). It's linked to all the phase stories and each one has a comment pointing to it.

### What's left, in order

| # | Step | Blocked by | Who |
| --- | --- | --- | --- |
| C1 | Rebase the stack onto current `main`. | – | Jordan |
| C2 | Review and merge the stack into `coding-standards-integration`, in PR order (**AB#1705602**). The review guide is in a 11-04 comment on #50. | Reviewers | Jordan + reviewers (Jason and others, ask) |
| C3 | Accept or close AB#1668638 (5b; still **New** in ADO). One recorded interactive run is still owed. | C2 | Jordan's lead |
| C4 | Simplification PR: split code-review's `SKILL.md` and trim `capture.sh`. | C2 | Jordan |
| C5 | Phase 3a, then 3b (AB#1668640, AB#1668641). | C4 | Jordan; who reviews the backfilled rules: ask |
| C6 | Merge the integration branch to `main`. | C5 | Jordan + approver (ask) |
| C7 | Post-mortems for 2b, the 1b follow-up, 5a, 4, release prep and 5b. | – (can run alongside) | Jordan |
| C8 | Run release prep for real on formkit's next `rc` → `main` release. No ticket tracks this yet. | Next formkit release | formkit release owner (ask) |
| C9 | Draft #70 and its review ticket AB#1668644. | C2 | Jordan |
| C10 | Stretch: Phase 5c (AB#1668639). Parent AB#1668634 can't close without it. | C6 | Jordan |
| C11 | 2027 backlog: rule-retirement policy (AB#1643506). | – | Team |

### Open decisions

- Is a lint check for CS-LIFE-002 (AB#1668784) worth it? It needs an allowlist.
- Visual accessibility (layout shift, clipped focus rings) has no rule yet. It's a candidate for 3b.
- Copilot: VS Code agent mode was never verified, Copilot skips the 5b standards pass, and it drops five skills with long descriptions.
- Revisit D3 (Opus at medium effort for the standards reviewer) if big diffs show misses. D7 (feeding review findings back into capture) waits for 3b.

### Stale docs to fix

- **Workbook README:** says #4 isn't merged (it merged 11-05) and still shows the lapsed sprint plan.
- **`phase-5b-plan.md`:** still says "for review before any building".
- **PR titles:** all start with "Phase …", against the 10-22 handoff's guidance.
- **`docs/trd/coding-standards-ruleset.md`:** this is the closed #62 document, not the live plan.

---

## The common blocker

Both projects mostly need **reviewers and decisions**, not more code:
- **Coding standards:** no person has reviewed the PR stack.
- **`auro update`:** it needs Jason's testing and review of PR 408 (A2, A3), and a repo admin to make the demo repos internal (A6). A real API-changing release is no longer a blocker (B2).
