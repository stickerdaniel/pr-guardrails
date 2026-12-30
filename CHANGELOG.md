# Changelog

Entries start with 1.2.0. The tags v1.0.0 and v1.1.0 have no entries here.

## 2.0.0 (2026-12-30)

### Breaking Changes

- Move changelog and release checks to release-captain, and run on Node 24 without Bun. ([#16](https://github.com/stickerdaniel/pr-guardrails/pull/16))

### Bug Fixes

- Allow the head SHA of a workflow_run where the head SHA of a pull request is allowed. ([#11](https://github.com/stickerdaniel/pr-guardrails/pull/11))


## 1.4.0 (2026-12-12)

### Features

- Add github-release.yml and notes-artifact to tag a release and publish its composed notes. ([#9](https://github.com/stickerdaniel/pr-guardrails/pull/9))


## 1.3.0 (2026-12-12)

### Features

- Add release-tag, previous-tag and install-template to compose the GitHub Release body. ([#7](https://github.com/stickerdaniel/pr-guardrails/pull/7))


## 1.2.0 (2026-12-11)

### Features

- Add check: release-notes and fragment-paths, and measure the final text of every fragment. ([#4](https://github.com/stickerdaniel/pr-guardrails/pull/4))
