import { describe, expect, it } from 'bun:test';
import { INVALID_MODE, UNKNOWN_INPUT } from '../src/main';
import { runAction } from './fixtures/github';

describe('action inputs', () => {
	it.each([
		['fragment', { 'fragment-directory': 'changelog.d' }],
		['release-notes', { 'release-version': '1.2.0', 'notes-file': 'notes.md' }],
		['next-version', { 'tag-prefix': 'v' }],
		['release-pr-body', { 'release-entries': '3' }],
		['release-comment', { project: 'My project' }]
	])('names the replacement of the moved check %s to a caller that still passes its inputs', async (check, inputs) => {
		const run = await runAction({ inputs: { check, ...inputs } });
		expect(run).toMatchObject({
			exitCode: 1,
			errors: [`The ${check} check moved to stickerdaniel/release-captain. Call that action with check: ${check} instead.`]
		});
	});

	it('lists the checks for an unknown one', async () => {
		expect((await runAction({ inputs: { check: 'commits' } })).errors).toEqual([INVALID_MODE]);
		expect(INVALID_MODE).toBe('check must be one of metadata, labels, rendered-media, verdict, workflow-lint.');
	});

	it('refuses an input that no check reads', async () => {
		expect((await runAction({ inputs: { check: 'verdict', 'fragment-directory': 'changelog.d' } })).errors).toEqual([UNKNOWN_INPUT]);
	});
});
