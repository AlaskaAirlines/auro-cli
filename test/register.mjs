/**
 * Registers the test-only resolver hook (see ./hooks.mjs). Loaded via
 * `node --import ./test/register.mjs` before the test files, so the hook is in
 * place for every subsequent import.
 *
 * It uses `registerHooks`, which runs the hook on the main thread, rather than
 * `register`, which runs it on a separate loader thread. With `register`,
 * importing `@prettier/sync` (through `@wc-toolkit/jsx-types`) leaves a
 * `MessagePort` open, so the test process never exits.
 */
import { registerHooks } from "node:module";
import { resolve } from "./hooks.mjs";

registerHooks({ resolve });
