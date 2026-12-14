// Review rounds: a write after the head moved partitions only what changed since
// the round before, earlier rounds stay readable with their checkmarks, and the
// commits their diffs are read from stay pinned. Drives the CLI against
// throwaway repos.

import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import {
  at,
  cli,
  draft,
  OK_CHAPTERS,
  parseJsonAs,
  readJsonAs,
  type TestRepo,
  withRepo,
  withWrittenRepo,
} from "./helpers.ts";
import type { Chapter, Hunk, Manifest } from "../.claude/skills/chapter-review/types.ts";

interface Round {
  number: number;
  new: boolean;
  fromSha: string;
  replayConflicts?: string[];
  chapters: { id: string; title: string; rounds: number[]; files: string[] }[];
}

const nextRound = (repo: TestRepo): Round | undefined =>
  parseJsonAs<{ round?: Round }>(cli(["base-check", "main"], { cwd: repo.dir }).out).round;

const roundDir = (repo: TestRepo, n: number): string =>
  path.join(repo.gitDir, "chapter-review", "rounds", String(n));

const pins = (repo: TestRepo): string[] =>
  repo
    .git("for-each-ref", "--format=%(refname:lstrip=3)", "refs/worktree/chapter-review/")
    .split("\n")
    .filter(Boolean);

const head = (repo: TestRepo): string => repo.git("rev-parse", "HEAD").trim();

const pinsOf = (m: Manifest): { round: number; headSha: string; mergeBase: string; fromSha: string } => ({
  round: m.round,
  headSha: m.headSha,
  mergeBase: m.mergeBase,
  fromSha: m.fromSha,
});

const rebaseOntoMovedMain = (repo: TestRepo, file: string, content: string): void => {
  repo.git("checkout", "-q", "main");
  writeFileSync(path.join(repo.dir, file), content);
  repo.git("commit", "-qam", "base moves on");
  repo.git("checkout", "-q", "feat");
  repo.git("rebase", "-q", "main");
};

const repin = (repo: TestRepo): ReturnType<typeof cli> => cli(["repin"], { cwd: repo.dir });

const commitB = (repo: TestRepo, content: string, message: string): Chapter[] => {
  writeFileSync(path.join(repo.dir, "b.txt"), content);
  repo.git("commit", "-qam", message);
  return [{ id: "ch-2", title: message, files: [{ path: "b.txt", status: "modified" }] }];
};

test("base-check names the round the next write makes", () => {
  withWrittenRepo((repo) => {
    assert.deepEqual(
      (({ number, new: fresh, fromSha }) => ({ number, fresh, fromSha }))(nextRound(repo) ?? { number: 0, new: true, fromSha: "", chapters: [] }),
      { number: 1, fresh: false, fromSha: repo.mergeBase },
      "same head: the same round, re-partitioned"
    );
    commitB(repo, "B2\n", "touch b");
    const round = nextRound(repo);
    assert.equal(round?.number, 2);
    assert.equal(round.new, true);
    assert.equal(round.fromSha, repo.headSha, "round 2 starts where round 1 ended");
    assert.deepEqual(
      round.chapters.map((c) => c.id),
      ["ch-1", "ch-2"],
      "the ids a new round's partition reuses"
    );
  });
});

test("a new round partitions only what changed, and keeps round 1 as it was", () => {
  withWrittenRepo((repo) => {
    repo.writeProgress([{ path: "b.txt", digest: "aa11" }]);
    const r = cli(["write"], { cwd: repo.dir, input: draft(repo, commitB(repo, "B2\n", "touch b")) });
    assert.equal(r.code, 0, r.all);
    assert.match(r.out, /round 2: what changed since round 1/);

    const current = repo.readManifest();
    assert.deepEqual(
      { round: current.round, fromSha: current.fromSha, files: current.chapters.flatMap((c) => c.files.map((f) => f.path)) },
      { round: 2, fromSha: repo.headSha, files: ["b.txt"] }
    );
    const round1 = readJsonAs<Manifest>(path.join(roundDir(repo, 1), "chapters.json"));
    assert.deepEqual(
      { round: round1.round, headSha: round1.headSha, chapters: round1.chapters.length, issues: round1.issues },
      { round: 1, headSha: repo.headSha, chapters: 2, issues: undefined }
    );
    assert.deepEqual(readJsonAs<{ reviewed: unknown[] }>(path.join(roundDir(repo, 1), "progress.json")).reviewed, [
      { path: "b.txt", digest: "aa11" },
    ]);
    assert.ok(!existsSync(repo.progressPath), "round 2 starts with no checkmarks");
    const head = repo.git("rev-parse", "HEAD").trim();
    assert.deepEqual(new Set(pins(repo)), new Set([repo.mergeBase, repo.headSha, head]));
  });
});

