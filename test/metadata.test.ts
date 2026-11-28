import { afterAll, describe, expect, it } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import {
	INVALID_EVENT,
	INVALID_PR_DATA,
	INVALID_REPOSITORY,
	MISSING_TOKEN,
	REQUEST_FAILED
} from '../src/github';
import { ENGLISH_FAILED } from '../src/english/metadata';
import { MISSING_VERDICT } from '../src/regression';
import {
	ALLOWED_TYPES,
	FINAL_PERIOD,
	HINT,
	INVALID_SCOPE,
	INVALID_SHAPE,
	INVALID_SUBJECT,
	LONG_SUBJECT,
	LOWERCASE_SUBJECT,
	UNSAFE_CHARACTER,
	UNSUPPORTED_TYPE
} from '../src/title';
import {
	FakeGitHub,
	HUMAN_USER,
	NUMBER,
	RENOVATE_USER,
	actionDefaults,
	eventFile,
	fakeFor,
	pullRequestDocument,
	REPOSITORY,
	type Runner,
	runAction
} from './fixtures/github';

const GERMAN = 'Das Passwort muss sofort zurückgesetzt werden.';
const FRENCH = 'Ceci est un texte français clairement rédigé.';

function metadata(checks: string, spec: Parameters<typeof fakeFor>[0], eventPath?: string) {
	return runAction({
		inputs: { check: 'metadata', 'metadata-checks': checks },
		fake: fakeFor(spec),
		...(eventPath === undefined ? {} : { eventPath })
	});
}

async function titleErrors(title: string, user: Record<string, string | number> = HUMAN_USER) {
	return (await metadata('title', { title, user })).errors;
}

