# Changelog fragments

A `feat`, `fix` or breaking (`type!:`) pull request adds one file here named `<PR number>.<type>.md`, where `<type>` is `feat`, `fix` or `breaking`. It holds one user-facing sentence of at most 90 characters, ending in a newline, without a PR link. The release folds every fragment into [CHANGELOG.md](../CHANGELOG.md):

```sh
uvx --from towncrier==26.9.0 towncrier build --version <x.y.z> --yes
```
