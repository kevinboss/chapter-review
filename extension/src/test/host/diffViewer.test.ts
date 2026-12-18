// What actually opens when the reviewer clicks a row. The command really runs,
// so these assert on the tabs VS Code ends up showing rather than on a spy.

import * as assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import * as path from "node:path";
import * as vscode from "vscode";
import { DiffViewer, focusHunkFor } from "../../diffViewer";
import { LineBoxes } from "../../boxes";
import { GIT_SCHEME, gitUri, PATCHED_SCHEME, PatchedContentProvider, patchedUri } from "../../gitContent";
import { ChangeShading } from "../../shading";
import { chapterAt, fileAt, withFixture, Fixture } from "../fixture";
import type { FileEntry, Hunk, Issue, Manifest } from "../../model";
import { at } from "../../util";

interface OpenTab {
  left?: vscode.Uri;
  right?: vscode.Uri;
  single?: vscode.Uri;
}

/** The tab VS Code is showing, reduced to the URIs behind it. */
function activeTab(): OpenTab {
  const { input } = vscode.window.tabGroups.activeTabGroup.activeTab ?? {};
  if (input instanceof vscode.TabInputTextDiff) {
    return { left: input.original, right: input.modified };
  }
  if (input instanceof vscode.TabInputText) {
    return { single: input.uri };
  }
  return {};
}

async function closeEverything(): Promise<void> {
  await vscode.commands.executeCommand("workbench.action.closeAllEditors");
}

const boxes = new LineBoxes(vscode.Uri.file("/ext"), { explainer: true, issue: true });
const shading = new ChangeShading();
suiteTeardown(() => { boxes.dispose(); shading.dispose(); });

const { Resolved: RESOLVED, Unresolved: UNRESOLVED } = vscode.CommentThreadState;
const { Collapsed: COLLAPSED, Expanded: EXPANDED } = vscode.CommentThreadCollapsibleState;

const found = (id: string): Issue => ({
  id,
  round: 1,
  path: "a.txt",
  chapterId: "ch-2",
  severity: "high",
  confidence: "verified",
  note: "what is wrong",
});

const shown = (uri: vscode.Uri): unknown[] =>
  boxes.threadsOf(uri).map((t) => [
    boxes.issueOf(t) ?? t.label,
    t.range?.start.line,
    t.state,
    t.collapsibleState,
  ]);

function viewerFor(fx: Fixture, manifest: Manifest): DiffViewer {
  return new DiffViewer(vscode.Uri.file(fx.dir), new PatchedContentProvider(), boxes, shading, () => [manifest]);
}