describe('metadata title', () => {
	it.each([
		'feat: Add title validation',
		'fix(parser): Reject an invalid title',
		'docs!: Rewrite the guide',
		'refactor(release workflow)!: Restore required checks',
		...ALLOWED_TYPES.map((type) => `${type}: Accept this title`),
		'feat(HTTP/API v2): Preserve internal punctuation',
		'fix: Handle déjà vu safely',
		'test: Permit commas, semicolons; and question marks?',
		'chore: Permit a Unicode full stop。',
		'perf(scope! #42): Permit punctuation in scope',
		'fix(cafe\u{301}): Handle resume\u{301}',
		'fix: Support \u{1F469}\u{200D}\u{1F4BB} profiles',
		'fix: Ünïcode capitals count'
	])('passes %s', async (title) => {
		expect(await titleErrors(title)).toEqual([]);
	});

	it.each([
		['build: Package the release', UNSUPPORTED_TYPE],
		['fix:Add spacing', INVALID_SHAPE],
		['fix:  Add spacing', INVALID_SUBJECT],
		['fix : Add spacing', INVALID_SHAPE],
		[' fix: Add spacing', INVALID_SHAPE],
		['fix(scope) : Add spacing', INVALID_SHAPE],
		['fix(scope)!!: Add spacing', INVALID_SHAPE],
		['fix!extra: Add spacing', INVALID_SHAPE],
		['fix(): Add spacing', INVALID_SCOPE],
		['fix( scope): Add spacing', INVALID_SCOPE],
		['fix(scope ): Add spacing', INVALID_SCOPE],
		['fix(\u{A0}scope): Keep boundaries', INVALID_SCOPE],
		['fix(\u{AD}scope): Keep boundaries', INVALID_SCOPE],
		['fix(\u{301}): Subject', INVALID_SCOPE],
		['fix: ', INVALID_SUBJECT],
		['fix: Add spacing ', INVALID_SUBJECT],
		['fix: \u{3000}Keep boundaries', INVALID_SUBJECT],
		['fix: Keep boundaries\u{200D}', INVALID_SUBJECT],
		['fix: \u{301}', INVALID_SUBJECT],
		['fix: Add spacing.', FINAL_PERIOD],
		['fix: Do not hide.\u{AD}', FINAL_PERIOD],
		['fix: Before\u0000after', UNSAFE_CHARACTER],
		['fix: Before\u001fafter', UNSAFE_CHARACTER],
		['fix: Before\u007fafter', UNSAFE_CHARACTER],
		['fix: Before\u009fafter', UNSAFE_CHARACTER],
		['fix: Before\u{61C}after', UNSAFE_CHARACTER],
		['fix: Before\u{200E}after', UNSAFE_CHARACTER],
		['fix: Before\u{202E}after', UNSAFE_CHARACTER],
		['fix: Before\u{2066}after', UNSAFE_CHARACTER],
		['fix: Before\u{2060}after', UNSAFE_CHARACTER],
		['fix: Before\u{FEFF}after', UNSAFE_CHARACTER],
		['fix: Before�after', UNSAFE_CHARACTER],
		['fix(\u{200B}): Subject', UNSAFE_CHARACTER],
		['fix: Subject.\u{200B}', UNSAFE_CHARACTER],
		['build: Invalid.\n', UNSAFE_CHARACTER],
		['fix: keep this one', LOWERCASE_SUBJECT],
		['fix: 2 retries are enough', LOWERCASE_SUBJECT],
		['fix(tools): `get_feed` keeps its cap', LOWERCASE_SUBJECT],
		['fix: 日本語 titles', LOWERCASE_SUBJECT]
	])('fails %j with its fixed diagnostic', async (title, diagnostic) => {
		expect(await titleErrors(title)).toEqual([diagnostic, HINT]);
	});

	it('passes a 50-code-point subject and fails a 51-code-point subject', async () => {
		expect(await titleErrors(`fix: ${'A'.repeat(50)}`)).toEqual([]);
		expect(await titleErrors(`fix: Ä${'ü'.repeat(49)}`)).toEqual([]);
		expect(await titleErrors(`fix: ${'A'.repeat(51)}`)).toEqual([LONG_SUBJECT, HINT]);
	});

	it.each(['chore(deps): lock file maintenance', `chore(deps): ${'a'.repeat(60)}`])(
		'holds the verified Renovate app to the shape only: %s',
		async (title) => {
			expect(await titleErrors(title, RENOVATE_USER)).toEqual([]);
			expect(await titleErrors(title, HUMAN_USER)).not.toEqual([]);
		}
	);

	it.each([
		{ login: 'renovate[bot]', type: 'User' },
		{ login: 'renovate', type: 'Bot' }
	])('styles a title from a forged Renovate user %j', async (user) => {
		expect(await titleErrors('chore(deps): lock file maintenance', user)).toEqual([
			LOWERCASE_SUBJECT,
			HINT
		]);
	});

	it('still checks the shape and safety of a Renovate title', async () => {
		expect(await titleErrors('build(deps): Update ruff', RENOVATE_USER)).toEqual([UNSUPPORTED_TYPE, HINT]);
		expect(await titleErrors('chore(deps): update\u{200B}', RENOVATE_USER)).toEqual([
			UNSAFE_CHARACTER,
			HINT
		]);
	});

	it('emits one escaped annotation per diagnostic and never the title', async () => {
		const title = 'fix: \u{200B}\n::warning::forged';
		const run = await metadata('title', { title });
		expect(run.exitCode).toBe(1);
		expect(run.lines.filter((line) => line.startsWith('::'))).toEqual([
			`::error::${UNSAFE_CHARACTER}`,
			`::error::${HINT}`
		]);
		expect(run.lines.join('\n')).not.toContain('forged');
	});
});

