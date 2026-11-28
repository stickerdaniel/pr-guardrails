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

Extend the Renovate preset with the release version in `description`. Renovate reads the version there and moves both pins.

```json
{
	"extends": ["github>stickerdaniel/pr-guardrails#<commit-sha>"],
	"description": "pr-guardrails v1.0.0"
}
```
