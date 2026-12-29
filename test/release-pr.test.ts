import { afterAll, describe, expect, it } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { parse } from 'yaml';
import type { Fetch } from '../src/github';
import { INVALID_ENTRIES } from '../src/main';
import { MAX_BODY_CHARS, MISSING_FIRST_VERSION, PRERELEASE_SECTION, UNSTABLE_VERSION } from '../src/release-pr';
import { runAction } from './fixtures/github';

const ROOT = path.resolve(import.meta.dirname, '..');
const REPO = 'stickerdaniel/release-pr-probe';
const SCRATCH = mkdtempSync(path.join(tmpdir(), 'pr-guardrails-release-pr-'));
const [OPEN_PULL]: [{ body: string; user: object; head: { ref: string; repo: { full_name: string } } }] = JSON.parse(
	readFileSync(path.join(import.meta.dirname, 'fixtures/api/release-pulls.json'), 'utf8')
);
const HUMAN = { login: 'stickerdaniel', id: 1, type: 'User' };

afterAll(() => rmSync(SCRATCH, { recursive: true, force: true }));

const dated = (version: string, text = '- One.') => `# Changelog\n\n## ${version} (2026-12-12)\n\n${text}\n`;
const bracketed = (version: string, text = '- One.') => `# Changelog\n\n## [${version}] - 2026-12-12\n\n${text}\n`;

function workspace(changelog: string, fragments: readonly string[] = []): string {
	const root = mkdtempSync(path.join(SCRATCH, 'workspace-'));
	mkdirSync(path.join(root, 'changelog.d'));
	for (const name of ['README.md', '.gitkeep', ...fragments]) writeFileSync(path.join(root, 'changelog.d', name), 'Text.\n');
	writeFileSync(path.join(root, 'CHANGELOG.md'), changelog);
	return root;
}

const pullsApi =
	(pulls: readonly object[]): Fetch =>
	async (input) => {
		const url = new URL(input);
		const known =
			url.pathname === `/repos/${REPO}/pulls` &&
			url.searchParams.get('state') === 'open' &&
			url.searchParams.get('head') === 'stickerdaniel:release/next';
		return Response.json(known ? pulls : { message: 'Not Found' }, { status: known ? 200 : 404 });
	};

interface Next {
	changelog?: string;
	fragments?: string[];
	inputs?: Record<string, string>;
	pulls?: object[];
}

async function next({ changelog = dated('1.4.2'), fragments = ['7.fix.md'], inputs = {}, pulls = [] }: Next) {
	const root = workspace(changelog, fragments);
	const file = path.join(root, 'output');
	const run = await runAction({
		inputs: { check: 'next-version', ...inputs },
		fetch: pullsApi(pulls),
		env: { GITHUB_WORKSPACE: root, GITHUB_REPOSITORY: REPO, GITHUB_OUTPUT: file }
	});
	const rows = existsSync(file) ? readFileSync(file, 'utf8').trimEnd().split('\n') : [];
	return { ...run, outputs: Object.fromEntries(rows.map((row) => row.split('='))) };
}

async function body(section: string, inputs: Record<string, string> = {}, changelog = dated('0.7.0', section)) {
	const root = workspace(changelog);
	const run = await runAction({
		inputs: {
			check: 'release-pr-body',
			'release-version': '0.7.0',
			'release-entries': '2',
			'release-pinned': 'false',
			'notes-file': 'body.md',
			...inputs
		},
		env: { GITHUB_WORKSPACE: root, GITHUB_REPOSITORY: REPO, GITHUB_REF_NAME: 'main', GUARDRAILS_TOKEN: '' }
	});
	const file = path.join(root, 'body.md');
	return { ...run, text: existsSync(file) ? readFileSync(file, 'utf8') : '' };
}