describe('metadata current pull request data', () => {
	it('reads the current title instead of the stale event title', async () => {
		const stale = eventFile(NUMBER, { title: 'fix: lowercase stale title', body: GERMAN });
		const run = await metadata('title,english', { title: 'fix: Current title', body: 'English body.' }, stale);
		expect(run).toMatchObject({ exitCode: 0, errors: [] });
		const current = await metadata('english', { title: 'fix: Current title', body: GERMAN }, eventFile(NUMBER, { body: 'English.' }));
		expect(current.exitCode).toBe(1);
	});

	it.each([
		['an unrelated pull request number', pullRequestDocument({ number: NUMBER + 1 })],
		['another base repository', pullRequestDocument({ baseRepository: 'someone/else' })],
		['a missing title', { ...pullRequestDocument(), title: '' }],
		['a non-string body', { ...pullRequestDocument(), body: 5 }],
		['a missing author', { ...pullRequestDocument(), user: null }],
		['a short head SHA', pullRequestDocument({ headSha: 'abc' })]
	])('fails on %s', async (_label, pullRequest) => {
		const fake = new FakeGitHub({ pullRequest, filePages: [[]], labels: [] });
		const run = await runAction({ inputs: { check: 'metadata' }, fake });
		expect(run).toMatchObject({ exitCode: 1, errors: [INVALID_PR_DATA] });
	});

	it('fails with a fixed diagnostic when the API request fails', async () => {
		const fake = fakeFor({});
		fake.state.failPaths = ['/repos/'];
		const run = await runAction({ inputs: { check: 'metadata' }, fake });
		expect(run).toMatchObject({ exitCode: 1, errors: [REQUEST_FAILED] });
	});

	it('passes a null body', async () => {
		expect((await metadata('title,english,regression', { title: 'feat: Add search', body: null })).exitCode).toBe(0);
	});

	it.each([
		['an event without a pull request', { GITHUB_EVENT_NAME: 'push' }, INVALID_EVENT],
		['a repository with a path', { GITHUB_REPOSITORY: 'a/b/c' }, INVALID_REPOSITORY],
		['another API host', { GITHUB_API_URL: 'https://example.com' }, INVALID_REPOSITORY],
		['no token', { GUARDRAILS_TOKEN: '' }, MISSING_TOKEN]
	])('refuses %s', async (_label, env, diagnostic) => {
		const run = await runAction({ inputs: { check: 'metadata' }, fake: fakeFor({}), env });
		expect(run).toMatchObject({ exitCode: 1, errors: [diagnostic] });
	});

	it('refuses an event whose number disagrees with its pull request', async () => {
		const run = await runAction({ inputs: { check: 'metadata' }, fake: fakeFor({}), eventPath: eventFile(0) });
		expect(run.errors).toEqual([INVALID_EVENT]);
	});

	it('sends only GET requests with the job token', async () => {
		const fake = fakeFor({});
		await runAction({ inputs: { check: 'metadata' }, fake });
		expect(fake.requests).toEqual([
			{ method: 'GET', path: `/repos/stickerdaniel/linkedin-mcp-server/pulls/${NUMBER}`, body: undefined }
		]);
	});
});

