import test from "node:test";
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import path from "node:path";
import { cli, draft, OK_CHAPTERS, type TestRepo, tuple, withRepo } from "./helpers.ts";
import { coverageErrors } from "../.claude/skills/chapter-review/diff.ts";
import type { Hunk, Manifest } from "../.claude/skills/chapter-review/types.ts";
import { validateManifest } from "../.claude/skills/chapter-review/validate.ts";

const SHA = "a1b2c3d4e5f60718293a4b5c6d7e8f9012345678";

const DIFF = `diff --git a/new.txt b/new.txt
new file mode 100644
index 0000000..1111111
--- /dev/null
+++ b/new.txt
@@ -0,0 +1,4 @@
+open
+load
+save
+close
`;

const part = (newStart: number, newLines: number): Hunk => ({ oldStart: 0, oldLines: 0, newStart, newLines });

function split(first: Hunk[], second: Hunk[]): Manifest {
  return {
    version: 3,
    round: 1,
    base: "main",
    head: "feat",
    mergeBase: SHA,
    fromSha: SHA,
    headSha: SHA,
    generatedAt: "2026-12-16T10:00:00Z",
    chapters: [
      { id: "ch-1", title: "load", files: [{ path: "new.txt", status: "added", hunks: first }] },
      { id: "ch-2", title: "save", files: [{ path: "new.txt", status: "added", hunks: second }] },
    ],
    unassigned: [],
  };
}

test("a new file can be split across chapters", () => {
  const m = split([part(1, 2), part(4, 1)], [part(3, 1)]);
  const result = validateManifest(m);
  assert.ok(result.ok, JSON.stringify(result.errors));
  assert.deepEqual(coverageErrors(m, DIFF), []);
});

test("a split new file with a line nobody claims is refused", () => {
  const errors = coverageErrors(split([part(1, 2)], [part(3, 1)]), DIFF);
  assert.equal(errors.length, 1);
  assert.match(errors[0] ?? "", /new line 4/);
});

test("a split new file with a line claimed twice is refused", () => {
  const result = validateManifest(split([part(1, 3)], [part(3, 2)]));
  assert.ok(!result.ok);
  assert.ok(result.errors.some((e) => e.includes("overlapping hunks")));
});

const LINES = ["open", "load 1", "load 2", "save 1", "save 2", "close"];
const SAVE = part(4, 2);

/** Round 1 over a six-line new file: its shell and "load" in ch-1, "save" in ch-2. */
function withSplitFile(body: (repo: TestRepo, commit: (lines: string[]) => void) => void): void {
  withRepo((repo) => {
    const commit = (lines: string[]): void => {
      writeFileSync(path.join(repo.dir, "new.txt"), lines.join("\n") + "\n");
      repo.git("add", "-A");
      repo.git("commit", "-qm", "edit new.txt");
    };
    commit(LINES);
    const [first, second] = tuple(structuredClone(OK_CHAPTERS), 2);
    first.files.push({ path: "new.txt", status: "added", hunks: [part(1, 3), part(6, 1)] });
    second.files.push({ path: "new.txt", status: "added", hunks: [SAVE] });
    const headSha = repo.git("rev-parse", "HEAD").trim();
    const r = cli(["write"], { cwd: repo.dir, input: draft(repo, [first, second], { headSha }) });
    assert.equal(r.code, 0, r.all);
    const add = cli(
      ["issue", "add", "--path", "new.txt", "--hunk", "0,0,4,2", "--severity", "low", "--note", "save"],
      { cwd: repo.dir }
    );
    assert.equal(add.code, 0, add.all);
    repo.writeProgress([{ path: "new.txt", hunk: SAVE, digest: "aa11" }]);
    body(repo, commit);
  });
}

const partsAfterRepin = (repo: TestRepo): unknown => {
  const r = cli(["repin"], { cwd: repo.dir });
  assert.equal(r.code, 0, r.all);
  const m = repo.readManifest();
  return {
    parts: m.chapters.map((c) => c.files.find((f) => f.path === "new.txt")?.hunks),
    finding: m.issues?.map((i) => [i.id, i.hunk]),
    checked: repo.readProgress().map((u) => u.hunk),
  };
};

test("repin keeps a finding and a checkmark on their part of a split new file", () => {
  withSplitFile((repo, commit) => {
    commit(["open", "load 0", "load 0b", "load 0c", ...LINES.slice(1)]);
    assert.deepEqual(partsAfterRepin(repo), {
      parts: [[part(1, 6), part(9, 1)], [part(7, 2)]],
      finding: [["iss-2.1", part(7, 2)]],
      checked: [part(7, 2)],
    });
  });
});

test("repin keeps the parts of a split new file apart when one loses its first line", () => {
  withSplitFile((repo, commit) => {
    commit(LINES.filter((l) => l !== "save 1"));
    assert.deepEqual(partsAfterRepin(repo), {
      parts: [[part(1, 3), part(5, 1)], [part(4, 1)]],
      finding: [["iss-2.1", part(4, 1)]],
      checked: [part(4, 1)],
    });
  });
});
