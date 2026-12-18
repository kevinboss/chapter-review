import * as assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import * as path from "node:path";
import * as vscode from "vscode";
import { computeDigests } from "../../fingerprint";
import { refreshOnSave } from "../../snapshotWatch";
import { checkStaleness } from "../../staleness";
import { ChapterTreeProvider, Node, RoundView } from "../../tree";
import { ReviewProgress } from "../../progress";
import { at } from "../../util";
import { withFixture, Fixture } from "../fixture";
import type { Hunk, Manifest } from "../../model";

suite("activation", () => {
  test("the extension activates against a real review workspace", async () => {
    const ext = vscode.extensions.getExtension("kevinboss.chapter-review");
    assert.ok(ext, "the extension under test should be present");
    await ext.activate();
    assert.ok(ext.isActive);

    // The skill commands register before activate()'s `if (!folder)` guard, so
    // on their own they prove nothing about the review path.
    const commands = await vscode.commands.getCommands(true);
    for (const id of [
      "chapterReview.installSkill",
      "chapterReview.openFile",
      "chapterReview.viewAsTree",
      "chapterReview.viewAsList",
    ]) {
      assert.ok(commands.includes(id), `${id} should be registered`);
    }

    // Past the guard: the workspace is a git repo with a manifest, so the view
    // is populated rather than showing its welcome content.
    assert.ok(
      vscode.workspace.workspaceFolders?.[0],
      "the host tests need a workspace folder to activate against"
    );
  });
});

interface Wired {
  provider: ChapterTreeProvider;
  progress: ReviewProgress;
}

/** A provider wired to a fresh fixture, with digests computed. */
async function wire(fx: Fixture, manifest: Manifest = fx.manifest): Promise<Wired> {
  const progress = new ReviewProgress();
  const provider = new ChapterTreeProvider(vscode.Uri.file(fx.dir), "tree");
  provider.rounds = [{ manifest, progress, digests: await computeDigests(fx.dir, manifest) }];
  return { provider, progress };
}

const kinds = (nodes: Node[]): string[] => nodes.map((n) => n.kind);

// TreeItem.label is a string or a TreeItemLabel; String() on the latter gives
// "[object Object]".
const labelOf = (item: vscode.TreeItem): string =>
  typeof item.label === "string" ? item.label : (item.label?.label ?? "");

const iconOf = (item: vscode.TreeItem): string | undefined =>
  item.iconPath instanceof vscode.ThemeIcon ? item.iconPath.id : undefined;

