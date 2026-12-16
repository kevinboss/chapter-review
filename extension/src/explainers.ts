import * as vscode from "vscode";

/** An explainer at the 1-based line it takes in one document. */
export interface PlacedExplainer {
  line: number;
  text: string;
}

interface ExplainedDocument {
  uri: vscode.Uri;
  author: string;
  placed: PlacedExplainer[];
  threads: vscode.CommentThread[];
}

/**
 * The explainer boxes under the lines of the review's diffs. Built on comment
 * threads, the only stable API that renders a block between lines in a diff.
 */
export class ExplainerThreads implements vscode.Disposable {
  private readonly controller = vscode.comments.createCommentController(
    "chapterReview.explainers",
    "Chapter Review"
  );
  private readonly documents = new Map<string, ExplainedDocument>();
  private readonly subscriptions: vscode.Disposable[];

  constructor(private visible: boolean) {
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

  /** Replaces the explainers of one document. */
  set(uri: vscode.Uri, author: string, placed: PlacedExplainer[]): void {
    const key = uri.toString();
    const previous = this.documents.get(key);
    if (previous) unrender(previous);
    this.documents.delete(key);
    if (placed.length === 0) {
      return;
    }
    const doc: ExplainedDocument = { uri, author, placed, threads: [] };
    this.documents.set(key, doc);
    this.render(doc);
  }

  /** The boxes a document shows now. */
  threadsOf(uri: vscode.Uri): readonly vscode.CommentThread[] {
    return this.documents.get(uri.toString())?.threads ?? [];
  }

  /** Hides every box, or brings them back. Returns whether they show now. */
  toggle(): boolean {
    this.visible = !this.visible;
    const open = new Set(vscode.workspace.textDocuments.map((d) => d.uri.toString()));
    for (const [key, doc] of this.documents) {
      if (!this.visible) {
        unrender(doc);
      } else if (open.has(key)) {
        this.render(doc);
      }
    }
    return this.visible;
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

  private render(doc: ExplainedDocument): void {
    if (!this.visible || doc.threads.length > 0) {
      return;
    }
    doc.threads = doc.placed.map(({ line, text }) => {
      const at = Math.max(0, line - 1);
      const thread = this.controller.createCommentThread(doc.uri, new vscode.Range(at, 0, at, 0), [
        {
          body: new vscode.MarkdownString(text),
          mode: vscode.CommentMode.Preview,
          author: { name: doc.author },
        },
      ]);
      thread.canReply = false;
      thread.label = "Explainer";
      thread.collapsibleState = vscode.CommentThreadCollapsibleState.Expanded;
      return thread;
    });
  }
}

function unrender(doc: ExplainedDocument): void {
  for (const t of doc.threads) t.dispose();
  doc.threads = [];
}
