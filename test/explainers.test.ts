import test from "node:test";
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import path from "node:path";
import { at, cli, draft, OK_CHAPTERS, type TestRepo, tuple, withRepo } from "./helpers.ts";
import type { Chapter, Explainer } from "../.claude/skills/chapter-review/types.ts";

const explained = (a: Explainer[], b: Explainer[] = []): Chapter[] => {
  const [first, second] = tuple(structuredClone(OK_CHAPTERS), 2);
  at(first.files, 0).explainers = a;
  if (b.length > 0) at(second.files, 1).explainers = b;
  return [first, second];
};

const write = (repo: TestRepo, chapters: Chapter[]): ReturnType<typeof cli> =>
  cli(["write"], { cwd: repo.dir, input: draft(repo, chapters) });

test("write installs explainers on lines of their chapter's diff", () => {
  withRepo((repo) => {
    const chapters = explained(
      [{ line: 2, text: "new" }, { line: 2, side: "old", text: "old" }],
      [{ line: 1, text: "whole file" }]
    );
    const r = write(repo, chapters);
    assert.equal(r.code, 0, r.all);
    assert.deepEqual(repo.readManifest().chapters, chapters);
  });
});

test("write refuses an explainer its chapter's diff would not show", () => {
  withRepo((repo) => {
    const other = write(repo, explained([{ line: 5, text: "chapter 2's line" }]));
    assert.equal(other.code, 1, other.all);
    assert.match(other.err, /a\.txt line 5 has an explainer in ch-1/);
    assert.doesNotMatch(other.err, /Every hunk belongs/);

    const kept = write(repo, explained([{ line: 5, side: "old", text: "chapter 2 removes it" }]));
    assert.equal(kept.code, 1, kept.all);
    assert.match(kept.err, /a\.txt old line 5 has an explainer in ch-1, which does not remove that line/);
  });
});

test("repin moves an explainer with its line and drops one whose line changed", () => {
  withRepo((repo) => {
    const chapters = explained([{ line: 2, text: "moves" }], [{ line: 1, text: "goes" }]);
    assert.equal(write(repo, chapters).code, 0);
    writeFileSync(path.join(repo.dir, "a.txt"), "l0\nl1\nL2\nl3\nl4\nL5\nl6\n");
    writeFileSync(path.join(repo.dir, "b.txt"), "B2\n");
    repo.git("commit", "-qam", "push mid-review");

    const r = cli(["repin"], { cwd: repo.dir });
    assert.equal(r.code, 0, r.all);
    assert.match(r.out, /explainers dropped[^\n]*\n {4}b\.txt:1\n/);
    const [first, second] = tuple(repo.readManifest().chapters, 2);
    assert.deepEqual(at(first.files, 0).explainers, [{ line: 3, text: "moves" }]);
    assert.equal(at(second.files, 1).explainers, undefined);
  });
});
