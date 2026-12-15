# Changelog

All notable changes to the Chapter Review extension are documented here. The
format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and the
project uses [semantic versioning](https://semver.org/spec/v2.0.0.html).

## [0.20.0] - 2026-12-15

### Added
- `repin` moves a review round to HEAD after a rebase or after commits pushed mid-review. The round keeps its chapters, and findings and checkmarks stay on their lines, so "Review may be out of date" goes away without an empty new round.

### Changed
- A new icon: a Fluent UI glyph on a flat tile, and the Fluent outline glyph in the activity bar. The extension includes the Fluent licence notice.
- The extension is licensed under GPL-3.0-or-later.

### Fixed
- `write --dry-run` and `repin --dry-run` no longer replace an unreadable `progress.json`. They warn that a real write would replace the file or lose its checkmarks.

## [0.18.0] - 2026-12-02

### Added
- A finding can link to where it was posted, such as its pull request comment. A linked finding shows a button that opens the link, and its tooltip offers the link too.
- When walking the findings, the skill can post one to the branch's pull request on GitHub, GitLab, Azure DevOps or Bitbucket, then record the link and resolve the finding.

### Changed
- The skill files a test change that only follows new wiring under the tests chapter, and takes the base branch straight from `base-check`.

## [0.16.2] - 2026-11-26

### Changed
- Shortened the Marketplace page to what Chapter Review is and how to use it, with the license at the bottom. The full feature reference stays in the repository's docs.

## [0.16.1] - 2026-11-26

### Changed
- Shorter Marketplace page: what Chapter Review does, how to install the skill and how to start a review. The full feature list and limitations moved to the repository's docs.

## [0.16.0] - 2026-11-11

### Added
- Review uncommitted changes. `/chapter-review` can split the open changes in the working tree into chapters without committing them first.
  The review reads a snapshot kept inside `.git`, so fixing findings in the real files does not move it. It is meant to be thrown away once the findings are fixed, so it gets one round and no history.
- The Chapters view shows a working-tree review as the snapshot it reads, with a row counting the files edited since, refreshed on save.
- A branch review displaced by a working-tree review is parked under its branch name instead of replaced, and comes back when the working-tree review is discarded. `chapter-review parked` lists and drops parked reviews.

### Changed
- `/chapter-review` picks between the branch's commits and the open changes on its own when only one of them exists or the conversation makes the choice clear. `/chapter-review open`, `branch` or `all` picks it directly. It asks only when nothing settles it.

## [0.14.0] - 2026-10-26

### Added
- Review rounds. When the author pushes fixes after you reviewed, the next `write` starts a new round holding only what changed since your last look, instead of reopening every changed file against the whole branch.
  Each round is a drawer of its own in the Chapters view: the current one opens, earlier ones close and keep their checkmarks.
  A file in a fixup round diffs from where that round started, and an inline button switches to the whole-branch diff.
  When the author also rebased, the old head is replayed onto the new base so the base's own changes stay out of the round. Files that conflict in the replay keep their old version and are named.
  Open findings on files the round changes move into it with their lines carried along. The rest stay in the round they were raised in.
  The commits each round reads are pinned so a force-push does not let git collect them, and "Discard Review" releases those pins.
- A finding inside the diff can point at a single line.
  Before, it could only anchor to a whole hunk, so clicking it landed on the hunk's first change, in an added file always line 1.
  `--line` now works for any file at the reviewed commit, and when the code moves, `write` carries each finding's line along and reports findings whose line was edited or removed.

### Changed
- The manifest format is version 2. A manifest from before rounds shows as one line in the view saying it is outdated, instead of an error toast on every window open. The next `write` replaces it.
- The Chapters view fills in seconds on a large branch. A branch of 1,212 files took about eight minutes before anything showed.
  The tree paints as soon as the manifest is read, and checkboxes follow once the file digests are in.
- A burst of CLI writes, such as a `write` followed by dozens of `issue add`, ends in one reload of the final state. It used to queue reloads that only Reload Window could stop.

### Fixed
- `--line` on a file over 1 MiB was refused as "does not exist". The same limit left a finding's line unmoved without a word during `write` on a large file.
- `--line` near the end of a file with trailing blank lines was refused, because the file was trimmed before the check.
- A git failure while checking a finding's line is no longer reported as a missing file.
- "No chapter manifest found" no longer flashes while the first load is still running.

## [0.12.0] - 2026-10-19

### Added
- The skill ships an MCP server, `mcp.ts`, offering its commands as typed tools.
  The agent passes the repository and the draft as fields instead of assembling a `node <path>/chapter-review` line, and the server runs one call at a time.
- Installing or updating the skill also registers that server with Claude Code: at user scope for a user install, at local scope for a workspace install, so no committed `.mcp.json` is touched.
  Without the `claude` command on PATH the skill still installs, and the notification offers the command to copy.
- Findings on a file the branch left wrong without changing it, such as a stale doc or a forgotten caller.
  `issue add --path <file> --line <n> --cause-path <changed file>` records one on the stale file itself, filed under the chapter of the change that caused it.
  The row says "outside the diff", and clicking it opens the file as reviewed, on that line.
  These used to be anchored on the changed file with the real location only in the note, so clicking one opened code it was not about.

### Changed
- The skill paces a review one chapter at a time: you read a chapter's code first and discuss its findings afterwards.
  The handover gives only the number of findings per chapter, since findings shown up front shape how the code gets read.
  A finding raised while reading that belongs to a chapter you already finished is taken up at the end of the current one, so it still gets discussed.

## [0.10.0] - 2026-09-08

### Added
- "Discard Review" in the Chapters view removes the whole protocol directory,
  which used to mean deleting files under `.git` by hand. Confirmed with a
  modal naming how many findings and checkmarks are at stake, since nothing
  here is recoverable afterwards.
- Chapter rows and finding rows show their numbers, so there is something to
  quote back at the agent.

### Changed
- Finding ids read `iss-<chapter>.<n>` instead of a branch-wide counter, so an
  id says where the finding sits rather than how many came before it. A finding
  that moves to another chapter takes a new number and `write` prints the
  mapping. Old `iss-N` ids no longer validate: regenerate the manifest.
- A finding carries one problem, not two. Two problems in one note share a
  single severity, so the lesser one arrives inflated and one `issue resolve`
  closes both or neither.
- `write` now reports findings whose hunk left the diff, which is what an
  author fixing exactly that hunk produces. Reported rather than resolved:
  whether the finding still stands needs the diff in front of you.

### Fixed
- Clicking a finding lands on its changed line rather than three lines of
  context above it. The same finding used to read right or wrong depending on
  how its file happened to be partitioned.
- A finding whose coordinates drifted through a partition rewrite resolves onto
  the range covering them, instead of opening the file at line 1 as if the
  finding were there.
- `issue add` and `issue set` refuse a chapter that does not hold the finding's
  path, or a range another chapter owns. Both cases used to be undone silently
  by the next `write`, behind a `renumbered` line that looked like the branch
  had moved.
- A row's tooltip stays open when the pointer reaches it, so a finding's note
  can be read without holding the mouse still.

## [0.8.1] - 2026-08-03

### Fixed
- The logo at the top of the Marketplace page. Relative image paths in this
  README were rewritten to the repository root rather than to the `extension/`
  directory the files live in, so the page requested an image that was not
  there. The icon beside the extension name was never affected, since that one
  is read from inside the package rather than fetched.

## [0.8.0] - 2026-08-03

### Added
- Pre-release channel. Every push to `main` now publishes a pre-release build,
  reachable from "Switch to Pre-Release Version" on the extension's Marketplace
  page. Stable releases use even minor versions and pre-releases the next odd
  one, so the two channels never collide on a version number.
- A warning row when the worktree has uncommitted changes, so it is clear that
  the chapters render the last commit rather than what is currently on disk.
- Review findings carry a confidence, `suspected` or `verified`. A first-pass
  note now reads as something to check before relying on, not as settled.
- `chapter-review uncheck` clears the checkmark on a file or hunk, to send the
  reviewer back to something whose own bytes did not change.
- `chapter-review write --dry-run` runs every check and prints the same report
  as a real write, installing nothing.
- A finding can be pinned to a hunk of a file the partition claims whole, so two
  findings on the same file stay distinguishable.

### Changed
- Review progress lives in its own `progress.json` beside the manifest. The
  agent owns `chapters.json` and the extension owns progress, so neither side's
  writes can drop the other's.
- A checkmark on an unchanged file now survives a regeneration that splits that
  file into hunks. The tick used to be discarded even though the content matched.
- The prompt to update the installed skill compares content rather than version
  numbers, so it fires when your copy actually differs from the bundled one.
- The skill's command reference moved to `COMMANDS.md`, leaving `SKILL.md` for
  the partitioning guidance.

### Fixed
- `chapter-review write` refuses a partition the diff contradicts: an unclaimed
  file or hunk, a range the diff does not have, a path outside the diff, or a
  status git disagrees with. It names every offender instead of installing a
  manifest that renders against the wrong lines.
- Regenerating a manifest no longer loses recorded findings or checkmarks.
- The published `.vsix` no longer carries compiled test output.

## [0.7.3] - 2026-07-17

### Added
- Chapter generation now checks that the review base is fresh before diffing. A
  stale base (an unfetched `origin/main`, or a local `main` behind it) used to
  push the merge base back to an old fork point and fill the review with commits
  already merged to main. It now switches to a fresher local base automatically,
  or asks before fetching when only the remote is behind.

## [0.7.2] - 2026-07-16

### Fixed
- The "Review may be out of date" banner now clears when the manifest is
  regenerated in place, instead of lingering after the chapters were rebuilt
  against the current commit.

## [0.7.1] - 2026-07-15

### Fixed
- Marketplace listing: backfilled the 0.7.0 changelog entry, which was missing
  when 0.7.0 was first published.

## [0.7.0] - 2026-07-15

### Changed
- Review progress is tracked by each hunk's content digest instead of its
  position in the diff, so completed hunks stay completed when other hunks are
  added, removed, or shift around them.

## [0.6.0] - 2026-07-13

### Changed
- Container rows (chapter, folder, Unassigned) now carry a checkbox that
  completes every file review unit beneath them in one step.
- Issues carry a checkbox too: ticking one marks it resolved and writes the
  status back to the manifest, so completing a finding works like completing a
  file. Chapter and issue completion are tracked independently.

### Removed
- The separate inline "resolve issue" action, now that issues use the checkbox.

## [0.5.0] - 2026-07-07

### Added
- Stale-review detection: the Chapters view flags when the branch has moved past
  the commit its chapters were generated against, with the reason and the fix in
  the tooltip. Re-checks live on commit, amend, rebase or checkout.

## [0.4.0] - 2026-07-06

### Added
- Open the working file from a chapter-scoped diff via an editor-title button.

### Changed
- The install/update skill action reflects the installed state (semver-aware)
  and hides when the bundled skill is already current.
- Refactored the extension into focused modules.

### Fixed
- chapter-review skill friction: a working-directory footgun, a spurious
  `--hunk` warning, and `generatedAt` precision.

## [0.3.0] - 2026-07-06

### Changed
- The skill now talks to the extension through the `chapter-review` command
  instead of hand-editing `chapters.json`. Findings are managed granularly and
  preserved across manifest regeneration.

## [0.2.1] - 2026-07-03

### Changed
- The bundled skill's version is stamped from the extension version.

## [0.2.0] - 2026-07-03

### Added
- Review issues and focus-driven follow-up.
- A dedicated activity-bar icon.

## [0.1.0] - 2026-07-03

### Added
- Initial release: the **Chapters** view (chapters → files → hunks) with an
  Unassigned bucket, chapter-scoped diffs, per-hunk review progress, and a
  tree/list toggle.
- Skill installer: the extension bundles the chapter-review skill and installs
  it into your coding agent, consent-gated.

[0.20.0]: https://github.com/kevinboss/chapter-review/releases/tag/v0.20.0
[0.18.0]: https://github.com/kevinboss/chapter-review/releases/tag/v0.18.0
[0.16.2]: https://github.com/kevinboss/chapter-review/releases/tag/v0.16.2
[0.16.1]: https://github.com/kevinboss/chapter-review/releases/tag/v0.16.1
[0.16.0]: https://github.com/kevinboss/chapter-review/releases/tag/v0.16.0
[0.14.0]: https://github.com/kevinboss/chapter-review/releases/tag/v0.14.0
[0.12.0]: https://github.com/kevinboss/chapter-review/releases/tag/v0.12.0
[0.10.0]: https://github.com/kevinboss/chapter-review/releases/tag/v0.10.0
[0.8.1]: https://github.com/kevinboss/chapter-review/releases/tag/v0.8.1
[0.8.0]: https://github.com/kevinboss/chapter-review/releases/tag/v0.8.0
[0.7.3]: https://github.com/kevinboss/chapter-review/releases/tag/v0.7.3
[0.7.2]: https://github.com/kevinboss/chapter-review/releases/tag/v0.7.2
[0.7.1]: https://github.com/kevinboss/chapter-review/releases/tag/v0.7.1
[0.7.0]: https://github.com/kevinboss/chapter-review/releases/tag/v0.7.0
[0.6.0]: https://github.com/kevinboss/chapter-review/releases/tag/v0.6.0
[0.5.0]: https://github.com/kevinboss/chapter-review/releases/tag/v0.5.0
[0.4.0]: https://github.com/kevinboss/chapter-review/releases/tag/v0.4.0
[0.3.0]: https://github.com/kevinboss/chapter-review/releases/tag/v0.3.0
[0.2.1]: https://github.com/kevinboss/chapter-review/releases/tag/v0.2.1
[0.2.0]: https://github.com/kevinboss/chapter-review/releases/tag/v0.2.0
[0.1.0]: https://github.com/kevinboss/chapter-review/releases/tag/v0.1.0
