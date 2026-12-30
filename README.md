# PR Guardrails

Pull request checks for GitHub Actions.

[![release](https://img.shields.io/github/v/release/stickerdaniel/pr-guardrails?sort=semver)](https://github.com/stickerdaniel/pr-guardrails/releases/latest)
[![ci](https://github.com/stickerdaniel/pr-guardrails/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/stickerdaniel/pr-guardrails/actions/workflows/ci.yml?query=branch%3Amain)
[![license Apache-2.0](https://img.shields.io/badge/license-Apache--2.0-blue)](LICENSE)

One action, one `check` input per job. Pin it to a release commit.

| `check` | Fails when |
| --- | --- |
| `metadata` | The title is not a conventional commit, the title or body is not English, or a `fix` body lacks a `Regression guard:` line |
| `labels` | Never; it sets the label that matches the title type |
| `rendered-media` | A change to a rendered file has no before and after images in the body |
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
      - uses: stickerdaniel/pr-guardrails@<commit-sha> # v2.0.0
        with:
          check: metadata
```

Run `labels` in its own job with `pull-requests: write`. The [action file](action.yml) lists every input.

Changelog fragments, release pull requests, release notes and GitHub Releases are in [release-captain](https://github.com/stickerdaniel/release-captain).

## Renovate

Extend the preset and keep the release version in `description`, so Renovate moves the action and preset pins together.

<details>
<summary><strong>renovate.json</strong></summary>

```json
{
	"extends": ["github>stickerdaniel/pr-guardrails#<commit-sha>"],
	"description": "pr-guardrails v2.0.0"
}
```

</details>

## License

[Apache-2.0](LICENSE)