test("a write refuses a round partitioned against the whole branch", () => {
  withWrittenRepo((repo) => {
    commitB(repo, "B2\n", "touch b");
    const r = cli(["write"], { cwd: repo.dir, input: draft(repo, [{ id: "ch-1", title: "all", files: [{ path: "a.txt", status: "modified" }, { path: "b.txt", status: "modified" }] }]) });
    assert.equal(r.code, 1, r.all);
    assert.match(r.err, /a\.txt is claimed but does not appear in the diff/);
    assert.match(r.err, /This is round 2: partition `git diff -M --unified=3 [0-9a-f]+\.\.HEAD`/);
  });
});

test("a finding on a file only round 1 holds is raised and unchecked there", () => {
  withWrittenRepo((repo) => {
    assert.equal(cli(["write"], { cwd: repo.dir, input: draft(repo, commitB(repo, "B2\n", "touch b")) }).code, 0);
    const add = cli(["issue", "add", "--path", "a.txt", "--line", "2", "--severity", "low", "--note", "L2"], { cwd: repo.dir });
    assert.equal(add.code, 0, add.all);
    assert.match(add.out, /on a\.txt:2 @@ -2,1 \+2,1 @@ in ch-1 \(round 1\)\./);
    assert.equal(at(repo.readManifest().issues ?? [], 0).round, 1);
    assert.match(cli(["issue", "list"], { cwd: repo.dir }).out, /\(ch-1, round 1\)/);

    writeFileSync(path.join(roundDir(repo, 1), "progress.json"), JSON.stringify({ version: 1, reviewed: [{ path: "a.txt", digest: "aa11" }] }));
    assert.match(cli(["uncheck", "--path", "a.txt"], { cwd: repo.dir }).out, /Unchecked a\.txt in round 1 \(1 unit\)/);
  });
});