describe('next version', () => {
	it.each([
		['1.4.2', ['1.fix.md', '2.feat.md', '3.breaking.md'], '2.0.0'],
		['1.4.2', ['1.fix.md', '2.feat.md'], '1.5.0'],
		['1.4.2', ['1.fix.md'], '1.4.3'],
		['0.4.2', ['1.fix.md', '3.breaking.md'], '0.5.0'],
		['0.4.2', ['2.feat.md'], '0.5.0'],
		['0.4.2', ['1.fix.md'], '0.4.3']
	])('raises %s with %p to %s', async (newest, fragments, version) => {
		for (const changelog of [dated(newest), bracketed(newest)]) {
			const { outputs } = await next({ changelog, fragments });
			expect(outputs).toEqual({ release: 'true', version, pinned: 'false', entries: String(fragments.length) });
		}
	});

	it('reads the newest section and leaves headings without a version out', async () => {
		const changelog = `## [Unreleased]\n\n${bracketed('2.1.0')}\n${bracketed('2.0.0')}`;
		expect((await next({ changelog })).outputs.version).toBe('2.1.1');
	});

	it('maps the fragment categories of the repository', async () => {
		const inputs = { 'fragment-categories': '{"breaking":"removed","feat":"added","perf":"perf"}' };
		expect((await next({ fragments: ['1.added.md'], inputs })).outputs.version).toBe('1.5.0');
		expect((await next({ fragments: ['1.removed.md'], inputs })).outputs.version).toBe('2.0.0');
		expect((await next({ fragments: ['1.perf.md'], inputs })).outputs.version).toBe('1.4.3');
	});

	it('reports no release without a fragment', async () => {
		const run = await next({ fragments: [], inputs: { 'release-version': '3.0.0' } });
		expect([run.exitCode, run.outputs]).toEqual([0, { release: 'false' }]);
	});

	it('fails a pending file that is no fragment', async () => {
		expect((await next({ fragments: ['1.fix.md', 'highlights.md'] })).errors).toEqual([
			'highlights.md is not a fragment name. Use <PR number>.<type>.md with a type of breaking, feat, fix.'
		]);
	});

	it.each(['3.0.0', '1.4.3'])('takes the version %s set by hand over the computed 1.5.0', async (version) => {
		const { outputs } = await next({ fragments: ['1.feat.md'], inputs: { 'release-version': version } });
		expect(outputs).toMatchObject({ version, pinned: 'true' });
	});

	it.each([
		['1.4.2', 'release-version 1.4.2 is not higher than 1.4.2, the newest changelog section.'],
		['1.3.9', 'release-version 1.3.9 is not higher than 1.4.2, the newest changelog section.'],
		['1.5.0-rc.1', UNSTABLE_VERSION],
		['latest', UNSTABLE_VERSION]
	])('refuses the version %s', async (version, message) => {
		expect((await next({ inputs: { 'release-version': version } })).errors).toEqual([message]);
	});

	it('needs a first version for a changelog without one', async () => {
		const changelog = '# Changelog\n';
		expect((await next({ changelog })).errors).toEqual([MISSING_FIRST_VERSION]);
		expect((await next({ changelog, inputs: { 'first-version': '0.1.0' } })).outputs.version).toBe('0.1.0');
	});

	it('needs a version set by hand after a prerelease', async () => {
		const changelog = dated('2.0.0-rc.1');
		expect((await next({ changelog })).errors).toEqual([PRERELEASE_SECTION]);
		expect((await next({ changelog, inputs: { 'release-version': '2.0.0' } })).outputs.version).toBe('2.0.0');
	});

	it('refuses a tag prefix that mentions an account in the title', async () => {
		const { errors } = await next({ inputs: { 'tag-prefix': '@scope/pkg@' } });
		expect(errors).toEqual(['tag-prefix @scope/pkg@ would mention an account in the title.']);
		expect((await next({ inputs: { 'tag-prefix': 'pkg@' } })).lines).toEqual([
			'chore(release): Release pkg@1.4.3, computed for 1 fragment(s).'
		]);
	});
});