suite("diff viewer", () => {
  teardown(closeEverything);

  test("a hunk-split entry opens against a chapter-scoped right-hand side", () =>
    withFixture(async (fx) => {
      const entry = fileAt(fx.manifest, 0, 0);
      await viewerFor(fx, fx.manifest).openDiff({ kind: "file", round: 1, ownerId: "ch-1", entry });

      const { left, right } = activeTab();
      assert.equal(left?.scheme, GIT_SCHEME, "the left side is merge-base content");
      // Only this chapter's hunks are applied, so the right side is synthesised
      // rather than the real head file.
      assert.equal(right?.scheme, PATCHED_SCHEME);
    }));

  test("a later chapter starts from what the earlier ones left", () =>
    withFixture(async (fx) => {
      const docs = new PatchedContentProvider();
      const viewer = new DiffViewer(vscode.Uri.file(fx.dir), docs, boxes, shading, () => [fx.manifest]);
      const entry = fileAt(fx.manifest, 1, 0);
      await viewer.openDiff({ kind: "file", round: 1, ownerId: "ch-2", entry });

      const { left, right } = activeTab();
      assert.ok(left && right);
      assert.equal(docs.provideTextDocumentContent(left), "l1\nL2\nl3\nl4\nl5\nl6\n");
      assert.equal(docs.provideTextDocumentContent(right), "l1\nL2\nl3\nl4\nL5\nl6\n");
    }));

  test("a new file split across chapters grows chapter by chapter", () =>
    withFixture(async (fx) => {
      writeFileSync(path.join(fx.dir, "new.txt"), "open\nload\nsave\nclose\n");
      fx.git("add", "-A");
      fx.git("commit", "-qm", "new file");
      const part = (newStart: number, newLines: number): Hunk => ({ oldStart: 0, oldLines: 0, newStart, newLines });
      const shell: FileEntry = { path: "new.txt", status: "added", hunks: [part(1, 2), part(4, 1)] };
      const save: FileEntry = {
        path: "new.txt",
        status: "added",
        hunks: [part(3, 1)],
        explainers: [{ line: 3, text: "why save" }],
      };
      const manifest: Manifest = {
        ...fx.manifest,
        headSha: fx.git("rev-parse", "HEAD").trim(),
        chapters: [
          { id: "ch-1", title: "loads", files: [shell] },
          { id: "ch-2", title: "saves", files: [save] },
        ],
      };
      const docs = new PatchedContentProvider();
      const viewer = new DiffViewer(vscode.Uri.file(fx.dir), docs, boxes, shading, () => [manifest]);

      await viewer.openDiff({ kind: "file", round: 1, ownerId: "ch-1", entry: shell });
      const first = activeTab();
      assert.ok(first.single, "nothing came before it, so there is no left side to show");
      assert.equal(docs.provideTextDocumentContent(first.single), "open\nload\nclose\n");
      assert.equal(shading.linesOf(first.single), undefined, "every line is this chapter's");

      await viewer.openDiff({ kind: "file", round: 1, ownerId: "ch-2", entry: save });
      const second = activeTab();
      assert.ok(second.single, "chapter 1's part shows in the file itself, not as a left side");
      assert.equal(docs.provideTextDocumentContent(second.single), "open\nload\nsave\nclose\n");
      assert.deepEqual(shading.linesOf(second.single), { kind: "added", lines: [[2, 2]] });
      assert.equal(
        docs.provideTextDocumentContent(patchedUri("1-ch-2-before", "new.txt")),
        "open\nload\nclose\n"
      );

      const fresh = new LineBoxes(vscode.Uri.file("/ext"), { explainer: true, issue: true });
      try {
        await new DiffViewer(vscode.Uri.file(fx.dir), docs, fresh, shading, () => [manifest]).refresh();
        assert.deepEqual(
          fresh.threadsOf(second.single).map((t) => t.range?.start.line),
          [2],
          "a file open on its own gets its explainers back after a restart"
        );
      } finally {
        fresh.dispose();
      }
    }));

  test("a deleted file split across chapters marks the lines each one removes", () =>
    withFixture(async (fx) => {
      writeFileSync(path.join(fx.dir, "gone.txt"), "a\nb\nc\nd\n");
      fx.git("add", "-A");
      fx.git("commit", "-qm", "add gone");
      const fromSha = fx.git("rev-parse", "HEAD").trim();
      fx.git("rm", "-q", "gone.txt");
      fx.git("commit", "-qm", "drop gone");
      const part = (oldStart: number, oldLines: number): Hunk => ({ oldStart, oldLines, newStart: 0, newLines: 0 });
      const top: FileEntry = { path: "gone.txt", status: "deleted", hunks: [part(1, 2)] };
      const bottom: FileEntry = { path: "gone.txt", status: "deleted", hunks: [part(3, 2)] };
      const manifest: Manifest = {
        ...fx.manifest,
        fromSha,
        headSha: fx.git("rev-parse", "HEAD").trim(),
        chapters: [
          { id: "ch-1", title: "drops the top", files: [top] },
          { id: "ch-2", title: "drops the rest", files: [bottom] },
        ],
      };
      const docs = new PatchedContentProvider();
      const viewer = new DiffViewer(vscode.Uri.file(fx.dir), docs, boxes, shading, () => [manifest]);

      await viewer.openDiff({ kind: "file", round: 1, ownerId: "ch-1", entry: top });
      const first = activeTab();
      assert.equal(first.single?.toString(), gitUri(fromSha, "gone.txt").toString());
      assert.deepEqual(shading.linesOf(first.single), { kind: "removed", lines: [[0, 1]] });

      await viewer.openDiff({ kind: "file", round: 1, ownerId: "ch-2", entry: bottom });
      const second = activeTab();
      assert.ok(second.single);
      assert.equal(docs.provideTextDocumentContent(second.single), "c\nd\n");
      assert.equal(shading.linesOf(second.single), undefined, "the chapter removes all that is left");
    }));

  test("explainers sit under their line on the side they belong to", () =>
    withFixture(async (fx) => {
      const top: FileEntry = {
        ...fileAt(fx.manifest, 0, 0),
        hunks: [{ oldStart: 2, oldLines: 1, newStart: 2, newLines: 0 }],
      };
      const bottom: FileEntry = {
        ...fileAt(fx.manifest, 1, 0),
        explainers: [
          { line: 5, text: "why `L5`" },
          { line: 5, side: "old", text: "what l5 did" },
        ],
      };
      const manifest: Manifest = {
        ...fx.manifest,
        chapters: [
          { id: "ch-1", title: "drops line 2", files: [top] },
          { id: "ch-2", title: "edits line 5", files: [bottom] },
        ],
      };
      await viewerFor(fx, manifest).openDiff({ kind: "file", round: 1, ownerId: "ch-2", entry: bottom });

      const { left, right } = activeTab();
      assert.ok(left && right);
      const explained = (uri: vscode.Uri): unknown[] =>
        boxes.threadsOf(uri).map((t) => {
          const { body } = at(t.comments, 0);
          return [t.range?.start.line, body instanceof vscode.MarkdownString ? body.value : body, t.canReply];
        });
      // Chapter 1 took a line out above, so both land one line higher: index 3.
      assert.deepEqual(explained(left), [[3, "what l5 did", false]]);
      assert.deepEqual(explained(right), [[3, "why `L5`", false]]);

      assert.equal(boxes.toggle("explainer"), false);
      assert.deepEqual(explained(right), []);
      assert.equal(boxes.toggle("explainer"), true);
      assert.equal(explained(right).length, 1);
    }));

  test("issues sit under their line, range or file, in their own chapter and round", () =>
    withFixture(async (fx) => {
      const entry = fileAt(fx.manifest, 1, 0);
      const manifest: Manifest = {
        ...fx.manifest,
        issues: [
          { ...found("iss-2.1"), line: 5 },
          { ...found("iss-2.2"), hunk: { oldStart: 5, oldLines: 1, newStart: 5, newLines: 1 } },
          found("iss-2.3"),
          { ...found("iss-2.4"), line: 5, status: "resolved" },
          { ...found("iss-1.1"), line: 2, chapterId: "ch-1" },
          { ...found("iss-2.5"), line: 5, round: 2 },
          { ...found("iss-2.6"), path: "b.txt", line: 1 },
        ],
      };
      await viewerFor(fx, manifest).openDiff({ kind: "file", round: 1, ownerId: "ch-2", entry });

      const { left, right } = activeTab();
      assert.ok(left && right);
      assert.deepEqual(shown(left), []);
      assert.deepEqual(shown(right), [
        ["iss-2.1", 4, UNRESOLVED, EXPANDED],
        ["iss-2.2", 4, UNRESOLVED, EXPANDED],
        ["iss-2.3", undefined, UNRESOLVED, EXPANDED],
        ["iss-2.4", 4, RESOLVED, COLLAPSED],
      ]);
      const texts = boxes.threadsOf(right).map((t) => {
        const { author } = at(t.comments, 0);
        return [t.label, author.name, author.iconPath?.path];
      });
      assert.deepEqual(at(texts, 0), ["Issue 2.1", "HIGH · verified", "/ext/media/box-warning.svg"]);
      assert.deepEqual(at(texts, 3), ["Issue 2.4", "HIGH · verified · resolved", "/ext/media/box-info.svg"]);
      const { body } = at(at(boxes.threadsOf(right), 0).comments, 0);
      assert.ok(body instanceof vscode.MarkdownString);
      assert.equal(body.value, "what is wrong");
    }));

  test("an issue on a deleted file sits on the side that has the file", () =>
    withFixture(async (fx) => {
      const gone: FileEntry = { path: "b.txt", status: "deleted" };
      const manifest: Manifest = {
        ...fx.manifest,
        chapters: [{ id: "ch-2", title: "drops b", files: [gone] }],
        issues: [
          { ...found("iss-2.1"), path: "b.txt", hunk: { oldStart: 1, oldLines: 1, newStart: 0, newLines: 0 } },
        ],
      };
      await viewerFor(fx, manifest).openDiff({ kind: "file", round: 1, ownerId: "ch-2", entry: gone });

      const { single } = activeTab();
      assert.ok(single);
      assert.deepEqual(shown(single), [["iss-2.1", 0, UNRESOLVED, EXPANDED]]);
    }));

  test("an open diff follows the issues without touching the boxes that stay", () =>
    withFixture(async (fx) => {
      const first: Issue = { ...found("iss-2.1"), line: 5 };
      const explained: FileEntry = { ...fileAt(fx.manifest, 1, 0), explainers: [{ line: 5, text: "why" }] };
      const manifest: Manifest = {
        ...fx.manifest,
        chapters: [chapterAt(fx.manifest, 0), { ...chapterAt(fx.manifest, 1), files: [explained] }],
        issues: [first],
      };
      const viewer = viewerFor(fx, manifest);
      await viewer.openDiff({ kind: "file", round: 1, ownerId: "ch-2", entry: explained });
      const { right } = activeTab();
      assert.ok(right);
      const [explainer, issue] = [at(boxes.threadsOf(right), 0), at(boxes.threadsOf(right), 1)];
      explainer.collapsibleState = vscode.CommentThreadCollapsibleState.Collapsed;
      assert.equal(boxes.issueOf(issue), "iss-2.1");
      assert.equal(boxes.issueOf(explainer), undefined);

      manifest.issues = [{ ...first, status: "resolved" }, { ...found("iss-2.2"), line: 5 }];
      await viewer.refresh();
      assert.deepEqual(shown(right), [
        ["Explainer", 4, undefined, COLLAPSED],
        ["iss-2.1", 4, RESOLVED, COLLAPSED],
        ["iss-2.2", 4, UNRESOLVED, EXPANDED],
      ]);
      assert.equal(at(boxes.threadsOf(right), 1), issue, "the same thread, updated in place");

      manifest.issues = [];
      await viewer.refresh();
      assert.equal(boxes.threadsOf(right).length, 1, "a removed issue takes its box along");
    }));

  test("issues and explainers hide separately", () =>
    withFixture(async (fx) => {
      const entry: FileEntry = { ...fileAt(fx.manifest, 1, 0), explainers: [{ line: 5, text: "why" }] };
      const manifest: Manifest = {
        ...fx.manifest,
        chapters: [chapterAt(fx.manifest, 0), { ...chapterAt(fx.manifest, 1), files: [entry] }],
        issues: [{ ...found("iss-2.1"), line: 5 }],
      };
      await viewerFor(fx, manifest).openDiff({ kind: "file", round: 1, ownerId: "ch-2", entry });
      const { right } = activeTab();
      assert.ok(right);
      const labels = (): unknown[] => boxes.threadsOf(right).map((t) => boxes.issueOf(t) ?? t.label);

      assert.equal(boxes.toggle("issue"), false);
      assert.deepEqual(labels(), ["Explainer"]);
      assert.equal(boxes.toggle("issue"), true);
      assert.equal(boxes.toggle("explainer"), false);
      assert.deepEqual(labels(), ["iss-2.1"]);
      assert.equal(boxes.toggle("explainer"), true);
    }));

  test("a diff left open over an extension restart gets its text and explainers back", () =>
    withFixture(async (fx) => {
      const bottom: FileEntry = {
        ...fileAt(fx.manifest, 1, 0),
        explainers: [{ line: 5, text: "why `L5`" }],
      };
      const manifest: Manifest = {
        ...fx.manifest,
        chapters: [chapterAt(fx.manifest, 0), { ...chapterAt(fx.manifest, 1), files: [bottom] }],
      };
      await viewerFor(fx, manifest).openDiff({ kind: "file", round: 1, ownerId: "ch-2", entry: bottom });
      const { left, right } = activeTab();
      assert.ok(left && right);

      const docs = new PatchedContentProvider();
      const fresh = new LineBoxes(vscode.Uri.file("/ext"), { explainer: true, issue: true });
      try {
        await new DiffViewer(vscode.Uri.file(fx.dir), docs, fresh, shading, () => [manifest]).refresh();
        assert.equal(docs.provideTextDocumentContent(left), "l1\nL2\nl3\nl4\nl5\nl6\n");
        assert.equal(docs.provideTextDocumentContent(right), "l1\nL2\nl3\nl4\nL5\nl6\n");
        assert.deepEqual(fresh.threadsOf(right).map((t) => t.range?.start.line), [4]);

        const untouched = patchedUri("1-ch-1", "a.txt");
        assert.equal(docs.provideTextDocumentContent(untouched), "", "only open tabs are filled");
      } finally {
        fresh.dispose();
      }
    }));

  test("a whole-file claim opens the real head file, not a patch", () =>
    withFixture(async (fx) => {
      const entry = fileAt(fx.manifest, 1, 1);
      assert.equal(entry.path, "b.txt");
      await viewerFor(fx, fx.manifest).openDiff({ kind: "file", round: 1, ownerId: "ch-2", entry });

      const { left, right } = activeTab();
      assert.equal(left?.scheme, GIT_SCHEME);
      assert.equal(right?.scheme, GIT_SCHEME, "nothing to scope, so no patched document");
    }));

  test("an added file opens on its own, as it stands at the head", () =>
    withFixture(async (fx) => {
      const added: FileEntry = { path: "added.txt", status: "added" };
      const manifest: Manifest = {
        ...fx.manifest,
        chapters: [{ id: "ch-1", title: "adds", files: [added] }],
      };
      await viewerFor(fx, manifest).openDiff({ kind: "file", round: 1, ownerId: "ch-1", entry: added });

      const { single } = activeTab();
      assert.equal(single?.toString(), gitUri(fx.manifest.headSha, "added.txt").toString());
      assert.equal(shading.linesOf(single), undefined);
    }));

  test("a deleted file opens on its own, as it stood before", () =>
    withFixture(async (fx) => {
      const deleted: FileEntry = { path: "gone.txt", status: "deleted" };
      const manifest: Manifest = {
        ...fx.manifest,
        chapters: [{ id: "ch-1", title: "removes", files: [deleted] }],
      };
      await viewerFor(fx, manifest).openDiff({ kind: "file", round: 1, ownerId: "ch-1", entry: deleted });

      const { single } = activeTab();
      assert.equal(single?.toString(), gitUri(fx.manifest.fromSha, "gone.txt").toString());
    }));

  test("a renamed entry reads its left side from the old path", () =>
    withFixture(async (fx) => {
      const renamed: FileEntry = { path: "c.txt", status: "renamed", oldPath: "b.txt" };
      const manifest: Manifest = {
        ...fx.manifest,
        chapters: [{ id: "ch-1", title: "renames", files: [renamed] }],
      };
      await viewerFor(fx, manifest).openDiff({ kind: "file", round: 1, ownerId: "ch-1", entry: renamed });

      const { left, right } = activeTab();
      assert.match(left?.query ?? "", /b\.txt/, "the before side is the pre-rename path");
      assert.match(right?.query ?? "", /c\.txt/);
    }));

  // Where the cursor lands is not asserted here: the content providers are
  // registered against the workspace the harness activates on, not the fixture
  // repo, so both diff sides come back empty and any selection clamps to line 0.
  // The line the viewer aims at is changeLineFor's, covered in the unit suite.

  test("a whole-file claim with a pinned finding still opens its own diff", () =>
    withFixture(async (fx) => {
      // a.txt claimed whole, so there is no scoped patch and the finding's hunk
      // has to resolve against the real head file.
      const whole: FileEntry = { path: "a.txt", status: "modified" };
      const manifest: Manifest = {
        ...fx.manifest,
        chapters: [{ id: "ch-1", title: "edits a", files: [whole] }],
      };
      await viewerFor(fx, manifest).openIssue({
        kind: "issue",
        issue: {
          id: "iss-1.1",
          round: 1,
          path: "a.txt",
          chapterId: "ch-1",
          severity: "low",
          note: "L5 is wrong",
          hunk: { oldStart: 3, oldLines: 3, newStart: 3, newLines: 3 },
        },
      });

      const { left, right } = activeTab();
      assert.equal(left?.scheme, GIT_SCHEME);
      assert.equal(right?.scheme, GIT_SCHEME, "a whole claim diffs against the real head file");
    }));

  test("an orphaned finding falls back to the working file", () =>
    withFixture(async (fx) => {
      // No chapter owns this path, so there is no diff to scope it to.
      await viewerFor(fx, fx.manifest).openIssue({
        kind: "issue",
        issue: { id: "iss-0.1", round: 1, path: "a.txt", severity: "low", note: "orphan" },
      });

      const { single } = activeTab();
      assert.ok(single, "an orphaned finding should still open something");
      assert.equal(single.scheme, "file", "a plain editor, not a diff");
      assert.match(single.path, /a\.txt$/);
    }));

  test("a finding outside the diff opens its file at the reviewed commit, on its line", () =>
    withFixture(async (fx) => {
      await viewerFor(fx, fx.manifest).openIssue({
        kind: "issue",
        issue: {
          id: "iss-2.1",
          round: 1,
          path: "doc.md",
          line: 3,
          cause: { path: "b.txt" },
          chapterId: "ch-2",
          severity: "low",
          note: "stale",
        },
      });

      // The cursor line is asserted in the next test: the git content provider
      // serves the workspace's repo, not the fixture's, so this document is empty.
      const { single } = activeTab();
      assert.equal(single?.scheme, GIT_SCHEME, "the file as reviewed, neither a diff nor the working copy");
      assert.equal(single.toString(), gitUri(fx.manifest.headSha, "doc.md").toString());
    }));

  test("a finding in the diff with a line opens its chapter's diff", () =>
    withFixture(async (fx) => {
      await viewerFor(fx, fx.manifest).openIssue({
        kind: "issue",
        issue: { id: "iss-2.1", round: 1, path: "a.txt", line: 5, chapterId: "ch-2", severity: "low", note: "L5" },
      });

      const { right } = activeTab();
      assert.equal(right?.scheme, PATCHED_SCHEME, "a line in the diff is not a finding outside it");
    }));

  test("a finding's line beats the start of the range it sits in", async () => {
    const ws = vscode.workspace.workspaceFolders?.[0];
    assert.ok(ws, "the host tests run against a workspace");
    const git = (...a: string[]): string =>
      execFileSync("git", a, { cwd: ws.uri.fsPath, encoding: "utf8" }).trim();
    const mergeBase = git("merge-base", "main", "HEAD");
    const manifest: Manifest = {
      version: 3,
      base: "main",
      head: "feat",
      mergeBase,
      headSha: git("rev-parse", "HEAD"),
      round: 1,
      fromSha: mergeBase,
      generatedAt: "2026-10-21T10:00:00Z",
      chapters: [{ id: "ch-1", title: "edits a", files: [{ path: "a.txt", status: "modified" }] }],
      unassigned: [],
    };
    // The range opens on L2, its first change; the finding is about L5.
    await new DiffViewer(ws.uri, new PatchedContentProvider(), boxes, shading, () => [manifest]).openIssue({
      kind: "issue",
      issue: {
        id: "iss-1.1",
        round: 1,
        path: "a.txt",
        line: 5,
        hunk: { oldStart: 1, oldLines: 6, newStart: 1, newLines: 6 },
        chapterId: "ch-1",
        severity: "low",
        note: "L5",
      },
    });

    const editor = vscode.window.activeTextEditor;
    assert.equal(editor?.document.lineAt(4).text, "L5");
    assert.equal(editor.selection.active.line, 4);
  });

  test("a finding outside the diff puts the cursor on its line", async () => {
    const ws = vscode.workspace.workspaceFolders?.[0];
    assert.ok(ws, "the host tests run against a workspace");
    const headSha = execFileSync("git", ["rev-parse", "HEAD"], { cwd: ws.uri.fsPath, encoding: "utf8" }).trim();
    const manifest: Manifest = {
      version: 3,
      base: "main",
      head: "feat",
      mergeBase: headSha,
      headSha,
      round: 1,
      fromSha: headSha,
      generatedAt: "2026-10-19T10:00:00Z",
      chapters: [],
      unassigned: [],
    };
    const issue: Issue = { id: "iss-0.1", round: 1, path: "a.txt", line: 5, severity: "low", note: "stale" };
    manifest.issues = [issue];
    await new DiffViewer(ws.uri, new PatchedContentProvider(), boxes, shading, () => [manifest]).openIssue({
      kind: "issue",
      issue,
    });

    const editor = vscode.window.activeTextEditor;
    assert.equal(editor?.document.lineAt(4).text, "L5", "the workspace's a.txt at HEAD");
    assert.equal(editor.selection.active.line, 4);
    assert.deepEqual(shown(editor.document.uri), [["iss-0.1", 4, UNRESOLVED, EXPANDED]]);
  });

  test("a finding pinned to a range the chapter dropped still opens the diff", () =>
    withFixture(async (fx) => {
      // ch-1 claims line 2 only; the finding names a range nothing there covers,
      // which is what a fix landing on the reviewed hunk leaves behind.
      await viewerFor(fx, fx.manifest).openIssue({
        kind: "issue",
        issue: {
          id: "iss-1.1",
          round: 1,
          path: "a.txt",
          chapterId: "ch-1",
          severity: "low",
          note: "already fixed",
          hunk: { oldStart: 20, oldLines: 1, newStart: 20, newLines: 1 },
        },
      });

      const { right } = activeTab();
      assert.equal(right?.scheme, PATCHED_SCHEME, "still the chapter's own scoped diff");
    }));
});