test("a rebase onto a moved base is diffed from the previous head replayed onto it", () => {
  withWrittenRepo((repo) => {
    // main gains a commit, and the branch is rebased onto it with one fix.
    repo.git("checkout", "-q", "main");
    writeFileSync(path.join(repo.dir, "doc.md"), "# Doc\n\nb.txt says b1, still.\n");
    repo.git("commit", "-qam", "base moves on");
    repo.git("checkout", "-q", "-B", "feat", "main");
    writeFileSync(path.join(repo.dir, "a.txt"), "l1\nL2\nl3\nl4\nL5\nl6\n");
    writeFileSync(path.join(repo.dir, "b.txt"), "B2\n");
    repo.git("commit", "-qam", "work, rebased, with a fix to b");

    const round = nextRound(repo);
    assert.equal(round?.number, 2);
    assert.notEqual(round.fromSha, repo.headSha, "the old head carries the old base");
    assert.equal(nextRound(repo)?.fromSha, round.fromSha, "replaying again yields the same commit");
    assert.ok(pins(repo).includes(round.fromSha), "the replayed commit is pinned before the write");
    assert.equal(
      repo.git("diff", "--name-only", round.fromSha, "HEAD").trim(),
      "b.txt",
      "only the author's change, not the base's doc.md"
    );

    const r = cli(["write"], { cwd: repo.dir, input: draft(repo, [{ id: "ch-2", title: "fix b", files: [{ path: "b.txt", status: "modified" }] }]) });
    assert.equal(r.code, 0, r.all);
    assert.match(r.out, /round 1's head [0-9a-f]{7} replayed onto the moved base as [0-9a-f]{7}/);
    assert.equal(repo.readManifest().fromSha, round.fromSha);
  });
});

test("a file the replay conflicts on keeps the previous head's version, and says so", () => {
  withWrittenRepo((repo) => {
    // The base rewrites a.txt's first line, next to the branch's own edit on line 2.
    repo.git("checkout", "-q", "main");
    writeFileSync(path.join(repo.dir, "a.txt"), "base1\nl2\nl3\nl4\nl5\nl6\n");
    repo.git("commit", "-qam", "base edits a");
    repo.git("checkout", "-q", "-B", "feat", "main");
    writeFileSync(path.join(repo.dir, "a.txt"), "base1\nL2\nl3\nl4\nL5\nl6\n");
    writeFileSync(path.join(repo.dir, "b.txt"), "B1\n");
    repo.git("commit", "-qam", "work, rebased");

    const round = nextRound(repo);
    assert.deepEqual(round?.replayConflicts, ["a.txt"]);
    assert.equal(repo.git("show", `${round.fromSha}:a.txt`), "l1\nL2\nl3\nl4\nL5\nl6\n");

    const r = cli(["write"], { cwd: repo.dir, input: draft(repo, [{ id: "ch-1", title: "a on the new base", files: [{ path: "a.txt", status: "modified" }] }]) });
    assert.equal(r.code, 0, r.all);
    assert.match(r.out, /did not replay onto it cleanly, so their round diff also shows what the base changed: a\.txt/);
    assert.deepEqual(repo.readManifest().replayConflicts, ["a.txt"]);
  });
});

test("a review of another branch starts at round 1 and parks the earlier rounds", () => {
  withWrittenRepo((repo) => {
    assert.equal(cli(["write"], { cwd: repo.dir, input: draft(repo, commitB(repo, "B2\n", "touch b")) }).code, 0);
    assert.ok(existsSync(roundDir(repo, 1)));
    repo.git("checkout", "-q", "-b", "other");
    writeFileSync(path.join(repo.dir, "b.txt"), "B3\n");
    repo.git("commit", "-qam", "diverge");
    const other: Chapter[] = [
      { id: "ch-1", title: "a and b", files: [{ path: "a.txt", status: "modified" }, { path: "b.txt", status: "modified" }] },
    ];
    const r = cli(["write"], { cwd: repo.dir, input: draft(repo, other, { head: "other" }) });
    assert.equal(r.code, 0, r.all);
    assert.equal(repo.readManifest().round, 1);
    assert.ok(!existsSync(path.join(repo.gitDir, "chapter-review", "rounds")));
    assert.ok(existsSync(path.join(repo.gitDir, "chapter-review-parked", "feat", "rounds", "1", "chapters.json")));
    assert.ok(pins(repo).length > 0);
    assert.ok(
      repo.git("for-each-ref", "--format=%(refname)", "refs/worktree/chapter-review-parked/feat/").trim() !== "",
      "the parked review's commits stay pinned"
    );
  });
});

test("writing a review of a branch again brings its parked review back", () => {
  withWrittenRepo((repo) => {
    assert.equal(cli(["write"], { cwd: repo.dir, input: draft(repo, commitB(repo, "B2\n", "touch b")) }).code, 0);
    const featHead = repo.git("rev-parse", "HEAD").trim();
    repo.git("checkout", "-q", "-b", "other");
    writeFileSync(path.join(repo.dir, "b.txt"), "B3\n");
    repo.git("commit", "-qam", "diverge");
    const other: Chapter[] = [
      { id: "ch-1", title: "a and b", files: [{ path: "a.txt", status: "modified" }, { path: "b.txt", status: "modified" }] },
    ];
    assert.equal(cli(["write"], { cwd: repo.dir, input: draft(repo, other, { head: "other" }) }).code, 0);

    repo.git("checkout", "-q", "feat");
    const round = nextRound(repo);
    assert.deepEqual({ number: round?.number, fresh: round?.new }, { number: 2, fresh: false }, "round 2 of feat goes on");
    const round2: Chapter[] = [{ id: "ch-2", title: "touch b", files: [{ path: "b.txt", status: "modified" }] }];
    const r = cli(["write"], { cwd: repo.dir, input: draft(repo, round2, { headSha: featHead }) });
    assert.equal(r.code, 0, r.all);
    assert.match(r.out, /brought back the review of feat parked earlier \(round 2/);
    assert.match(r.out, /parked the review of other \(round 1/);
    assert.equal(repo.readManifest().round, 2);
    assert.ok(existsSync(path.join(roundDir(repo, 1), "chapters.json")), "round 1 is back in place");
    assert.ok(!existsSync(path.join(repo.gitDir, "chapter-review-parked", "feat")));
    assert.ok(existsSync(path.join(repo.gitDir, "chapter-review-parked", "other", "chapters.json")));
  });
});

test("repin after a rebase that changed nothing of the branch moves round 1 to the new head", () => {
  withWrittenRepo((repo) => {
    const add = cli(["issue", "add", "--path", "a.txt", "--line", "5", "--severity", "low", "--note", "L5"], { cwd: repo.dir });
    assert.equal(add.code, 0, add.all);
    repo.writeProgress([{ path: "b.txt", digest: "bb22" }]);
    const before = repo.readManifest();
    rebaseOntoMovedMain(repo, "doc.md", "# Doc\n\nb.txt says b1, still.\n");
    const mergeBase = repo.git("merge-base", "main", "HEAD").trim();

    const empty = cli(["write"], { cwd: repo.dir, input: JSON.stringify({ ...before, issues: undefined, issueSeq: undefined }) });
    assert.equal(empty.code, 1, "a new round with nothing in it is still refused");
    assert.match(empty.err, /nothing changed since round 1 .*\n {2}If the author only rebased, `chapter-review repin` moves round 1 to the new head\./);

    const r = repin(repo);
    assert.equal(r.code, 0, r.all);
    assert.match(r.out, /round 1 re-pinned \([0-9a-f]{7} -> [0-9a-f]{7}\): the branch's changes are the same/);
    assert.match(r.out, /coverage: every hunk in the diff is claimed/);
    const m = repo.readManifest();
    assert.deepEqual(pinsOf(m), { round: 1, headSha: head(repo), mergeBase, fromSha: mergeBase });
    assert.deepEqual(m.chapters, before.chapters);
    assert.deepEqual(m.unassigned, []);
    assert.deepEqual(
      m.issues?.map((i) => ({ line: i.line, chapterId: i.chapterId, round: i.round })),
      [{ line: 5, chapterId: "ch-2", round: 1 }]
    );
    assert.deepEqual(repo.readProgress(), [{ path: "b.txt", digest: "bb22" }]);
    assert.ok(!existsSync(roundDir(repo, 1)), "no round was archived");
    assert.deepEqual(
      (({ number, new: fresh }) => ({ number, fresh }))(nextRound(repo) ?? { number: 0, new: true, fromSha: "", chapters: [] }),
      { number: 1, fresh: false }
    );
    assert.match(repin(repo).out, /Round 1 is already pinned to HEAD/);
  });
});

test("repin after a rebase of round 2 diffs it from round 1's head replayed onto the new base", () => {
  withWrittenRepo((repo) => {
    assert.equal(cli(["write"], { cwd: repo.dir, input: draft(repo, commitB(repo, "B2\n", "touch b")) }).code, 0);
    const before = repo.readManifest();
    const round1Path = path.join(roundDir(repo, 1), "chapters.json");
    const round1Text = readFileSync(round1Path, "utf8");
    rebaseOntoMovedMain(repo, "doc.md", "# Doc\n\nb.txt says b1, still.\n");
    const mergeBase = repo.git("merge-base", "main", "HEAD").trim();

    const r = repin(repo);
    assert.equal(r.code, 0, r.all);
    assert.match(r.out, /round 2 re-pinned/);
    const m = repo.readManifest();
    assert.deepEqual({ round: m.round, headSha: m.headSha, mergeBase: m.mergeBase }, { round: 2, headSha: head(repo), mergeBase });
    assert.notEqual(m.fromSha, before.fromSha);
    assert.equal(repo.git("rev-parse", `${m.fromSha}^`).trim(), mergeBase);
    assert.equal(repo.git("diff", "--name-only", m.fromSha, "HEAD").trim(), "b.txt", "still only round 2's own change");
    assert.equal(readFileSync(round1Path, "utf8"), round1Text, "round 1 is untouched");
    const round1 = readJsonAs<Manifest>(round1Path);
    const pinned = new Set(pins(repo));
    for (const sha of [round1.mergeBase, round1.fromSha, round1.headSha, m.fromSha, m.headSha]) {
      assert.ok(pinned.has(sha), `${sha} stays pinned`);
    }
  });
});

test("repin after a base that edited a reviewed file moves ranges, findings and checkmarks with their lines", () => {
  withWrittenRepo((repo) => {
    const top: Hunk = { oldStart: 2, oldLines: 1, newStart: 2, newLines: 1 };
    const bottom: Hunk = { oldStart: 5, oldLines: 1, newStart: 5, newLines: 1 };
    const shift = (h: Hunk): Hunk => ({ ...h, oldStart: h.oldStart + 2, newStart: h.newStart + 2 });
    for (const args of [
      ["--line", "5", "--note", "on L5"],
      ["--hunk", "2,1,2,1", "--note", "on the top range"],
    ]) {
      const add = cli(["issue", "add", "--path", "a.txt", "--severity", "low", ...args], { cwd: repo.dir });
      assert.equal(add.code, 0, add.all);
    }
    repo.writeProgress([
      { path: "a.txt", hunk: top, digest: "aa11" },
      { path: "a.txt", hunk: bottom, digest: "bb22" },
    ]);
    rebaseOntoMovedMain(repo, "a.txt", "p1\np2\nl1\nl2\nl3\nl4\nl5\nl6\n");

    const r = repin(repo);
    assert.equal(r.code, 0, r.all);
    assert.match(r.out, /round 1 re-pinned/);
    const m = repo.readManifest();
    assert.deepEqual(
      m.chapters.map((c) => c.files.map((f) => ({ path: f.path, hunks: f.hunks }))),
      [
        [{ path: "a.txt", hunks: [shift(top)] }],
        [{ path: "a.txt", hunks: [shift(bottom)] }, { path: "b.txt", hunks: undefined }],
      ]
    );
    assert.deepEqual(
      m.issues?.map((i) => ({ note: i.note, line: i.line, hunk: i.hunk, chapterId: i.chapterId })),
      [
        { note: "on L5", line: 7, hunk: shift(bottom), chapterId: "ch-2" },
        { note: "on the top range", line: undefined, hunk: shift(top), chapterId: "ch-1" },
      ]
    );
    assert.deepEqual(repo.readProgress(), [
      { path: "a.txt", hunk: shift(top), digest: "aa11" },
      { path: "a.txt", hunk: shift(bottom), digest: "bb22" },
    ]);
    // The extension digests a range's lines on both sides, so equal lines keep the checkmark.
    const lineAt = (ref: string, n: number): string => at(repo.git("show", `${ref}:a.txt`).split("\n"), n - 1);
    for (const h of [top, bottom]) {
      assert.equal(lineAt(m.fromSha, h.oldStart + 2), lineAt(repo.mergeBase, h.oldStart));
      assert.equal(lineAt(m.headSha, h.newStart + 2), lineAt(repo.headSha, h.newStart));
    }
  });
});

test("repin after commits pushed mid-review keeps the round and its partition, and lists the gaps for the next write", () => {
  withWrittenRepo((repo) => {
    const add = cli(["issue", "add", "--path", "a.txt", "--line", "5", "--severity", "low", "--note", "L5"], { cwd: repo.dir });
    assert.equal(add.code, 0, add.all);
    // L2 is reverted, L5 edited in place, a line appended to a.txt, and c.txt added.
    writeFileSync(path.join(repo.dir, "a.txt"), "l1\nl2\nl3\nl4\nL5x\nl6\nl7\n");
    writeFileSync(path.join(repo.dir, "c.txt"), "c1\n");
    repo.git("add", "-A");
    repo.git("commit", "-qm", "fixups mid-review");

    const r = repin(repo);
    assert.equal(r.code, 0, r.all);
    assert.match(r.out, /round 1 moved to the new head \([0-9a-f]{7} -> [0-9a-f]{7}\), its partition as it was/);
    assert.match(r.out, new RegExp(`what the new commits changed: git diff -M ${repo.headSha.slice(0, 7)}\\.\\.HEAD`));
    assert.match(r.out, /coverage: 2 gaps at the new head, for the next `write` of this round to settle:/);
    assert.match(r.out, /- a\.txt @@ [^@]+ @@ is only partly claimed: new line 7 is changed here/);
    assert.match(r.out, /- c\.txt is in the diff but no chapter or unassigned entry claims it/);
    assert.match(r.out, /whose own line was edited since/);

    const m = repo.readManifest();
    assert.deepEqual(pinsOf(m), { round: 1, headSha: head(repo), mergeBase: repo.mergeBase, fromSha: repo.mergeBase });
    assert.deepEqual(m.chapters, OK_CHAPTERS, "the partition stays as it was");
    assert.deepEqual(m.unassigned, []);
    assert.equal(at(m.issues ?? [], 0).line, 5);
    assert.ok(!existsSync(roundDir(repo, 1)));

    const filed: Chapter[] = [
      {
        id: "ch-2",
        title: "edit a bottom + b",
        files: [
          { path: "a.txt", status: "modified", hunks: [{ oldStart: 5, oldLines: 1, newStart: 5, newLines: 1 }, { oldStart: 6, oldLines: 0, newStart: 7, newLines: 1 }] },
          { path: "b.txt", status: "modified" },
        ],
      },
      { id: "ch-3", title: "add c", files: [{ path: "c.txt", status: "added" }] },
    ];
    const w = cli(["write"], { cwd: repo.dir, input: draft(repo, filed, { headSha: head(repo) }) });
    assert.equal(w.code, 0, w.all);
    assert.match(w.out, /round 1, re-partitioned/);
    assert.match(w.out, /dropped ch-1/);
    assert.match(w.out, /coverage: every hunk in the diff is claimed/);
  });
});

test("repin after a rebase with new commits pins the commit its report diffs from", () => {
  withWrittenRepo((repo) => {
    rebaseOntoMovedMain(repo, "doc.md", "# Doc\n\nb.txt says b1, still.\n");
    commitB(repo, "B2\n", "fix b");

    const r = repin(repo);
    assert.equal(r.code, 0, r.all);
    const since = /what the new commits changed: git diff -M ([0-9a-f]{7})\.\.HEAD/.exec(r.out)?.[1];
    assert.ok(since !== undefined, r.out);
    assert.ok(pins(repo).some((p) => p.startsWith(since)), `${since} is pinned`);
    assert.equal(repo.git("diff", "--name-only", `${since}..HEAD`).trim(), "b.txt");
  });
});

test("a push without repin still starts a new round, rebased or not", () => {
  withWrittenRepo((repo) => {
    rebaseOntoMovedMain(repo, "doc.md", "# Doc\n\nb.txt says b1, still.\n");
    const round2 = commitB(repo, "B2\n", "fix b");
    const round = nextRound(repo);
    assert.deepEqual({ number: round?.number, fresh: round?.new }, { number: 2, fresh: true });
    const r = cli(["write"], { cwd: repo.dir, input: draft(repo, round2) });
    assert.equal(r.code, 0, r.all);
    assert.match(r.out, /round 2: what changed since round 1/);
  });
});

test("repin needs an installed review, and an empty branch is still refused", () => {
  withRepo((repo) => {
    const none = repin(repo);
    assert.equal(none.code, 1, none.all);
    assert.match(none.err, /no review is installed, so there is nothing to re-pin/);

    repo.git("reset", "-q", "--hard", "main");
    const r = cli(["write"], { cwd: repo.dir, input: draft(repo, []) });
    assert.equal(r.code, 1, r.all);
    assert.match(r.err, /feat has no changes against main, so there is nothing to partition/);
    assert.ok(!repo.manifestExists());
  });
});