describe('version set by hand on the open release PR', () => {
	const pinnedBody = async (version: string) =>
		(await body('- One.', { 'release-version': version, 'release-pinned': 'true' }, dated(version))).text;

	it.each(['3.0.0', '1.4.3'])('keeps %s on a later update', async (version) => {
		const pulls = [{ ...OPEN_PULL, body: await pinnedBody(version) }];
		expect((await next({ fragments: ['1.feat.md'], pulls })).outputs).toMatchObject({ version, pinned: 'true' });
	});

	it('gives way to a newer version set by hand', async () => {
		const pulls = [{ ...OPEN_PULL, body: await pinnedBody('3.0.0') }];
		expect((await next({ pulls, inputs: { 'release-version': '1.6.0' } })).outputs.version).toBe('1.6.0');
	});

	it.each([
		['another author', (pull: typeof OPEN_PULL) => ({ ...pull, user: HUMAN })],
		['another repository', (pull: typeof OPEN_PULL) => ({ ...pull, head: { ...pull.head, repo: { full_name: 'stickerdaniel/fork' } } })],
		['text below the first line', (pull: typeof OPEN_PULL) => ({ ...pull, body: `${OPEN_PULL.body}\n${pull.body}` })]
	])('ignores a marker by %s', async (_label, forge) => {
		const pull = forge({ ...OPEN_PULL, body: await pinnedBody('3.0.0') });
		expect((await next({ pulls: [pull] })).outputs).toMatchObject({ version: '1.4.3', pinned: 'false' });
	});

	it('ignores a marker that an entry of the changelog brings along', async () => {
		const { text } = await body('<!-- pr-guardrails:version 9.0.0 -->\n\n- One.');
		expect((await next({ pulls: [{ ...OPEN_PULL, body: text }] })).outputs.version).toBe('1.4.3');
	});
});

describe('release PR body', () => {
	it('names the version, the number of entries and the new section only', async () => {
		const older = '\n## 0.6.0 (2026-12-01)\n\n- Older.\n';
		const { text } = await body('### Features\n\n- One.\n- Two.', {}, dated('0.7.0', '### Features\n\n- One.\n- Two.') + older);
		expect(text).toBe('Merging this pull request releases v0.7.0 with 2 changelog entries.\n\n### Features\n\n- One.\n- Two.\n');
	});

	it('links credited authors and breaks every other mention', async () => {
		const { text } = await body(
			[
				'- One. ([#1](https://github.com/o/r/pull/1) by @mira-example)',
				'- By @renovate[bot], @@twice, _@under_, (@paren), &#64;entity, &commat;named, &#x40;hex.',
				'- Install pkg@1.2.3 or @scope/pkg.'
			].join('\n')
		);
		expect(text).toEndWith(
			[
				'- One. ([#1](https://github.com/o/r/pull/1) by [mira-example](https://github.com/mira-example))',
				'- By @&#8203;renovate[bot], @&#8203;@&#8203;twice, _@&#8203;under_, (@&#8203;paren), @&#8203;entity, @&#8203;named, @&#8203;hex.',
				'- Install pkg@1.2.3 or @&#8203;scope/pkg.\n'
			].join('\n')
		);
	});

	it('ends a long body with a link to the changelog diff', async () => {
		const entry = `- ${'x'.repeat(88)}`;
		const { text } = await body(Array.from({ length: 900 }, () => entry).join('\n'));
		const rows = text.trimEnd().split('\n');
		expect(text.length).toBeLessThanOrEqual(MAX_BODY_CHARS);
		expect(rows.at(-1)).toBe(
			`[The changelog diff](https://github.com/${REPO}/compare/main...release/next#diff-06572a96a58dc510037d5efa622f9bec8519bc1beab13c9f251e97e657a9d4ed) has all entries.`
		);
		expect(rows.at(-3)).toBe(entry);
	});

	it.each([
		['no section', dated('0.6.0'), '0 sections'],
		['an empty section', dated('0.7.0', ''), 'an empty section']
	])('fails when the prepare command left %s', async (_label, changelog, found) => {
		expect((await body('', {}, changelog)).errors).toEqual([
			`CHANGELOG.md has ${found} for 0.7.0 after the prepare command; the release needs exactly one with entries.`
		]);
	});

	it('needs the number of entries', async () => {
		expect((await body('- One.', { 'release-entries': '' })).errors).toEqual([INVALID_ENTRIES]);
	});
});

interface Step {
	name?: string;
	run?: string;
}

