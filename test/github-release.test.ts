import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { parse as parseYaml } from 'yaml';
import type { GitObject, StubState } from './fixtures/gh-stub';

interface Step {
	id?: string;
	name?: string;
	run?: string;
	uses?: string;
	if?: string;
	with?: Record<string, unknown>;
}

interface Job {
	if?: string;
	needs?: string | string[];
	uses?: string;
	with?: Record<string, unknown>;
	outputs?: Record<string, string>;
	permissions?: Record<string, string>;
	steps?: Step[];
}

const ROOT = path.resolve(import.meta.dirname, '..');
const STUB = path.join(import.meta.dirname, 'fixtures/gh-stub.ts');
const read = <T>(file: string): T => parseYaml(readFileSync(path.join(ROOT, file), 'utf8')) as T;
const workflow = read<{ jobs: { release: { steps: Step[] } } }>('.github/workflows/github-release.yml');
const action = read<{ outputs: Record<string, { value: string }>; runs: { steps: Step[] } }>('action.yml');
const selfRelease = read<{ jobs: { notes: Job & { steps: Step[] }; release: Job } }>('.github/workflows/release.yml');

function script(steps: Step[], find: (step: Step) => boolean): string {
	const run = steps.find(find)?.run;
	if (run === undefined) throw new Error('A step is missing.');
	return run;
}

const STAGE = script(action.runs.steps, (step) => step.id === 'witness-stage');
const RECORD = script(action.runs.steps, (step) => step.id === 'witness');
const CHECK = script(workflow.jobs.release.steps, (step) => step.name === 'Check the inputs');
const CREATE = script(workflow.jobs.release.steps, (step) => step.name === 'Create the tag and the release');
const GATE = script(selfRelease.jobs.notes.steps, (step) => step.id === 'version');

const REPO = 'o/r';
const TAG = 'pkg@1.2.0';
const COMMIT = 'a'.repeat(40);
const OTHER = 'b'.repeat(40);
const NOTES = '## Features\n\n- Ship a rule ([#1](https://github.com/o/r/pull/1)) by @someone\n';
const commit = (sha: string): GitObject => ({ type: 'commit', sha });

interface Witness {
	artifactId: string;
	sha256: string;
	summary: string;
}

type Layout = Record<string, string | { symlinkTo: string }>;

interface Options {
	layout?: (bytes: Buffer) => Layout;
	mode?: string;
	latest?: string;
	prerelease?: string;
	tag?: string;
	commit?: string;
}

let root: string;
let store: Map<string, Buffer>;
let downloads: string[];
let nextId: number;

beforeEach(() => {
	root = mkdtempSync(path.join(tmpdir(), 'pr-guardrails-release-'));
	mkdirSync(path.join(root, 'bin'));
	writeFileSync(path.join(root, 'bin/gh'), `#!/usr/bin/env bash\nexec bun ${JSON.stringify(STUB)} "$@"\n`);
	chmodSync(path.join(root, 'bin/gh'), 0o755);
	save({ repository: REPO, refs: {}, tagObjects: {}, releases: [], log: [], faults: {}, reads: 0 });
	store = new Map();
	downloads = [];
	nextId = 1000;
});

afterEach(() => rmSync(root, { recursive: true, force: true }));

const stateFile = () => path.join(root, 'state.json');
const state = (): StubState => JSON.parse(readFileSync(stateFile(), 'utf8'));
function save(next: StubState) {
	writeFileSync(stateFile(), JSON.stringify(next));
}
function edit(change: (current: StubState) => void) {
	const current = state();
	change(current);
	save(current);
}

function bash(source: string, environment: Record<string, string>) {
	const file = path.join(root, 'step.sh');
	writeFileSync(file, source);
	return spawnSync('bash', ['--noprofile', '--norc', '-eo', 'pipefail', file], {
		cwd: root,
		encoding: 'utf8',
		env: {
			PATH: `${path.join(root, 'bin')}${path.delimiter}${process.env.PATH ?? ''}`,
			GH_STATE: stateFile(),
			...environment
		}
	});
}