describe('metadata English prose', () => {
	async function english(title: string, body: string | null) {
		return metadata('english', { title, body });
	}

	it.each([
		'fix(auth): Passwort zurücksetzen',
		'fix: Fehler beheben',
		'docs: API aktualisieren',
		'feat: Benutzer anmelden',
		'fix: PASSWORT1 ZURUECKSETZEN1'
	])('fails a clear non-English title: %s', async (title) => {
		const run = await english(title, 'This body explains the account recovery correction in English.');
		expect(run.exitCode).toBe(1);
		expect(run.errors.at(0)).toStartWith('PR title: clear non-English prose (de;');
		expect(run.errors.at(-1)).toBe(ENGLISH_FAILED);
	});

	it.each([
		'Fix API',
		'docs: API documentation',
		'Cache JWKS',
		'fix(auth): Reset password',
		'Ship change',
		'fix: invalid format'
	])('passes short or ambiguous English: %s', async (title) => {
		expect((await english(title, null)).exitCode).toBe(0);
	});

	it.each([
		[GERMAN, 'de'],
		[FRENCH, 'fr'],
		['ESTE TEXTO ESTA CLARAMENTE ESCRITO EN ESPANOL', 'es']
	])('fails a non-English body paragraph: %s', async (paragraph, language) => {
		const run = await english('fix: Reset password', `This paragraph is English.\n\n${paragraph}`);
		expect(run.errors.at(0)).toStartWith(`PR body paragraph 2: clear non-English prose (${language};`);
	});

	it.each([
		['fenced code with blank lines', `Explains the change.\n\n\`\`\`text\n${GERMAN}\n\n${FRENCH}\n\`\`\``],
		['a longer fence around a shorter one', ['Explains it.', '', '````markdown', '```', GERMAN, '```', '````'].join('\n')],
		['indented code in a list', ['- Console output:', '', `      ${GERMAN}`].join('\n')],
		['indented code in a block quote', ['> Console output:', '>', `>     ${GERMAN}`].join('\n')],
		[
			'Renovate release notes',
			'### [`v4.0.15`](https://redirect.github.com/vitest-dev/vitest/releases/tag/v4.0.15)\n\n- preserve the invalid format diagnostic ([#8463](https://redirect.github.com/vitest-dev/vitest/pull/8463))'
		]
	])('passes %s', async (_label, body) => {
		expect((await english('fix: Reset password', body)).exitCode).toBe(0);
	});

	it('fails a list continuation paragraph', async () => {
		const body = ['- Console output:', '', `      ${FRENCH}`, '', `  ${GERMAN}`].join('\n');
		expect((await english('Fix API', body)).errors.at(0)).toStartWith('PR body paragraph 2: clear non-English prose (de;');
	});

	it('fails a foreign clause in a mixed sentence', async () => {
		const run = await english('fix: Reset password', 'This updates authentication while das Passwort sofort zurückgesetzt werden muss.');
		expect(run.exitCode).toBe(1);
	});

	it('does not echo the prose it rejects', async () => {
		const run = await english('fix: Reset password', `${GERMAN}\n::warning::forged`);
		expect(run.lines.join('\n')).not.toContain('Passwort');
	});
});

describe('metadata regression verdict', () => {
	const FIX = 'fix(auth): Correct callback';

	async function regression(body: string, title = FIX, user: Record<string, string | number> = HUMAN_USER) {
		return metadata('regression', { title, body, user });
	}

	it.each([
		'Regression guard: added scripts/auth-callback.test.ts',
		'Regression guard: covered by eslint/no-unsafe-callback',
		'Regression guard: not warranted, the callback type excludes the old value',
		'Closes #832\n\nRegression guard: added scripts/source-safety.test.ts',
		'Closes #832\r\n\r\nRegression guard: added guard.test.ts\r\n',
		'Regression guard: added src/routes/[[lang]]/guard.test.ts',
		'Regression guard: not warranted, the type guarantees count < limit',
		'Regression guard: added TODO_test'
	])('passes a valid verdict: %j', async (body) => {
		expect((await regression(body)).exitCode).toBe(0);
	});

	it.each([
		'',
		'Problem first.\n\nRegression guard: added guard.test.ts',
		'```text\nRegression guard: added guard.test.ts\n```',
		'<!--\nRegression guard: added guard.test.ts\n-->',
		'Closes #832\n\nProblem first.\nRegression guard: added guard.test.ts',
		'Regression guard: added `<name>`',
		'Regression guard: added name',
		'Regression guard: not warranted, one-line reason',
		'Regression guard: added TODO',
		'Regression guard: added ＴＯＤＯ',
		'Regression guard: added TÓDO',
		`Regression guard: added TO${String.fromCodePoint(0x034f)}DO`,
		`Regression guard: added TO${String.fromCodePoint(7)}DO`,
		'Regression guard: covered by ㅤ',
		'Regression guard: added guard.test.ts ',
		' Regression guard: added guard.test.ts'
	])('fails an absent, displaced, placeholder or invisible verdict: %j', async (body) => {
		expect((await regression(body)).errors).toEqual([MISSING_VERDICT]);
	});

	it.each(['fix: Correct callback', 'fix!: Correct callback', 'fix(auth)!: Correct callback'])(
		'requires a verdict on %s',
		async (title) => {
			expect((await regression('', title)).errors).toEqual([MISSING_VERDICT]);
		}
	);

	it.each(['fixtures(auth): Refresh samples', 'Fix(auth): Correct callback', 'fixup docs', 'feat: Add search', 'fix(): Add small fix'])(
		'exempts the non-fix title %s',
		async (title) => {
			expect((await regression('', title)).exitCode).toBe(0);
		}
	);

	it('exempts a bot author', async () => {
		expect((await regression('', FIX, RENOVATE_USER)).exitCode).toBe(0);
	});

	it('reads the verdict from the current body, not the stale event body', async () => {
		const stale = eventFile(NUMBER, { body: 'Regression guard: added guard.test.ts' });
		const run = await metadata('regression', { title: FIX, body: 'No verdict here.' }, stale);
		expect(run.errors).toEqual([MISSING_VERDICT]);
	});
});

