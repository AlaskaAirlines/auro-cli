/**
 * The static "Auro coding rules" block embedded in every generated `AGENTS.md`.
 *
 * FROZEN per docs/pt-m1-completion-plan.md → "Frozen decisions" (the ticket's
 * bus-factor note: freeze the file format early). This is input-independent
 * prose; the generator assembles the Installed Components table and the API
 * lookup section around it (build-order step 4). Edit the rules here, not in the
 * generator, so they stay in one place.
 *
 * The block owns its own `## Auro Coding Rules` heading so it can be dropped into
 * the document (or reused for future targets) as a self-contained unit.
 */
export const AURO_CODING_RULES = `## Auro Coding Rules

These rules apply to every Auro component in this project. Use the exact
registered tags listed under **Installed Components** below: this project uses
custom registration, so a component's tag may differ from its default \`auro-*\`
name.

1. **Use Auro custom-element tags, never plain HTML equivalents.**
   - ✗ \`<button>\` → ✓ the registered Auro button tag
   - ✗ \`<input>\` → ✓ the registered Auro input tag (from \`auro-formkit\`)

   Only use components listed under **Installed Components**. Do not invent tags
   or reference components this project has not installed.

2. **Import and register each component before use.** Each component ships its
   own import, and this project registers components under custom tags. Import
   each class named under **Installed Components** from the path listed there, as
   written, and register it under the tag listed there:
   \`\`\`js
   import { AuroInput } from "@aurodesignsystem/auro-formkit/auro-input/class";
   AuroInput.register("<tag from the table>");
   \`\`\`
   Each listed path is an entry the package exports. \`auro-formkit\` has no root
   export, and a related element such as \`auro-checkbox-group\` shares its
   parent's path.

3. **Attributes in markup, camelCase properties in JS.** The same field is a
   kebab-case attribute in HTML and a camelCase property in JavaScript.
   \`\`\`html
   <!-- attribute -->
   <auro-button disabled>Save</auro-button>
   \`\`\`
   \`\`\`js
   element.loading = true; // property
   \`\`\`

4. **Put content in named slots, not \`innerHTML\`.** Look up a component's slot
   names (see **Installed Components**) rather than guessing them.

5. **Use design tokens for color, spacing, and type.** Install
   \`@aurodesignsystem/design-tokens\` and use the \`--ds-basic-*\` /
   \`--ds-advanced-*\` CSS custom properties rather than hard-coded values.

6. **Accessibility is built in — don't override it.** Auro components ship WCAG
   2.1 AA behavior (focus management, ARIA, error messaging). Prefer the provided
   slots and attributes over custom ARIA.
`;
