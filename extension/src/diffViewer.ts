import * as path from "node:path";
import * as vscode from "vscode";
import { changeLineFor } from "./changeLine";
import { applyHunks, scopedLine, scopedOldLine } from "./diffScope";
import { ExplainerThreads, PlacedExplainer } from "./explainers";
import { gitShow, gitUri, patchedUri, PatchedContentProvider } from "./gitContent";
import {
  chapterNumber,
  earlierHunks,
  Explainer,
  FileEntry,
  fileHunks,
  Hunk,
  Issue,
  isOutsideDiff,
  Manifest,
  UnassignedEntry,
} from "./model";
import { FileNode, HunkNode, IssueNode } from "./tree";

type Entry = FileEntry | UnassignedEntry;

/**
 * Opens diffs and issue targets in the editor. Everything the openDiff and
 * openIssue commands do to *show* content lives here; progress, focus and
 * manifest persistence stay with their owners.
 */
export class DiffViewer {
  constructor(
    private readonly folderUri: vscode.Uri,
    private readonly patchedDocs: PatchedContentProvider,
    private readonly explainers: ExplainerThreads,
    private readonly roundManifest: (round: number) => Manifest | undefined
  ) {}

  /** Diff for a file or hunk node, from its round's start to that round's head. */
  openDiff(node: FileNode | HunkNode): Promise<void> {
    const m = this.roundManifest(node.round);
    if (!m) {
      return Promise.resolve();
    }
    const focusHunk = node.kind === "hunk" ? node.hunk : undefined;
    return this.openEntry(m, node.ownerId, node.entry, focusHunk);
  }

  /**
   * The whole branch's change to a file of a later round, merge base to that
   * round's head, for the context a round's own diff leaves out.
   */
  async openBranchDiff(node: FileNode): Promise<void> {
    const m = this.roundManifest(node.round);
    if (!m) {
      return;
    }
    const { entry } = node;
    const left = gitUri(m.mergeBase, entry.oldPath ?? entry.path);
    const right = entry.status === "deleted" ? gitUri("", entry.path) : gitUri(m.headSha, entry.path);
    const title = `${path.posix.basename(entry.path)} (whole branch)`;
    await vscode.commands.executeCommand("vscode.diff", left, right, title);
  }

  /**
   * Opens the diff for an issue's owning chapter entry in the issue's round,
   * positioned on the issue's line or hunk. Falls back to the plain working file
   * for an orphaned issue whose chapter/entry no longer exists.
   */
  async openIssue(node: IssueNode): Promise<void> {
    const { issue } = node;
    const m = this.roundManifest(issue.round);
    if (!m) {
      return;
    }
    if (issue.line !== undefined && isOutsideDiff(m, issue)) {
      await this.openOutside(issue, issue.line, m);
      return;
    }
    const entry = m.chapters
      .find((c) => c.id === issue.chapterId)
      ?.files.find((f) => f.path === issue.path);
    if (entry && issue.chapterId !== undefined) {
      await this.openEntry(m, issue.chapterId, entry, focusHunkFor(issue, entry), issue.line);
    } else {
      await this.openWorkingFile(issue, m);
    }
  }

  /** `focusLine` is a line of the head file. */
  private async openEntry(
    m: Manifest,
    ownerId: string,
    entry: Entry,
    focusHunk?: Hunk,
    focusLine?: number
  ): Promise<void> {
    const title = `${path.posix.basename(entry.path)} (${ownerTitle(m, ownerId)})`;
    const { left, right, scoped } = await this.prepare(m, ownerId, entry);
    const at = await (async (): Promise<number | undefined> => {
      if (scoped && entry.hunks) {
        // A hunk from outside this entry misses the map. No line at all then:
        // defaulting to 1 read as if the finding were at the top of the file.
        const focus = focusHunk ?? entry.hunks[0];
        return (
          (focusLine === undefined
            ? undefined
            : scopedLine(focusLine, scoped.applied, scoped.all)) ??
          (focus === undefined ? undefined : scoped.changeLines.get(focus))
        );
      }
      if (entry.status === "deleted") {
        return undefined;
      }
      return (
        focusLine ??
        (focusHunk && (await changeLineFor(this.folderUri.fsPath, m, entry, focusHunk)))
      );
    })();
    const line = at === undefined ? undefined : Math.max(0, at - 1);
    const options: vscode.TextDocumentShowOptions =
      line === undefined ? {} : { selection: new vscode.Range(line, 0, line, 0) };
    await vscode.commands.executeCommand("vscode.diff", left, right, title, options);
  }

