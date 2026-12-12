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