describe('metadata checks input', () => {
	it.each(['', 'title,title', 'title,commits'])('refuses %j', async (checks) => {
		const run = await metadata(checks, {});
		expect(run.exitCode).toBe(1);
		expect(run.errors.at(0)).toStartWith('metadata-checks must be');
	});

	it('reports every failing predicate in one run', async () => {
		const run = await metadata('title,english,regression', { title: 'fix: fehler beheben', body: GERMAN });
		expect(run.errors).toContain(LOWERCASE_SUBJECT);
		expect(run.errors).toContain(ENGLISH_FAILED);
		expect(run.errors).toContain(MISSING_VERDICT);
	});
});

const ROOT = path.resolve(import.meta.dirname, '..');
const BUNDLE = path.join(ROOT, 'dist', 'guardrails.mjs');
const SCRATCH = mkdtempSync(path.join(tmpdir(), 'pr-guardrails-bundle-'));
afterAll(() => rmSync(SCRATCH, { recursive: true, force: true }));

interface BundledPackage {
	name: string;
	attribution: (version: string) => string;
	license: string;
}

const BUNDLED: BundledPackage[] = [
	{ name: 'eld', attribution: (version) => `| Efficient Language Detector (ELD) | ${version} |`, license: 'eld-LICENSE.txt' },
	{ name: 'marked', attribution: (version) => `| Marked | ${version} |`, license: 'marked-LICENSE.txt' },
	{ name: 'parse5', attribution: (version) => `| parse5 | ${version} |`, license: 'parse5-LICENSE.txt' },
	{ name: 'entities', attribution: (version) => `| entities | ${version} |`, license: 'entities-LICENSE.txt' },
	{ name: 'yaml', attribution: (version) => `| yaml | ${version} |`, license: 'yaml-LICENSE.txt' }
];

function rebuild(): { bundle: string; packages: string[] } {
	const outfile = path.join(SCRATCH, 'guardrails.mjs');
	const metafile = path.join(SCRATCH, 'meta.json');
	const build = spawnSync(
		process.execPath,
		['build', 'src/main.ts', '--target=bun', '--minify', `--outfile=${outfile}`, `--metafile=${metafile}`],
		{ cwd: ROOT, encoding: 'utf8', timeout: 120_000 }
	);
	expect(build.status, build.stderr).toBe(0);
	const meta: { inputs: Record<string, unknown> } = JSON.parse(readFileSync(metafile, 'utf8'));
	const packages = new Set(
		Object.keys(meta.inputs).flatMap((input) => {
			const name = /node_modules\/((?:@[^/]+\/)?[^/]+)\//u.exec(input)?.[1];
			return name === undefined ? [] : [name];
		})
	);
	return { bundle: readFileSync(outfile, 'utf8'), packages: [...packages].sort() };
}

function noticeProblems(notices: string, packages: readonly string[]): string[] {
	const listed = BUNDLED.map((entry) => entry.name).sort();
	const problems = packages.join() === listed.join() ? [] : [`bundled ${packages.join()} but notices list ${listed.join()}`];
	for (const entry of BUNDLED) {
		const directory = path.join(ROOT, 'node_modules', entry.name);
		const manifest: { version: string } = JSON.parse(readFileSync(path.join(directory, 'package.json'), 'utf8'));
		if (!notices.includes(entry.attribution(manifest.version))) problems.push(`notices lack ${entry.name} ${manifest.version}`);
		const shipped = readFileSync(path.join(ROOT, 'licenses', entry.license), 'utf8');
		const upstream = ['LICENSE', 'LICENSE.md'].map((file) => path.join(directory, file)).find(existsSync);
		if (upstream === undefined || readFileSync(upstream, 'utf8') !== shipped) problems.push(`${entry.license} differs from ${entry.name}`);
		if (existsSync(path.join(directory, 'NOTICE'))) problems.push(`${entry.name} ships a NOTICE`);
	}
	return problems;
}

