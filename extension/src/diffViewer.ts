import * as path from "node:path";
import * as vscode from "vscode";
import { changeLineFor } from "./changeLine";
import { applyHunks, scopedLine, scopedOldLine } from "./diffScope";
import { Box, LineBoxes } from "./boxes";
import { gitShow, gitUri, patchedUri, PatchedContentProvider, reviewUriPath } from "./gitContent";
import { ChangeShading } from "./shading";
import {
  chapterNumber,
  earlierHunks,
  Explainer,
  FileEntry,
  fileHunks,
  Hunk,
  Issue,
  issueIcon,
  issueNumber,
  isOpen,
  isOutsideDiff,
  Manifest,
  UnassignedEntry,
} from "./model";
import { issueBody, issueHeading } from "./tooltips";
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
    private readonly boxes: LineBoxes,
    private readonly shading: ChangeShading,
    /** Every round's manifest, oldest first. The last one holds all the findings. */
    private readonly rounds: () => Manifest[]
  ) {}

  private roundManifest(round: number): Manifest | undefined {
    return this.rounds().find((m) => m.round === round);
  }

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
    const before = { ref: m.mergeBase, path: entry.oldPath ?? entry.path };
    const after = { ref: entry.status === "deleted" ? "" : m.headSha, path: entry.path };
    // The round's status says nothing about the branch: a file this round
    // modifies can still be one the branch adds.
    const [oldText, newText] = await Promise.all(
      [before, after].map((s) => gitShow(this.folderUri.fsPath, s.ref, s.path))
    );
    const [left, right] = [gitUri(before.ref, before.path), gitUri(after.ref, after.path)];
    if (oldText === "" || newText === "") {
      await vscode.window.showTextDocument(oldText === "" ? right : left);
      return;
    }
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
    const { left, right, scoped } = await this.prepare(m, ownerId, entry);
    const hunk = focusHunk ?? entry.hunks?.[0];
    const sole = soleSide(entry);
    const at =
      sole === "left"
        ? hunk && scopedOldLine(hunk.oldStart, earlierHunks(m, ownerId, entry.path))
        : await this.rightLine(m, entry, scoped, hunk, focusLine);
    const line = at === undefined ? undefined : Math.max(0, at - 1);
    const options: vscode.TextDocumentShowOptions =
      line === undefined ? {} : { selection: new vscode.Range(line, 0, line, 0) };
    if (sole) {
      await vscode.window.showTextDocument(sole === "left" ? left : right, options);
      return;
    }
    const title = `${path.posix.basename(entry.path)} (${ownerTitle(m, ownerId)})`;
    await vscode.commands.executeCommand("vscode.diff", left, right, title, options);
  }

  /**
   * Where `line` of the head file, or else the first change of `hunk`, sits on the
   * right side of an entry's diff.
   */
  private async rightLine(
    m: Manifest,
    entry: Entry,
    scoped: PreparedDiff["scoped"],
    hunk: Hunk | undefined,
    line: number | undefined
  ): Promise<number | undefined> {
    if (scoped) {
      // A hunk from outside this entry misses the map. No line at all then:
      // defaulting to 1 read as if the finding were at the top of the file.
      return (
        (line === undefined ? undefined : scopedLine(line, scoped.applied, scoped.all)) ??
        (hunk && scoped.changeLines.get(hunk))
      );
    }
    if (entry.status === "deleted") {
      return undefined;
    }
    return line ?? (hunk && (await changeLineFor(this.folderUri.fsPath, m, entry, hunk)));
  }

  /**
   * Brings the review's open tabs up to date with the manifest: a finding added,
   * changed or resolved, and everything a tab lost when the extensions restarted.
   */
  async refresh(): Promise<void> {
    const inputs = vscode.window.tabGroups.all.flatMap((g) => g.tabs).map((t) => t.input);
    const open = new Set(
      inputs.flatMap((i) =>
        i instanceof vscode.TabInputTextDiff ? [pairKey(i.original, i.modified)] : []
      )
    );
    const files = inputs.flatMap((i) => (i instanceof vscode.TabInputText ? [i.uri] : []));
    const plain = new Set(files.map((uri) => uri.toString()));
    for (const m of this.rounds()) {
      for (const uri of files) {
        const file = reviewUriPath(uri);
        if (file !== undefined && uri.toString() === gitUri(m.headSha, file).toString()) {
          this.placeOutside(m, file);
        }
      }
      const owners: [string, Entry[]][] = [
        ...m.chapters.map((ch): [string, Entry[]] => [ch.id, ch.files]),
        ["unassigned", m.unassigned],
      ];
      for (const [ownerId, entries] of owners) {
        for (const entry of entries) {
          const { left, right } = sidesOf(m, ownerId, entry);
          const sole = soleSide(entry);
          const shown =
            open.has(pairKey(left, right)) ||
            (sole !== undefined && plain.has((sole === "left" ? left : right).toString()));
          if (shown) {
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
    const prepared: PreparedDiff = {
      left,
      right,
      scoped: scoped && changeLines && { ...scoped, changeLines },
    };

    const lineOf = (e: Explainer): number | undefined => {
      if (!scoped) return e.line;
      return e.side === "old"
        ? scopedOldLine(e.line, earlier)
        : scopedLine(e.line, scoped.applied, scoped.all);
    };
    const explained = (side: Explainer["side"]): Box[] =>
      explainersOf(entry)
        .filter((e) => e.side === side)
        .flatMap((e) => {
          const line = lineOf(e);
          return line === undefined ? [] : [explainerBox(ownerId, e, line)];
        });

    const issues = this.issuesOf(m).filter(
      (i) => i.path === entry.path && (i.chapterId ?? "unassigned") === ownerId
    );
    // A deleted file has nothing on the right to put a box under.
    const oldSide = entry.status === "deleted";
    const found = await Promise.all(
      issues.map(async (i): Promise<Box> => {
        if (oldSide) {
          const start = i.hunk?.oldStart;
          return issueBox(i, start === undefined ? undefined : scopedOldLine(start, earlier));
        }
        return issueBox(i, await this.rightLine(m, entry, prepared.scoped, focusHunkFor(i, entry), i.line));
      })
    );
    this.boxes.set(left, [...explained("old"), ...(oldSide ? found : [])]);
    this.boxes.set(right, [...explained(undefined), ...(oldSide ? [] : found)]);
    this.shade(m, entry, left, right, earlier);
    return prepared;
  }

  /**
   * Without a diff, a file split across chapters shows lines of other chapters
   * too: an added file shows the earlier chapters' parts, and a deleted one shows
   * the lines later chapters remove. Only then does this chapter's own part need marking.
   */
  private shade(m: Manifest, entry: Entry, left: vscode.Uri, right: vscode.Uri, earlier: Hunk[]): void {
    const own = entry.hunks ?? [];
    const all = fileHunks(m, entry.path);
    const spans = (place: (h: Hunk) => number | undefined, size: (h: Hunk) => number) =>
      own.flatMap((h) => {
        const first = place(h);
        return first === undefined || size(h) === 0 ? [] : [{ first, last: first + size(h) - 1 }];
      });
    if (entry.status === "added") {
      const applied = [...earlier, ...own];
      const mine = earlier.length === 0 ? [] : spans((h) => scopedLine(h.newStart, applied, all), (h) => h.newLines);
      this.shading.set(right, "added", mine);
    } else if (entry.status === "deleted") {
      const later = all.length > earlier.length + own.length;
      const mine = later ? spans((h) => scopedOldLine(h.oldStart, earlier), (h) => h.oldLines) : [];
      this.shading.set(left, "removed", mine);
    }
  }

  private issuesOf(m: Manifest): Issue[] {
    return (this.rounds().at(-1)?.issues ?? []).filter((i) => i.round === m.round);
  }

  private placeOutside(m: Manifest, file: string): void {
    this.boxes.set(
      gitUri(m.headSha, file),
      this.issuesOf(m)
        .filter((i) => i.path === file && isOutsideDiff(m, i))
        .map((i) => issueBox(i, i.line))
    );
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
    this.placeOutside(m, issue.path);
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

/**
 * The one side an entry opens on its own: the other side of an added or deleted
 * file holds nothing but the parts of other chapters, if anything.
 */
function soleSide(entry: Entry): "left" | "right" | undefined {
  if (entry.status === "added") return "right";
  if (entry.status === "deleted") return "left";
  return undefined;
}

const pairKey = (left: vscode.Uri, right: vscode.Uri): string =>
  `${left.toString()}\n${right.toString()}`;

function explainersOf(entry: Entry): Explainer[] {
  return ("explainers" in entry ? entry.explainers : undefined) ?? [];
}

function explainerBox(ownerId: string, e: Explainer, line: number): Box {
  return {
    kind: "explainer",
    key: `${String(e.line)}:${e.text}`,
    line,
    title: "Explainer",
    icon: "lightbulb",
    heading: `Chapter ${chapterNumber(ownerId) ?? ownerId}`,
    body: new vscode.MarkdownString(e.text),
  };
}

function issueBox(issue: Issue, line: number | undefined): Box {
  return {
    kind: "issue",
    key: issue.id,
    line,
    title: `Issue ${issueNumber(issue.id) ?? issue.id}`,
    icon: issueIcon(issue),
    heading: issueHeading(issue),
    body: issueBody(issue),
    resolved: !isOpen(issue),
  };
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
