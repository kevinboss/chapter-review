# chapter-review command and schema reference

Companion to `SKILL.md`, which is the procedure. This is the lookup: what each command takes, and what the manifest's fields mean.
Read the sections you need; `SKILL.md` links here at the points where they matter.

## The command

Resolve the command's *path* relative to `SKILL.md`. Nothing sets that path for you, no `$SKILL_DIR` is exported, so build the absolute path to the `chapter-review` file sitting next to it and use it verbatim.
**Invoke it as `node "<path>/chapter-review" <args>`.** That form works everywhere.
Calling the file directly (`"<path>/chapter-review" <args>`) also works on macOS and Linux when the executable bit survived checkout, but on Windows the shebang shim is never executable, so prefer the `node` form unconditionally rather than discovering the difference.

But run it with your **current directory inside the repo you're reviewing**: the command picks its manifest destination from `git rev-parse --absolute-git-dir` at the cwd, not from its own location.
In a nested-repo layout (a repo that contains another repo, like a `demo/` fixture) a cwd in the wrong worktree silently writes the manifest into the wrong `.git`.
`write` prints the path it wrote, so check it.
Requirements are `git` and `node` (22.18 or newer) on PATH.

### As MCP tools

`mcp.ts` next to `SKILL.md` serves the same commands as MCP tools over stdio.
Each tool call runs the command below and returns its output, with `isError` set when it exits non-zero, so everything in this file holds for the tools too.

| Tool | Command |
| --- | --- |
| `focus` | `focus` |
| `show` | `show` |
| `base_check` | `base-check [base] [--worktree open\|all]`, with `worktree` |
| `parked` | `parked [drop <name>]`, with `drop` |
| `write` | `write [file] [--dry-run]`, with the draft as `draft` (an object) or `file`, and `dry_run` |
| `repin` | `repin [--dry-run]`, with `dry_run` |
| `uncheck` | `uncheck --path [--hunk]` |
| `issue_add` | `issue add` |
| `issue_set` | `issue set <id>` |
| `issue_update` | `issue <action> <id>`, `action` being `resolve`, `reopen`, `verify`, `unverify` or `rm` |
| `issue_list` | `issue list` |

Every tool takes `repo`, the absolute path of the repository under review, and runs the command there.
The server's own working directory is wherever the agent was launched, so it never stands in for `repo`.
Flags become fields of the same name, with `--old-path` as `old_path`, `--chapter` as `chapter`, and `--hunk` as an object in the schema's spelling, `{ "oldStart": 7, "oldLines": 9, "newStart": 8, "newLines": 14 }`.
`--cause-path` and `--cause-hunk` travel together as `cause`, `{ "path": "b.txt", "hunk": { … } }`.
A relative `file` resolves against `repo`.
The server handles one call at a time, so its own calls can't race each other.

### write

`chapter-review write [file] [--dry-run]` — validate a **partition draft** (chapters + unassigned + meta, *no* `issues`) and install it. Reads the draft from `file` or stdin.

**How to run it.** Run it once with `--dry-run` first, then again without.
The dry run performs every check and prints the same report, opening `Would write …`, but installs nothing; a draft that passes it installs.
That is where you read the counts, the coverage verdict and what would carry forward, so you never have to derive any of it by hand.

**What it validates.** An invalid manifest is refused, never written.
It also refuses a draft describing a different tree, so a wrong-directory run cannot overwrite another repo's review: a draft is accepted when its `headSha` **is** the checked-out commit, or failing that when its `head` names a ref pointing at the checked-out commit.
On that second path, a `mergeBase` or `headSha` naming a commit this repo has never contained is a veto, because two unrelated projects are very often both on `main`.
`head` must be a real ref name: `HEAD`, `@` and their relatives (`HEAD^0`, `@{0}`) resolve to whatever tree you are standing in and so prove nothing.
Both SHAs may be stale (they get re-pinned) but must be commits this repo has; only `generatedAt` accepts a placeholder.
A repo with no resolvable `HEAD` (empty, unborn branch, or `HEAD` pointing at a deleted ref) is refused outright.

It refuses a chapter whose `buildsOn` names a chapter after it, and an explainer on a line its chapter's part of the diff does not show.