// One producer attempt of the action: stage, upload with overwrite, record.
function produce(notes: string, attempt: number): Witness {
	const temp = path.join(root, `producer-${attempt}`);
	mkdirSync(temp);
	writeFileSync(path.join(temp, 'composed.md'), notes);
	const output = path.join(temp, 'output');
	const staged = bash(STAGE, { RUNNER_TEMP: temp, GITHUB_WORKSPACE: temp, NOTES_FILE: 'composed.md', GITHUB_OUTPUT: output });
	expect(staged.status, staged.stderr).toBe(0);
	const file = /^file=(.+)$/mu.exec(readFileSync(output, 'utf8'))?.[1] ?? '';
	expect(path.basename(file)).toBe('notes.md');
	store.clear();
	const artifactId = String(nextId++);
	store.set(artifactId, readFileSync(file));
	const summary = path.join(temp, 'summary');
	const recorded = bash(RECORD, {
		FILE: file,
		ARTIFACT_ID: artifactId,
		GITHUB_OUTPUT: output,
		GITHUB_STEP_SUMMARY: summary,
		GITHUB_RUN_ATTEMPT: String(attempt)
	});
	expect(recorded.status, recorded.stderr).toBe(0);
	const sha256 = /^sha256=([0-9a-f]{64})$/mu.exec(readFileSync(output, 'utf8'))?.[1] ?? '';
	return { artifactId, sha256, summary: readFileSync(summary, 'utf8') };
}

// One run of the release job. The download writes nothing for an unknown id.
function release(witness: Pick<Witness, 'artifactId' | 'sha256'>, options: Options = {}) {
	const temp = mkdtempSync(path.join(root, 'release-'));
	const environment = {
		RUNNER_TEMP: temp,
		GITHUB_STEP_SUMMARY: path.join(temp, 'summary'),
		GH_REPO: REPO,
		TAG: options.tag ?? TAG,
		COMMIT: options.commit ?? COMMIT,
		MODE: options.mode ?? 'create',
		NOTES_ARTIFACT_ID: witness.artifactId,
		NOTES_SHA256: witness.sha256,
		LATEST: options.latest ?? 'auto',
		PRERELEASE: options.prerelease ?? 'false'
	};
	const checked = bash(CHECK, environment);
	if (checked.status !== 0) return checked;
	downloads.push(witness.artifactId);
	mkdirSync(path.join(temp, 'notes'));
	const bytes = store.get(witness.artifactId);
	if (bytes !== undefined) {
		const layout = options.layout?.(bytes) ?? { 'notes.md': bytes.toString('utf8') };
		for (const [name, content] of Object.entries(layout)) {
			const target = path.join(temp, 'notes', name);
			if (typeof content === 'string') writeFileSync(target, content);
			else symlinkSync(path.join(temp, content.symlinkTo), target);
		}
	}
	return bash(CREATE, environment);
}

const releases = () => state().releases;
const creates = () => state().log.filter((call) => call.startsWith('release create'));
const sha256 = (text: string) => new Bun.CryptoHasher('sha256').update(text).digest('hex');

describe('release notes witness', () => {
	it('records the staged notes.md, its digest and the run attempt', () => {
		const witness = produce(NOTES, 1);

		expect(witness.sha256).toBe(sha256(NOTES));
		expect(witness.summary).toBe(`Release notes: artifact ${witness.artifactId}, sha256 ${witness.sha256}, run attempt 1\n`);
	});
});

