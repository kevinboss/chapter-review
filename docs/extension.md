# Extension reference

The Chapter Review extension renders `<git-dir>/chapter-review/chapters.json` as
a reviewable tree in its own side bar. The extension is the review surface; it
does not generate the manifest itself, and questions about the branch still go
to your coding agent in its terminal.

If the Chapters view says "No chapter manifest found", the `chapter-review`
skill has not generated a manifest for the open repository yet.

## Chapters view

The Chapters view lives in its own activity-bar container and lists chapters,
files, and hunks, with an Unassigned bucket for quarantined noise (lockfiles,
generated code, and autoformat hunks). A tree/list toggle switches how files
appear inside a chapter, mirroring the native git views.

Rows are numbered: a chapter reads `2 · <title>` and its findings read `2.1`,
`2.2` because findings are numbered inside their chapter. Refer to "chapter 2"
or "2.1" in your coding agent instead of pasting a title; the skill resolves
them to `ch-2` and `iss-2.1`. The full id appears in the row's tooltip, together
with what the chapter is about and which earlier chapters it builds on.

Selecting any row updates the focus pointer so your next question to the agent
targets what you are looking at.

## Chapter-scoped diffs

Clicking a file or hunk opens a diff showing only that chapter's changes, even
when other chapters touch the same file. The cursor lands on the first changed
line. Diffs follow the style of the native git history view.

When several chapters change one file, each diff starts from what the earlier chapters left.
You see the file grow from chapter to chapter, and only the current chapter's changes are highlighted.
A new file can be split the same way.

## Boxes in the diff

Two kinds of boxes appear under the lines of a diff:

- **Explainer**: says what a line changes when the diff does not show it.
  Explainers describe the change and never judge it.
- **Issue**: a [finding](#findings) of the agent, under the line it is about.
  Its title carries the number from the tree (`Issue 2.1`).
  The line below shows the severity, with the icon from the tree in its color, and whether the finding was verified.
  The border and the icon beside the line stand out while the issue is open.

The check mark on an issue's box resolves it, the same as ticking it in the tree.
A resolved issue closes to its icon beside the line, and its box has a button to reopen it.

A finding without a line sits under the first change of its range, and one about a whole file sits at the top.

Clicking the icon beside a line closes or opens its box, and `Alt+F9` jumps to the next one.
Two buttons in the diff's title bar hide and show all explainers and all issues.

A box about a removed line or a deleted file sits on the left side of the diff, so it shows only in the side-by-side view.

The boxes are VS Code comments, so two VS Code settings change how they behave:

- `"comments.thread.experimental.style": "floating"` shows them as small windows beside their line instead of between the lines.
  You can drag and resize them.
  This setting is experimental in VS Code, so it can change or disappear.
- `"comments.openView": "never"` keeps the Comments panel from opening when the first box appears.

Both also apply to other extensions that show comments, such as GitHub Pull Requests.

## Review progress

Files and hunks carry native checkboxes. Progress tracks reviewed content so
checkmarks survive manifest regeneration for unchanged hunks. Ticking a chapter,
a folder, or the Unassigned root completes every file beneath it in one step.
The view shows per-chapter counts and an overall "N of M reviewed" summary.

## Findings

Findings the agent records while you read sit inside the chapter they concern,
pinned to a whole file, a hunk, or specific lines. Each finding carries a
checkbox: ticking it marks the finding resolved and writes that status back to
the manifest for the skill to read.
The diff shows each finding as a [box](#boxes-in-the-diff) on its line.

Clicking a finding opens its chapter's diff on the line the finding names, or on
its range's first change when no line is set. A finding on a file the branch
left wrong without changing it (such as a stale doc or a forgotten caller) sits
under the chapter of the change that caused it and reads "outside the diff".
Clicking it opens that file as it stands at the reviewed commit on the finding's
line.

## Review rounds

When the author pushes fixes and you run the skill again, the new round holds
only what changed since the previous one in a drawer of its own above earlier
rounds. Earlier rounds stay open with their checkmarks intact.

A round's diff runs from the previous round's head, replayed onto the new base
when the author rebased, so you read only the fixups rather than the whole
branch again. Each file row in a later round also offers the whole-branch diff
next to it. Open findings on files the fixups touched carry into the new round
and move with the code they point at.

## Uncommitted changes

The skill can also review uncommitted changes before you commit, either on their
own or combined with the branch's commits. It snapshots the working tree inside
`.git` so you can edit files while the review stays stable, parks any active
branch review, and restores it when you discard the working-tree review.

## Refresh and staleness

The view auto-refreshes whenever the skill regenerates the manifest. Staleness
detection flags when the branch has moved past the commit the chapters were
generated against, so you know when to regenerate the manifest.

## Known limitations

- Staleness is detected at the branch level (the recorded head moved). It does
not yet recompute which individual hunks changed, so a stale manifest is flagged
rather than partially updated.
- Multi-root workspaces: only the first folder is considered.
