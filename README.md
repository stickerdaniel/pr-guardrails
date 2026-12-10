# PR Guardrails

PR Guardrails checks pull requests in GitHub Actions. Pin the action to a release commit.

```yaml
name: PR Metadata
on:
  pull_request_target:
    types: [opened, edited, reopened, synchronize]
permissions:
  pull-requests: read
jobs:
  metadata:
    runs-on: ubuntu-latest
    steps:
      - uses: stickerdaniel/pr-guardrails@<commit-sha>
        with:
          check: metadata
```

`check` selects the check. `metadata-checks` defaults to `title,english,regression`. Set `rendered-paths` for media. `fragment-directory` defaults to `changelog.d`. The verdict takes `expected-jobs` and `job-results`. The [action file](action.yml) defines the optional inputs. Run labels in a separate job with `pull-requests: write`. Each `workflow-exceptions` entry covers one job, in a called workflow too.

## Changelog fragments

A `feat`, `fix` or breaking pull request adds `changelog.d/<PR number>.<type>.md` with one sentence of at most 90 characters. `check: fragment` reads the type from the title, so an invalid title fails it. It measures every added, modified or renamed fragment at the pull request head. In a monorepo, set `fragment-paths` to the package directory and `fragment-directory` to its `changelog.d`, one job per package.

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
      - uses: stickerdaniel/pr-guardrails@<commit-sha> # v1.2.0
        with:
          check: fragment
```

The version bump folds the fragments with [towncrier](towncrier.toml), using the heading `## {version} ({project_date})`:

```sh
uvx --from towncrier==26.9.0 towncrier build --version <x.y.z> --yes
```

Before the publish job, `check: release-notes` reads the checked-out changelog. It fails when a fragment is left, when the version has no single section, or when an entry exceeds 90 characters without its PR link. It writes the section to `notes-file` for the GitHub Release.

```yaml
      - uses: stickerdaniel/pr-guardrails@<commit-sha> # v1.2.0
        with:
          check: release-notes
          release-version: ${{ env.VERSION }}
          notes-file: ${{ runner.temp }}/notes.md
```

## Renovate

Extend the Renovate preset with the release version in `description`. Renovate reads the version there and moves both pins.

```json
{
	"extends": ["github>stickerdaniel/pr-guardrails#<commit-sha>"],
	"description": "pr-guardrails v1.2.0"
}
```
