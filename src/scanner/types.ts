/**
 * Usage scanner types (`auro update` TRD §9). The scanner is self-contained: no
 * imports from the rest of the CLI, so it can move to its own package later.
 */

export type UsageKind =
  | "tag"
  | "attribute"
  | "property"
  | "event"
  | "slot"
  | "css-part"
  | "css-property"
  | "method"
  | "spread"
  | "import"
  | "registration"
  | "cdn";

/**
 * How the usage is written:
 *  - `static`  — literal markup or CSS (`size="sm"`, `::part(thumb)`)
 *  - `bound`   — a framework binding with a known name (`.checked=${x}`, `:size`)
 *  - `script`  — a DOM call in script (`setAttribute("x")`, `addEventListener`)
 *  - `spread`  — a key of an object spread onto the element
 *  - `wrapper` — passed through a wrapper component that spreads its props
 *  - `dynamic` — the name itself isn't known statically
 */
export type Via =
  | "static"
  | "bound"
  | "script"
  | "spread"
  | "wrapper"
  | "dynamic";

export type Confidence = "certain" | "inferred";

export interface Usage {
  /** Path relative to the scanned root, with `/` separators. */
  file: string;
  line: number;
  column: number;
  /** Character offsets of `text` in the file. */
  start: number;
  end: number;
  text: string;
  kind: UsageKind;
  /** The package tag this usage belongs to (aliases resolved). */
  tag?: string;
  /** The tag as written, when it's an alias or a wrapper component. */
  writtenAs?: string;
  /** Member, event, slot, part or property name; import subpath; package name. */
  name: string;
  via: Via;
  confidence: Confidence;
  /** The name can't be known statically (spreads, computed names). */
  dynamic: boolean;
  /** The value is an expression, not a literal. */
  valueDynamic?: boolean;
  /** Literal value, when there is one. */
  value?: string;
  /** JSX props and Lit `.prop` bindings match case-sensitively (TRD §10.3). */
  caseSensitive?: boolean;
  /** Imports and CDN URLs: the package. */
  package?: string;
  /** Imports: named specifiers; registrations: the tag registered. */
  names?: string[];
  /** CDN URLs: the version in the URL (`""` when it floats). */
  version?: string;
  /** Why a usage is only inferred, for the report. */
  reason?: string;
}

export interface PackageTags {
  name: string;
  /** Tags the package defines, e.g. `["auro-button"]`. */
  tags: string[];
}

export interface ScanOptions {
  packages: PackageTags[];
  /**
   * Custom tag → package tag, e.g. `{ "acme-switch": "auro-update-sandbox" }`.
   * `auro update` takes these from the `auro.config.json` that `auro init`
   * wrote; registration calls found in source add to them.
   */
  aliases?: Record<string, string>;
  /** Custom property names known from any API version, to tell ours from the app's. */
  cssProperties?: string[];
  /** Extra folder names to skip. */
  skip?: string[];
}

export interface Wrapper {
  /** Component name as used in markup, e.g. `SandboxSwitch`. */
  component: string;
  tag: string;
  file: string;
  /** Props the wrapper consumes itself instead of forwarding. */
  consumed: string[];
}

export interface ScanResult {
  root: string;
  files: string[];
  usages: Usage[];
  /** Custom tag → package tag, from `registerComponent("x")` / `.register("x")`. */
  aliases: Record<string, string>;
  wrappers: Wrapper[];
}
