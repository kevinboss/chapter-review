import * as vscode from "vscode";
import type { IssueIcon } from "./model";

export type BoxKind = "explainer" | "issue";

/** A note the review shows under a line of one of its documents. */
export interface Box {
  kind: BoxKind;
  /** Unique in its document, and stable across updates. An issue's id. */
  key: string;
  /** 1-based. Without one the box is about the whole file. */
  line?: number;
  title: string;
  /** Names the `media/box-<icon>.svg` shown where VS Code puts the author's picture. */
  icon: "lightbulb" | IssueIcon;
  /**
   * Fills the line VS Code reserves for a comment's author. Plain text, as is the
   * title: neither renders markdown or icons.
   */
  heading: string;
  body: vscode.MarkdownString;
  /** Set on an issue only. */
  resolved?: boolean;
}

interface ShownBox {
  box: Box;
  thread: vscode.CommentThread;
}

interface BoxedDocument {
  uri: vscode.Uri;
  boxes: Box[];
  shown: Map<string, ShownBox>;
}

/** The boxes under the lines of the review's documents. */
export class LineBoxes implements vscode.Disposable {
  // Comment threads are the only stable API that renders a block between lines in a diff.
  private readonly controller = vscode.comments.createCommentController(
    "chapterReview.boxes",
    "Chapter Review"
  );
  private readonly documents = new Map<string, BoxedDocument>();
  private readonly subscriptions: vscode.Disposable[];

  constructor(
    private readonly extensionUri: vscode.Uri,
    private readonly visible: Record<BoxKind, boolean>
  ) {
    // VS Code lists a thread in its Comments panel for as long as the thread
    // exists, so only open documents keep theirs.
    this.subscriptions = [
      vscode.workspace.onDidOpenTextDocument((d) => {
        const doc = this.documents.get(d.uri.toString());
        if (doc) this.render(doc);
      }),
      vscode.workspace.onDidCloseTextDocument((d) => {
        const doc = this.documents.get(d.uri.toString());
        if (doc) unrender(doc);
      }),
    ];
  }

  /**
   * Replaces the boxes of one document. A box that stays keeps its thread, so one
   * the reviewer collapsed is still collapsed after another issue is added.
   */
  set(uri: vscode.Uri, boxes: Box[]): void {
    const key = uri.toString();
    const doc = this.documents.get(key) ?? { uri, boxes, shown: new Map<string, ShownBox>() };
    doc.boxes = boxes;
    this.documents.set(key, doc);
    this.render(doc);
  }

  /** The threads a document shows now. */
  threadsOf(uri: vscode.Uri): vscode.CommentThread[] {
    return [...(this.documents.get(uri.toString())?.shown.values() ?? [])].map((s) => s.thread);
  }

  /** The id of the issue a thread shows. */
  issueOf(thread: vscode.CommentThread): string | undefined {
    return [...this.documents.values()]
      .flatMap((d) => [...d.shown.values()])
      .find((s) => s.thread === thread && s.box.kind === "issue")?.box.key;
  }

  /** Hides the boxes of one kind, or brings them back. Returns whether they show now. */
  toggle(kind: BoxKind): boolean {
    this.visible[kind] = !this.visible[kind];
    const open = new Set(vscode.workspace.textDocuments.map((d) => d.uri.toString()));
    for (const [key, doc] of this.documents) {
      if (open.has(key)) this.render(doc);
    }
    return this.visible[kind];
  }

  clear(): void {
    for (const doc of this.documents.values()) unrender(doc);
    this.documents.clear();
  }

  dispose(): void {
    this.clear();
    for (const s of this.subscriptions) s.dispose();
    this.controller.dispose();
  }

  private render(doc: BoxedDocument): void {
    const wanted = new Map(doc.boxes.filter((b) => this.visible[b.kind]).map((b) => [b.key, b]));
    for (const [key, { thread }] of doc.shown) {
      if (!wanted.has(key)) {
        thread.dispose();
        doc.shown.delete(key);
      }
    }
    for (const [key, box] of wanted) {
      const shown = doc.shown.get(key);
      if (shown && fingerprint(shown.box) === fingerprint(box)) {
        continue;
      }
      const thread =
        shown?.thread ?? this.controller.createCommentThread(doc.uri, new vscode.Range(0, 0, 0, 0), []);
      this.fill(thread, box, shown?.box);
      doc.shown.set(key, { box, thread });
    }
  }


  private fill(thread: vscode.CommentThread, box: Box, previous: Box | undefined): void {
    const at = box.line === undefined ? undefined : Math.max(0, box.line - 1);
    thread.range = at === undefined ? undefined : new vscode.Range(at, 0, at, 0);
    thread.label = box.title;
    thread.canReply = false;
    const iconPath = vscode.Uri.joinPath(this.extensionUri, "media", `box-${box.icon}.svg`);
    thread.comments = [
      { body: box.body, mode: vscode.CommentMode.Preview, author: { name: box.heading, iconPath } },
    ];
    if (box.resolved !== undefined) {
      thread.state = box.resolved
        ? vscode.CommentThreadState.Resolved
        : vscode.CommentThreadState.Unresolved;
      thread.contextValue = box.resolved ? "resolvedIssue" : "openIssue";
    }
    if (!previous || previous.resolved !== box.resolved) {
      thread.collapsibleState = box.resolved
        ? vscode.CommentThreadCollapsibleState.Collapsed
        : vscode.CommentThreadCollapsibleState.Expanded;
    }
  }
}

const fingerprint = (b: Box): string =>
  JSON.stringify([b.line, b.title, b.icon, b.heading, b.body.value, b.resolved]);

function unrender(doc: BoxedDocument): void {
  for (const { thread } of doc.shown.values()) thread.dispose();
  doc.shown.clear();
}
