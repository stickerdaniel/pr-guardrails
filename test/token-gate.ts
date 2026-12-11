import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { GitHub } from '../src/github';
import { actionDefaults } from './fixtures/github';

const ROOT = path.resolve(import.meta.dirname, '..');
const fixture = path.resolve(process.argv[2] ?? 'fixture');
const sha = Bun.spawnSync(['git', '-C', fixture, 'rev-parse', 'HEAD']).stdout.toString().trim();
const credit = '[#4](https://github.com/stickerdaniel/pr-guardrails/pull/4) by @stickerdaniel';
const compare = '**Full Changelog**: https://github.com/stickerdaniel/pr-guardrails/compare/v1.1.0...v1.2.0\n';
const failures: string[] = [];

function expectThat(condition: boolean, message: string): void {
	if (!condition) failures.push(message);
}

for (const previous of ['auto', 'v1.1.0']) {
	const notes = path.join(mkdtempSync(path.join(tmpdir(), 'token-gate-')), 'notes.md');
	const run = Bun.spawnSync([process.execPath, '--no-env-file', '--no-install', path.join(ROOT, 'dist/guardrails.mjs')], {
		env: {
			...process.env,
			GITHUB_WORKSPACE: fixture,
			GITHUB_SHA: sha,
			GUARDRAILS_INPUTS: JSON.stringify({
				...actionDefaults(),
				check: 'release-notes',
				'release-version': '1.2.0',
				'release-tag': 'v1.2.0',
				'previous-tag': previous,
				'notes-file': notes
			})
		}
	});
	console.log(`previous-tag ${previous} at ${sha}:\n${run.stdout.toString()}`);
	expectThat(run.exitCode === 0, `previous-tag ${previous} exited with ${run.exitCode}.`);
	const body = run.exitCode === 0 ? readFileSync(notes, 'utf8') : '';
	expectThat(body.includes(credit), `previous-tag ${previous} did not credit #4 to stickerdaniel.`);
	expectThat(body.endsWith(compare), `previous-tag ${previous} did not end with the v1.1.0...v1.2.0 compare link.`);
}

const merged = await new GitHub(process.env, fetch).mergedPullNumbers('stickerdaniel');
console.log(`search: incomplete ${merged.incomplete}, total ${merged.total}, numbers ${merged.numbers.join(', ')}`);
expectThat(!merged.incomplete && merged.numbers.includes(4), 'The merged pull request search did not return #4.');

for (const failure of failures) console.log(`::error::${failure}`);
process.exit(failures.length === 0 ? 0 : 1);
