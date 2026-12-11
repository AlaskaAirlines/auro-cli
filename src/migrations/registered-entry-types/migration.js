import fs from "node:fs";
import { Logger } from "@aurodesignsystem/auro-library/scripts/utils/logger.mjs";

/**
 * Points the types of a component's root entry (`.`), which registers each
 * element under its default tag, at `dist/registered.d.ts`. `auro build` writes
 * the default tags there once the root entry takes its types from it, so an
 * app that imports `./class` and registers its own tag names no longer gets
 * the default tags (AB#1696780).
 *
 * Changes only a package whose root entry runs `./dist/registered.js`. Run it
 * with an auro-cli that writes `dist/registered.d.ts`; `script.sh` updates
 * auro-cli to the latest version afterward.
 */

const PACKAGE_JSON = "package.json";
const REGISTERED_JS = "./dist/registered.js";
const REGISTERED_TYPES = "./dist/registered.d.ts";

/** Whether an `exports` target runs `./dist/registered.js` by default. */
const runsRegistered = (target) =>
  target === REGISTERED_JS ||
  (target !== null &&
    typeof target === "object" &&
    [target.default, target.import, target.module].includes(REGISTERED_JS));

const run = () => {
  const pkg = JSON.parse(fs.readFileSync(PACKAGE_JSON, "utf8"));
  const root = pkg.exports?.["."];

  if (!runsRegistered(root)) {
    Logger.info(
      `Skipped: the root entry doesn't run ${REGISTERED_JS}, so it doesn't register the default tags.`,
    );
    return;
  }

  // A string target already takes its types from the .d.ts beside it.
  if (typeof root === "object") {
    root.types = REGISTERED_TYPES;
  }
  // Read when a project resolves without the exports map.
  if (pkg.types !== undefined) {
    pkg.types = REGISTERED_TYPES.slice(2);
  }

  fs.writeFileSync(PACKAGE_JSON, `${JSON.stringify(pkg, null, 2)}\n`, "utf8");
  Logger.success(
    `The root entry now takes its types from ${REGISTERED_TYPES}.`,
  );
};

try {
  run();
} catch (error) {
  Logger.error(`Migration failed: ${error}`);
  process.exitCode = 1;
}