const workflow: { jobs: Record<'prepare' | 'update', { steps: Step[] }> } = parse(
	readFileSync(path.join(ROOT, '.github/workflows/release-pr.yml'), 'utf8')
);

function script(job: 'prepare' | 'update', name: string): string {
	const run = workflow.jobs[job].steps.find((step) => step.name === name)?.run;
	if (run === undefined) throw new Error(`The step ${name} is missing.`);
	return run;
}

function sh(root: string, source: string, environment: Record<string, string> = {}) {
	return spawnSync('bash', ['--noprofile', '--norc', '-eo', 'pipefail', '-c', source], {
		cwd: root,
		encoding: 'utf8',
		env: { PATH: process.env.PATH ?? '', HOME: SCRATCH, GIT_CONFIG_NOSYSTEM: '1', ...environment }
	});
}

function repository(): string {
	const root = workspace(dated('0.6.0'), ['1.fix.md', '2.feat.md']);
	mkdirSync(path.join(root, '.github/workflows'), { recursive: true });
	mkdirSync(path.join(root, 'scripts'));
	writeFileSync(path.join(root, 'package.json'), '{"version":"0.6.0"}\n');
	writeFileSync(path.join(root, 'highlights.md'), '- Fast.\n');
	writeFileSync(path.join(root, 'scripts/publish.sh'), 'echo publish\n');
	chmodSync(path.join(root, 'scripts/publish.sh'), 0o755);
	writeFileSync(path.join(root, '.github/workflows/ci.yml'), 'name: ci\n');
	const made = sh(root, 'git init -q -b main && git add -A && git -c user.name=t -c user.email=t@example.com commit -qm "chore: Start"');
	expect(made.status, made.stderr).toBe(0);
	return root;
}

const PREPARE = "sed -i s/0.6.0/0.7.0/ package.json && printf 'new\\n' >> CHANGELOG.md && git rm -q changelog.d/1.fix.md changelog.d/2.feat.md highlights.md";

function handOver(prepare: string, options: { version?: string; body?: string; attempt?: string; tamper?: (directory: string) => void } = {}) {
	const root = repository();
	const temp = mkdtempSync(path.join(SCRATCH, 'temp-'));
	const output = path.join(temp, 'output');
	const environment = {
		RUNNER_TEMP: temp,
		GITHUB_RUN_ATTEMPT: '2',
		ATTEMPT: options.attempt ?? '2',
		GITHUB_OUTPUT: output,
		GITHUB_STEP_SUMMARY: path.join(temp, 'step-summary.md'),
		COMMIT: sh(root, 'git rev-parse HEAD').stdout.trim(),
		GITHUB_REF_NAME: 'main',
		BRANCH: 'release/next',
		VERSION: options.version ?? '0.7.0'
	};
	const prepared = sh(root, `${prepare}\n`);
	expect(prepared.status, prepared.stderr).toBe(0);
	writeFileSync(path.join(temp, 'body.md'), options.body ?? '');
	const written = sh(root, script('prepare', 'Write the patch'), environment);
	expect(written.status, written.stderr).toBe(0);
	const checkout = path.join(temp, 'checkout');
	const cloned = sh(
		root,
		`git init -q -b main ${checkout} && cd ${checkout} && git remote add origin ${root} && git fetch -q --depth=1 origin ${environment.COMMIT} && git checkout -q --detach FETCH_HEAD`
	);
	expect(cloned.status, cloned.stderr).toBe(0);
	options.tamper?.(path.join(temp, 'release-pr'));
	const applied = sh(checkout, script('update', 'Apply the patch'), {
		...environment,
		SHA256: /^sha256=(.+)$/mu.exec(readFileSync(output, 'utf8'))?.[1] ?? '',
		CHANGELOG: 'CHANGELOG.md',
		FRAGMENT_DIRECTORY: 'changelog.d/',
		RELEASE_FILES: '  package.json\n\nhighlights.md  \n'
	});
	const status = sh(checkout, 'git diff --cached --name-status').stdout.trim().split('\n');
	const branch = sh(checkout, 'git rev-parse --abbrev-ref HEAD && git rev-parse origin/main').stdout.trim().split('\n');
	return { status: applied.status, output: applied.stdout, staged: status, branch, commit: environment.COMMIT, summary: readFileSync(environment.GITHUB_STEP_SUMMARY, 'utf8') };
}