  /**
   * Fills diffs left open across an extension restart, such as after an update.
   * VS Code keeps the tabs but drops the explainers.
   */
  async restore(manifests: Manifest[]): Promise<void> {
    const open = new Set(
      vscode.window.tabGroups.all
        .flatMap((g) => g.tabs)
        .flatMap(({ input }) =>
          input instanceof vscode.TabInputTextDiff ? [pairKey(input.original, input.modified)] : []
        )
    );
    for (const m of manifests) {
      const owners: [string, Entry[]][] = [
        ...m.chapters.map((ch): [string, Entry[]] => [ch.id, ch.files]),
        ["unassigned", m.unassigned],
      ];
      for (const [ownerId, entries] of owners) {
        for (const entry of entries) {
          const { left, right } = sidesOf(m, ownerId, entry);
          if (open.has(pairKey(left, right))) {
            await this.prepare(m, ownerId, entry);
          }
        }
      }
    }
  }

  private async prepare(m: Manifest, ownerId: string, entry: Entry): Promise<PreparedDiff> {
    const { left, right } = sidesOf(m, ownerId, entry);
    const earlier = earlierHunks(m, ownerId, entry.path);
    const scoped = entry.hunks && {
      applied: [...earlier, ...entry.hunks],
      all: fileHunks(m, entry.path),
    };
    const changeLines = scoped && (await this.fillScoped(m, entry, left, right, earlier, scoped.applied));

    const lineOf = (e: Explainer): number | undefined => {
      if (!scoped) return e.line;
      return e.side === "old"
        ? scopedOldLine(e.line, earlier)
        : scopedLine(e.line, scoped.applied, scoped.all);
    };
    const placedOn = (side: Explainer["side"]): PlacedExplainer[] =>
      explainersOf(entry)
        .filter((e) => e.side === side)
        .flatMap((e) => {
          const line = lineOf(e);
          return line === undefined ? [] : [{ line, text: e.text }];
        });
    const author = `Chapter ${chapterNumber(ownerId) ?? ownerId}`;
    this.explainers.set(left, author, placedOn("old"));
    this.explainers.set(right, author, placedOn(undefined));
    return { left, right, scoped: scoped && changeLines && { ...scoped, changeLines } };
  }

  private async fillScoped(
    m: Manifest,
    entry: Entry,
    left: vscode.Uri,
    right: vscode.Uri,
    earlier: Hunk[],
    applied: Hunk[]
  ): Promise<Map<Hunk, number>> {
    const [oldText, newText] = await Promise.all([
      gitShow(this.folderUri.fsPath, m.fromSha, entry.oldPath ?? entry.path),
      gitShow(this.folderUri.fsPath, m.headSha, entry.path),
    ]);
    const { text, changeLines } = applyHunks(oldText, newText, applied);
    this.patchedDocs.set(right, text);
    if (earlier.length > 0) {
      this.patchedDocs.set(left, applyHunks(oldText, newText, earlier).text);
    }
    return changeLines;
  }

  /**
   * A finding on a file the branch does not change: there is no diff to show, so
   * the file opens as it stands at the reviewed commit, which is what the line
   * was read against. "Open File" still reaches the working copy from there.
   */
  private async openOutside(issue: Issue, at: number, m: Manifest): Promise<void> {
    try {
      const doc = await vscode.workspace.openTextDocument(gitUri(m.headSha, issue.path));
      const line = Math.max(0, at - 1);
      await vscode.window.showTextDocument(doc, {
        preview: true,
        selection: new vscode.Range(line, 0, line, 0),
      });
    } catch {
      void vscode.window.showWarningMessage(`Chapter Review: could not open ${issue.path}`);
    }
  }

