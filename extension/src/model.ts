// TypeScript mirror of .claude/skills/chapter-review/chapters.schema.json (contract version 1).

import { errorMessage } from "./util";

export interface Hunk {
  oldStart: number;
  oldLines: number;
  newStart: number;
  newLines: number;
}

export type FileStatus = "added" | "modified" | "deleted" | "renamed";

/** A note on one line whose effect the diff doesn't show. */
export interface Explainer {
  /** 1-based line in the file at headSha, or at fromSha when `side` is "old". */
  line: number;
  /** "old" for a line the diff removes. */
  side?: "old";
  text: string;
}

export interface FileEntry {
  path: string;
  oldPath?: string;
  status: FileStatus;
  /** Absent = the file's entire diff belongs to this entry. */
  hunks?: Hunk[];
  note?: string;
  explainers?: Explainer[];
}

export interface UnassignedEntry {
  path: string;
  oldPath?: string;
  status: FileStatus;
  hunks?: Hunk[];
  reason: string;
}

export interface Chapter {
  id: string;
  title: string;
  description?: string;
  /** Earlier chapters whose code this one uses or extends. */
  buildsOn?: string[];
  files: FileEntry[];
}

export type IssueSeverity = "critical" | "high" | "low";
export type IssueStatus = "open" | "resolved";
/** Whether the finding's premise has been checked. Omitted defaults to "suspected". */
export type IssueConfidence = "suspected" | "verified";

/** The change in the diff that left a file outside it wrong. */
export interface Cause {
  path: string;
  hunk?: Hunk;
}

/**
 * A review finding the skill recorded. Grouped by chapterId, anchored to
 * path(+hunk), with `line` (at headSha) naming the exact line it is about. A file
 * the branch does not change is anchored by path and line alone. All of it is
 * read against the manifest of the finding's `round`.
 */
export interface Issue {
  id: string;
  round: number;
  path: string;
  oldPath?: string;
  hunk?: Hunk;
  line?: number;
  cause?: Cause;
  chapterId?: string;
  severity: IssueSeverity;
  note: string;
  confidence?: IssueConfidence;
  status?: IssueStatus;
  createdAt?: string;
  url?: string;
}

/**
 * A checked-off review unit, with the content digest it was checked against.
 * Lives in progress.json: the CLI carries it across regeneration and clears it
 * (`uncheck`); the extension writes it as the reviewer ticks boxes.
 */
export interface ReviewedUnit {
  path: string;
  hunk?: Hunk;
  digest: string;
}

export interface Manifest {
  version: 3;
  /** "worktree" when headSha is a snapshot of the working tree, which has one round. */
  mode?: "worktree";
  /** 1 for the first review of the branch; each write after the head moved adds one. */
  round: number;
  base: string;
  head: string;
  mergeBase: string;
  /** Left side of this round's diff: mergeBase in round 1, the previous round's head after. */
  fromSha: string;
  headSha: string;
  /** Files whose round diff also shows what a moved base changed. */
  replayConflicts?: string[];
  generatedAt: string;
  summary?: string;
  chapters: Chapter[];
  unassigned: UnassignedEntry[];
  issues?: Issue[];
}

export function isOpen(issue: Issue): boolean {
  return issue.status !== "resolved";
}

export type IssueIcon = "error" | "warning" | "info";

/** The icon of an issue, on its row and in its box. A resolved one is never alarming. */
export function issueIcon(issue: Issue): IssueIcon {
  if (!isOpen(issue) || issue.severity === "low") {
    return "info";
  }
  return issue.severity === "critical" ? "error" : "warning";
}

/**
 * The finding's link as a normalized http(s) URL, undefined for anything else.
 * The manifest is a plain file in `.git`, so a hand-edited `url` must not reach
 * openExternal with a `file:` or `command:` scheme.
 */
export function issueLink(issue: Issue): string | undefined {
  if (issue.url === undefined || !URL.canParse(issue.url)) {
    return undefined;
  }
  const url = new URL(issue.url);
  return url.protocol === "https:" || url.protocol === "http:" ? url.href : undefined;
}

/**
 * The number a `ch-N` id carries, undefined if the id is not of that form. Shown
 * on the chapter row so the reviewer can name a chapter to the agent without
 * retyping its title.
 */
export function chapterNumber(id: string): string | undefined {
  const m = /^ch-([0-9]+)$/.exec(id);
  return m ? m[1] : undefined;
}

/**
 * The number part of an `iss-<chapter>.<n>` id, undefined if the id is not of
 * that form. Findings are numbered within their chapter, so this is what reads
 * usefully on the row: "1.2" is the second finding in chapter one, and the
 * `iss-` prefix is the same on every row.
 */
