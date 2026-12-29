import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { movedCheck } from '../src/main';
import { ACTIONLINT } from './fixtures/actionlint';
import { JOB_TOKEN, runComposite } from './fixtures/composite';
import { NUMBER, RENOVATE_USER, REPOSITORY, changedFile, fakeFor, pullRequestDocument, runAction } from './fixtures/github';

const SCRATCH = mkdtempSync(path.join(tmpdir(), 'pr-guardrails-action-'));
afterAll(() => rmSync(SCRATCH, { recursive: true, force: true }));

const temp = () => mkdtempSync(path.join(SCRATCH, 'temp-'));
const PULL = `GET /repos/${REPOSITORY}/pulls/${NUMBER}`;
const LABELS = `/repos/${REPOSITORY}/issues/${NUMBER}/labels`;

describe('the action as GitHub starts it', () => {
	const scenarios: Parameters<typeof fakeFor>[0][] = [
		{ title: 'fix: Keep order', body: 'Regression guard: added test/order.test.ts' },
		{ title: 'fix: keep order', body: 'Regression guard: added test/order.test.ts' },
		{ title: `fix: ${'A'.repeat(51)}`, body: null },
		{ title: 'chore(deps): update ruff', body: null, user: RENOVATE_USER },
		{ title: 'chore(deps): update ruff', body: null, user: { login: 'renovate[bot]', type: 'User' } },
		{ title: 'feat: Add search', body: 'Das Passwort muss sofort zurückgesetzt werden.' },
		{ title: 'fix: Keep order', body: 'Problem first.' }
	];

	it.each(scenarios.map((scenario, index) => [index, scenario] as const))(
		'gives the same metadata decision as the source for scenario %i',
		async (_index, scenario) => {
			const source = await runAction({ inputs: { check: 'metadata' }, fake: fakeFor(scenario) });
			const shipped = runComposite({ temp: temp(), inputs: { check: 'metadata' }, routes: { [PULL]: pullRequestDocument(scenario) } });
			expect(shipped).toMatchObject({ status: source.exitCode, stdout: `${source.lines.join('\n')}\n`, stderr: '' });
		}
	);

	it('sets a label with the job token', () => {
		const run = runComposite({
			temp: temp(),
			inputs: { check: 'labels' },
			routes: { [PULL]: pullRequestDocument({ title: 'feat: Add search' }), [`GET ${LABELS}`]: [], [`POST ${LABELS}`]: [] }
		});
		expect(run).toMatchObject({ status: 0, stdout: 'The title derives the enhancement label.\nAdded 1 and removed 0 label(s).\n' });
		expect(run.answered).toEqual([PULL, `GET ${LABELS}`, `POST ${LABELS}`]);
	});

	it('reads the changed files with the job token', () => {
		const run = runComposite({
			temp: temp(),
			inputs: { check: 'rendered-media', 'rendered-paths': 'README.md' },
			routes: { [PULL]: pullRequestDocument({ changedFiles: 1 }), [`${PULL}/files`]: [changedFile({ filename: 'src/server.py' })] }
		});
		expect(run).toMatchObject({ status: 0, stdout: 'No rendered file changed.\n' });
	});

	it('gives verdict no token and no actionlint', () => {
		const run = runComposite({
			temp: temp(),
			inputs: { check: 'verdict', 'expected-jobs': '["test"]', 'job-results': '{"test":{"result":"failure"}}' }
		});
		expect(run).toMatchObject({ status: 1, stdout: '::error::Required job test finished with failure.\n', stderr: '' });
		expect(run.passed).toMatchObject({ token: '', actionlint: '' });
	});

	it('gives workflow-lint the installed actionlint and no token', () => {
		const directory = temp();
		const workflows = path.join(directory, 'checkout/.github/workflows');
		mkdirSync(workflows, { recursive: true });
		writeFileSync(
			path.join(workflows, 'ci.yml'),
			'on: push\npermissions:\n  contents: read\nconcurrency:\n  group: ci\n  queue: max\ncache-mode: none\njobs:\n  test:\n    runs-on: ubuntu-latest\n    steps:\n      - run: echo ok\n'
		);
		const lint = () =>
			runComposite({ temp: directory, inputs: { check: 'workflow-lint' }, env: { GITHUB_WORKSPACE: path.join(directory, 'checkout') } });
		expect(lint().status).toBe(1);
		mkdirSync(path.join(directory, 'actionlint'));
		symlinkSync(ACTIONLINT, path.join(directory, 'actionlint/actionlint'));
		const run = lint();
		expect(run).toMatchObject({ status: 0, stdout: 'Workflows passed.\n', stderr: '' });
		expect(JSON.stringify(run.passed)).not.toContain(JOB_TOKEN);
	});

	it('names the replacement of a moved check without a token', () => {
		const run = runComposite({ temp: temp(), inputs: { check: 'release-notes', 'release-tag': 'v1.2.0' } });
		expect(run).toMatchObject({ status: 1, stdout: `::error::${movedCheck('release-notes')}\n`, stderr: '' });
		expect(run.passed.token).toBe('');
	});
});