describe('create mode', () => {
	it('creates the tag at the commit and the release from the notes byte for byte', () => {
		const result = release(produce(NOTES, 1));

		expect(result.status, result.stdout + result.stderr).toBe(0);
		expect(state().refs[TAG]).toEqual(commit(COMMIT));
		expect(releases()).toEqual([{ tag_name: TAG, draft: false, body: NOTES, prerelease: false }]);
		expect(creates()).toHaveLength(1);
		expect(creates()[0]).toStartWith(`release create ${TAG} --verify-tag --title ${TAG} --notes-file `);
		expect(creates()[0]).toEndWith('/notes/notes.md --prerelease=false');
	});

	it('passes latest and prerelease through', () => {
		const result = release(produce(NOTES, 1), { latest: 'false', prerelease: 'true' });

		expect(result.status, result.stdout + result.stderr).toBe(0);
		expect(releases()[0]).toMatchObject({ prerelease: true, latest: 'false' });
	});

	it('publishes the notes of a producer retry under its new id and digest', () => {
		const first = produce(NOTES, 1);
		const retried = produce(`${NOTES}\n**New contributors 🎉** @someone\n`, 2);

		const result = release(retried);

		expect(retried.artifactId).not.toBe(first.artifactId);
		expect(retried.sha256).not.toBe(first.sha256);
		expect(retried.summary).toContain('run attempt 2');
		expect(result.status, result.stdout + result.stderr).toBe(0);
		expect(releases()[0]?.body).toBe(`${NOTES}\n**New contributors 🎉** @someone\n`);
	});

	it('converges on a release-job-only retry after the tag was created and the release failed', () => {
		const witness = produce(NOTES, 1);
		edit((current) => {
			current.faults.releaseCreateFails = true;
		});
		expect(release(witness).status).not.toBe(0);
		expect(state().refs[TAG]).toEqual(commit(COMMIT));
		edit((current) => {
			delete current.faults.releaseCreateFails;
		});

		const retry = release(witness);
		const again = release(witness);

		expect(retry.status, retry.stdout + retry.stderr).toBe(0);
		expect(releases()).toHaveLength(1);
		expect(releases()[0]?.body).toBe(NOTES);
		expect(state().refs[TAG]).toEqual(commit(COMMIT));
		expect(again.status).toBe(0);
		expect(again.stdout).toContain(`${TAG} already has a release`);
		expect(creates()).toHaveLength(2);
	});

	it('uses a tag that already names the commit', () => {
		edit((current) => {
			current.refs[TAG] = commit(COMMIT);
		});

		const result = release(produce(NOTES, 1));

		expect(result.status, result.stdout + result.stderr).toBe(0);
		expect(state().log.some((call) => call.includes('-X POST'))).toBe(false);
		expect(releases()).toHaveLength(1);
	});

	it('peels an annotated tag to its commit', () => {
		edit((current) => {
			current.refs[TAG] = { type: 'tag', sha: 'c'.repeat(40) };
			current.tagObjects['c'.repeat(40)] = commit(COMMIT);
		});

		const result = release(produce(NOTES, 1));

		expect(result.status, result.stdout + result.stderr).toBe(0);
		expect(releases()).toHaveLength(1);
	});

	it('refuses a tag that names another commit and creates nothing', () => {
		edit((current) => {
			current.refs[TAG] = commit(OTHER);
		});

		const result = release(produce(NOTES, 1));

		expect(result.status).not.toBe(0);
		expect(result.stdout).toContain(`::error::The tag ${TAG} names ${OTHER}, not ${COMMIT}.`);
		expect(releases()).toEqual([]);
	});

	it('refuses an annotated tag that peels to another commit', () => {
		edit((current) => {
			current.refs[TAG] = { type: 'tag', sha: 'c'.repeat(40) };
			current.tagObjects['c'.repeat(40)] = commit(OTHER);
		});

		const result = release(produce(NOTES, 1));

		expect(result.status).not.toBe(0);
		expect(releases()).toEqual([]);
	});

	it('fails on a tag lookup error other than 404', () => {
		edit((current) => {
			current.faults.refReadStatus = 502;
		});

		const result = release(produce(NOTES, 1));

		expect(result.status).not.toBe(0);
		expect(result.stdout).toContain(`::error::Reading the tag ${TAG} failed.`);
		expect(state().log.some((call) => call.includes('-X POST'))).toBe(false);
	});

	it.each([409, 422])('accepts a conflicting create %i only when the tag names the commit', (status) => {
		edit((current) => {
			current.faults.createStatus = status;
			current.faults.createLeaves = commit(COMMIT);
		});

		const result = release(produce(NOTES, 1));

		expect(result.status, result.stdout + result.stderr).toBe(0);
		expect(releases()).toHaveLength(1);
	});

	it.each([
		[409, commit(OTHER)],
		[422, commit(OTHER)],
		[409, undefined],
		[422, undefined]
	])('fails a conflicting create %i that leaves %o', (status, leaves) => {
		edit((current) => {
			current.faults.createStatus = status;
			if (leaves !== undefined) current.faults.createLeaves = leaves;
		});

		const result = release(produce(NOTES, 1));

		expect(result.status).not.toBe(0);
		expect(result.stdout).toContain('after a conflicting create');
		expect(releases()).toEqual([]);
	});

	it('fails any other create status', () => {
		edit((current) => {
			current.faults.createStatus = 500;
		});

		const result = release(produce(NOTES, 1));

		expect(result.status).not.toBe(0);
		expect(result.stdout).toContain(`::error::Creating the tag ${TAG} failed.`);
		expect(releases()).toEqual([]);
	});

	it('fails when the tag moves before the release', () => {
		edit((current) => {
			current.refs[TAG] = commit(COMMIT);
			current.faults.moveTagAfterReads = { reads: 1, to: commit(OTHER) };
		});

		const result = release(produce(NOTES, 1));

		expect(result.status).not.toBe(0);
		expect(result.stdout).toContain('before the release');
		expect(creates()).toEqual([]);
	});

	it.each([
		['moves', commit(OTHER)],
		['disappears', null]
	])('fails when the tag %s during the release', (_, to) => {
		edit((current) => {
			current.faults.moveTagOnRelease = to;
		});

		const result = release(produce(NOTES, 1));

		expect(result.status).not.toBe(0);
		expect(result.stdout).toContain('after the release');
	});

	it('fails when the stored release body differs from the notes', () => {
		edit((current) => {
			current.faults.storedBody = NOTES.trimEnd();
		});

		const result = release(produce(NOTES, 1));

		expect(result.status).not.toBe(0);
		expect(result.stdout).toContain('body differs from the recorded notes');
		expect(result.stdout).not.toContain('Released');
	});
});

