<h1 align="center">Chapter Review</h1>

<p align="center">
  Review a git branch as a series of logical <em>chapters</em> instead of one flat diff.
</p>

<p align="center">
  <a href="https://marketplace.visualstudio.com/items?itemName=kevinboss.chapter-review"><img src="https://vsmarketplacebadges.dev/version-short/kevinboss.chapter-review.svg" alt="VS Code Marketplace version"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-GPL--3.0-blue.svg" alt="License: GPL-3.0"></a>
</p>

Chapter Review displays a git branch as chapters that build on each other, in a dedicated side bar with chapter-scoped diffs and progress checkboxes.
Boxes in the diff explain lines that are hard to understand on their own and show the issues the agent found.
The extension reads a manifest stored inside `.git` and does not generate the manifest itself.
The companion `chapter-review` skill in Claude Code partitions the branch diff and writes that manifest while leaving your working tree clean.
Running the skill requires `git` and Node.js 22.18 or newer on `PATH`.

<!--
TODO(screenshot): add a hero screenshot or GIF of the Chapter Review side bar.
Suggested capture: the Chapters view expanded (chapters -> files -> hunks) next
to an open chapter-scoped diff, with a couple of hunks ticked so the progress
counter shows. Save it under extension/media/ (e.g. media/screenshot.png) and
reference it as:
![Chapter Review](media/screenshot.png)
Marketplace renders repo-relative image paths from the packaged README.
-->

## Usage

1. **Install the companion skill.**
   Run `Chapter Review: Install Skill` from the Command Palette and choose `~/.claude/skills/` for every repository or the current workspace.
   Restart Claude Code to load the skill.
2. **Generate chapters for the branch.**
   Open a git repository in VS Code and ask Claude Code to run the `chapter-review` skill on the current branch.
   The Chapters view refreshes automatically when the skill writes or updates the manifest.
3. **Inspect chapter-scoped diffs.**
   Open the Chapters view from the activity bar and expand a chapter.
   Click any file or hunk to open a diff containing only that chapter's changes, even when other chapters touch the same file.
   A file that several chapters change grows from one chapter to the next, with only the current step highlighted.
   A new or deleted file opens on its own.
   When several chapters share it, the lines of the current chapter are coloured.
4. **Read the boxes in the diff.**
   An explainer says what a line changes when the diff does not show it.
   An issue shows what the agent found on that line, with its severity and a button to resolve it.
   Two buttons in the diff's title bar hide and show each kind.
   VS Code opens its Comments panel when the first box appears. Set `"comments.openView": "never"` to keep it closed.
   Set `"comments.thread.experimental.style": "floating"` to show the boxes beside their line instead of between the lines.
5. **Track your progress.**
   Tick checkboxes on files and hunks as you review them.
   The view shows per-chapter counts and preserves checkmarks for unchanged hunks when the manifest is regenerated.

## License

GPL-3.0. See [LICENSE](LICENSE).
