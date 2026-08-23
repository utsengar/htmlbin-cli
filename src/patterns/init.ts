// `htmlbin patterns init` — install every pattern from the official
// catalog into the target dir. Falls back to the bundled set if the
// catalog can't be reached (no network, censored mirror, etc.).

import { fetchCatalogIndex } from "./catalog.js";
import { BUNDLED_PATTERNS } from "./bundled-data.js";
import { writePattern, writeTemplate, type InstallResult } from "./install.js";
import { catalogTemplateUrl, DEFAULT_CATALOG_BASE } from "./paths.js";
import { parseAndValidatePattern } from "./schema.js";
import { fetchSource, resolveSource } from "./sources.js";

export interface InitResult {
  /** Where the patterns landed. */
  target_dir: string;
  /** True if the bundled fallback was used because the catalog wasn't reachable. */
  offline: boolean;
  /** "force" or "respect-existing". */
  mode: "force" | "respect-existing";
  installed: InstallResult[];
}

export interface InitOpts {
  /** Destination directory — global or project. */
  targetDir: string;
  /** Overwrite existing files. */
  force?: boolean;
  /** Override the catalog base for forks / self-hosted setups. */
  catalogBase?: string;
}

export async function initPatterns(opts: InitOpts): Promise<InitResult> {
  const installed: InstallResult[] = [];

  // Try the live catalog first. Any failure → bundled fallback.
  let offline = false;
  try {
    const { index } = await fetchCatalogIndex(
      opts.catalogBase ? { catalogBase: opts.catalogBase } : {}
    );
    const base = opts.catalogBase ?? DEFAULT_CATALOG_BASE;
    for (const entry of index.patterns) {
      const rs = resolveSource(entry.name, opts.catalogBase ? { catalogBase: opts.catalogBase } : {});
      const raw = await fetchSource(rs);
      const parsed = parseAndValidatePattern(raw, entry.name);
      const r = await writePattern(opts.targetDir, parsed, !!opts.force);

      // A prescriptive pattern declares its skeleton in its own front matter.
      // Trust that rather than the index, so we never fetch a speculative URL
      // for the patterns that don't have one. Nested on the pattern rather
      // than pushed as a sibling, so `installed` stays one entry per pattern.
      if (parsed.frontmatter.template) {
        const body = await fetchSource({
          kind: "url",
          url: catalogTemplateUrl(base, parsed.frontmatter.name),
        });
        r.template = await writeTemplate(
          opts.targetDir,
          parsed.frontmatter.name,
          body,
          !!opts.force
        );
      }
      installed.push(r);
    }
  } catch {
    offline = true;
    installed.length = 0;
    for (const b of BUNDLED_PATTERNS) {
      const parsed = parseAndValidatePattern(b.body, b.name);
      const r = await writePattern(opts.targetDir, parsed, !!opts.force);
      if (b.template) {
        r.template = await writeTemplate(
          opts.targetDir,
          b.name,
          b.template.body,
          !!opts.force
        );
      }
      installed.push(r);
    }
  }

  return {
    target_dir: opts.targetDir,
    offline,
    mode: opts.force ? "force" : "respect-existing",
    installed,
  };
}