describe('shipped bundle', () => {
	const rebuilt = rebuild();
	const notices = readFileSync(path.join(ROOT, 'THIRD-PARTY-NOTICES.md'), 'utf8');

	it('is the byte-for-byte build of the current source', () => {
		expect(rebuilt.bundle === readFileSync(BUNDLE, 'utf8')).toBe(true);
	});

	it('records the license and version of every bundled package', () => {
		expect(noticeProblems(notices, rebuilt.packages)).toEqual([]);
	});

	it('rejects notices for another version', () => {
		const stale = notices.replace(/\| Marked \| [^|]+ \|/u, '| Marked | 0.0.0 |');
		expect(noticeProblems(stale, rebuilt.packages)).toEqual(['notices lack marked 18.3.0']);
	});

	const scenarios: Parameters<typeof fakeFor>[0][] = [
		{ title: 'fix: Keep order', body: 'Regression guard: added test/order.test.ts' },
		{ title: 'fix: keep order', body: 'Regression guard: added test/order.test.ts' },
		{ title: `fix: ${'A'.repeat(51)}`, body: null },
		{ title: 'chore(deps): update ruff', body: null, user: RENOVATE_USER },
		{ title: 'chore(deps): update ruff', body: null, user: { login: 'renovate[bot]', type: 'User' } },
		{ title: 'feat: Add search', body: GERMAN },
		{ title: 'fix: Keep order', body: 'Problem first.' }
	];

	it.each(scenarios.map((scenario, index) => [index, scenario] as const))(
		'gives the same metadata decision as the source for scenario %i',
		async (_index, scenario) => {
			const bundled: { runGuardrails: Runner } = await import(BUNDLE);
			const source = await runAction({ inputs: { check: 'metadata' }, fake: fakeFor(scenario) });
			const shipped = await runAction({ inputs: { check: 'metadata' }, fake: fakeFor(scenario), runner: bundled.runGuardrails });
			expect(shipped).toEqual(source);
		}
	);

	it('runs as the action entry from a directory without a checkout', () => {
		const directory = mkdtempSync(path.join(SCRATCH, 'runner-'));
		const run = (title: string) => {
			const document = path.join(directory, 'pull-request.json');
			writeFileSync(document, JSON.stringify(pullRequestDocument({ title })));
			return spawnSync(
				process.execPath,
				['--no-env-file', '--no-install', `--preload=${path.join(ROOT, 'test/fixtures/fetch-preload.ts')}`, BUNDLE],
				{
					cwd: directory,
					encoding: 'utf8',
					timeout: 60_000,
					env: {
						PATH: process.env.PATH,
						GITHUB_EVENT_NAME: 'pull_request_target',
						GITHUB_EVENT_PATH: eventFile(),
						GITHUB_REPOSITORY: REPOSITORY,
						GITHUB_API_URL: 'https://api.github.com',
						GUARDRAILS_TOKEN: 'ghs_test',
						GUARDRAILS_TEST_PULL_REQUEST: document,
						GUARDRAILS_INPUTS: JSON.stringify({ ...actionDefaults(), check: 'metadata', 'metadata-checks': 'title,english' })
					}
				}
			);
		};
		const passing = run('feat: Add company search');
		expect(passing.status, passing.stdout + passing.stderr).toBe(0);
		const failing = run('feat: add company search');
		expect(failing.status).toBe(1);
		expect(failing.stdout).toContain(`::error::${LOWERCASE_SUBJECT}`);
	}, 120_000);
});
