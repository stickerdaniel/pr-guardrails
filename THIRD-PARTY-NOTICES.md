# Third-party notices

PR Guardrails is licensed under the Apache License 2.0 in [`LICENSE`](LICENSE). This file lists the code and packages it contains from other works.

## Bundled packages

`dist/guardrails.mjs` bundles these packages.

| Package | Version | Author | License | License text |
| --- | --- | --- | --- | --- |
| Efficient Language Detector (ELD) | 2.1.1 | Nito T.M. | Apache-2.0 | [`licenses/eld-LICENSE.txt`](licenses/eld-LICENSE.txt) |
| Marked | 18.3.0 | MarkedJS and Christopher Jeffrey | MIT, with the original Markdown license by John Gruber | [`licenses/marked-LICENSE.txt`](licenses/marked-LICENSE.txt) |
| parse5 | 8.1.1 | Ivan Nikulin | MIT | [`licenses/parse5-LICENSE.txt`](licenses/parse5-LICENSE.txt) |
| entities | 9.0.0 | Felix Böhm | BSD-2-Clause | [`licenses/entities-LICENSE.txt`](licenses/entities-LICENSE.txt) |
| yaml | 2.9.1 | Eemeli Aro | ISC | [`licenses/yaml-LICENSE.txt`](licenses/yaml-LICENSE.txt) |

ELD comes from [efficient-language-detector-js](https://github.com/nitotm/efficient-language-detector-js), Marked from [marked](https://github.com/markedjs/marked), parse5 and entities from [parse5](https://github.com/inikulin/parse5) and [entities](https://github.com/fb55/entities), and yaml from [yaml](https://github.com/eemeli/yaml). None of these packages ships a NOTICE file.

## SaaS Starter

These files contain code from [SaaS Starter](https://github.com/stickerdaniel/saas-starter) at commit `e1f66538416efadbbdea208e9ce388201e067217`, Copyright (c) 2025 Daniel Sticker, licensed under the MIT License in [`licenses/saas-starter-LICENSE.txt`](licenses/saas-starter-LICENSE.txt).

| File | Source |
| --- | --- |
| `src/title.ts` | `scripts/check-pr-title.ts` |
| `src/english/classifier.ts` | `scripts/english-policy/classifier.ts` |
| `src/english/markdown.ts` | `scripts/english-policy/markdown.ts` |
| `src/english/metadata.ts` | `scripts/english-policy/pr-metadata.ts` |
| `src/github.ts` | `scripts/english-policy/pr-metadata.ts` |
| `src/regression.ts` | `scripts/check-regression-guard.ts` |

## LinkedIn MCP Server

These files contain code derived from [LinkedIn MCP Server](https://github.com/stickerdaniel/linkedin-mcp-server) at commit `0862f1a3c52e88284489ea6478cc7075acc9527e`, licensed under the Apache License 2.0. Its NOTICE file reads, for the parts that pertain to these files:

```text
mcp-server-linkedin
Copyright 2025-2026 Daniel Sticker

Licensed under the Apache License, Version 2.0.
```

Daniel Sticker changed each file listed below. Each change is a port from Python or shell to TypeScript plus the listed behaviour change.

| File | Source | Changes |
| --- | --- | --- |
| `src/title.ts` | `scripts/check_pr_title.py` | Subjects must start with an uppercase letter and may have 50 code points. |
| `src/labels.ts` | `.github/workflows/label-pr.yml` | Labels change through the REST API instead of the GitHub CLI. |
| `src/rendered-media.ts` | `scripts/check_readme_media.py` | The caller supplies the rendered paths, JSON fields and an optional waiver label. parse5 parses the rendered HTML. |
| `src/fragment.ts` | `scripts/check_changelog_fragment.py` | The caller supplies the fragment directory. The types are fixed to breaking, feat and fix. A pull request may keep one fragment of its own number. |
| `src/verdict.ts` | `scripts/ci_gate.py` | The caller supplies the expected job IDs and `toJSON(needs)`. Every expected job must succeed. |
| `src/github.ts` | `scripts/check_changelog_fragment.py` | The file inventory reads pages by count and rechecks the head and base after pagination. |
| `test/fixtures/rendered-media/*.html` | `tests/fixtures/readme_media/*.html` | Unchanged. |
