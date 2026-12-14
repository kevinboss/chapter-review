# Contributing

## Prerequisites

Install [Git](https://git-scm.com/doc), [Node.js](https://nodejs.org/en/docs)
(see [.nvmrc](.nvmrc); the skill requires 22.18 or newer), and
[VS Code](https://code.visualstudio.com/docs).

## Building and testing

Install both root and extension dependencies first. Root lint and type-check
inspect `extension/src` and need `extension/node_modules` installed.

```bash
npm install
npm --prefix extension install
npm run lint
npm run typecheck
npm test
npm --prefix extension run build
npm --prefix extension test
```

To run the VS Code extension host test suite inside Electron:

```bash
npm --prefix extension run test:host
```

To package a `.vsix` archive via `vsce`:

```bash
npm --prefix extension run package
```

## Running the extension locally

Run `npm install && npm run compile` (or `npm run build` to also bundle the
skill) in `extension/` once, then press F5 in VS Code. Two launch targets are
defined in `.vscode/launch.json`:

- `Run Extension (C# demo)` — run `npm run demo` first to build `demo/`, a
throwaway git repo from `demo-fixtures/{before,after}` (an order-service branch
that swaps email for a queue, renames a helper, updates tests, and bumps xunit).
Generating its manifest is the skill's job: run the `chapter-review` skill
against `demo/` (the skill's end-to-end test), or run
`npm run demo -- --manifest` for the scripted reference. Then open the
Chapter Review side bar and select Chapters.
- `Run Extension` — opens this repo itself, showing whatever review its
`.git/chapter-review/` holds.

## Repository layout

- `.claude/skills/chapter-review/`: the Claude Code skill, its `chapter-review` CLI and MCP server, and the manifest schema.
  It runs from its own folder with nothing to install.
  [SKILL.md](.claude/skills/chapter-review/SKILL.md) and [COMMANDS.md](.claude/skills/chapter-review/COMMANDS.md) describe it.
- `.claude/skills/demo/`: the `/demo` skill, which rebuilds the demo and opens it in the extension (see [Running the extension locally](#running-the-extension-locally)).
- `extension/`: the VS Code extension that shows `chapters.json` and tracks review progress.
- `scripts/`: the demo builder and the version guard (see [Running the extension locally](#running-the-extension-locally) and [Releases](#releases)).
- `test/`: the `node:test` suites for the CLI, the MCP server, the validator and the version guard.
- `demo-fixtures/`: the before and after trees the demo repo is built from.
- `lint/`: the Oxlint plugin with the house rules, loaded by `.oxlintrc.json`.

## Releases

The skill runs from its own folder with nothing to install. The extension is
packaged as a `.vsix` via `vsce`.

CI runs lint, the type-check, the tests, and a portability check that the skill runs without `node_modules`, then builds and tests the extension (unit tests, extension host tests, and `.vsix` skill verification).
Pull requests run these checks in `ci.yml`.
Pushes to `main` and tags run `release.yml`, which runs the same checks before it publishes anything.

A push to `main` publishes a pre-release to the Marketplace.
Tagging `vX.Y.Z` (see Releases in `CLAUDE.md`) publishes the `.vsix` and `chapter-review-skill.zip` to a GitHub Release, and the same `.vsix` to the Marketplace as a stable release.
Each lane has its own concurrency group, so a pre-release never replaces a stable release that is waiting to publish.

Both publishing lanes run `scripts/publish-version.ts`. It refuses a version
that is already published or out of lane (stable releases use even minors;
pre-releases use odd minors), and one that is behind a version this repo has
already tagged.

## Pull requests

Keep each pull request to one topic.
Run the lint, the type check and the tests from [Building and testing](#building-and-testing) before you open it, since CI runs the same checks on every pull request.
Enable the pre-commit hook once per clone with `git config core.hooksPath .githooks`: it lints the staged TypeScript and applies Oxlint's fixes.