describe('verify mode', () => {
	it('releases an existing tag at the commit', () => {
		edit((current) => {
			current.refs[TAG] = commit(COMMIT);
		});

		const result = release(produce(NOTES, 1), { mode: 'verify' });

		expect(result.status, result.stdout + result.stderr).toBe(0);
		expect(releases()).toHaveLength(1);
	});

	it('never creates an absent tag', () => {
		const result = release(produce(NOTES, 1), { mode: 'verify' });

		expect(result.status).not.toBe(0);
		expect(result.stdout).toContain('verify mode never creates it');
		expect(state().refs).toEqual({});
		expect(releases()).toEqual([]);
	});
});

describe('existing releases', () => {
	beforeEach(() =>
		edit((current) => {
			current.refs[TAG] = commit(COMMIT);
		})
	);

	it('keeps a release with other notes and warns with both digests', () => {
		const witness = produce(NOTES, 1);
		const other = '## Features\n\n- Different published notes.\n';
		edit((current) => {
			current.releases = [{ tag_name: TAG, draft: false, body: other }];
		});

		const result = release(witness);

		expect(result.status, result.stdout + result.stderr).toBe(0);
		expect(releases()).toEqual([{ tag_name: TAG, draft: false, body: other }]);
		expect(result.stdout).toContain(
			`::warning::The ${TAG} release body has sha256 ${sha256(other)}, the notes of this run ${witness.sha256}.`
		);
		expect(creates()).toEqual([]);
	});

	it('accepts a release with the same notes without a warning', () => {
		edit((current) => {
			current.releases = [{ tag_name: TAG, draft: false, body: NOTES }];
		});

		const result = release(produce(NOTES, 1));

		expect(result.status, result.stdout + result.stderr).toBe(0);
		expect(result.stdout).not.toContain('::warning::');
		expect(creates()).toEqual([]);
	});

	it('finds a release past the first page', () => {
		edit((current) => {
			current.releases = [
				...Array.from({ length: 30 }, (_, index) => ({ tag_name: `pkg@1.0.${index}`, draft: false, body: '' })),
				{ tag_name: TAG, draft: false, body: NOTES }
			];
		});

		const result = release(produce(NOTES, 1));

		expect(result.status, result.stdout + result.stderr).toBe(0);
		expect(result.stdout).toContain(`${TAG} already has a release`);
		expect(creates()).toEqual([]);
	});

	it('leaves a draft release alone and fails', () => {
		edit((current) => {
			current.releases = [{ tag_name: TAG, draft: true, body: NOTES }];
		});

		const result = release(produce(NOTES, 1));

		expect(result.status).not.toBe(0);
		expect(result.stdout).toContain(`::error::A draft release for ${TAG} exists.`);
		expect(releases()).toEqual([{ tag_name: TAG, draft: true, body: NOTES }]);
		expect(creates()).toEqual([]);
	});

	it('fails when the release list fails', () => {
		edit((current) => {
			current.faults.listStatus = 502;
		});

		const result = release(produce(NOTES, 1));

		expect(result.status).not.toBe(0);
		expect(result.stdout).toContain('::error::Listing the releases failed.');
		expect(creates()).toEqual([]);
	});
});

