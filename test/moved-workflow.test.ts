import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { expect, it } from 'vitest';
import { parse } from 'yaml';

const FILE = path.resolve(import.meta.dirname, '../.github/workflows/github-release.yml');
const INPUTS = ['tag', 'commit', 'mode', 'notes-artifact-id', 'notes-sha256', 'latest', 'prerelease'];

interface Moved {
	on: { workflow_call: { inputs: Record<string, { required: boolean }> } };
	jobs: { moved: { steps: [{ run: string }] } };
}

it('answers a caller of the moved release workflow with its new address', () => {
	const { on, jobs }: Moved = parse(readFileSync(FILE, 'utf8'));
	expect(Object.keys(on.workflow_call.inputs)).toEqual(INPUTS);
	expect(Object.values(on.workflow_call.inputs).some((input) => input.required)).toBe(false);
	const run = spawnSync('bash', ['-e', '-c', jobs.moved.steps[0].run], { encoding: 'utf8' });
	expect(run.status).toBe(1);
	expect(run.stdout).toContain('Call stickerdaniel/release-captain/.github/workflows/github-release.yml instead.');
});
