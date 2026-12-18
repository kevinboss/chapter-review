import * as vscode from "vscode";

export type ShadeKind = "added" | "removed";

interface Shade {
  kind: ShadeKind;
  ranges: vscode.Range[];
}

/**
 * Colours the lines a chapter changes in a file the review shows without a diff,
 * in the diff editor's own colours. Kept per document, so an editor that comes
 * back into view is painted again.
 */
export class ChangeShading implements vscode.Disposable {
  private readonly types: Record<ShadeKind, vscode.TextEditorDecorationType> = {
    added: decorationType("diffEditor.insertedLineBackground", "editorOverviewRuler.addedForeground"),
    removed: decorationType("diffEditor.removedLineBackground", "editorOverviewRuler.deletedForeground"),
  };
  private readonly shades = new Map<string, Shade>();
  private readonly subscription = vscode.window.onDidChangeVisibleTextEditors((editors) => {
    for (const editor of editors) this.paint(editor);
  });

  /** Replaces the shaded lines of one document. 1-based, inclusive. */
  set(uri: vscode.Uri, kind: ShadeKind, spans: { first: number; last: number }[]): void {
    const key = uri.toString();
    if (spans.length === 0) {
      this.shades.delete(key);
    } else {
      this.shades.set(key, {
        kind,
        ranges: spans.map((s) => new vscode.Range(s.first - 1, 0, s.last - 1, 0)),
      });
    }
    for (const editor of vscode.window.visibleTextEditors) {
      if (editor.document.uri.toString() === key) this.paint(editor);
    }
  }

  /** The shaded lines of a document, 0-based. */
  linesOf(uri: vscode.Uri): { kind: ShadeKind; lines: [number, number][] } | undefined {
    const shade = this.shades.get(uri.toString());
    return shade && { kind: shade.kind, lines: shade.ranges.map((r) => [r.start.line, r.end.line]) };
  }

  clear(): void {
    this.shades.clear();
    for (const editor of vscode.window.visibleTextEditors) this.paint(editor);
  }

  dispose(): void {
    this.subscription.dispose();
    for (const type of Object.values(this.types)) type.dispose();
  }

  private paint(editor: vscode.TextEditor): void {
    const shade = this.shades.get(editor.document.uri.toString());
    for (const kind of ["added", "removed"] as const) {
      editor.setDecorations(this.types[kind], shade?.kind === kind ? shade.ranges : []);
    }
  }
}

function decorationType(background: string, ruler: string): vscode.TextEditorDecorationType {
  return vscode.window.createTextEditorDecorationType({
    isWholeLine: true,
    backgroundColor: new vscode.ThemeColor(background),
    overviewRulerColor: new vscode.ThemeColor(ruler),
    overviewRulerLane: vscode.OverviewRulerLane.Left,
  });
}