describe('inputs and transport', () => {
	it.each([
		['an empty artifact id', { artifactId: '' }],
		['two artifact ids', { artifactId: '1000,1001' }],
		['an empty digest', { sha256: '' }],
		['a short digest', { sha256: 'abc' }]
	])('fails before the download on %s', (_, change) => {
		const result = release({ ...produce(NOTES, 1), ...change });

		expect(result.status).not.toBe(0);
		expect(downloads).toEqual([]);
		expect(state().log).toEqual([]);
	});

	it.each([
		['a short commit', { commit: 'abc' }],
		['a tag with ..', { tag: 'v1..2' }],
		['an unknown mode', { mode: 'replace' }],
		['an unknown latest', { latest: 'yes' }],
		['a latest prerelease', { latest: 'true', prerelease: 'true' }]
	])('fails before the download on %s', (_, options) => {
		const result = release(produce(NOTES, 1), options);

		expect(result.status).not.toBe(0);
		expect(downloads).toEqual([]);
	});

	it('fails on a missing artifact', () => {
		const result = release({ ...produce(NOTES, 1), artifactId: '999' });

		expect(result.status).not.toBe(0);
		expect(result.stdout).toContain('exactly one regular file');
		expect(state().log).toEqual([]);
	});

	it.each<[string, (bytes: Buffer) => Layout]>([
		['an extra file', (bytes) => ({ 'notes.md': bytes.toString('utf8'), 'other.md': 'x' })],
		['a hidden file', (bytes) => ({ 'notes.md': bytes.toString('utf8'), '.extra': 'x' })],
		['a sole symlink to the right bytes', (bytes) => ({ '../real.md': bytes.toString('utf8'), 'notes.md': { symlinkTo: 'real.md' } })]
	])('fails on an artifact with %s', (_, layout) => {
		const result = release(produce(NOTES, 1), { layout });

		expect(result.status).not.toBe(0);
		expect(result.stdout).toContain('exactly one regular file');
		expect(state().log).toEqual([]);
	});

	it('fails on a digest mismatch and touches nothing', () => {
		const witness = produce(NOTES, 1);
		store.set(witness.artifactId, Buffer.from(`${NOTES}tampered\n`));

		const result = release(witness);

		expect(result.status).not.toBe(0);
		expect(result.stdout).toContain('is not the release notes the producer recorded');
		expect(state().log).toEqual([]);
	});
});

