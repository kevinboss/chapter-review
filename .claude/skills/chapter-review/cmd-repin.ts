import { die, withoutUndefined } from "./util.ts";
import { gitTry, sameCommit, short } from "./git.ts";
import { moveLine, parseHunks } from "./diff.ts";
import { priorStateForCarry } from "./manifest.ts";
import { headOnBase, roundBase, sameChanges } from "./rounds.ts";
import { installPartition } from "./cmd-write.ts";
import type { Explainer, FileEntry, Hunk, Manifest, MovedLine } from "./types.ts";

function parseRepinArgs(argv: string[]): { dryRun: boolean } {
  for (const tok of argv) {
    if (tok !== "--dry-run") die(`chapter-review: repin takes only --dry-run (got "${tok}")`, 2);
  }
  return { dryRun: argv.includes("--dry-run") };
}

/**
 * repin: move the installed round to the current HEAD and keep its partition.
 * Only line numbers move, to where their lines went. What the new head changed
 * beyond that is reported as coverage gaps for the next `write` to settle.
 */
export function cmdRepin(argv: string[] = []): void {
  const { dryRun } = parseRepinArgs(argv);
  const { prior } = priorStateForCarry();
  if (prior === null) {
    die("chapter-review: no review is installed, so there is nothing to re-pin. Run the skill to partition the branch.");
  }
  if (prior.mode === "worktree") {
    die("chapter-review: a review of the working tree cannot be re-pinned. Run the skill again to write it over a fresh snapshot.");
  }
  const branch = gitTry("rev-parse", "--abbrev-ref", "HEAD");
  if (branch !== prior.head) {
    const checkedOut = branch === "HEAD" ? "HEAD is detached" : `${branch ?? "no branch"} is checked out`;
    die(`chapter-review: the installed review is for ${prior.head}, but ${checkedOut}. Check out ${prior.head} to re-pin it.`);
  }
  const headSha = gitTry("rev-parse", "HEAD");
  const mergeBase = gitTry("merge-base", prior.base, "HEAD");
  if (headSha === undefined || mergeBase === undefined) {
    die(`chapter-review: could not resolve HEAD or its merge base with ${prior.base}, so there is nothing to re-pin to.`);
  }
  if (sameCommit(prior.headSha, headSha) && sameCommit(prior.mergeBase, mergeBase)) {
    console.log(`Round ${String(prior.round)} is already pinned to HEAD ${short(headSha) ?? ""}, so there is nothing to re-pin.`);
    return;
  }
  const { fromSha } = roundBase(prior, prior.head, headSha, mergeBase, true);
  const dropped: string[] = [];
  const move = (e: FileEntry): FileEntry => moveEntry(e, prior, fromSha, headSha, dropped);
  const unchanged = sameChanges(prior, headSha, mergeBase);
  const draft: Record<string, unknown> = {
    ...withoutUndefined({ ...prior, issues: undefined, issueSeq: undefined }),
    headSha,
    mergeBase,
    chapters: prior.chapters.map((ch) => ({ ...ch, files: ch.files.map(move) })),
    unassigned: prior.unassigned.map(move),
  };
  installPartition(draft, {
    dryRun,
    repin: { from: prior.headSha, unchanged, ...(unchanged ? {} : { since: headOnBase(prior, mergeBase) }) },
  });
  if (dropped.length > 0) {
    console.log("  explainers dropped, since the line each one explains changed:");
    for (const d of dropped) console.log(`    ${d}`);
  }
}

function lineMover(fromRef: string, toRef: string, p: string): (line: number) => MovedLine {
  if (sameCommit(fromRef, toRef)) return (line) => ({ line });
  const diff = gitTry("diff", "--no-color", "--unified=0", `${fromRef}:${p}`, `${toRef}:${p}`);
  const hunks = diff === undefined ? [] : parseHunks(diff.split("\n"));
  return (line) => moveLine(line, hunks);
}

function moveSpan(start: number, len: number, move: (line: number) => MovedLine): [number, number] {
  // A removed line reports the line above its gap, which can belong to the range
  // before this one, so only the lines that are left count.
  const left = Array.from({ length: len }, (_, i) => move(start + i)).filter(
    (m) => m.change !== "removed"
  );
  const first = left.at(0)?.line;
  const last = left.at(-1)?.line;
  if (first === undefined || last === undefined) return [move(start).line, 0];
  return [first, Math.max(0, last - first + 1)];
}

function moveEntry(
  e: FileEntry,
  prior: Manifest,
  fromSha: string,
  headSha: string,
  dropped: string[]
): FileEntry {
  if (e.hunks === undefined && e.explainers === undefined) return e;
  const oldMove = lineMover(prior.fromSha, fromSha, e.oldPath ?? e.path);
  const newMove = lineMover(prior.headSha, headSha, e.path);
  const hunks = e.hunks?.map((h): Hunk => {
    const [oldStart, oldLines] = moveSpan(h.oldStart, h.oldLines, oldMove);
    const [newStart, newLines] = moveSpan(h.newStart, h.newLines, newMove);
    return { oldStart, oldLines, newStart, newLines };
  });
  const explainers = e.explainers?.flatMap((x): Explainer[] => {
    const { line, change } = (x.side === "old" ? oldMove : newMove)(x.line);
    if (change === undefined) return [{ ...x, line }];
    dropped.push(`${e.path}:${String(x.line)}${x.side === "old" ? " (old side)" : ""}`);
    return [];
  });
  return withoutUndefined({
    ...e,
    hunks,
    explainers: explainers?.length ? explainers : undefined,
  });
}
