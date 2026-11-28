import { describe, expect, it } from 'bun:test';
import { INVALID_EXPECTED_JOBS, INVALID_JOB_RESULTS } from '../src/verdict';
import { runAction } from './fixtures/github';

const RUNNER_LEGS = ['check_linux', 'check_macos', 'check_windows'];
const DESKTOP_LEGS = ['desktop_linux', 'desktop_macos', 'desktop_windows'];

function needs(results: Record<string, string>): string {
	return JSON.stringify(
		Object.fromEntries(Object.entries(results).map(([id, result]) => [id, { result, outputs: {} }]))
	);
}

function allSuccess(ids: string[]): Record<string, string> {
	return Object.fromEntries(ids.map((id) => [id, 'success']));
}

async function verdict(expected: string, results: string) {
	return runAction({
		inputs: { check: 'verdict', 'expected-jobs': expected, 'job-results': results },
		env: { GITHUB_EVENT_NAME: 'push', GUARDRAILS_TOKEN: '' }
	});
}

describe('verdict', () => {
	it('passes the expected all-success graph on a push without a token', async () => {
		const ids = [...RUNNER_LEGS, ...DESKTOP_LEGS];
		const run = await verdict(JSON.stringify(ids), needs(allSuccess(ids)));
		expect(run).toMatchObject({ exitCode: 0, errors: [] });
	});

	it.each(['failure', 'skipped', 'cancelled'])('fails a %s leg', async (result) => {
		const run = await verdict(JSON.stringify(RUNNER_LEGS), needs({ ...allSuccess(RUNNER_LEGS), check_macos: result }));
		expect(run.errors).toEqual([`Required job check_macos finished with ${result}.`]);
	});

	it('fails a missing leg', async () => {
		const run = await verdict(JSON.stringify(RUNNER_LEGS), needs(allSuccess(['check_linux', 'check_windows'])));
		expect(run.errors).toEqual(['Required job check_macos has no result in this run.']);
	});

	it('fails an extra dependency', async () => {
		const run = await verdict(JSON.stringify(RUNNER_LEGS), needs(allSuccess([...RUNNER_LEGS, 'lint'])));
		expect(run.errors).toEqual(['Job lint is a dependency of the verdict but not in expected-jobs.']);
	});

	it('does not let a green check_macos stand in for a missing desktop_macos', async () => {
		const expected = [...RUNNER_LEGS, 'desktop_macos'];
		const run = await verdict(JSON.stringify(expected), needs(allSuccess(RUNNER_LEGS)));
		expect(run.errors).toEqual(['Required job desktop_macos has no result in this run.']);
	});

	it.each([
		['not JSON', '[check_linux'],
		['an empty list', '[]'],
		['a duplicate ID', '["check_linux","check_linux"]'],
		['a non-string ID', '[1]'],
		['an unsafe ID', '["check linux\\n::warning::x"]']
	])('refuses expected jobs that are %s', async (_label, expected) => {
		expect((await verdict(expected, needs(allSuccess(RUNNER_LEGS)))).errors).toEqual([INVALID_EXPECTED_JOBS]);
	});

	it.each([
		['not JSON', '{'],
		['an array', '[]'],
		['an entry without a result', '{"check_linux":{}}'],
		['an unknown result', '{"check_linux":{"result":"neutral"}}'],
		['a null entry', '{"check_linux":null}']
	])('refuses job results that are %s', async (_label, results) => {
		expect((await verdict('["check_linux"]', results)).errors).toEqual([INVALID_JOB_RESULTS]);
	});
});