describe('wiring', () => {
	it('checks the inputs, then downloads exactly the notes artifact id, then releases', () => {
		const steps = workflow.jobs.release.steps;
		const download = steps.findIndex((step) => step.uses?.startsWith('actions/download-artifact@'));
		expect(steps[download]).toMatchObject({
			uses: 'actions/download-artifact@9000827ccba6bdab643e8b6fd33ac0654aef8333',
			with: { 'artifact-ids': '${{ inputs.notes-artifact-id }}', path: '${{ runner.temp }}/notes' }
		});
		expect(steps.findIndex((step) => step.name === 'Check the inputs')).toBe(download - 1);
		expect(steps.findIndex((step) => step.name === 'Create the tag and the release')).toBe(download + 1);
	});

	it('stages, uploads and records the witness only with a notes-artifact', () => {
		const witness = action.runs.steps.filter((step) => step.id?.startsWith('witness'));
		expect(witness.map((step) => step.id)).toEqual(['witness-stage', 'witness-upload', 'witness']);
		for (const step of witness) expect(step.if, step.id).toBe("inputs.notes-artifact != ''");
	});

	it('exposes the uploaded id and the recorded digest of the staged file', () => {
		const upload = action.runs.steps.find((step) => step.id === 'witness-upload');
		expect(upload?.with).toMatchObject({ path: '${{ steps.witness-stage.outputs.file }}', overwrite: true, 'retention-days': 90 });
		expect(action.runs.steps.find((step) => step.id === 'witness')?.run).toContain('sha256sum "$FILE"');
		expect(action.outputs['notes-artifact-id']?.value).toBe('${{ steps.witness-upload.outputs.artifact-id }}');
		expect(action.outputs['notes-sha256']?.value).toBe('${{ steps.witness.outputs.sha256 }}');
	});

	it('passes the pr-guardrails notes witness and commit to the release job', () => {
		const { notes, release: job } = selfRelease.jobs;
		expect(notes.steps.find((step) => step.id === 'notes')?.with).toMatchObject({ 'notes-artifact': 'release-notes' });
		expect(notes.outputs).toMatchObject({
			'notes-artifact-id': '${{ steps.notes.outputs.notes-artifact-id }}',
			'notes-sha256': '${{ steps.notes.outputs.notes-sha256 }}'
		});
		expect(job).toMatchObject({
			needs: 'notes',
			if: "needs.notes.outputs.release == 'true'",
			permissions: { contents: 'write' },
			uses: './.github/workflows/github-release.yml',
			with: {
				tag: 'v${{ needs.notes.outputs.version }}',
				commit: '${{ github.sha }}',
				mode: 'create',
				'notes-artifact-id': '${{ needs.notes.outputs.notes-artifact-id }}',
				'notes-sha256': '${{ needs.notes.outputs.notes-sha256 }}'
			}
		});
	});
});

describe('pr-guardrails version gate', () => {
	function gate() {
		writeFileSync(path.join(root, 'CHANGELOG.md'), '# Changelog\n\n## 1.4.0 (2026-12-12)\n\n### Features\n\n- A.\n');
		edit((current) => {
			current.repository = 'stickerdaniel/pr-guardrails';
		});
		const output = path.join(root, 'gate-output');
		writeFileSync(output, '');
		const result = bash(GATE, { RUNNER_TEMP: root, GITHUB_REPOSITORY: 'stickerdaniel/pr-guardrails', GITHUB_OUTPUT: output });
		return { ...result, output: readFileSync(output, 'utf8') };
	}

	it('releases an untagged version', () => {
		expect(gate().output).toBe('release=true\nversion=1.4.0\n');
	});

	it('skips a tagged version, so a rerun of all jobs releases nothing', () => {
		edit((current) => {
			current.refs['v1.4.0'] = commit(COMMIT);
		});

		expect(gate().output).toBe('release=false\nversion=1.4.0\n');
	});

	it('fails on a tag lookup error', () => {
		edit((current) => {
			current.faults.refReadStatus = 502;
		});

		const result = gate();

		expect(result.status).not.toBe(0);
		expect(result.output).toBe('');
	});
});