describe('patch from the prepare job', () => {
	it('stages version files, the changelog and deleted fragments', () => {
		const run = handOver(PREPARE);
		const files = ['M\tCHANGELOG.md', 'D\tchangelog.d/1.fix.md', 'D\tchangelog.d/2.feat.md', 'D\thighlights.md', 'M\tpackage.json'];
		expect([run.status, run.output, run.staged, run.branch]).toEqual([0, '', files, ['main', run.commit]]);
		expect(run.summary).toContain(files.join('\n'));
	});

	it('accepts an empty patch', () => {
		const run = handOver('true', { version: '' });
		expect([run.status, run.output]).toEqual([0, 'Nothing to release.\n']);
	});

	it.each([
		['a changed script', 'echo evil >> scripts/publish.sh', 'scripts/publish.sh (M, mode 100755 to 100755)'],
		['a changed workflow', 'echo evil >> .github/workflows/ci.yml', '.github/workflows/ci.yml (M, mode 100644 to 100644)'],
		['an added file', 'echo evil > note', 'note (A, mode 000000 to 100644)'],
		['an added fragment', 'echo evil > changelog.d/9.fix.md', 'changelog.d/9.fix.md (A, mode 000000 to 100644)'],
		['a changed fragment', 'echo evil >> changelog.d/1.fix.md', 'changelog.d/1.fix.md (M, mode 100644 to 100644)'],
		['a symlink', 'ln -sf /etc/passwd package.json', 'package.json (T, mode 100644 to 120000)'],
		['a mode change', 'chmod +x package.json', 'package.json (M, mode 100644 to 100755)'],
		['a deleted changelog', 'rm CHANGELOG.md', 'CHANGELOG.md (D, mode 100644 to 000000)'],
		['a deleted fragment README', 'rm changelog.d/README.md', 'changelog.d/README.md (D, mode 100644 to 000000)']
	])('refuses %s', (_label, change, message) => {
		const run = handOver(change);
		expect([run.status, run.output]).toEqual([1, `::error::The prepare command may not make this change: ${message}\n`]);
	});

	it('refuses an artifact that changed after the prepare job', () => {
		const run = handOver(PREPARE, { tamper: (directory) => writeFileSync(path.join(directory, 'body.md'), 'other') });
		expect([run.status, run.output]).toEqual([1, '::error::The artifact is not the one the prepare job recorded.\n']);
	});

	it.each([
		['a login', 'Hey @someone, look.'],
		['a login on its own line', 'Text.\n@someone'],
		['an encoded sign', 'Hey &#64;someone, look.']
	])('refuses a pull request text with %s', (_label, text) => {
		expect(handOver(PREPARE, { body: text }).output).toBe('::error::The pull request text would mention an account.\n');
	});

	it('takes the text that the body check wrote', async () => {
		const { text } = await body('- Say `@latest` or [@someone](https://github.com/someone), mail a@example.com. ([#1](https://github.com/o/r/pull/1) by @someone)');
		expect(handOver(PREPARE, { body: text }).status).toBe(0);
	});

	it('refuses the result of an earlier attempt', () => {
		expect(handOver(PREPARE, { attempt: '1' }).output).toBe(
			'::error::This attempt has the release of an earlier one. Use "Re-run all jobs".\n'
		);
	});

	it('refuses a symlink in the artifact', () => {
		const tamper = (directory: string) => {
			rmSync(path.join(directory, 'body.md'));
			symlinkSync('/etc/hostname', path.join(directory, 'body.md'));
		};
		expect(handOver(PREPARE, { tamper }).output).toBe('::error::The artifact must hold release.patch and body.md.\n');
	});

	it('refuses a version that would reach the title as text', () => {
		expect(handOver(PREPARE, { version: '0.7.0 @someone' }).output).toBe('::error::The prepare job reported no stable version.\n');
	});
});
