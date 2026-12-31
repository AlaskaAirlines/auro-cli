/**
 * Release notes for `(installed, target]` (`auro update` TRD §8.3).
 *
 * The TRD assumed the target version's CHANGELOG.md holds the full history.
 * It doesn't: since the move to auro-cli's release flow each release's
 * CHANGELOG keeps only its own entry on top of the pre-migration history
 * (auro-button 13.0.5 lacks 12.1.0–13.0.4; auro-formkit 6.3.1 has one entry).
 * So each version's entry is read from *that version's* package, which
 * reliably starts with its own entry.
 */

export interface ChangelogEntry {
  version: string;
  /** The entry's markdown, without its heading. */
  body: string;
  /** Text of any "BREAKING CHANGES" section. */
  breaking: string[];
}

const HEADING = /^#{1,3} \[?(\d+\.\d+\.\d+(?:-[\w.]+)?)\]?/u;

export function parseChangelog(markdown: string): ChangelogEntry[] {
  const entries: ChangelogEntry[] = [];
  let current: { version: string; lines: string[] } | undefined;
  const flush = () => {
    if (current) {
      const body = current.lines.join("\n").trim();
      entries.push({
        version: current.version,
        body,
        breaking: breakingSections(body),
      });
    }
  };
  for (const line of markdown.split(/\r?\n/u)) {
    const heading = HEADING.exec(line);
    if (heading) {
      flush();
      current = { version: heading[1], lines: [] };
    } else if (/^# /u.test(line)) {
      // A title like "# Semantic Release Automated Changelog" ends the entry.
      flush();
      current = undefined;
    } else {
      current?.lines.push(line);
    }
  }
  flush();
  return entries;
}

function breakingSections(body: string): string[] {
  const sections: string[] = [];
  const lines = body.split("\n");
  for (let i = 0; i < lines.length; i++) {
    if (/^#{2,4}\s+(⚠\s*)?BREAKING CHANGES/iu.test(lines[i])) {
      const section: string[] = [];
      for (i++; i < lines.length && !/^#{1,4}\s/u.test(lines[i]); i++) {
        section.push(lines[i]);
      }
      i--;
      const text = section.join("\n").trim();
      if (text) {
        sections.push(text);
      }
    }
  }
  return sections;
}

/** The entry for `version` from that version's own CHANGELOG, if present. */
export function ownEntry(
  markdown: string,
  version: string,
): ChangelogEntry | undefined {
  return parseChangelog(markdown).find((entry) => entry.version === version);
}