  /**
   * Orphaned issue: open the plain working file at the issue's line. The line is
   * resolved against the manifest's commits, which is the closest the finding's
   * coordinates can get; the working copy may have moved since either of them.
   */
  private async openWorkingFile(issue: Issue, m: Manifest): Promise<void> {
    try {
      const doc = await vscode.workspace.openTextDocument(
        vscode.Uri.joinPath(this.folderUri, issue.path)
      );
      const at =
        issue.line ??
        (issue.hunk ? await changeLineFor(this.folderUri.fsPath, m, issue, issue.hunk) : 1);
      const line = Math.max(0, at - 1);
      await vscode.window.showTextDocument(doc, {
        selection: new vscode.Range(line, 0, line, 0),
      });
    } catch {
      void vscode.window.showWarningMessage(`Chapter Review: could not open ${issue.path}`);
    }
  }
}

interface PreparedDiff {
  left: vscode.Uri;
  right: vscode.Uri;
  /** Set for a file split across chapters. */
  scoped?: { applied: Hunk[]; all: Hunk[]; changeLines: Map<Hunk, number> };
}

function sidesOf(m: Manifest, ownerId: string, entry: Entry): { left: vscode.Uri; right: vscode.Uri } {
  const start =
    entry.status === "added"
      ? gitUri("", entry.path)
      : gitUri(m.fromSha, entry.oldPath ?? entry.path);
  if (entry.hunks) {
    const scope = `${String(m.round)}-${ownerId}`;
    return {
      left:
        earlierHunks(m, ownerId, entry.path).length === 0
          ? start
          : patchedUri(`${scope}-before`, entry.path),
      right: patchedUri(scope, entry.path),
    };
  }
  return {
    left: start,
    right: entry.status === "deleted" ? gitUri("", entry.path) : gitUri(m.headSha, entry.path),
  };
}

const pairKey = (left: vscode.Uri, right: vscode.Uri): string =>
  `${left.toString()}\n${right.toString()}`;

function explainersOf(entry: Entry): Explainer[] {
  return ("explainers" in entry ? entry.explainers : undefined) ?? [];
}

function ownerTitle(m: Manifest, ownerId: string): string {
  if (ownerId === "unassigned") {
    return "Unassigned";
  }
  return m.chapters.find((c) => c.id === ownerId)?.title ?? ownerId;
}

/**
 * The hunk to focus when opening an issue. It has to be the entry's own object:
 * the scoped diff's line map is keyed by identity, so an equal-but-separate hunk
 * finds nothing there and the diff opens with no cursor.
 *
 * Exact coordinates first, then the range covering the finding, since a partition
 * rewrite renumbers hunks and merges neighbours while the finding keeps the
 * coordinates it was recorded with. Old side before new, as the CLI's own
 * re-keying does: an edit above a hunk moves its new side only, so matching there
 * can land on a neighbour.
 *
 * A whole-file entry has no ranges to match, and a finding's coordinates are the
 * head file's own in that case.
 */
export function focusHunkFor(issue: Issue, entry: Entry): Hunk | undefined {
  const { hunk } = issue;
  if (!hunk || !entry.hunks) {
    return hunk;
  }
  return (
    entry.hunks.find((h) => sameRange(h, hunk)) ??
    entry.hunks.find((h) => spansOverlap(h.oldStart, h.oldLines, hunk.oldStart, hunk.oldLines)) ??
    entry.hunks.find((h) => spansOverlap(h.newStart, h.newLines, hunk.newStart, hunk.newLines)) ??
    hunk
  );
}

const sameRange = (a: Hunk, b: Hunk): boolean =>
  a.oldStart === b.oldStart &&
  a.oldLines === b.oldLines &&
  a.newStart === b.newStart &&
  a.newLines === b.newLines;

/** Do two spans [start, start+len) overlap? A zero-length span overlaps nothing. */
function spansOverlap(startA: number, lenA: number, startB: number, lenB: number): boolean {
  if (lenA === 0 || lenB === 0) return false;
  return startA < startB + lenB && startB < startA + lenA;
}