/**
 * The finding-to-hunk match behind the cursor. Asserted on the returned object
 * rather than on the editor, since identity is the whole point: the scoped diff's
 * line map is keyed by the entry's own hunks.
 */
suite("focusHunkFor", () => {
  const top: Hunk = { oldStart: 2, oldLines: 1, newStart: 2, newLines: 1 };
  const bottom: Hunk = { oldStart: 10, oldLines: 4, newStart: 10, newLines: 4 };
  const entry: FileEntry = { path: "a.txt", status: "modified", hunks: [top, bottom] };
  const finding = (hunk?: Hunk): Issue => ({
    id: "iss-1.1",
    round: 1,
    path: "a.txt",
    chapterId: "ch-1",
    severity: "low",
    note: "x",
    hunk,
  });

  test("exact coordinates yield the entry's own object, not the finding's copy", () => {
    const same = { ...bottom };
    const found = focusHunkFor(finding(same), entry);
    assert.equal(found, bottom, "identity, or the scoped diff's line map misses it");
    assert.notEqual(found, same);
  });

  test("drifted coordinates resolve to the range that covers them", () => {
    // The partition was recut and the hunk now spans more lines; the finding
    // still carries the range it was recorded against.
    const recut: Hunk = { oldStart: 8, oldLines: 8, newStart: 8, newLines: 8 };
    const found = focusHunkFor(finding(bottom), { ...entry, hunks: [top, recut] });
    assert.equal(found, recut);
  });

  test("the old side decides, so an edit above cannot pull the match sideways", () => {
    // Inserting lines above moved every new-side range down by two: the finding's
    // new span now sits over `later`, while its old span still names `moved`.
    const moved: Hunk = { oldStart: 10, oldLines: 4, newStart: 12, newLines: 4 };
    const later: Hunk = { oldStart: 30, oldLines: 4, newStart: 10, newLines: 4 };
    // `later` comes first, so a new-side match would win on array order alone.
    const found = focusHunkFor(finding(bottom), { ...entry, hunks: [later, moved] });
    assert.equal(found, moved, "matched on the side an edit elsewhere does not move");
  });

  test("a range nothing covers comes back as the finding's own", () => {
    // Nothing here can place the finding; the caller opens the diff without a
    // line rather than inventing one. `write` reports this state when it arises.
    const gone: Hunk = { oldStart: 90, oldLines: 1, newStart: 90, newLines: 1 };
    assert.equal(focusHunkFor(finding(gone), entry), gone);
  });

  test("a whole-file entry keeps the finding's own coordinates", () => {
    const whole: FileEntry = { path: "a.txt", status: "modified" };
    assert.equal(focusHunkFor(finding(bottom), whole), bottom);
  });

  test("a finding with no hunk anchors to nothing", () => {
    assert.equal(focusHunkFor(finding(undefined), entry), undefined);
  });
});
