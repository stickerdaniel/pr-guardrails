import { afterAll, describe, expect, it } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { MISSING_ACTIONLINT } from '../src/main';
import { INVALID_EXCEPTIONS } from '../src/workflow-lint';
import { runAction } from './fixtures/github';

const ACTIONLINT = process.env.GUARDRAILS_ACTIONLINT ?? Bun.which('actionlint') ?? '';
const CHECKOUT = 'actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1 # v7.0.1';
const SETUP_BUN = 'oven-sh/setup-bun@0c5077e51419868618aeaa5fe8019c62421857d6 # v2.2.0';
const WORKSPACES = mkdtempSync(path.join(tmpdir(), 'pr-guardrails-lint-'));
let workspaceCount = 0;

afterAll(() => rmSync(WORKSPACES, { recursive: true, force: true }));

function workspace(files: Record<string, string>): string {
	workspaceCount++;
	const root = path.join(WORKSPACES, `workspace-${workspaceCount}`);
	for (const [file, text] of Object.entries(files)) {
		mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
		writeFileSync(path.join(root, file), text);
	}
	mkdirSync(path.join(root, '.github', 'workflows'), { recursive: true });
	return root;
}

async function lint(root: string, exceptions = '') {
	return runAction({
		inputs: { check: 'workflow-lint', 'workflow-exceptions': exceptions },
		env: {
			GITHUB_EVENT_NAME: 'pull_request',
			GITHUB_WORKSPACE: root,
			GUARDRAILS_ACTIONLINT: ACTIONLINT,
			GUARDRAILS_TOKEN: ''
		}
	});
}

function workflow(on: string, jobs: string, permissions = 'permissions:\n  contents: read\n'): string {
	return `name: CI\non:\n${on}\n${permissions}jobs:\n${jobs}`;
}

const PR = '  pull_request:';
const TARGET = '  pull_request_target:\n    types: [opened, edited, reopened, synchronize]';
const readJob = (steps: string, extra = '') =>
	`  build:\n    runs-on: ubuntu-latest\n${extra}    steps:\n${steps}`;
const checkoutStep = (options = '') => `      - uses: ${CHECKOUT}\n${options}`;