suite("chapter tree", () => {
  test("the roots are the chapters, in manifest order", () =>
    withFixture(async (fx) => {
      const { provider } = await wire(fx);
      const roots = provider.getChildren();
      assert.deepEqual(kinds(roots), ["chapter", "chapter"]);
      // Numbered, so the reviewer can name a chapter to the agent as "chapter 2".
      assert.deepEqual(
        roots.map((n) => labelOf(provider.getTreeItem(n))),
        ["1 · edit a top", "2 · edit a bottom and b"]
      );
    }));

  test("a chapter lists its files; only a multi-hunk file expands", () =>
    withFixture(async (fx) => {
      const { provider } = await wire(fx);
      const files = provider.getChildren(at(provider.getChildren(), 1));
      assert.deepEqual(
        files.map((f) => (f.kind === "file" ? f.entry.path : f.kind)),
        ["a.txt", "b.txt"]
      );

      // One hunk, and a whole-file claim, both stay leaves: a lone hunk row
      // would just repeat its file.
      assert.deepEqual(provider.getChildren(files[0]), []);
      assert.deepEqual(provider.getChildren(files[1]), []);

      const split: Manifest = {
        ...fx.manifest,
        chapters: [
          {
            id: "ch-1",
            title: "both edits",
            files: [
              {
                path: "a.txt",
                status: "modified",
                hunks: [
                  { oldStart: 2, oldLines: 1, newStart: 2, newLines: 1 },
                  { oldStart: 5, oldLines: 1, newStart: 5, newLines: 1 },
                ],
              },
            ],
          },
        ],
      };
      const wired = await wire(fx, split);
      const only = at(wired.provider.getChildren(at(wired.provider.getChildren(), 0)), 0);
      assert.deepEqual(kinds(wired.provider.getChildren(only)), ["hunk", "hunk"]);
    }));

  test("a new file in several ranges stays one row, counted once", () =>
    withFixture(async (fx) => {
      writeFileSync(path.join(fx.dir, "new.txt"), "open\nload\nsave\nclose\n");
      fx.git("add", "-A");
      fx.git("commit", "-qm", "new file");
      const part = (newStart: number, newLines: number): Hunk => ({ oldStart: 0, oldLines: 0, newStart, newLines });
      const manifest: Manifest = {
        ...fx.manifest,
        headSha: fx.git("rev-parse", "HEAD").trim(),
        chapters: [
          { id: "ch-1", title: "loads", files: [{ path: "new.txt", status: "added", hunks: [part(1, 2), part(4, 1)] }] },
          { id: "ch-2", title: "saves", files: [{ path: "new.txt", status: "added", hunks: [part(3, 1)] }] },
        ],
      };
      const { provider, progress } = await wire(fx, manifest);
      const chapter = at(provider.getChildren(), 0);
      const file = at(provider.getChildren(chapter), 0);

      assert.deepEqual(provider.getChildren(file), [], "its ranges are only where the file was cut");
      assert.equal(provider.getTreeItem(file).collapsibleState, vscode.TreeItemCollapsibleState.None);
      assert.equal(provider.getTreeItem(chapter).description, "0/1");

      progress.setReviewed(provider.reviewUnitsFor(file), true);
      assert.equal(provider.getTreeItem(chapter).description, "1/1");
      assert.equal(provider.getTreeItem(file).checkboxState, vscode.TreeItemCheckboxState.Checked);
    }));

  test("a file carries its status letter", () =>
    withFixture(async (fx) => {
      const { provider } = await wire(fx);
      const file = at(provider.getChildren(at(provider.getChildren(), 0)), 0);
      assert.match(String(provider.getTreeItem(file).description ?? ""), /M/);
    }));

  test("ticking a file's units makes the tree report it reviewed", () =>
    withFixture(async (fx) => {
      const { provider, progress } = await wire(fx);
      const files = provider.getChildren(at(provider.getChildren(), 1));
      const bTxt = at(files, 1);

      assert.equal(
        provider.getTreeItem(bTxt).checkboxState,
        vscode.TreeItemCheckboxState.Unchecked
      );
      progress.setReviewed(provider.reviewUnitsFor(bTxt), true);
      assert.equal(
        provider.getTreeItem(bTxt).checkboxState,
        vscode.TreeItemCheckboxState.Checked
      );
    }));

  test("findings appear under their chapter, numbered within it", () =>
    withFixture(async (fx) => {
      const withIssue: Manifest = {
        ...fx.manifest,
        issues: [
          // Out of order on purpose: the rows sort by number, not by array order,
          // because a re-homed finding keeps its place but takes a new number.
          { id: "iss-2.2", round: 1, path: "b.txt", chapterId: "ch-2", severity: "low", note: "second" },
          { id: "iss-2.1", round: 1, path: "b.txt", chapterId: "ch-2", severity: "high", note: "no guard" },
        ],
      };
      const { provider } = await wire(fx, withIssue);
      const children = provider.getChildren(at(provider.getChildren(), 1));
      const issues = children.filter((n) => n.kind === "issue");
      assert.deepEqual(
        issues.map((n) => labelOf(provider.getTreeItem(n))),
        ["2.1 · no guard", "2.2 · second"],
        `expected two findings among ${kinds(children).join(", ")}`
      );
    }));

  test("only a finding with a web link gets the link button", () =>
    withFixture(async (fx) => {
      const linked: Manifest = {
        ...fx.manifest,
        issues: [
          { id: "iss-2.1", round: 1, path: "b.txt", chapterId: "ch-2", severity: "low", note: "posted", url: "https://github.com/o/r/pull/7#discussion_r1" },
          { id: "iss-2.2", round: 1, path: "b.txt", chapterId: "ch-2", severity: "low", note: "local" },
          { id: "iss-2.3", round: 1, path: "b.txt", chapterId: "ch-2", severity: "low", note: "odd", url: "command:workbench.action.quit" },
        ],
      };
      const { provider } = await wire(fx, linked);
      const issues = provider.getChildren(at(provider.getChildren(), 1)).filter((n) => n.kind === "issue");
      assert.deepEqual(
        issues.map((n) => provider.getTreeItem(n).contextValue),
        ["linkedIssue", undefined, undefined]
      );
    }));

  test("a finding outside the diff sits under its cause's chapter and says so", () =>
    withFixture(async (fx) => {
      const outside: Manifest = {
        ...fx.manifest,
        issues: [
          {
            id: "iss-2.1",
            round: 1,
            path: "doc.md",
            line: 3,
            cause: { path: "b.txt" },
            chapterId: "ch-2",
            severity: "low",
            note: "stale doc",
          },
        ],
      };
      const { provider } = await wire(fx, outside);
      const children = provider.getChildren(at(provider.getChildren(), 1));
      const issue = children.find((n) => n.kind === "issue");
      assert.ok(issue, `expected a finding among ${kinds(children).join(", ")}`);
      assert.equal(provider.getTreeItem(issue).description, "low · suspected · outside the diff");
      const bTxt = children.find((n) => n.kind === "file" && n.entry.path === "b.txt");
      assert.ok(bTxt);
      assert.doesNotMatch(
        String(provider.getTreeItem(bTxt).description ?? ""),
        /issue/,
        "the cause's file row counts only findings in that file"
      );
    }));

  test("a finding no chapter owns sits in the chapter-0 row", () =>
    withFixture(async (fx) => {
      const orphaned: Manifest = {
        ...fx.manifest,
        // No chapterId: the path is quarantined, or its chapter is gone.
        issues: [{ id: "iss-0.1", round: 1, path: "b.txt", severity: "low", note: "on noise" }],
      };
      const { provider } = await wire(fx, orphaned);
      const root = provider.getChildren().find((n) => n.kind === "issuesRoot");
      assert.ok(root, "expected an issues root");
      // The row itself stays unnumbered: there is no ch-0 for a number to name.
      assert.equal(labelOf(provider.getTreeItem(root)), "Issues");
      // The finding's own number is a working handle, so it does show.
      assert.deepEqual(
        provider.getChildren(root).map((n) => labelOf(provider.getTreeItem(n))),
        ["0.1 · on noise"]
      );
    }));

  test("a round shows before its digests are in, without checkboxes until they are", () =>
    withFixture(async (fx) => {
      const progress = new ReviewProgress();
      const provider = new ChapterTreeProvider(vscode.Uri.file(fx.dir), "tree");
      const round: RoundView = { manifest: fx.manifest, progress, digests: undefined };
      provider.rounds = [round];

      const chapter = at(provider.getChildren(), 1);
      const aTxt = at(provider.getChildren(chapter), 0);
      assert.equal(provider.getTreeItem(chapter).checkboxState, undefined);
      assert.equal(provider.getTreeItem(aTxt).checkboxState, undefined);
      assert.equal(provider.getTreeItem(chapter).description, "…/2");
      assert.equal(iconOf(provider.getTreeItem(chapter)), "book", "no spinner before the host says it is slow");
      provider.showLoading = true;
      assert.equal(iconOf(provider.getTreeItem(chapter)), "loading~spin");
      assert.deepEqual(provider.progressSummary(), { done: undefined, total: 3 });

      round.digests = await computeDigests(fx.dir, fx.manifest);
      assert.equal(provider.getTreeItem(chapter).checkboxState, vscode.TreeItemCheckboxState.Unchecked);
      assert.equal(provider.getTreeItem(chapter).description, "0/2");
      assert.equal(iconOf(provider.getTreeItem(chapter)), "book");
    }));

  test("a stale manifest surfaces a warning row", () =>
    withFixture(async (fx) => {
      const { provider } = await wire(fx);
      provider.staleness = { stale: true, summary: "Review may be out of date", detail: "d" };
      assert.equal(at(provider.getChildren(), 0).kind, "staleWarning");
    }));

  test("a worktree review opens on a row saying it shows a snapshot", () =>
    withFixture(async (fx) => {
      const { provider } = await wire(fx, { ...fx.manifest, mode: "worktree" });
      const roots = provider.getChildren();
      assert.deepEqual(kinds(roots), ["snapshotNote", "chapter", "chapter"]);
      assert.equal(labelOf(provider.getTreeItem(at(roots, 0))), "Snapshot of the working tree");
      provider.staleness = { stale: false, snapshot: { edited: 2 } };
      assert.equal(labelOf(provider.getTreeItem(at(roots, 0))), "Snapshot of the working tree, 2 files edited since");
    }));

  test("saving a file brings the snapshot row's count up to date, in a worktree review only", () =>
    withFixture(async (fx) => {
      const worktree: Manifest = { ...fx.manifest, mode: "worktree" };
      const { provider } = await wire(fx, worktree);
      provider.staleness = await checkStaleness(fx.dir, worktree);
      const row = at(provider.getChildren(), 0);
      assert.equal(labelOf(provider.getTreeItem(row)), "Snapshot of the working tree");

      const branchRefreshes: string[] = [];
      const listeners: vscode.Disposable[] = [];
      const refreshed = new Promise<void>((resolve) => {
        listeners.push(
          refreshOnSave(
            () => worktree,
            async () => {
              provider.staleness = await checkStaleness(fx.dir, worktree);
              resolve();
            }
          ),
          refreshOnSave(
            () => fx.manifest,
            () => {
              branchRefreshes.push("refreshed");
              return Promise.resolve();
            }
          )
        );
      });
      try {
        const doc = await vscode.workspace.openTextDocument(path.join(fx.dir, "b.txt"));
        const edit = new vscode.WorkspaceEdit();
        edit.insert(doc.uri, new vscode.Position(0, 0), "fixed\n");
        assert.ok(await vscode.workspace.applyEdit(edit));
        assert.ok(await doc.save());
        const timer: { id?: NodeJS.Timeout } = {};
        const outcome = await Promise.race([
          refreshed.then(() => "refreshed"),
          new Promise<string>((resolve) => { timer.id = setTimeout(() => { resolve("no refresh"); }, 5000); }),
        ]);
        clearTimeout(timer.id);
        assert.equal(outcome, "refreshed", "the save should have refreshed the worktree review");
      } finally {
        listeners.forEach((l) => { l.dispose(); });
      }

      assert.equal(labelOf(provider.getTreeItem(row)), "Snapshot of the working tree, 1 file edited since");
      assert.deepEqual(branchRefreshes, [], "a branch review has its own warning rows and no snapshot to count against");
    }));
});