export function issueNumber(id: string): string | undefined {
  const m = /^iss-([0-9]+\.[0-9]+)$/.exec(id);
  return m ? m[1] : undefined;
}

/**
 * Shape check, not full schema validation (that happens at generation time
 * via the skill's validate.ts). Enough to fail loudly on wrong versions or
 * truncated files instead of rendering garbage.
 */
function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch (e) {
    throw new Error(`chapters.json is not valid JSON: ${errorMessage(e)}`, { cause: e });
  }
}

/** Narrowing companion to the checks in parseManifest, so it needs no cast. */
function hasManifestShape(m: Record<string, unknown>): m is Manifest & Record<string, unknown> {
  return (
    m.version === 3 &&
    (m.mode === undefined || m.mode === "worktree") &&
    Array.isArray(m.chapters) &&
    Array.isArray(m.unassigned) &&
    typeof m.mergeBase === "string" &&
    m.mergeBase.length > 0 &&
    typeof m.fromSha === "string" &&
    m.fromSha.length > 0 &&
    typeof m.headSha === "string" &&
    m.headSha.length > 0 &&
    typeof m.round === "number" &&
    Number.isSafeInteger(m.round) &&
    m.round >= 1 &&
    typeof m.base === "string" &&
    m.base.length > 0 &&
    typeof m.head === "string" &&
    m.head.length > 0
  );
}

/** A chapters.json in a format older than this release reads; the next write replaces it. */
export class OutdatedManifestError extends Error {}

export function parseManifest(text: string): Manifest {
  const parsed = parseJson(text);
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    throw new Error("chapters.json: must be an object");
  }
  const m: Record<string, unknown> = { ...parsed };
  // Reported individually, since each says something different about the file.
  if (typeof m.version === "number" && m.version < 3) {
    throw new OutdatedManifestError(`chapters.json is in format ${String(m.version)}, older than this release reads`);
  }
  if (m.version !== 3) {
    throw new Error(`unsupported chapters.json version: ${String(m.version)}`);
  }
  if (!Array.isArray(m.chapters) || !Array.isArray(m.unassigned)) {
    throw new Error("chapters.json: chapters/unassigned must be arrays");
  }
  if (!m.mergeBase || !m.fromSha || !m.headSha || !m.base || !m.head || !m.round) {
    throw new Error("chapters.json: round, base, head, mergeBase, fromSha and headSha are required");
  }
  if (!hasManifestShape(m)) {
    throw new Error(
      'chapters.json: round must be a number from 1, base, head, mergeBase, fromSha and headSha strings, and mode "worktree" when present'
    );
  }
  return m;
}

/**
 * Stable identity of a review unit. Derived from content coordinates, not
 * chapter ids, so progress survives regeneration as long as the hunk itself
 * is unchanged.
 */
export function reviewKey(path: string, hunk?: Hunk): string {
  return hunk
    ? `${path}#${hunk.oldStart},${hunk.oldLines},${hunk.newStart},${hunk.newLines}`
    : `${path}#whole`;
}

/** Review units of an entry: one per hunk, or one for the whole file. */
export function entryKeys(entry: FileEntry | UnassignedEntry): string[] {
  return entry.hunks
    ? entry.hunks.map((h) => reviewKey(entry.path, h))
    : [reviewKey(entry.path)];
}

export function allEntries(m: Manifest): (FileEntry | UnassignedEntry)[] {
  return [...m.chapters.flatMap((c) => c.files), ...m.unassigned];
}

/** A finding on a file the branch does not change: no entry holds its path. */
export function isOutsideDiff(m: Manifest, issue: Issue): boolean {
  return issue.line !== undefined && !allEntries(m).some((e) => e.path === issue.path);
}

/** Every range the diff has for `path`, across all the entries splitting it. */
export function fileHunks(m: Manifest, path: string): Hunk[] {
  return allEntries(m)
    .filter((e) => e.path === path)
    .flatMap((e) => e.hunks ?? []);
}

/**
 * The ranges of `path` that chapters before `ownerId` claim. Unassigned is read
 * last, so every chapter comes before it.
 */
export function earlierHunks(m: Manifest, ownerId: string, path: string): Hunk[] {
  const at = m.chapters.findIndex((c) => c.id === ownerId);
  return (at === -1 ? m.chapters : m.chapters.slice(0, at))
    .flatMap((c) => c.files)
    .filter((f) => f.path === path)
    .flatMap((f) => f.hunks ?? []);
}