**What it preserves and re-pins.** It re-pins `headSha`, `mergeBase` and `generatedAt` to the working tree it observes, so a regenerated manifest matches live git and the extension stops flagging the review as out of date.
It also settles `round`, `fromSha` and `replayConflicts` the way `base-check` reported them, so a draft needs none of the three: when the head has not moved since the last write, the draft re-partitions the current round, and when it has, the draft is the next round, which must partition `fromSha..HEAD`.
To keep the current round at a moved head instead, run [`repin`](#repin).
`write` refuses an empty new round and points to `repin`.
Re-partitioning carries existing findings and the reviewer's checkmarks forward, pruning only entries whose path left the diff, so regeneration never loses review work.
A new round instead keeps the previous one under `rounds/<n>/` with its checkmarks and starts unticked, takes along every open finding on a file it changes (re-anchored onto the new round, lines moved with the code), and leaves the other findings where they were; the report says so in a `round <n>: …` line, and its opening sentence counts the chapter ids reused from earlier rounds instead of chapters kept or dropped, since a chapter the round leaves out lives on in its round. Every other write says which round it re-partitioned, or that it started round 1 on the whole branch.
The commits each round's diff is read from stay pinned under `refs/worktree/chapter-review/`, so a force-push cannot let gc take them.

**Worktree drafts.** A draft with `mode: "worktree"` reviews a snapshot of the working tree, with `headSha` and `fromSha` copied from `base-check --worktree`.
`write` takes the snapshot again and pins `headSha` to it, so a file edited since `base-check` shows up as a re-pinned `headSha` and usually as a coverage refusal.
It keeps `fromSha` when that is HEAD or the merge base and refuses anything else, since that is the only choice the draft makes.
A worktree review has one round: writing it again re-partitions it against the new snapshot, carrying its findings and checkmarks like any re-partition.
Its report says `a review of the working tree: the open changes alone` or `… the branch with its open changes`, and its pin line names the snapshot instead of HEAD.

**One review per checkout.** A write that displaces the installed review does not destroy it when it is a branch review.
That review moves with everything it holds, its pins included, to `<git-dir>/chapter-review-parked/<name>/`, named after its branch (`/` becomes `-`), and the report says `parked the review of <branch> …`.
A worktree review displaced by any write is dropped, since it is meant to be thrown away.
A branch write whose branch has a parked review brings it back first and goes on with it, a new round if the head moved, and says `brought back the review of <branch> parked earlier`.
So switching to another branch and back loses nothing, and neither does a worktree review in between.

**Reading the report.** The summary opens with `Wrote <n> chapters across <n> files (<n> claims)`.
A "claim" is one *enumerated hunk*, except that a whole-file entry (no `hunks` array) counts as exactly 1 however many hunks the diff holds for it; `unassigned` entries are claims too, and `files` counts distinct paths.
The preserved-counts clauses (chapters kept, issues preserved, pruned, checkmarks carried, checkmarks dropped) are appended to that sentence **only when non-zero**, so on a first write it carries no clauses at all; their absence means zero, not a missing line.
One clause among them is not a count: `dropped ch-N[, ch-M]` names the chapter ids the previous manifest had and this write does not, merged away or gone. The lines below it (the destination path, the coverage verdict, the `pinned to HEAD …` pin) always print.
Read "checkmarks carried" as rows that survived path-pruning, not as units that still read as reviewed (see SKILL.md's Regenerating section). It is not a signal to go unchecking things.
Two kinds of per-finding line follow, one per finding rather than counted: `followed rename <id>: <old path> -> <new path>` for a finding whose file moved, and `renumbered <old id> -> <new id> (<chapter>)` for one the new partition handed to another chapter. Relay the renumbered lines; the old id may be quoted somewhere the manifest can't reach.
A third block lists findings whose range no chapter claims any more, `<id>: <path> @@ …`, and needs a decision per finding rather than relaying: see SKILL.md's Regenerating section. A path claimed whole never appears there, since it has no ranges to miss.
Both fire for one finding when its file was renamed *and* its chapter changed, and both name the id it arrived with, so the pair reads as one event on one finding rather than two findings that happen to share a number.

### repin

`chapter-review repin [--dry-run]` moves the installed branch review's current round to HEAD without a draft and keeps its number, so a moved head does not start a new round.
It re-pins `headSha`, `mergeBase` and `fromSha`.
In round 1 `fromSha` becomes the merge base.
In a later round it becomes the round's own `fromSha` replayed onto the new merge base, so the round still holds only its own changes.
The partition stays as it was.
Only line numbers change.
Each claimed range moves to where its lines went, and explainers move with them.
Findings and checkmarks carry over as on any re-partition.
An explainer whose own line changed is dropped instead, and the report lists it as `<path>:<line>` with the line it had, followed by `(old side)` for a removed line.
Earlier rounds under `rounds/<n>/` stay as they are.
It validates like `write`, but it installs even when the partition no longer covers the diff and lists the gaps in the report.
The next `write` of the round requires full coverage again.
The report says `round <n> re-pinned` when the branch's changes are the same as at the old head, as after a rebase.
Otherwise it says `round <n> moved to the new head` and adds the `git diff` that shows the new commits alone.
That diff's starting commit stays pinned until the next `write`, `repin`, or `base-check`.
The report also lists open findings in the current round whose own line was edited or removed between the old head and HEAD.
It refuses a worktree review, a review of a branch other than the checked-out one, and a checkout with no review installed.
It does nothing when the review is already pinned to HEAD.

### issue

`chapter-review issue add --path P --severity S --note "…" [--line N] [--confidence suspected|verified] [--chapter ch-N] [--hunk oldStart,oldLines,newStart,newLines] [--old-path P]` — record a finding.
The id is assigned for you and the owning chapter is inferred from `--path`.
The finding is anchored in the latest round whose diff holds `--path`: usually the current one, but a file an earlier round changed and later rounds left alone is still reviewed in that earlier round, so its finding goes there, and the command says `(round <n>)`. Its `--line`, range and chapter are then that round's. A path no round holds is outside the diff, in the current round.
Ids are numbered per chapter (the schema's `id` gives the shape), which is what makes the number quotable off the extension's tree, where a chapter row reads `2 · <title>` and its findings `2.1`, `2.2`.
`--line` is the line of the file at the reviewed commit that the finding is about, and the extension opens the finding there.
In the diff it also pins the finding to the claimed range holding that line, which picks the owning chapter, so a finding about specific code needs `--line` and nothing else; given with `--hunk`, the line must lie inside that range.
A line no claimed range holds (an unchanged line of a changed file, or any line of a file claimed whole) is kept without a range.
On `write` the line moves with the code around it, and an open finding whose own line changed is listed, since the change may be the fix: "edited since" with the old and the new line, or "removed" with where the gap is, in which case a finding in the diff loses the line and anchors to its range, or to the whole file when it has none.
When the path lives in **one** chapter that's unambiguous; when it spans **several** (a hunk-split file), pass `--line` or `--hunk` to select the chapter that owns that part, or `--chapter` to name it outright, otherwise the command picks the first owner and warns you to disambiguate.
`--hunk` does two jobs and the warning only mentions the first: it picks the owning chapter *and* it is what pins the finding to that range.
Omit both `--line` and `--hunk` and the finding anchors to the whole file.
This second job works on a file claimed whole too: the partition enumerates no ranges there, but the file still has `@@` hunks, and one of them can anchor a finding about that whole range.
Two findings about different lines of one file need no `--hunk` to tell them apart: their lines already do.
`issue list` prints the line and the range each finding carries, so you can see which you got; a finding with no range shows none. A finding anchored in an earlier round says `round <n>` next to its chapter; one without it is in the current round.
A finding defaults to `confidence: suspected`; see SKILL.md step 8.
`--path` must name a path the manifest holds, in a chapter or in `unassigned`, unless it comes with `--line` (see [Findings outside the diff](#findings-outside-the-diff)); a path in neither place is refused, because without a line it anchors to nothing the reviewer can open.
Findings anchor to **chapters only**: `--chapter` takes `ch-<number>`, never `unassigned`.
It must also name a chapter whose `files` hold `--path`, and any one of them will do for a split path.
A chapter that holds none of the path is refused rather than stored: `chapterId` is read back off path(+hunk) on every `write`, so such a finding would be moved to the real owner and renumbered, in a line that looks exactly like one the branch caused.
With `--hunk`, the named chapter must claim that range too, not just the path: `ch-1 --hunk <a range ch-2 owns>` is the same doomed pairing one step finer, and until the next `write` corrects it the extension has a finding whose range its chapter does not claim, which it cannot place at all.
For a path split between a chapter and `unassigned`, the finding lands on the chapter-side owner (that split doesn't count as "spans several", so you get no ambiguity warning); a purely quarantined path has no owner, so the finding is recorded without a `chapterId` and the extension shows it outside any chapter.
Don't file findings against quarantined noise: if a lockfile hunk is worth a finding, it wasn't noise.
The command warns when you do it anyway (the path is quarantined, so the finding lands in the chapter-0 sequence) and records it regardless, the same way it warns about a duplicate.

#### Findings outside the diff

`chapter-review issue add --path P --line N [--cause-path P [--cause-hunk oldStart,oldLines,newStart,newLines]] --severity S --note "…"` — record a finding on a file the branch left wrong without changing it: a stale doc, a config, a caller it forgot.
`--line` is a 1-based line of the file at the reviewed commit (`headSha`), so copy it from `git show HEAD:<path>`.
A path no chapter or unassigned entry holds is what marks the finding as outside the diff, and such a finding needs `--line`; the file must exist at that commit, and `--hunk` or `--old-path` is refused there, since both describe a change.
`--cause-path` names the file in the diff whose change left this one wrong, and `--cause-hunk` the range of it, chosen exactly as `--hunk` would be.
The finding is filed under the chapter that owns the cause, so the reviewer meets it while reading the change that broke it; `--chapter` only chooses among the cause's owners.
Without a cause the finding has no chapter and counts in the chapter-0 sequence, so name one whenever the change behind it is in the diff.
`issue list` prints such a finding as `doc.md:3 (ch-2, outside the diff, caused by b.txt)`.

On `write`, a finding outside the diff is kept while its file exists at the new head and the branch still leaves it alone, and its chapter is read back off the cause, renumbering it like any other finding that changes chapter.
Once the branch changes the file (the author fixed the doc, say), the finding becomes an ordinary one on it, keeping its line, and `write` lists it under "outside the diff on a file the branch now changes": read the change, then `issue resolve` it or `issue set <id> --line` onto the line it is about.
A cause that leaves the diff is dropped and reported as `lost its cause`, leaving the finding with no chapter.

`chapter-review issue set <id> [flags]` / `resolve <id>` / `reopen <id>` / `verify <id>` / `unverify <id>` / `rm <id>` / `list` — revise findings in place.
`verify`/`unverify` flip a finding's confidence (shorthand for `set <id> --confidence …`). No need to re-send the manifest.
`set` takes the same flags as `add` and needs at least one of them, including `--status open|resolved` (what `resolve`/`reopen` are shorthand for); `issue --help` prints them all.
`--url` records where the finding went once it left the review, such as the pull request comment it was posted as. It takes an http or https URL, `--url ""` clears it, and the extension shows a button on the finding that opens the link. A finding posted to the pull request takes both in one call: `issue set <id> --url <link> --status resolved`.
A `--hunk` must name a real range, copied exactly: one of the ranges the partition claims for that path, or, when the path is claimed whole, one of that file's `@@` hunks in the diff.
`rm` retires the id rather than freeing it, so the next `add` never reuses a number you may already have quoted in a PR comment or report.
A `set` that moves a finding to another chapter (via `--chapter`, or via a `--path`/`--hunk` another chapter owns) renumbers it into that chapter's sequence and prints the new id, since the number counts there; the old one is retired too.
Reaching for `--hunk` to change chapters re-anchors the finding to that exact range as well, so the note can end up describing code the finding no longer points at; `set` says to check it. `--chapter` re-files without re-anchoring.

### uncheck

`chapter-review uncheck --path P [--hunk oldStart,oldLines,newStart,newLines]` — clear the reviewer's checkmark on a file (or one hunk) so it reads as unreviewed again.
It removes the matching unit from the checkmarks of the latest round whose diff holds the path, the same kind of direct edit as `issue resolve`; the extension unticks the box, and if the reviewer re-checks it the extension writes it back.
Use it on regeneration for a file whose bytes didn't change but whose correctness now depends on one that did, or mid-review to send the reviewer back to something.

### base-check

`chapter-review base-check [base] [--worktree open|all]` — report whether the review base is fresh before you diff against it, and which review round the next `write` makes.
It never fetches, and it changes neither the working tree nor any branch.
Prints JSON with an `action` (`ok` / `switch` / `fetch` / `unresolved`); SKILL.md step 1 acts on it.
Omit the base to let the command resolve the default branch (`origin/HEAD`, then `main`, then `master`), which is what step 1 does, or pass one to check that exact ref.

On `ok` only, since only then is the merge base settled, the JSON also carries `round`: `number`, `new` (false when the head has not moved since the last write, so the write re-partitions that round), `fromSha` and `diff` (the command whose output that round partitions), `replayConflicts` when there are any, and `chapters`, every chapter id the review has used with its latest title, the rounds it appears in and the files it held, for a new round to reuse.
When the merge base moved since the last round, `fromSha` is the previous head replayed onto the new merge base: a commit `base-check` creates and pins inside `.git`, with the same id however often it is asked.
While a worktree review or another branch's review is installed, `round` is computed against the review parked for this branch, which the next `write` brings back.

`openChanges` counts the files with uncommitted changes, untracked ones included and ignored ones not, and `branchCommits` the commits between the merge base and HEAD. SKILL.md step 1 decides the mode from both.
`installed` is `"branch"` or `"worktree"` for the review installed now, and absent when there is none.
`parked` lists the parked reviews, each with `name`, `head`, `round`, `openFindings` and `branchExists`, and is absent when there are none.

With `--worktree`, `round` describes a worktree review instead: `mode: "worktree"`, `number` 1, `fromSha` (HEAD for `open`, the merge base for `all`), `headSha`, the snapshot to review, and `diff`, which runs from `fromSha` to that snapshot rather than to HEAD.
The snapshot is a commit on top of HEAD holding the working tree as it is, untracked files included. It is built in a copy of the index, so neither the index nor any file changes, and the same tree yields the same id.
`new` is false only when a worktree review of this exact snapshot and `fromSha` is installed, and `chapters` then lists its ids.
For `open` the round is reported whatever the `action`, since the open changes do not depend on the base; `all` reports it on `ok` only, like a branch round.

**`action` is the only field that decides what you *do* about the base.**
The rest is diagnostic context you may still read and report; step 1's `ok` branch has you mention a skipped remote check, which is reporting a field, not branching on it: `base`, `baseSha`, `mergeBase`, `message` (a prose version of the verdict), `remoteReachable`, `remoteTip`, plus `unfetched` (a boolean, always present once the base resolved, `true` is what drives a `fetch` verdict) and `suggestedBase` / `suggestedMergeBase` / `ahead`.
Those three appear whenever a fresher local base exists, which is what a `switch` verdict is made of, but they can ride along on a `fetch` too when both conditions hold at once. Their presence is not the verdict; `action` is.
On `unresolved` you get only `action` and `message`, plus `base` when a base was named but didn't resolve (when none resolved at all, `base` is absent from the JSON).
`stale` is a convenience alias for `action !== "ok"` and cannot disagree with `action`; if you only read one field, read `action`.

### parked

`chapter-review parked` — print the parked reviews as JSON, the same list `base-check` carries as `parked`.
`chapter-review parked drop <name>` — delete one, its pins included.
A parked review comes back only through a write or a discard on its branch, so one whose `branchExists` is false waits forever; offer to drop those.

### focus and show

`chapter-review focus` — print what the reviewer is currently looking at.
`chapter-review show` — print the current manifest.

### Two rules that hold across all of them

Every mutating command validates the resulting manifest and refuses to write if it would be invalid, printing the errors. There is no separate validate step to remember.

**One writer per document, one agent at a time.** `chapters.json` is yours; `progress.json` and `focus.json` are the extension's.
That split is what lets you record a finding while the reviewer ticks a box without either of you losing the other's edit.
Within your half, run the commands **serially**: each one reads the manifest, changes one thing and writes it back, so two of your own invocations racing each other will drop one of the changes and both report success.
Nothing enforces this; sequential calls are the contract.

## Schema

**Read `chapters.schema.json` for the field semantics.** It ships next to `SKILL.md` and every field carries a `description`, so the shape of a draft, which keys are required, and when to omit `hunks` or a `note` are all answered there. `validate.ts` (also there) enforces it and wins if the two disagree; `example-chapters.json` is the worked illustration. Only what the schema cannot state is repeated here:

- **A `hunks` object and a `--hunk` flag are the same four numbers in two spellings.** The flag takes them as a bare comma-separated list in schema order, so `--hunk 7,9,8,14` names the range a draft spells `{ "oldStart": 7, "oldLines": 9, "newStart": 8, "newLines": 14 }`.
- **`issues` and `issueSeq` are the CLI's, not yours.** `chapter-review issue …` assigns ids, infers the owning chapter and preserves both across regeneration; `write` refuses a draft carrying `issues` at all. The durable anchor is `path` (+ `hunk`), so `chapterId` re-maps itself when a path moves chapters, and the id is renumbered with it: an id's chapter part must agree with its `chapterId`, and `validate.ts` refuses a manifest where it doesn't.
- **Chapter ids start at `ch-1`.** `ch-0` is refused: 0 is the issue sequence for findings no chapter owns, which is what `iss-0.N` and `issueSeq["0"]` refer to.
- **`mode`, `headSha` and `fromSha` of a worktree review come from `base-check --worktree`.** Copy them from its `round` into the draft; `round` itself stays out, as in every draft.
- **Earlier rounds are kept, not rewritten.** `<git-dir>/chapter-review/rounds/<n>/chapters.json` holds round n's partition, without findings, which all stay in the current manifest with their `round`; `rounds/<n>/progress.json` holds the checkmarks made in it. `show` prints the current round only.
- **Checkmarks are a separate document you never author**: `<git-dir>/chapter-review/progress.json`, owned by the extension, read by the CLI, and cleared only by `uncheck`. A unit reads as checked while its stored digest matches current content, which is what re-opens a file whose bytes moved and leaves an untouched one ticked.
