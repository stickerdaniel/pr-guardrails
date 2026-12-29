# PR Guardrails

Pull request checks for GitHub Actions: titles, changelog fragments and release notes.

[![release](https://img.shields.io/github/v/release/stickerdaniel/pr-guardrails?sort=semver)](https://github.com/stickerdaniel/pr-guardrails/releases/latest)
[![ci](https://github.com/stickerdaniel/pr-guardrails/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/stickerdaniel/pr-guardrails/actions/workflows/ci.yml?query=branch%3Amain)
[![license Apache-2.0](https://img.shields.io/badge/license-Apache--2.0-blue)](LICENSE)

One action, one `check` input per job. Pin it to a release commit.

| `check` | Fails when |
| --- | --- |
| `metadata` | The title is not a conventional commit, the title or body is not English, or a `fix` body lacks a `Regression guard:` line |
| `labels` | Never; it sets the label that matches the title type |
| `rendered-media` | A change to a rendered file has no before and after images in the body |
| `fragment` | A `feat`, `fix` or breaking PR has no changelog fragment, or one over 90 characters |
| `release-notes` | The changelog has no clean section for the release |
| `next-version` | A pending file is not a fragment, or the requested version is not higher than the last one |
| `release-pr-body` | The changelog has no section for the new version |
| `release-comment` | The release is missing or over 7 days old, more than 50 comments are due, or a comment could not be posted |
| `verdict` | A required job did not succeed |
| `workflow-lint` | A workflow fails actionlint, or a privileged job can run pull request code or text |

## Pull request checks

```yaml
name: PR checks
on:
  pull_request_target:
    types: [opened, edited, reopened, synchronize]
permissions:
  pull-requests: read
jobs:
  metadata:
    runs-on: ubuntu-latest
    steps:
      - uses: stickerdaniel/pr-guardrails@<commit-sha> # v1.4.0
        with:
          check: metadata
```

Run `labels` in its own job with `pull-requests: write`. The [action file](action.yml) lists every input.

## Changelog fragments

A `feat`, `fix` or breaking PR adds `changelog.d/<PR number>.<type>.md` with one sentence of at most 90 characters.

<details>
<summary><strong>Workflow</strong></summary>

```yaml
on:
  pull_request:
    types: [opened, edited, reopened, synchronize]
permissions:
  contents: read
  pull-requests: read
jobs:
  fragment:
    runs-on: ubuntu-latest
    steps:
      - uses: stickerdaniel/pr-guardrails@<commit-sha> # v1.4.0
        with:
          check: fragment
```

</details>

In a monorepo, run one job per package with `fragment-paths: packages/<name>` and `fragment-directory: packages/<name>/changelog.d`.

Fold the fragments into the changelog when you bump the version:

```sh
uvx --from towncrier==26.9.0 towncrier build --version <x.y.z> --yes
```

Copy [`towncrier.toml`](towncrier.toml) for the heading `## {version} ({project_date})`.

## Release pull request

`release-pr.yml` keeps one pull request `chore(release): Release v<x.y.z>` current. It has the version bump and the folded changelog of everything on `main`. Your merge is the release approval and starts the release workflow of the repository.

<details>
<summary><strong>Workflow</strong></summary>

```yaml
name: Release PR
on:
  push:
    branches: [main]
    paths: [changelog.d/**, CHANGELOG.md, package.json, .github/workflows/release-pr.yml]
  workflow_dispatch:
    inputs:
      version:
        description: Replaces the computed version
      dry-run:
        type: boolean
  pull_request:
    paths: [.github/workflows/release-pr.yml]
permissions:
  contents: read
jobs:
  release-pr:
    permissions:
      contents: write
      pull-requests: write
    uses: stickerdaniel/pr-guardrails/.github/workflows/release-pr.yml@<commit-sha> # v1.5.0
    with:
      version: ${{ inputs.version }}
      dry-run: ${{ github.event_name == 'pull_request' || inputs.dry-run == true }}
      release-files: package.json
      prepare: |
        npm version "$VERSION" --no-git-tag-version
        pipx run towncrier==26.9.0 build --version "$VERSION" --date "$RELEASE_DATE" --yes
```

</details>

Turn on "Allow GitHub Actions to create and approve pull requests" in the Actions settings of the repository. The checks of the release pull request wait for "Approve workflows to run". They also start when a person closes and reopens it, and only this starts `pull_request_target` checks.

<details>
<summary><strong>Version</strong></summary>

| Pending fragments | From 1.0.0 | Below 1.0.0 |
| --- | --- | --- |
| `breaking` | major | minor |
| `feat` | minor | minor |
| others | patch | patch |

A run with `version` replaces the computed version, up or down. The release pull request keeps that version until you merge or close it, or run the workflow with another one.

</details>

<details>
<summary><strong>Inputs</strong></summary>

| Input | Effect |
| --- | --- |
| `prepare` | The shell command that writes the version files and folds the changelog. It gets `VERSION`, `RELEASE_DATE` and a read-only `GH_TOKEN`. |
| `release-files` | The files `prepare` may change or delete, one path per line. |
| `changelog` | The changelog file, `CHANGELOG.md` by default. `prepare` may change it. |
| `fragment-directory` | The fragment directory, `changelog.d` by default. `prepare` may delete the fragments. |
| `fragment-categories` | The same value as for the `fragment` check. |
| `tag-prefix` | The text before the version in the tag, `v` by default. |
| `branch` | The branch of the pull request, `release/next` by default. Give each package of a monorepo its own. |
| `version` | Replaces the computed version. |
| `first-version` | The version for a changelog without a released one. |
| `dry-run` | `true` shows the version, the changed files and the body in the job summary. |

</details>

`prepare` runs with a read-only token. A second job has the write token and stops on every change outside these files. A run on another branch than the default one is always a dry run.

In a repository with `check: workflow-lint`, add an exception with the event `pull_request` and both write permissions for the caller job.

## Release notes

Add the step to the release workflow before the publish job. It writes the GitHub Release body to `notes-file`, in the format of the [LinkedIn MCP server releases](https://github.com/stickerdaniel/linkedin-mcp-server/releases): categories as headings, folded fixes, author credits, new contributors and a compare link.

<details>
<summary><strong>Step</strong></summary>

```yaml
      - uses: stickerdaniel/pr-guardrails@<commit-sha> # v1.4.0
        with:
          check: release-notes
          release-version: ${{ env.VERSION }}
          release-tag: v${{ env.VERSION }}
          previous-tag: auto
          notes-file: ${{ runner.temp }}/notes.md
```

</details>

The job needs `contents: read`.

<details>
<summary><strong>Inputs</strong></summary>

| Input | Effect |
| --- | --- |
| `release-version` | The version whose changelog section becomes the notes. |
| `release-tag` | The tag of this release, such as `v1.2.3` or `pkg@1.2.3`. Leave it empty to get the plain section with no network request. |
| `previous-tag` | `auto` links the previous release of the same tag prefix; a stable release skips prereleases. An exact tag links that tag. Empty leaves the link out. |
| `install-template` | A file with a `## Install or update` heading, added after the changes. `$VERSION` and `${VERSION}` become the version. |
| `changelog` | The changelog file, `CHANGELOG.md` by default. |
| `notes-artifact` | An artifact name. The step uploads the notes as `notes.md` for 90 days and sets the `notes-artifact-id` and `notes-sha256` outputs for [GitHub releases](#github-releases). Needs `release-tag`. Empty uploads nothing. |

</details>

## GitHub releases

`github-release.yml` tags the published commit and creates the GitHub Release from the notes artifact of the same run. The registry publish job stays in your workflow: PyPI does not accept a reusable workflow as a trusted publisher, and npm checks the calling workflow's name.

<details>
<summary><strong>Main-triggered release</strong></summary>

The pack job composes the notes with `notes-artifact` and passes the witness on as job outputs. The release job creates the tag at the published commit.

```yaml
jobs:
  pack:
    runs-on: ubuntu-latest
    permissions:
      contents: read
    outputs:
      version: ${{ steps.version.outputs.version }}
      notes-artifact-id: ${{ steps.notes.outputs.notes-artifact-id }}
      notes-sha256: ${{ steps.notes.outputs.notes-sha256 }}
    steps:
      # Checkout, the version step and the tarball build go here.
      - id: notes
        uses: stickerdaniel/pr-guardrails@<commit-sha> # v1.4.0
        with:
          check: release-notes
          release-version: ${{ steps.version.outputs.version }}
          release-tag: v${{ steps.version.outputs.version }}
          previous-tag: auto
          notes-file: ${{ runner.temp }}/notes.md
          notes-artifact: release-notes

  publish:
    needs: pack
    # The registry publish job with its OIDC token and environment.

  github-release:
    needs: [pack, publish]
    permissions:
      contents: write
    uses: stickerdaniel/pr-guardrails/.github/workflows/github-release.yml@<commit-sha> # v1.4.0
    with:
      tag: v${{ needs.pack.outputs.version }}
      commit: ${{ github.sha }}
      mode: create
      notes-artifact-id: ${{ needs.pack.outputs.notes-artifact-id }}
      notes-sha256: ${{ needs.pack.outputs.notes-sha256 }}
```

</details>

<details>
<summary><strong>Tag-triggered release</strong></summary>

A workflow that runs on a pushed tag uses `verify` mode, so the job never creates a tag.

```yaml
  github-release:
    needs: [pack, publish]
    permissions:
      contents: write
    uses: stickerdaniel/pr-guardrails/.github/workflows/github-release.yml@<commit-sha> # v1.4.0
    with:
      tag: ${{ github.ref_name }}
      commit: ${{ github.sha }}
      mode: verify
      notes-artifact-id: ${{ needs.pack.outputs.notes-artifact-id }}
      notes-sha256: ${{ needs.pack.outputs.notes-sha256 }}
```

</details>

<details>
<summary><strong>Inputs</strong></summary>

| Input | Effect |
| --- | --- |
| `tag` | The tag of the release, such as `v1.2.3` or `pkg@1.2.3`. |
| `commit` | The full SHA the tag must name, usually `github.sha` of the run that published. |
| `mode` | `create` makes the tag when it is absent. `verify` needs an existing tag, as in a tag-triggered workflow. |
| `notes-artifact-id`, `notes-sha256` | The outputs of the release notes step. |
| `latest` | `auto` leaves the latest badge to GitHub; `true` or `false` sets it. |
| `prerelease` | Marks the release as a prerelease. A prerelease cannot be the latest release. |

</details>

The job fails when the tag names another commit, when the notes differ from the recorded digest, or when a draft release for the tag exists. An existing published release stays unchanged, with a warning when its body differs. When only the release fails, rerun the failed jobs of the original run; a new run skips a published version. A ruleset that blocks tag updates and deletion guarantees that the tag still names the commit after the release.

## Release comments

`release-comment.yml` writes one comment on each merged pull request of another person that the changelog section of the release credits, by a link in parentheses at the end of an entry:

```text
Hey @<login>, your change is live in [<tag>](<release URL>). Thanks for contributing to <project>!
```

<details>
<summary><strong>Workflow</strong></summary>

```yaml
  release-comment:
    needs: [pack, github-release]
    permissions:
      contents: read
      pull-requests: write
    uses: stickerdaniel/pr-guardrails/.github/workflows/release-comment.yml@<commit-sha> # v1.5.0
    with:
      tag: v${{ needs.pack.outputs.version }}
      version: ${{ needs.pack.outputs.version }}
      project: My project
```

</details>

<details>
<summary><strong>Inputs</strong></summary>

| Input | Effect |
| --- | --- |
| `tag` | The tag of the published release. |
| `version` | The version of the changelog section. |
| `project` | The name in the comment: letters, digits, spaces, `.`, `-` and `_`. |
| `changelog` | The changelog file at the tag, `CHANGELOG.md` by default. |
| `skip-authors` | Logins that get no comment, separated by commas. The repository owner is always one of them, except with the value `none`. |
| `dry-run` | `true` lists the comments in the job summary and posts nothing. |

</details>

Bots, deleted accounts, locked pull requests and merges outside the tag get no comment. A rerun posts only the comments that are missing. More than 50 due comments stop the job before the first one, and so does a release over 7 days old.

## Renovate

Extend the preset and keep the release version in `description`, so Renovate moves the action, workflow and preset pins together.

<details>
<summary><strong>renovate.json</strong></summary>

```json
{
	"extends": ["github>stickerdaniel/pr-guardrails#<commit-sha>"],
	"description": "pr-guardrails v1.4.0"
}
```

</details>

## License

[Apache-2.0](LICENSE)
