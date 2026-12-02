// Row tooltips. The marker assertions are the point of this file: without it the
// tooltips still render correctly and silently go back to being dismissed the
// moment the pointer reaches them, which no other test would catch.

import * as assert from "node:assert/strict";
import * as vscode from "vscode";
import type { Issue } from "../../model";
import { chapterTooltip, fileTooltip, issueTooltip, textTooltip } from "../../tooltips";

/**
 * The style regex VS Code's markdown sanitizer applies to a span, transcribed
 * from its hover renderer. A chip that fails it loses the whole attribute and
 * renders unstyled, which no other assertion here would notice.
 */
const SPAN_STYLE =
  /^(color:(#[0-9a-fA-F]+|var\(--vscode(-[a-zA-Z0-9]+)+\));)?(background-color:(#[0-9a-fA-F]+|var\(--vscode(-[a-zA-Z0-9]+)+\));)?(border-radius:[0-9]+px;)?$/;

/** What core looks for before it agrees to leave a hover open. */
const KEPT_OPEN = /(\]\(|<\/a>)/;

const FINDING: Issue = {
  id: "iss-1.1",
  round: 1,
  path: "src/a.txt",
  chapterId: "ch-1",
  severity: "critical",
  note: "L2 loses the guard",
  confidence: "verified",
};

suite("row tooltips", () => {
  test("every kind survives the pointer entering it", () => {
    const all: vscode.MarkdownString[] = [
      issueTooltip(FINDING, false),
      chapterTooltip("ch-1", "edits a"),
      chapterTooltip("ch-1"),
      fileTooltip("old.txt", "renamed"),
      fileTooltip(undefined, "a note"),
      textTooltip("plain prose"),
    ];
    for (const md of all) {
      assert.match(md.value, KEPT_OPEN, `no keep-open marker in: ${md.value}`);
      assert.match(md.value, /<!-- \]\( -->$/, "the marker stays last");
    }
  });

  test("the severity chip survives the sanitizer", () => {
    const style = /<span style="([^"]+)"/.exec(issueTooltip(FINDING, false).value)?.[1];
    assert.ok(style, "the chip should carry an inline style");
    assert.match(style, SPAN_STYLE);
    assert.equal(issueTooltip(FINDING, false).supportHtml, true, "the chip is a span");
  });

  test("a finding tooltip carries the note and the path the row omits", () => {
    const { value } = issueTooltip(FINDING, false);
    assert.match(value, /L2 loses the guard/);
    assert.match(value, /`src\/a\.txt`/);
    assert.match(value, /CRITICAL/);
    assert.match(value, /verified/);
  });

  test("a finding outside the diff shows its line and its cause", () => {
    const { value } = issueTooltip({ ...FINDING, line: 89, cause: { path: "src/b.txt" } }, true);
    assert.match(value, /`src\/a\.txt:89` · outside the diff/);
    assert.match(value, /caused by `src\/b\.txt`/);
  });

  test("a finding in the diff shows its line without calling it outside", () => {
    const { value } = issueTooltip({ ...FINDING, line: 12 }, false);
    assert.match(value, /`src\/a\.txt:12`/);
    assert.doesNotMatch(value, /outside the diff/);
  });

  test("a resolved finding says so", () => {
    assert.match(issueTooltip({ ...FINDING, status: "resolved" }, false).value, /resolved/);
  });

  test("html in a note is escaped, not rendered", () => {
    assert.match(issueTooltip({ ...FINDING, note: "<img src=x>" }, false).value, /&lt;img src=x&gt;/);
  });

  test("no tooltip can run a command", () => {
    // A note that happens to contain a command URI must not become an action.
    const { value, isTrusted } = issueTooltip(FINDING, false);
    assert.ok(!value.includes("](command:"));
    assert.notEqual(isTrusted, true);
  });

  test("a linked finding offers its link", () => {
    const url = "https://github.com/o/r/pull/7#discussion_r1";
    const { value } = issueTooltip({ ...FINDING, url }, false);
    assert.match(value, /\[Open link\]\(<https:\/\/github\.com\/o\/r\/pull\/7#discussion_r1>\)/);
    assert.match(value, /<!-- \]\( -->$/, "the marker stays last");
  });

  test("a link that is not http or https is left out", () => {
    for (const url of ["command:workbench.action.quit", "file:///etc/passwd", "not a url"]) {
      assert.doesNotMatch(issueTooltip({ ...FINDING, url }, false).value, /Open link/, url);
    }
  });
});