describe('workflow lint', () => {
	it('finds actionlint for these tests', () => {
		expect(ACTIONLINT).not.toBe('');
	});

	it('passes a read-only workflow with pinned refs, local actions and hosted runners', async () => {
		const root = workspace({
			'.github/workflows/ci.yml': workflow(
				`${PR}\n  push:\n    branches: [main]`,
				[
					readJob(`${checkoutStep('        with:\n          persist-credentials: false\n')}      - uses: ./.github/actions/setup\n      - run: echo "$PR" "\${{ github.event.pull_request.number }}"\n        env:\n          PR: \${{ github.event.pull_request.title }}\n`),
					'  matrix:\n    strategy:\n      matrix:\n        runner: [ubuntu-24.04, macos-15, windows-2025]\n    runs-on: ${{ matrix.runner }}\n    steps:\n      - run: echo ok\n',
					'  reuse:\n    uses: ./.github/workflows/reusable.yml\n'
				].join('')
			),
			'.github/workflows/reusable.yml': workflow('  workflow_call:', readJob('      - run: echo reused\n')),
			'.github/actions/setup/action.yml': `name: Setup\ndescription: Set up Bun\nruns:\n  using: composite\n  steps:\n    - uses: ${SETUP_BUN}\n    - shell: bash\n      run: bun --version\n`
		});
		const run = await lint(root);
		expect(run.errors).toEqual([]);
		expect(run.exitCode).toBe(0);
	});

	it('reports an actionlint syntax error as an annotation on the file', async () => {
		const root = workspace({
			'.github/workflows/ci.yml': workflow(PR, `${readJob('      - run: echo ok\n')}    runs-onn: ubuntu-latest\n`)
		});
		const run = await lint(root);
		expect(run.exitCode).toBe(1);
		expect(run.lines.some((line) => line.startsWith('::error file=.github/workflows/ci.yml,line=') && line.includes('runs-onn'))).toBe(true);
	});

	it('ignores an actionlint configuration from the checkout', async () => {
		const root = workspace({
			'.github/actionlint.yaml': 'paths:\n  .github/workflows/**/*.yml:\n    ignore: [".*"]\n',
			'.github/workflows/ci.yml': workflow(PR, `${readJob('      - run: echo ok\n')}    runs-onn: ubuntu-latest\n`)
		});
		expect((await lint(root)).exitCode).toBe(1);
	});

	it('accepts concurrency.queue, which actionlint 1.7.12 does not know', async () => {
		const root = workspace({
			'.github/workflows/ci.yml': workflow(PR, readJob('      - run: echo ok\n'), 'permissions:\n  contents: read\nconcurrency:\n  group: ci\n  queue: max\n')
		});
		expect((await lint(root)).errors).toEqual([]);
	});

	it('accepts cache-mode, which actionlint 1.7.12 does not know', async () => {
		const jobs = `${readJob('      - run: echo ok\n')}    cache-mode: none\n`;
		const root = workspace({
			'.github/workflows/ci.yml': workflow(PR, jobs, 'permissions:\n  contents: read\ncache-mode: read\n')
		});
		expect((await lint(root)).errors).toEqual([]);
	});

	it.each([
		['a step tag', readJob('      - uses: actions/checkout@v4\n'), 'step 1 of job build uses a reference that is not a full commit SHA.'],
		['a step branch', readJob('      - uses: actions/checkout@main\n'), 'step 1 of job build uses a reference that is not a full commit SHA.'],
		['an expression ref', readJob('      - uses: actions/checkout@${{ github.sha }}\n'), 'step 1 of job build uses a reference built from an expression.'],
		['a Docker tag', readJob('      - uses: docker://alpine:3\n'), 'step 1 of job build uses a Docker image without a sha256 digest.'],
		['a reusable workflow tag', '  call:\n    uses: octo/repo/.github/workflows/ci.yml@v1\n', 'job call uses a reference that is not a full commit SHA.']
	])('fails %s', async (_label, jobs, message) => {
		const run = await lint(workspace({ '.github/workflows/ci.yml': workflow(PR, jobs) }));
		expect(run.errors).toContain(`.github/workflows/ci.yml: ${message}`);
	});

	it('passes a Docker image with a digest', async () => {
		const jobs = readJob(`      - uses: docker://alpine@sha256:${'a'.repeat(64)}\n`);
		expect((await lint(workspace({ '.github/workflows/ci.yml': workflow(PR, jobs) }))).errors).toEqual([]);
	});

	it('passes a pinned composite action at the repository root through $/', async () => {
		const root = workspace({
			'.github/workflows/ci.yml': workflow(PR, readJob('      - uses: $/\n')),
			'action.yml': `name: Root\ndescription: x\nruns:\n  using: composite\n  steps:\n    - uses: ${SETUP_BUN}\n`
		});
		expect((await lint(root)).errors).toEqual([]);
	});

	it.each(['./', '$/'])('fails a mutable ref inside a composite action at %stools/setup', async (prefix) => {
		const root = workspace({
			'.github/workflows/ci.yml': workflow(PR, readJob(`      - uses: ${prefix}tools/setup\n`)),
			'tools/setup/action.yaml': 'name: Setup\ndescription: x\nruns:\n  using: composite\n  steps:\n    - uses: oven-sh/setup-bun@v2\n'
		});
		expect((await lint(root)).errors).toContain('tools/setup/action.yaml: step 1 uses a reference that is not a full commit SHA.');
	});

	it('fails a local action that cannot be read', async () => {
		const root = workspace({ '.github/workflows/ci.yml': workflow(PR, readJob('      - uses: ./missing\n')) });
		expect((await lint(root)).errors).toContain('.github/workflows/ci.yml: step 1 of job build uses a local action that could not be read.');
	});

	it.each([
		['inherited workflow write', 'permissions:\n  contents: write\n', ''],
		['inherited write-all', 'permissions: write-all\n', ''],
		['job write', 'permissions:\n  contents: read\n', '    permissions:\n      pull-requests: write\n']
	])('fails %s on a pull request event', async (_label, permissions, jobPermissions) => {
		const root = workspace({ '.github/workflows/ci.yml': workflow(PR, readJob('      - run: echo ok\n', jobPermissions), permissions) });
		expect((await lint(root)).errors).toContain('.github/workflows/ci.yml: job build requests write permissions on a pull request event.');
	});

	it('passes only the write permissions of a reviewed exception on a pull request event', async () => {
		const root = workspace({
			'.github/workflows/ci.yml': workflow(PR, readJob('      - run: echo ok\n', '    permissions:\n      contents: write\n      pull-requests: write\n'))
		});
		const exception = (permissions: Record<string, string>) =>
			JSON.stringify([{ path: '.github/workflows/ci.yml', job: 'build', event: 'pull_request', permissions }]);
		expect((await lint(root, exception({ contents: 'write', 'pull-requests': 'write' }))).errors).toEqual([]);
		expect((await lint(root, exception({ contents: 'write' }))).errors).toEqual([
			'.github/workflows/ci.yml: job build requests write permissions on a pull request event.'
		]);
	});

	it('passes write permissions on a push-only workflow', async () => {
		const root = workspace({
			'.github/workflows/release.yml': workflow('  push:\n    branches: [main]', readJob('      - run: echo ok\n'), 'permissions:\n  contents: write\n')
		});
		expect((await lint(root)).errors).toEqual([]);
	});

	it('fails a job without explicit permissions', async () => {
		const root = workspace({ '.github/workflows/ci.yml': workflow(PR, readJob('      - run: echo ok\n'), '') });
		expect((await lint(root)).errors).toContain('.github/workflows/ci.yml: job build has no explicit permissions.');
	});

	it.each([
		['self-hosted', '[self-hosted, linux]'],
		['an expression', '${{ vars.RUNNER }}'],
		['a group', '\n      group: large']
	])('fails a %s runner on a pull request event', async (_label, runner) => {
		const jobs = `  build:\n    runs-on: ${runner}\n    steps:\n      - run: echo ok\n`;
		expect((await lint(workspace({ '.github/workflows/ci.yml': workflow(PR, jobs) }))).errors).toContain(
			'.github/workflows/ci.yml: job build runs on a runner that is not a GitHub-hosted label.'
		);
	});

	it('fails pull request event data interpolated into a shell script', async () => {
		const jobs = readJob('      - run: echo "${{ github.event.pull_request.head.ref }}" "${{ github.head_ref }}"\n');
		expect((await lint(workspace({ '.github/workflows/ci.yml': workflow(PR, jobs) }))).errors).toContain(
			'.github/workflows/ci.yml: step 1 of job build interpolates event data in a shell script.'
		);
	});

	it.each([
		['index access', "${{ github[format('head_{0}', 'ref')] }}"],
		['the bare object', '${{ toJSON(github) }}']
	])('fails %s of the github context in a shell script', async (_label, expression) => {
		const jobs = readJob(`      - run: echo "${expression}"\n`);
		expect((await lint(workspace({ '.github/workflows/ci.yml': workflow(PR, jobs) }))).errors).toEqual([
			'.github/workflows/ci.yml: step 1 of job build interpolates event data in a shell script.'
		]);
	});

	it('fails an unreviewed write and a candidate checkout on pull_request_target', async () => {
		const jobs = readJob(
			checkoutStep('        with:\n          ref: ${{ github.event.pull_request.head.sha }}\n'),
			'    permissions:\n      pull-requests: write\n'
		);
		const errors = (await lint(workspace({ '.github/workflows/label.yml': workflow(TARGET, jobs, 'permissions: {}\n') }))).errors;
		expect(errors).toContain('.github/workflows/label.yml: job build requests write permissions on pull_request_target without an exception.');
		expect(errors).toContain('.github/workflows/label.yml: step 1 of job build checks out code on a privileged event without an exception.');
	});

	it.each(['./', '$/'])('fails a checkout inside a %s composite action on pull_request_target', async (prefix) => {
		const setup = `name: Setup\ndescription: x\nruns:\n  using: composite\n  steps:\n    - uses: ${CHECKOUT}\n`;
		const call = readJob(`      - uses: ${prefix}tools/setup\n`);
		const root = workspace({
			'.github/workflows/ci.yml': workflow(PR, call),
			'.github/workflows/label.yml': workflow(TARGET, call, 'permissions: {}\n'),
			'tools/setup/action.yml': setup
		});
		expect((await lint(root)).errors).toEqual([
			'tools/setup/action.yml: step 1 checks out code on a privileged event without an exception.'
		]);
	});

	it('passes the reviewed label exception and fails a broader write', async () => {
		const exception = JSON.stringify([
			{ path: '.github/workflows/label.yml', job: 'label', event: 'pull_request_target', permissions: { 'pull-requests': 'write' } }
		]);
		const job = (permissions: string) =>
			`  label:\n    runs-on: ubuntu-latest\n    permissions:\n${permissions}    steps:\n      - uses: stickerdaniel/pr-guardrails@${'b'.repeat(40)}\n        with:\n          check: labels\n`;
		const narrow = workspace({ '.github/workflows/label.yml': workflow(TARGET, job('      pull-requests: write\n'), 'permissions: {}\n') });
		expect((await lint(narrow, exception)).errors).toEqual([]);
		const broad = workspace({ '.github/workflows/label.yml': workflow(TARGET, job('      pull-requests: write\n      contents: write\n'), 'permissions: {}\n') });
		expect((await lint(broad, exception)).errors).toEqual([
			'.github/workflows/label.yml: job label requests write permissions on pull_request_target without an exception.'
		]);
	});

	it('requires a statically trusted ref when an exception allows checkout', async () => {
		const exception = JSON.stringify([{ path: '.github/workflows/meta.yml', job: 'build', event: 'pull_request_target', checkout: true }]);
		const head = readJob(checkoutStep('        with:\n          ref: ${{ github.event.pull_request.head.sha }}\n          persist-credentials: false\n'));
		expect((await lint(workspace({ '.github/workflows/meta.yml': workflow(TARGET, head) }), exception)).errors).toEqual([
			'.github/workflows/meta.yml: step 1 of job build checks out a ref that is not statically trusted.'
		]);
		const trusted = readJob(checkoutStep('        with:\n          ref: ${{ github.workflow_sha }}\n          persist-credentials: false\n'));
		expect((await lint(workspace({ '.github/workflows/meta.yml': workflow(TARGET, trusted) }), exception)).errors).toEqual([]);
	});

	it('fails any job on workflow_run without an exception', async () => {
		const root = workspace({ '.github/workflows/after.yml': workflow('  workflow_run:\n    workflows: [CI]\n    types: [completed]', readJob('      - run: echo ok\n')) });
		expect((await lint(root)).errors).toContain('.github/workflows/after.yml: job build runs on workflow_run without an exception.');
	});

	const LABEL_EXCEPTION = (file: string, job: string) =>
		JSON.stringify([{ path: file, job, event: 'pull_request_target', permissions: { 'pull-requests': 'write' } }]);
	const CALLED = `name: Called\non:\n  workflow_call:\npermissions:\n  contents: read\njobs:\n  build:\n    runs-on: [self-hosted, linux]\n    steps:\n${checkoutStep('        with:\n          ref: ${{ github.event.pull_request.head.sha }}\n          persist-credentials: false\n')}      - run: bun ./script.ts\n`;
	const caller = (on: string, permissions: string) =>
		workflow(on, `  entry:\n    permissions:\n${permissions}    uses: ./.github/workflows/called.yml\n`, 'permissions: {}\n');

	it('checks a called local workflow with the privileged context of its caller', async () => {
		const root = workspace({
			'.github/workflows/entry.yml': caller(TARGET, '      pull-requests: write\n'),
			'.github/workflows/called.yml': CALLED
		});
		expect((await lint(root, LABEL_EXCEPTION('.github/workflows/entry.yml', 'entry'))).errors).toEqual([
			'.github/workflows/called.yml: job build called from .github/workflows/entry.yml job entry runs on a runner that is not a GitHub-hosted label.',
			'.github/workflows/called.yml: step 1 of job build called from .github/workflows/entry.yml job entry checks out code on a privileged event without an exception.'
		]);
	});

	const WRITING_CALLED = `name: Called\non:\n  workflow_call:\npermissions:\n  contents: read\njobs:\n  label:\n    runs-on: ubuntu-latest\n    permissions:\n      pull-requests: write\n    steps:\n      - run: echo ok\n  unreviewed:\n    runs-on: ubuntu-latest\n    permissions:\n      pull-requests: write\n    steps:\n      - env:\n          GH_TOKEN: \${{ github.token }}\n        run: gh api -X PATCH /repos/octo/repo/pulls/1 -f state=closed\n`;
	const exceptions = (...entries: [string, string][]) =>
		JSON.stringify(entries.map(([file, job]) => ({ path: file, job, event: 'pull_request_target', permissions: { 'pull-requests': 'write' } })));

	it('needs an exception for each writing job in a called workflow besides the exception of its caller', async () => {
		const files = {
			'.github/workflows/entry.yml': caller(TARGET, '      pull-requests: write\n'),
			'.github/workflows/called.yml': WRITING_CALLED
		};
		const entryOnly = exceptions(['.github/workflows/entry.yml', 'entry']);
		expect((await lint(workspace(files), entryOnly)).errors).toEqual([
			'.github/workflows/called.yml: job label called from .github/workflows/entry.yml job entry requests write permissions on pull_request_target without an exception.',
			'.github/workflows/called.yml: job unreviewed called from .github/workflows/entry.yml job entry requests write permissions on pull_request_target without an exception.'
		]);
		const each = exceptions(
			['.github/workflows/entry.yml', 'entry'],
			['.github/workflows/called.yml', 'label'],
			['.github/workflows/called.yml', 'unreviewed']
		);
		expect((await lint(workspace(files), each)).errors).toEqual([]);
	});

	it('needs a checkout exception for the called job, not for its caller', async () => {
		const files = {
			'.github/workflows/entry.yml': caller(TARGET, '      pull-requests: write\n'),
			'.github/workflows/called.yml': CALLED.replace('[self-hosted, linux]', 'ubuntu-latest')
		};
		const entry = { path: '.github/workflows/entry.yml', job: 'entry', event: 'pull_request_target', permissions: { 'pull-requests': 'write' }, checkout: true };
		expect((await lint(workspace(files), JSON.stringify([entry]))).errors).toEqual([
			'.github/workflows/called.yml: step 1 of job build called from .github/workflows/entry.yml job entry checks out code on a privileged event without an exception.'
		]);
		const called = { path: '.github/workflows/called.yml', job: 'build', event: 'pull_request_target', checkout: true };
		expect((await lint(workspace(files), JSON.stringify([entry, called]))).errors).toEqual([
			'.github/workflows/called.yml: step 1 of job build called from .github/workflows/entry.yml job entry checks out a ref that is not statically trusted.'
		]);
	});

	const WORKFLOW_RUN = '  workflow_run:\n    workflows: [CI]\n    types: [completed]';
	const readCaller = (on: string, target: string) =>
		workflow(on, `  call:\n    permissions:\n      contents: read\n    uses: ./.github/workflows/${target}\n    secrets: inherit\n`);
	const READ_CALLED = workflow('  workflow_call:', readJob('      - run: echo build\n', '    permissions:\n      contents: read\n'));
	const runException = (file: string, job: string, event = 'workflow_run') => ({ path: `.github/workflows/${file}`, job, event });

	it('needs a workflow_run exception for a read-only called job and passes with its own entry', async () => {
		const files = { '.github/workflows/main.yml': readCaller(WORKFLOW_RUN, 'called.yml'), '.github/workflows/called.yml': READ_CALLED };
		const caller = runException('main.yml', 'call');
		expect((await lint(workspace(files), JSON.stringify([caller]))).errors).toEqual([
			'.github/workflows/called.yml: job build called from .github/workflows/main.yml job call runs on workflow_run without an exception.'
		]);
		expect((await lint(workspace(files), JSON.stringify([caller, runException('called.yml', 'build')]))).errors).toEqual([]);
	});

	it('needs a workflow_run exception for each job of a nested call', async () => {
		const root = workspace({
			'.github/workflows/main.yml': readCaller(WORKFLOW_RUN, 'hop.yml'),
			'.github/workflows/hop.yml': workflow('  workflow_call:', '  hop:\n    permissions:\n      contents: read\n    uses: ./.github/workflows/called.yml\n'),
			'.github/workflows/called.yml': READ_CALLED
		});
		expect((await lint(root, JSON.stringify([runException('main.yml', 'call')]))).errors).toEqual([
			'.github/workflows/called.yml: job build called from .github/workflows/hop.yml job hop runs on workflow_run without an exception.',
			'.github/workflows/hop.yml: job hop called from .github/workflows/main.yml job call runs on workflow_run without an exception.'
		]);
	});

	it('does not let a pull_request_target exception of a called job cover its workflow_run caller', async () => {
		const root = workspace({
			'.github/workflows/target.yml': readCaller(TARGET, 'called.yml'),
			'.github/workflows/main.yml': readCaller(WORKFLOW_RUN, 'called.yml'),
			'.github/workflows/called.yml': READ_CALLED
		});
		const exceptions = [runException('main.yml', 'call'), runException('called.yml', 'build', 'pull_request_target')];
		expect((await lint(root, JSON.stringify(exceptions))).errors).toEqual([
			'.github/workflows/called.yml: job build called from .github/workflows/main.yml job call runs on workflow_run without an exception.'
		]);
	});

	it('checks the same called workflow under a read-only pull_request caller with the unprivileged rules', async () => {
		const root = workspace({
			'.github/workflows/entry.yml': caller(PR, '      contents: read\n'),
			'.github/workflows/called.yml': CALLED
		});
		expect((await lint(root)).errors).toEqual([
			'.github/workflows/called.yml: job build called from .github/workflows/entry.yml job entry runs on a runner that is not a GitHub-hosted label.'
		]);
	});

	it('fails a called local workflow that is missing', async () => {
		const root = workspace({ '.github/workflows/entry.yml': caller(PR, '      contents: read\n') });
		expect((await lint(root)).errors).toContain(
			'.github/workflows/entry.yml: job entry calls .github/workflows/called.yml, which could not be read.'
		);
	});

	it('fails a called local workflow that does not parse as a workflow', async () => {
		const root = workspace({
			'.github/workflows/entry.yml': caller(PR, '      contents: read\n'),
			'.github/workflows/called.yml': '- not\n- a workflow\n'
		});
		expect((await lint(root)).errors).toContain(
			'.github/workflows/entry.yml: job entry calls .github/workflows/called.yml, which could not be parsed as a workflow.'
		);
	});

	it('ends at a call cycle and fails beyond ten nested workflow files', async () => {
		const call = (next: number) =>
			workflow('  workflow_call:', `  hop:\n    uses: ./.github/workflows/w${next}.yml\n`);
		const cycle = workspace({
			'.github/workflows/entry.yml': workflow(PR, '  hop:\n    uses: ./.github/workflows/w1.yml\n'),
			'.github/workflows/w1.yml': call(2),
			'.github/workflows/w2.yml': call(1)
		});
		expect((await lint(cycle)).errors.filter((error) => error.includes('nested'))).toEqual([]);
		const chain: Record<string, string> = { '.github/workflows/entry.yml': workflow(PR, '  hop:\n    uses: ./.github/workflows/w1.yml\n') };
		for (let index = 1; index <= 10; index++) chain[`.github/workflows/w${index}.yml`] = call(index + 1);
		chain['.github/workflows/w11.yml'] = workflow('  workflow_call:', readJob('      - run: echo deep\n'));
		expect((await lint(workspace(chain))).errors).toContain(
			'.github/workflows/w9.yml: job hop called from .github/workflows/w8.yml job hop calls .github/workflows/w10.yml beyond 10 nested workflow files.'
		);
	});

	const RULE =
		'Under a privileged event, a workflow takes from the event only the pull request number and the head and base SHA, outside if, name and run-name.';
	const TITLE = '${{ github.event.pull_request.title }}';
	const SCRIPT = `actions/github-script@${'c'.repeat(40)}`;
	const ACTION = `octo/deploy@${'d'.repeat(40)}`;
	const NO_CONTEXT =
		'context "github" is not allowed here. no context is available here. see https://docs.github.com/en/actions/learn-github-actions/contexts#context-availability for more details [expression]';
	const held = (path: string, job = 'job label', file = '.github/workflows/label.yml') =>
		`${file}: ${job} holds event data in ${path}. ${RULE}`;
	const labelJob = (values: string, step = '      - env:\n          GH_TOKEN: ${{ github.token }}\n        run: echo okay\n') =>
		`  label:\n    runs-on: ubuntu-latest\n    permissions:\n      pull-requests: write\n${values}    steps:\n${step}`;
	const privileged = (jobs: string, top = '') => workflow(TARGET, jobs, `permissions: {}\n${top}`);
	const lintLabel = async (text: string) =>
		(await lint(workspace({ '.github/workflows/label.yml': text }), LABEL_EXCEPTION('.github/workflows/label.yml', 'label'))).errors;

	it.each([
		['job defaults.run.shell with the body', privileged(labelJob('    defaults:\n      run:\n        shell: ${{ github.event.pull_request.body }}\n')), [held('defaults.run.shell')]],
		['job defaults.run.shell with the title', privileged(labelJob(`    defaults:\n      run:\n        shell: ${TITLE}\n`)), [held('defaults.run.shell')]],
		['workflow defaults.run.shell', privileged(labelJob(''), `defaults:\n  run:\n    shell: ${TITLE}\n`), [NO_CONTEXT, held('workflow defaults.run.shell')]],
		['a step shell', privileged(labelJob('', `      - shell: ${TITLE}\n        run: echo okay\n`)), [NO_CONTEXT, held('steps[0].shell')]],
		['a step working-directory', privileged(labelJob('', `      - working-directory: ${TITLE}\n        run: echo okay\n`)), [held('steps[0].working-directory')]],
		['a step with value', privileged(labelJob('', `      - uses: ${ACTION}\n        with:\n          command: ${TITLE}\n`)), [held('steps[0].with.command')]],
		['strategy.matrix', privileged(labelJob(`    strategy:\n      matrix:\n        title:\n          - ${TITLE}\n`)), [held('strategy.matrix.title[0]')]],
		['outputs', privileged(labelJob(`    outputs:\n      title: ${TITLE}\n`)), [held('outputs.title')]],
		[
			'runs-on',
			privileged(labelJob('').replace('runs-on: ubuntu-latest', `runs-on: ${TITLE}`)),
			['.github/workflows/label.yml: job label runs on a runner that is not a GitHub-hosted label.', held('runs-on')]
		],
		['step env', privileged(labelJob('', `      - env:\n          BODY: ${TITLE}\n        run: bash -c "$BODY"\n`)), [held('steps[0].env.BODY')]],
		['job env', privileged(labelJob('    env:\n      BODY: ${{ github.head_ref }}\n')), [held('env.BODY')]],
		['workflow env', privileged(labelJob(''), 'env:\n  BODY: ${{ toJSON(github.event) }}\n'), [held('workflow env.BODY')]],
		['workflow concurrency.group', privileged(labelJob(''), `concurrency:\n  group: ${TITLE}\n  cancel-in-progress: true\n`), [held('workflow concurrency.group')]],
		[
			'workflow concurrency.cancel-in-progress',
			privileged(labelJob(''), 'concurrency:\n  group: label\n  cancel-in-progress: ${{ github.event.pull_request.draft }}\n'),
			[held('workflow concurrency.cancel-in-progress')]
		],
		[
			'a workflow_call input default',
			workflow(`${TARGET}\n  workflow_call:\n    inputs:\n      command:\n        type: string\n        default: ${TITLE}`, labelJob(''), 'permissions: {}\n'),
			[held('workflow on.workflow_call.inputs.command.default')]
		],
		['container.image', privileged(labelJob(`    container:\n      image: ${TITLE}\n`)), [held('container.image')]],
		['the container shorthand', privileged(labelJob(`    container: ${TITLE}\n`)), [held('container')]],
		['container.options', privileged(labelJob(`    container:\n      image: node:24\n      options: --hostname ${TITLE}\n`)), [held('container.options')]],
		['an element of container.volumes', privileged(labelJob(`    container:\n      image: node:24\n      volumes:\n        - /tmp:/data\n        - ${TITLE}:/data2\n`)), [held('container.volumes[1]')]],
		['container.env', privileged(labelJob(`    container:\n      image: node:24\n      env:\n        BODY: ${TITLE}\n`)), [held('container.env.BODY')]],
		['services.<id>.image', privileged(labelJob(`    services:\n      db:\n        image: ${TITLE}\n`)), [held('services.db.image')]],
		['services.<id>.env', privileged(labelJob(`    services:\n      db:\n        image: postgres:17\n        env:\n          BODY: ${TITLE}\n`)), [held('services.db.env.BODY')]]
	])('fails event text in %s on a privileged event', async (_label, text, expected) => {
		expect(await lintLabel(text)).toEqual(expected);
	});

	it('fails event text in the with value of a job that calls a workflow', async () => {
		const root = workspace({
			'.github/workflows/label.yml': privileged(`  call:\n    permissions:\n      contents: read\n    uses: ./.github/workflows/called.yml\n    with:\n      title: ${TITLE}\n`),
			'.github/workflows/called.yml': workflow('  workflow_call:\n    inputs:\n      title:\n        type: string', readJob('      - run: echo ok\n'))
		});
		expect((await lint(root)).errors).toEqual([held('with.title', 'job call')]);
	});

	it.each([
		['index access', "${{ github['event']['pull_request']['title'] }}"],
		['the bare object', '${{ toJSON(github) }}'],
		['a wildcard', "${{ join(github.*, ' ') }}"],
		['an index after a safe chain', "${{ github.event.pull_request['title'] }}"],
		['a member after a safe value', '${{ github.event.pull_request.head.sha.length }}'],
		['a spaced head_ref in upper case', '${{ GITHUB . HEAD_REF }}'],
		['the branch name of a workflow_run', '${{ github.event.workflow_run.head_branch }}'],
		['the title of a workflow_run', '${{ github.event.workflow_run.display_title }}'],
		['the commit message of a workflow_run', '${{ github.event.workflow_run.head_commit.message }}'],
		['a member after the head SHA of a workflow_run', '${{ github.event.workflow_run.head_sha.length }}'],
		['a literal that holds the closing braces', "${{ format('}}{0}', github.event.pull_request.title) }}"]
	])('fails %s of the github context in privileged env', async (_label, expression) => {
		const text = privileged(labelJob('', `      - env:\n          BODY: ${expression}\n        run: bash -c "$BODY"\n`));
		expect(await lintLabel(text)).toEqual([held('steps[0].env.BODY')]);
	});

	it('passes event text in if and name of a job and a step', async () => {
		const text = privileged(
			`  label:\n    if: \${{ !github.event.pull_request.head.repo.fork }}\n    name: Label ${TITLE}\n    runs-on: ubuntu-latest\n    permissions:\n      pull-requests: write\n    steps:\n      - if: \${{ !github.event.pull_request.head.repo.fork }}\n        name: Step ${TITLE}\n        run: echo okay\n`
		);
		expect(await lintLabel(text)).toEqual([]);
	});

	it('passes the number and SHAs in with, env, concurrency and container on a privileged event', async () => {
		const values =
			'    concurrency:\n      group: label-${{ github.event.pull_request.number }}\n' +
			'    container:\n      image: ghcr.io/octo/app:${{ github.sha }}\n      env:\n        HEAD: ${{ github.event.pull_request.head.sha }}\n' +
			'    env:\n      PR: ${{ github.event.pull_request.number }}\n';
		const step = `      - uses: ${SCRIPT}\n        with:\n          script: core.info('\${{ github.event.pull_request.head.sha }} \${{ github.sha }}')\n`;
		expect(await lintLabel(privileged(labelJob(values, step)))).toEqual([]);
	});

	it.each([
		['passes the head SHA', '${{ github.event.workflow_run.head_sha }}', []],
		['fails the branch name', '${{ github.event.workflow_run.head_branch }}', [held('concurrency.group', 'job status', '.github/workflows/status.yml')]]
	])('%s of a workflow_run in a concurrency group', async (_label, group, expected) => {
		const job = `  status:\n    runs-on: ubuntu-latest\n    permissions:\n      statuses: write\n    concurrency:\n      group: status-${group}\n    steps:\n      - run: echo okay\n`;
		const root = workspace({ '.github/workflows/status.yml': workflow(WORKFLOW_RUN, job, 'permissions: {}\n') });
		const exception = { ...runException('status.yml', 'status'), permissions: { statuses: 'write' } };
		expect((await lint(root, JSON.stringify([exception]))).errors).toEqual(expected);
	});

	it('passes the title in run-name and the number in the workflow concurrency group', async () => {
		const top = `run-name: ${TITLE}\nconcurrency:\n  group: label-\${{ github.event.pull_request.number }}\n  cancel-in-progress: true\n`;
		expect(await lintLabel(privileged(labelJob(''), top))).toEqual([]);
	});

	it('passes readable github context values, a github literal and contexts that only end in github', async () => {
		const values = [
			'${{ github.sha }}',
			'${{ github.repository }}',
			'${{ github.event_name }}',
			'${{ github.event.number }}',
			'${{ github.event.pull_request.number }}',
			'${{ github . event . pull_request . head . sha }}',
			'${{ github.event.pull_request.base.sha }}',
			'${{ github.event.workflow_run.head_sha }}',
			"${{ contains(github.ref, 'github') }}",
			'${{ steps.github.outputs.ref }}'
		];
		const step = `      - id: github\n        run: echo "ref=main" >> "$GITHUB_OUTPUT"\n      - env:\n          BODY: ${values.join(' ')}\n        run: bash -c "$BODY"\n`;
		expect(await lintLabel(privileged(labelJob('', step)))).toEqual([]);
	});

	it('passes literal images, a github.sha tag and the pull request number in a container and a service', async () => {
		const values =
			'    container:\n      image: ghcr.io/octo/app:${{ github.sha }}\n      env:\n        PR: ${{ github.event.pull_request.number }}\n' +
			'    services:\n      db:\n        image: postgres:17\n        env:\n          PR: ${{ github.event.pull_request.number }}\n      cache:\n        image: redis:8\n';
		expect(await lintLabel(privileged(labelJob(values)))).toEqual([]);
	});

	it('passes event text in env, container, defaults and a step with on pull_request', async () => {
		const values = `    defaults:\n      run:\n        shell: ${TITLE}\n    container:\n      image: ${TITLE}\n`;
		const steps = `      - env:\n          BODY: ${TITLE}\n        run: echo "$BODY"\n      - uses: ${ACTION}\n        with:\n          command: ${TITLE}\n`;
		expect((await lint(workspace({ '.github/workflows/ci.yml': workflow(PR, readJob(steps, values)) }))).errors).toEqual([]);
	});

	it('fails event text in a step with of a called job under a privileged caller', async () => {
		const root = workspace({
			'.github/workflows/entry.yml': caller(TARGET, '      contents: read\n'),
			'.github/workflows/called.yml': workflow('  workflow_call:', readJob(`      - uses: ${ACTION}\n        with:\n          command: ${TITLE}\n`))
		});
		expect((await lint(root)).errors).toEqual([
			held('steps[0].with.command', 'job build called from .github/workflows/entry.yml job entry', '.github/workflows/called.yml')
		]);
	});

	it('reads the run text of a called job once, in the scan of its own file', async () => {
		const root = workspace({
			'.github/workflows/entry.yml': caller(TARGET, '      contents: read\n'),
			'.github/workflows/called.yml': workflow('  workflow_call:', readJob('      - run: echo "${{ toJSON(github) }}"\n'))
		});
		expect((await lint(root)).errors).toEqual(['.github/workflows/called.yml: step 1 of job build interpolates event data in a shell script.']);
	});

	it('fails an exception that matches no job', async () => {
		const exception = JSON.stringify([{ path: '.github/workflows/gone.yml', job: 'label', event: 'pull_request_target' }]);
		const root = workspace({ '.github/workflows/ci.yml': workflow(PR, readJob('      - run: echo ok\n')) });
		expect((await lint(root, exception)).errors).toEqual([
			'The exception for .github/workflows/gone.yml job label on pull_request_target matches no job.'
		]);
	});

	it('fails a symlinked workflow file', async () => {
		const root = workspace({ 'elsewhere.yml': workflow(PR, readJob('      - run: echo ok\n')) });
		symlinkSync(path.join(root, 'elsewhere.yml'), path.join(root, '.github/workflows/ci.yml'));
		expect((await lint(root)).errors).toContain('.github/workflows/ci.yml is not a regular file.');
	});

	it.each([
		'{}',
		'[{"path":".github/workflows/a.yml","job":"a","event":"push"}]',
		'[{"path":".github/workflows/a.yml","job":"a","event":"pull_request_target","permissions":{"contents":"read"}}]',
		'[{"path":"../a.yml","job":"a","event":"pull_request_target"}]',
		'[{"path":".github/workflows/a.yml","job":"a","event":"pull_request_target","scopes":[]}]'
	])('refuses the exception policy %s', async (exceptions) => {
		const root = workspace({ '.github/workflows/ci.yml': workflow(PR, readJob('      - run: echo ok\n')) });
		expect((await lint(root, exceptions)).errors).toEqual([INVALID_EXCEPTIONS]);
	});

	it('refuses to run without actionlint', async () => {
		const run = await runAction({
			inputs: { check: 'workflow-lint' },
			env: { GITHUB_WORKSPACE: workspace({}), GUARDRAILS_ACTIONLINT: '', GUARDRAILS_TOKEN: '' }
		});
		expect(run.errors).toEqual([MISSING_ACTIONLINT]);
	});
});
