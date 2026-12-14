# chapter-review

## Commits

- Commit messages follow the `commit` skill (Conventional Commits).
- Scopes (omit the scope when a change spans many areas):
  - `skill`: the chapter-review skill, its CLI and the chapters schema.
  - `extension`: the VS Code extension in `extension/`.
  - `demo`: the demo repository, its fixtures and the demo skill.
- Enable `.githooks/pre-commit` once per clone with `git config core.hooksPath .githooks`, and run `npm ci` before committing. The hook lints the staged TypeScript with Oxlint and applies its fixes, but only checks files that also have unstaged changes. CI runs the same lint.

## Releases

- Releases follow the `release` skill.
- The publishing lanes are described under "CI and releases" in [CONTRIBUTING.md](CONTRIBUTING.md).
- The version lives in `extension/package.json` and its lock file.
  Set it with `npm version <X.Y.Z> --no-git-tag-version` in `extension/`.
- Stable releases use even minors only, because odd minors belong to the pre-release lane.
  After `0.8.x` the next feature release is `0.10.0`, never `0.9.0`, and patches within an even minor are unrestricted.
- Every release adds a `## [X.Y.Z] - YYYY-MM-DD` section at the top of `extension/CHANGELOG.md`, plus its `[X.Y.Z]:` link to the GitHub release at the bottom.
  The Marketplace shows this file, and `release.yml` fails a tag without the section.
- Before tagging, run `npm test` at the root and `npm ci && npm run compile && npm test` in `extension/`.
  `release.yml` runs the checks of `ci.yml`, the extension host suite included, before either lane publishes, so a tag on a failing commit publishes nothing.
- The tag push alone starts the `release` job of `release.yml`, which creates the GitHub release with the `.vsix` and `chapter-review-skill.zip` and publishes that same `.vsix` to the Marketplace.
- The `pre-release` job of `release.yml` skips tagged commits and commits that change the version, so a release commit publishes no pre-release.
  Keep both checks: the version check still holds when the commit and the tag are pushed separately.
- Marketplace publishing uses the `VSCE_PAT` secret, an Azure DevOps token scoped to Marketplace > Manage.
  When it expires the publish step fails while the GitHub release still succeeds: renew the token and run `gh secret set VSCE_PAT`.
