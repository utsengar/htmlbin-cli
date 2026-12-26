// Install one pattern: fetch → validate → write.
//
// Shared by `patterns add` and `patterns init`. Idempotent on its own;
// the caller decides what to do when a file already exists (init skips,
// add errors).

import { mkdir, writeFile, stat } from "node:fs/promises";
import { join } from "node:path";
import { CliError } from "../errors.js";
import { catalogTemplateUrl } from "./paths.js";
import { parseAndValidatePattern, type ParsedPattern } from "./schema.js";
import { fetchSource, type ResolvedSource } from "./sources.js";

export interface InstallTarget {
  /** Directory the .md file will land in. */
  dir: string;
  /** Source of pattern bytes (file path or URL — already resolved). */
  source: ResolvedSource;
  /** Allow overwriting an existing destination. */
  force: boolean;
  /**
   * For `patterns add <bare-name>` we know what the name should be before
   * we fetch (so a bad catalog entry can't write under a different name).
   */
  expectedName?: string;
  /**
   * For `patterns init` from the bundled fallback, we pass the raw
   * content directly so we don't try to fetch anything.
   */
  rawOverride?: string;
  /**
   * Catalog base to pull a prescriptive pattern's skeleton from. Set only
   * when the pattern came from a catalog; without it a declared template is
   * skipped rather than guessed at.
   */
  catalogBase?: string;
}

export interface InstallResult {
  /** "wrote" — file was created or overwritten. "skipped" — existed, no --force. */
  status: "wrote" | "skipped";
  name: string;
  path: string;
  /** True if the file existed before this call. */
  preexisting: boolean;
  /** Set when the pattern declared a skeleton and it was installed too. */
  template?: InstallResult;
}

export async function installPattern(t: InstallTarget): Promise<InstallResult> {
  // When the destination name is known up-front (catalog source, or
  // caller-supplied expectedName), short-circuit on existing files
  // before doing any network work. Without this, `patterns add <name>`
  // against an existing destination still spends a round-trip on the
  // catalog only to bail out at write-time.
  const presumedName =
    t.expectedName ??
    (t.source.kind === "catalog" ? t.source.name : undefined);
  if (presumedName && !t.force) {
    const presumedPath = join(t.dir, `${presumedName}.md`);
    if (await exists(presumedPath)) {
      return {
        status: "skipped",
        name: presumedName,
        path: presumedPath,
        preexisting: true,
      };
    }
  }

  const raw = t.rawOverride ?? (await fetchSource(t.source));
  const parsed = parseAndValidatePattern(raw, presumedName);
  const result = await writePattern(t.dir, parsed, t.force);

  // Prescriptive patterns declare a skeleton. Only fetch it when we know the
  // catalog it came from — for a file/gist/github source there's nowhere
  // well-defined to look, and guessing would mean a speculative request.
  if (parsed.frontmatter.template && t.catalogBase) {
    const body = await fetchSource({
      kind: "url",
      url: catalogTemplateUrl(t.catalogBase, parsed.frontmatter.name),
    });
    result.template = await writeTemplate(
      t.dir,
      parsed.frontmatter.name,
      body,
      t.force
    );
  }

  return result;
}

export async function writePattern(
  dir: string,
  parsed: ParsedPattern,
  force: boolean
): Promise<InstallResult> {
  const path = join(dir, `${parsed.frontmatter.name}.md`);
  const preexisting = await exists(path);

  if (preexisting && !force) {
    return {
      status: "skipped",
      name: parsed.frontmatter.name,
      path,
      preexisting: true,
    };
  }

  await mkdir(dir, { recursive: true });
  await writeFile(path, parsed.raw, "utf8");

  return {
    status: "wrote",
    name: parsed.frontmatter.name,
    path,
    preexisting,
  };
}

/**
 * Write a pattern's reference skeleton next to its .md.
 *
 * The destination filename is derived from the *validated* pattern name, not
 * from anything the catalog returned, so a hostile entry can't steer the write
 * outside `dir` via `../` or an absolute path. Same skip/force semantics as
 * writePattern, so `init` stays idempotent.
 */
export async function writeTemplate(
  dir: string,
  patternName: string,
  body: string,
  force: boolean
): Promise<InstallResult> {
  const filename = `${patternName}.template.html`;
  const path = join(dir, filename);
  const preexisting = await exists(path);

  if (preexisting && !force) {
    return { status: "skipped", name: filename, path, preexisting: true };
  }

  await mkdir(dir, { recursive: true });
  await writeFile(path, body, "utf8");

  return { status: "wrote", name: filename, path, preexisting };
}

export async function exists(path: string): Promise<boolean> {
  try {
    await stat(path);
    return true;
  } catch {
    return false;
  }
}

/** Treat `name conflict — already installed` as a CliError when --force isn't set. */
export function ensureNoSilentSkip(
  r: InstallResult,
  context: "add" | "init"
): void {
  if (r.status === "skipped" && context === "add") {
    throw new CliError(
      "invalid_arg",
      `Pattern "${r.name}" already exists at ${r.path}.`,
      { hint: "Re-run with --force to overwrite." }
    );
  }
}
