import { describe, expect, it } from 'bun:test';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { INVALID_VERSION } from '../src/release-notes';
import { runAction } from './fixtures/github';

const FOLDED = readFileSync(path.join(import.meta.dirname, 'fixtures/release/CHANGELOG.md'), 'utf8');
const NINETY = 'Keep release notes scoped to the new version while preserving all older changelog entries.';

function workspace(changelog: string, fragments: string[] = []): string {
	const root = mkdtempSync(path.join(tmpdir(), 'pr-guardrails-release-'));
	mkdirSync(path.join(root, 'changelog.d'));
	writeFileSync(path.join(root, 'changelog.d/README.md'), 'Fragments go here.\n');
	writeFileSync(path.join(root, 'changelog.d/.gitkeep'), '');
	for (const name of fragments) writeFileSync(path.join(root, 'changelog.d', name), 'Pending.\n');
	writeFileSync(path.join(root, 'CHANGELOG.md'), changelog);
	return root;
}

async function release(version: string, root: string) {
	const run = await runAction({
		inputs: { check: 'release-notes', 'release-version': version, 'notes-file': 'notes/release.md' },
		env: { GITHUB_WORKSPACE: root }
	});
	return { ...run, notes: () => readFileSync(path.join(root, 'notes/release.md'), 'utf8') };
}

describe('release notes', () => {
	it('passes a towncrier section whose 90-character sentence carries its PR link', async () => {
		const root = workspace(FOLDED);
		mkdirSync(path.join(root, 'notes'));
		const run = await release('0.9.0', root);
		expect(run.exitCode).toBe(0);
		expect(run.notes()).toStartWith('### Features\n\n- Keep release notes scoped');
		expect(run.notes()).toEndWith('pull/5))\n');
	});

	it('writes only the requested section', async () => {
		const root = workspace(FOLDED);
		mkdirSync(path.join(root, 'notes'));
		expect((await release('v1.0.0', root)).notes()).toBe(
			'### Bug Fixes\n\n- A second release. ([#6](https://github.com/stickerdaniel/pr-guardrails/pull/6))\n'
		);
	});

	it('fails a 91-character sentence', async () => {
		const run = await release('0.9.0', workspace(FOLDED.replace(NINETY, `${NINETY}x`)));
		expect(run.errors).toEqual([
			'A 0.9.0 entry in CHANGELOG.md is 91 characters long without its PR link; the limit is 90: Keep release notes scoped to the new ver...'
		]);
	});

	it('fails a fragment left after the fold', async () => {
		const run = await release('1.0.0', workspace(FOLDED, ['7.fix.md']));
		expect(run.errors).toEqual([
			'changelog.d still holds 7.fix.md. Run towncrier build --version 1.0.0 and commit the folded changelog.'
		]);
	});

	it.each([
		['a missing section', '1.1.0', FOLDED, 0],
		['a repeated section', '1.0.0', FOLDED.replace('## 0.9.0 (2026-12-01)', '## 1.0.0 (2026-12-01)'), 2]
	])('fails %s', async (_label, version, changelog, count) => {
		expect((await release(version, workspace(changelog))).errors).toEqual([
			`CHANGELOG.md has ${count} sections "## ${version} (<date>)"; a release needs exactly one.`
		]);
	});

	it('fails an empty section', async () => {
		const run = await release('2.0.0', workspace(FOLDED.replace('## 1.0.0', '## 2.0.0 (2026-12-12)\n\n## 1.0.0')));
		expect(run.errors).toEqual(['The 2.0.0 section of CHANGELOG.md is empty.']);
	});

	it('refuses a version that is not one', async () => {
		expect((await release('latest', workspace(FOLDED))).errors).toEqual([INVALID_VERSION]);
	});
});
