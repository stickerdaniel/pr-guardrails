import { describe, expect, it } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { type Fetch, INVALID_LOGIN, OUT_OF_TIME } from '../src/github';
import { INVALID_NOTES_ARTIFACT, MISSING_TEMPLATE, NEEDS_COMPOSED_NOTES } from '../src/main';
import {
	BAD_PLACEHOLDER,
	INVALID_SHA,
	MISSING_TEMPLATE_HEADING,
	NEEDS_RELEASE_TAG,
	compose,
	fixHeading,
	installBlock,
	releaseNotes
} from '../src/release-notes';
import { type Runner, runAction, virtualClock } from './fixtures/github';
import { ReleaseGitHub, type ReleaseState, refuseNetwork } from './fixtures/release-api';

const ROOT = path.resolve(import.meta.dirname, '..');
const FIXTURES = path.join(import.meta.dirname, 'fixtures');
const LINKEDIN = path.join(FIXTURES, 'linkedin');
const LINKEDIN_REPO = 'stickerdaniel/linkedin-mcp-server';
const GOLDEN = readFileSync(path.join(FIXTURES, 'linkedin-v4.32.0.md'), 'utf8');
const RAW = readFileSync(path.join(FIXTURES, 'linkedin-v4.32.0-raw.md'), 'utf8');
const LOOKUPS: { authors: Record<string, string>; merged: Record<string, number[]> } = JSON.parse(
	readFileSync(path.join(FIXTURES, 'linkedin-api.json'), 'utf8')
);
const NEWCOMERS = ['jagajaga', 'arthur-c', 'donejeh', 'shixi-li', 'CodeSmithCeo'];
const RELEASE_SHA = '06636437cf9f6cdfabc251fe20851a64f14ef461';
const REPO = 'stickerdaniel/pr-guardrails';
const TOWNCRIER = readFileSync(path.join(ROOT, 'towncrier.toml'), 'utf8');

const sha256 = (text: string) => new Bun.CryptoHasher('sha256').update(text).digest('hex');
const link = (number: number) => `[#${number}](https://github.com/${REPO}/pull/${number})`;

function scratch(): string {
	return mkdtempSync(path.join(tmpdir(), 'pr-guardrails-compose-'));
}

function workspace(section: string, version = '1.0.0', files: Record<string, string> = { 'towncrier.toml': TOWNCRIER }): string {
	const root = scratch();
	mkdirSync(path.join(root, 'changelog.d'));
	writeFileSync(path.join(root, 'changelog.d/README.md'), 'Fragments go here.\n');
	writeFileSync(path.join(root, 'CHANGELOG.md'), `# Changelog\n\n## ${version} (2026-12-11)\n\n${section}\n`);
	for (const [file, text] of Object.entries(files)) {
		mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
		writeFileSync(path.join(root, file), text);
	}
	return root;
}

interface ComposeRun {
	root: string;
	inputs: Record<string, string>;
	api?: ReleaseGitHub;
	fetch?: Fetch;
	env?: Record<string, string | undefined>;
	runner?: Runner;
	clock?: ReturnType<typeof virtualClock>;
}

async function run(options: ComposeRun) {
	const notes = path.join(scratch(), 'notes.md');
	const result = await runAction({
		inputs: { check: 'release-notes', 'notes-file': notes, ...options.inputs },
		fetch: options.fetch ?? options.api?.fetch ?? refuseNetwork,
		...(options.clock === undefined ? {} : { clock: options.clock }),
		...(options.runner === undefined ? {} : { runner: options.runner }),
		env: { GITHUB_WORKSPACE: options.root, GITHUB_REPOSITORY: REPO, GITHUB_SHA: RELEASE_SHA, ...options.env }
	});
	return { ...result, body: existsSync(notes) ? readFileSync(notes, 'utf8') : undefined };
}

function linkedinApi(state: Partial<ReleaseState> = {}): ReleaseGitHub {
	return new ReleaseGitHub({
		repository: LINKEDIN_REPO,
		authors: LOOKUPS.authors,
		merged: LOOKUPS.merged,
		tags: ['v4.30.0', 'v4.31.0', 'v4.32.0'],
		...state
	});
}

const GOLDEN_INPUTS = {
	'release-version': '4.32.0',
	changelog: 'docs/CHANGELOG.md',
	'release-tag': 'v4.32.0',
	'previous-tag': 'auto',
	'install-template': '.github/RELEASE_NOTES_TEMPLATE.md'
};

function golden(api: ReleaseGitHub, extra: Partial<ComposeRun> = {}) {
	return run({ root: LINKEDIN, inputs: GOLDEN_INPUTS, api, env: { GITHUB_REPOSITORY: LINKEDIN_REPO }, ...extra });
}

describe('linkedin v4.32.0 golden', () => {
	it('compose() reproduces the published body byte for byte', () => {
		const changelog = readFileSync(path.join(LINKEDIN, 'docs/CHANGELOG.md'), 'utf8');
		const section = releaseNotes({ version: '4.32.0', changelog, changelogPath: 'docs/CHANGELOG.md', directory: 'changelog.d', pending: [] });
		if (!section.valid) throw new Error(section.errors.join('\n'));
		const template = readFileSync(path.join(LINKEDIN, '.github/RELEASE_NOTES_TEMPLATE.md'), 'utf8');
		const body = compose({
			section: section.notes,
			repository: LINKEDIN_REPO,
			authors: new Map(Object.entries(LOOKUPS.authors)),
			newcomers: new Set(NEWCOMERS.map((login) => login.toLowerCase())),
			fixHeading: 'Bug Fixes',
			install: installBlock(template, '4.32.0'),
			compare: { previous: 'v4.31.0', release: 'v4.32.0' }
		});
		expect(body).toBe(GOLDEN);
		expect([Buffer.byteLength(body), sha256(body)]).toEqual([6635, '090bc58c21f170b6d70a657826a394f2b110c43a35e44a8fbe6c6f038c30d819']);
	});

	it('the action entry composes the same bytes from stubbed lookups (stub)', async () => {
		const api = linkedinApi();
		const clock = virtualClock();
		const result = await golden(api, { clock });
		expect(result.errors).toEqual([]);
		expect(result.body).toBe(GOLDEN);
		expect(api.count(`/repos/${LINKEDIN_REPO}/pulls/`)).toBe(28);
		expect(api.count('/search/issues')).toBe(8);
		expect(clock.elapsed()).toBe(7 * 2_000);
		expect(result.lines).toContain('The notes compare v4.31.0...v4.32.0.');
	});

	it('the rebuilt bundle composes the same bytes (stub)', async () => {
		const bundled: { runGuardrails: Runner } = await import(path.join(ROOT, 'dist/guardrails.mjs'));
		expect((await golden(linkedinApi(), { runner: bundled.runGuardrails })).body).toBe(GOLDEN);
	});

	it('fails before writing when the lookups exceed the 3-minute budget (stub)', async () => {
		const api = linkedinApi();
		const clock = virtualClock();
		const slow: Fetch = async (input, init) => {
			await clock.sleep(61_000);
			return api.fetch(input, init);
		};
		const result = await golden(api, { clock, fetch: slow });
		expect(result.errors).toEqual([OUT_OF_TIME]);
		expect(result.body).toBeUndefined();
		expect(api.paths).toHaveLength(3);
	});

	it('fails before writing when the last lookup ends past the budget (stub)', async () => {
		const counted = linkedinApi();
		await golden(counted);
		const api = linkedinApi();
		const clock = virtualClock();
		const lateLast: Fetch = async (input, init) => {
			const response = await api.fetch(input, init);
			if (api.paths.length === counted.paths.length) await clock.sleep(180_001);
			return response;
		};
		const result = await golden(api, { clock, fetch: lateLast });
		expect(result.errors).toEqual([OUT_OF_TIME]);
		expect(result.body).toBeUndefined();
	});
});

describe('raw mode', () => {
	it('writes the v1.2.0 bytes without a token, repository or request', async () => {
		const requests: string[] = [];
		const result = await run({
			root: LINKEDIN,
			inputs: { 'release-version': '4.32.0', changelog: 'docs/CHANGELOG.md' },
			fetch: async (input) => {
				requests.push(input);
				throw new Error('raw mode must stay offline');
			},
			env: { GITHUB_REPOSITORY: undefined, GUARDRAILS_TOKEN: undefined, GITHUB_SHA: undefined }
		});
		expect(result.errors).toEqual([]);
		expect(requests).toEqual([]);
		expect(result.body).toBe(RAW);
	});

	it.each([['previous-tag', 'auto'], ['install-template', 'install.md']])('refuses %s without release-tag', async (input, value) => {
		const result = await run({ root: LINKEDIN, inputs: { 'release-version': '4.32.0', changelog: 'docs/CHANGELOG.md', [input]: value } });
		expect(result.errors).toEqual([NEEDS_RELEASE_TAG]);
	});

	it('accepts an empty notes-artifact and writes the same bytes', async () => {
		const result = await run({
			root: LINKEDIN,
			inputs: { 'release-version': '4.32.0', changelog: 'docs/CHANGELOG.md', 'notes-artifact': '' }
		});
		expect(result.errors).toEqual([]);
		expect(result.body).toBe(RAW);
	});

	it.each([
		['raw release notes', { 'release-version': '4.32.0', changelog: 'docs/CHANGELOG.md' }],
		['another check', { check: 'fragment' }]
	])('refuses notes-artifact for %s', async (_, inputs) => {
		const result = await run({ root: LINKEDIN, inputs: { ...inputs, 'notes-artifact': 'release-notes' } });
		expect(result.errors).toEqual([NEEDS_COMPOSED_NOTES]);
		expect(result.body).toBeUndefined();
	});

	it.each([' ', ' release-notes'])('refuses notes-artifact %p', async (artifact) => {
		const result = await run({
			root: LINKEDIN,
			inputs: { 'release-version': '4.32.0', changelog: 'docs/CHANGELOG.md', 'notes-artifact': artifact }
		});
		expect(result.errors).toEqual([INVALID_NOTES_ARTIFACT]);
		expect(result.body).toBeUndefined();
	});
});

describe('non-fold control', () => {
	it('keeps a lone Bug Fixes category open (convex-langfuse v0.2.1)', () => {
		const repository = 'stickerdaniel/convex-langfuse';
		const entry = `- Releases publish to npm through trusted publishing, with provenance. ([#20](https://github.com/${repository}/pull/20))`;
		expect(
			compose({
				section: `### Bug Fixes\n\n${entry}\n`,
				repository,
				authors: new Map([['20', 'stickerdaniel']]),
				newcomers: new Set(),
				fixHeading: 'Bug Fixes',
				install: undefined,
				compare: { previous: 'v0.2.0', release: 'v0.2.1' }
			})
		).toBe(
			`## Bug Fixes\n\n${entry.replace('/pull/20)', '/pull/20) by @stickerdaniel')}\n\n**Full Changelog**: https://github.com/${repository}/compare/v0.2.0...v0.2.1\n`
		);
	});
});

describe('GitHub lookups (stub)', () => {
	const contract = (section: string, state: Partial<ReleaseState>, inputs: Record<string, string> = {}) => {
		const api = new ReleaseGitHub({ repository: REPO, authors: {}, ...state });
		return run({ root: workspace(section), inputs: { 'release-version': '1.0.0', 'release-tag': 'v1.0.0', ...inputs }, api }).then((result) => ({ ...result, api }));
	};
	const features = (...entries: string[]) => `### Features\n\n${entries.map((entry) => `- ${entry}`).join('\n')}`;

	it('names a contributor whose merged pull requests are all in this release', async () => {
		const result = await contract(features(`Alpha. (${link(10)})`, `Beta. (${link(11)})`), {
			authors: { '10': 'alice', '11': 'stickerdaniel' },
			merged: { alice: [10] }
		});
		expect(result.body).toBe(
			`## Features\n\n- Alpha. (${link(10)} by @alice)\n- Beta. (${link(11)} by @stickerdaniel)\n\n**New contributors 🎉** @alice\n`
		);
	});

	it.each([
		['an incomplete search', { incomplete_results: true, total_count: 1, items: [{ number: 10 }] }],
		['an empty search', []],
		['an older merged pull request', [10, 3]],
		['more than 100 merged pull requests', { incomplete_results: false, total_count: 101, items: [{ number: 10 }] }],
		['a total that does not match the distinct results', { incomplete_results: false, total_count: 2, items: [{ number: 10 }, { number: 10 }] }],
		['a search that misses one of her pull requests in this release', [10]]
	])('leaves the author unmarked for %s', async (_label, merged) => {
		const result = await contract(features(`Alpha. (${link(10)})`, `Beta. (${link(11)})`), {
			authors: { '10': 'alice', '11': 'alice' },
			merged: { alice: merged }
		});
		expect(result.errors).toEqual([]);
		expect(result.body).not.toContain('New contributors');
		expect(result.body).toContain(`${link(11)} by @alice`);
	});

	it('never searches for the owner or a bot and leaves bot links uncredited', async () => {
		const result = await contract(features(`Alpha. (${link(10)})`, `Bump. (${link(12)})`), {
			authors: { '10': 'StickerDaniel', '12': 'renovate[bot]' }
		});
		expect(result.body).toBe(`## Features\n\n- Alpha. (${link(10)} by @StickerDaniel)\n- Bump. (${link(12)})\n`);
		expect(result.api.count('/search/issues')).toBe(0);
	});

	it('looks up a repeated link once and credits each occurrence', async () => {
		const result = await contract(`${features(`Alpha. (${link(10)})`)}\n\n### Bug Fixes\n\n- Gamma. (${link(10)})`, {
			authors: { '10': 'alice' },
			merged: { alice: [10] }
		});
		expect(result.api.count(`/repos/${REPO}/pulls/10`)).toBe(1);
		expect(result.api.count('/search/issues')).toBe(1);
		expect(result.body?.match(/by @alice/gu)).toHaveLength(2);
		expect(result.body).toContain('<summary><b>Bug Fixes (1)</b></summary>');
	});

	it.each([
		['a malformed login', { authors: { '10': 'bad login' } }, {}, INVALID_LOGIN],
		['a missing author', { authors: { '10': null } }, {}, INVALID_LOGIN],
		['a missing previous tag', { authors: { '10': 'alice' }, tags: ['v0.8.0'] }, { 'previous-tag': 'v0.9.0' }, `previous-tag v0.9.0 is not a tag in ${REPO}.`],
		['a rate-limited search', { authors: { '10': 'alice' }, failures: [{ path: '/search/issues', status: 403 }] }, {}, 'GitHub API GET /search/issues returned HTTP 403.'],
		['a network error', { authors: { '10': 'alice' }, failures: [{ path: `/repos/${REPO}/pulls/10`, status: 'network' as const }] }, {}, `GitHub API GET /repos/${REPO}/pulls/10 got no usable response.`]
	])('fails without writing the notes on %s', async (_label, state, inputs, message) => {
		const result = await contract(features(`Alpha. (${link(10)})`), state, inputs);
		expect(result.errors).toEqual([message]);
		expect(result.body).toBeUndefined();
	});
});

describe('predecessor', () => {
	const predecessor = async (version: string, releaseTag: string, tags: string[], state: Partial<ReleaseState> = {}, inputs: Record<string, string> = {}) => {
		const api = new ReleaseGitHub({ repository: REPO, authors: { '4': 'stickerdaniel' }, tags, ...state });
		const result = await run({
			root: workspace(`### Features\n\n- Alpha. (${link(4)})`, version.replace(/^v/u, '')),
			inputs: { 'release-version': version, 'release-tag': releaseTag, 'previous-tag': 'auto', ...inputs },
			api
		});
		return { ...result, api, compare: result.body?.split('\n').find((line) => line.startsWith('**Full Changelog**')) };
	};
	const compareTo = (range: string) => `**Full Changelog**: https://github.com/${REPO}/compare/${range}`;

	it('normalizes release-version v4.1.3 and picks v4.1.2 (post-no-bills)', async () => {
		const result = await predecessor('v4.1.3', 'v4.1.3', ['v3.0.0', 'v4.1.1', 'v4.1.2', 'v4.1.3', 'vendor-1.0.0']);
		expect(result.compare).toBe(compareTo('v4.1.2...v4.1.3'));
		expect(result.api.count(`/repos/${REPO}/git/matching-refs/tags/v`)).toBe(1);
	});

	it('omits the compare link for the first release of a family', async () => {
		const result = await predecessor('1.0.0', 'v1.0.0', ['v1.0.0']);
		expect(result.errors).toEqual([]);
		expect(result.compare).toBeUndefined();
		expect(result.body?.endsWith(')\n')).toBe(true);
		expect(result.lines).toContain(`No earlier tag is an ancestor of ${RELEASE_SHA}; the notes have no compare link.`);
	});

	it('URL-encodes a package family', async () => {
		const result = await predecessor('0.2.0', 'eslint-plugin-saas-starter@0.2.0', ['eslint-plugin-saas-starter@0.1.1', 'v9.0.0']);
		expect(result.compare).toBe(compareTo('eslint-plugin-saas-starter%400.1.1...eslint-plugin-saas-starter%400.2.0'));
	});

	it('URL-encodes a scoped package family in the requests and the link', async () => {
		const result = await predecessor('2.0.0', '@scope/pkg@2.0.0', ['@scope/pkg@1.9.0', '@scope/other@1.9.9']);
		expect(result.compare).toBe(compareTo('%40scope%2Fpkg%401.9.0...%40scope%2Fpkg%402.0.0'));
		expect(result.api.paths).toContain(`/repos/${REPO}/git/matching-refs/tags/%40scope%2Fpkg%40`);
		expect(result.api.paths).toContain(`/repos/${REPO}/compare/refs%2Ftags%2F%40scope%2Fpkg%401.9.0...${RELEASE_SHA}?per_page=1`);
	});

	it.each([
		['a stable release skips a higher prerelease', '2.0.0', ['v1.9.0', 'v2.0.0-rc.1'], 'v1.9.0'],
		['a prerelease follows the last prerelease', '2.0.0-rc.2', ['v1.9.0', 'v2.0.0-rc.1'], 'v2.0.0-rc.1'],
		['a prerelease follows a stable release', '2.0.0-rc.1', ['v1.9.0', 'v1.10.0'], 'v1.10.0'],
		['a rerun at the same commit skips its own tag', '1.2.0', ['v1.1.0', 'v1.2.0'], 'v1.1.0']
	])('%s', async (_label, version, tags, expected) => {
		const result = await predecessor(version, `v${version}`, tags, { status: { 'v1.2.0': 'identical' } });
		expect(result.compare).toBe(compareTo(`${expected}...v${version}`));
	});

	it('skips a higher tag that is not an ancestor', async () => {
		const result = await predecessor('1.3.0', 'v1.3.0', ['v1.1.0', 'v1.2.0'], { status: { 'v1.2.0': 'diverged' } });
		expect(result.compare).toBe(compareTo('v1.1.0...v1.3.0'));
	});

	it('looks up an exact previous tag without listing tags', async () => {
		const result = await predecessor('1.2.0', 'v1.2.0', ['v1.1.0'], {}, { 'previous-tag': 'v1.1.0' });
		expect(result.compare).toBe(compareTo('v1.1.0...v1.2.0'));
		expect(result.api.paths.filter((route) => route.includes('/git/'))).toEqual([`/repos/${REPO}/git/ref/tags/v1.1.0`]);
	});

	it.each([
		['a failed tag listing', '1.2.0', 'v1.2.0', { failures: [{ path: `/repos/${REPO}/git/matching-refs`, status: 500 }] }, {}, `GitHub API GET /repos/${REPO}/git/matching-refs/tags/v returned HTTP 500.`],
		['a release-tag without the version', '1.2.0', 'v1.2.1', {}, {}, 'release-tag v1.2.1 does not end in the version 1.2.0.'],
		['a release-tag without a prefix', '1.2.0', '1.2.0', {}, {}, 'previous-tag: auto needs a tag prefix such as v; release-tag 1.2.0 has none.'],
		['a missing GITHUB_SHA', '1.2.0', 'v1.2.0', {}, {}, INVALID_SHA]
	])('fails on %s', async (label, version, releaseTag, state, inputs, message) => {
		const api = new ReleaseGitHub({ repository: REPO, authors: { '4': 'stickerdaniel' }, tags: ['v1.1.0'], ...state });
		const result = await run({
			root: workspace(`### Features\n\n- Alpha. (${link(4)})`, version),
			inputs: { 'release-version': version, 'release-tag': releaseTag, 'previous-tag': 'auto', ...inputs },
			api,
			env: label === 'a missing GITHUB_SHA' ? { GITHUB_SHA: undefined } : {}
		});
		expect(result.errors).toEqual([message]);
		expect(result.body).toBeUndefined();
	});
});

describe('towncrier config', () => {
	const read = (files: Record<string, string>) => (file: string) => files[file];
	const fixType = (name: string) => `\n[[tool.towncrier.type]]\ndirectory = "fix"\nname = "${name}"\n`;
	const config = (directory: string, filename: string, extra = fixType('Bug Fixes')) =>
		`[tool.towncrier]\ndirectory = "${directory}"\nfilename = "${filename}"\n${extra}`;

	it.each([
		['a root towncrier.toml', { 'towncrier.toml': config('changelog.d', 'CHANGELOG.md') }, 'changelog.d', 'CHANGELOG.md', 'towncrier.toml'],
		['a package towncrier.toml', { 'packages/cli/towncrier.toml': config('changelog.d', 'CHANGELOG.md') }, 'packages/cli/changelog.d', 'packages/cli/CHANGELOG.md', 'packages/cli/towncrier.toml'],
		['a pyproject.toml with the changelog under docs/', { 'pyproject.toml': `[project]\nname = "x"\n\n${config('changelog.d', 'docs/CHANGELOG.md')}` }, 'changelog.d', 'docs/CHANGELOG.md', 'pyproject.toml'],
		['towncrier.toml before pyproject.toml', { 'towncrier.toml': config('changelog.d', 'CHANGELOG.md'), 'pyproject.toml': '[tool.towncrier]\n' }, 'changelog.d', 'CHANGELOG.md', 'towncrier.toml']
	])('reads the fix heading from %s', (_label, files, directory, changelog, source) => {
		expect(fixHeading(read(files), directory, changelog)).toEqual({ heading: 'Bug Fixes', source });
	});

	it.each([
		['no config', {}],
		['a pyproject.toml without towncrier', { 'pyproject.toml': '[project]\nname = "x"\n' }],
		['no fix type', { 'towncrier.toml': config('changelog.d', 'CHANGELOG.md', '') }]
	])('folds nothing with %s', (_label, files) => {
		expect(fixHeading(read(files), 'changelog.d', 'CHANGELOG.md').heading).toBeUndefined();
	});

	it.each([
		['a changelog mismatch', config('changelog.d', 'NEWS.md'), 'towncrier.toml sets filename to NEWS.md, but changelog is CHANGELOG.md.'],
		['a directory mismatch', config('newsfragments', 'CHANGELOG.md'), 'towncrier.toml sets directory to newsfragments, but fragment-directory is changelog.d.'],
		['two fix types', config('changelog.d', 'CHANGELOG.md', fixType('Bug Fixes') + fixType('Fixes')), 'towncrier.toml has 2 towncrier types with directory fix; the fold needs one.'],
		['malformed TOML', '[tool.towncrier\n', 'towncrier.toml is not valid TOML.'],
		['a towncrier.toml without the table', '[tool.other]\n', 'towncrier.toml has no [tool.towncrier] table.']
	])('fails on %s', (_label, text, message) => {
		expect(() => fixHeading(read({ 'towncrier.toml': text }), 'changelog.d', 'CHANGELOG.md')).toThrow(message);
	});

	it('keeps fixes open in the composed notes without a fix type', async () => {
		const api = new ReleaseGitHub({ repository: REPO, authors: { '4': 'stickerdaniel', '5': 'stickerdaniel' } });
		const result = await run({
			root: workspace(`### Features\n\n- Alpha. (${link(4)})\n\n### Bug Fixes\n\n- Beta. (${link(5)})`, '1.0.0', {}),
			inputs: { 'release-version': '1.0.0', 'release-tag': 'v1.0.0' },
			api
		});
		expect(result.body).toContain('## Bug Fixes\n\n- Beta.');
		expect(result.lines).toContain('No towncrier type has directory fix, so no category is folded.');
	});
});

describe('install template', () => {
	const template = (line: string) => `## Install or update\n\n${line}\n`;

	it('substitutes $VERSION, ${VERSION} and $$ like string.Template', () => {
		expect(installBlock(template('uvx pkg@${VERSION} pins v$VERSION for $$5.'), '1.2.3')).toBe('## Install or update\n\nuvx pkg@1.2.3 pins v1.2.3 for $5.');
	});

	it.each([['$NAME'], ['$VERSIONS'], ['${version}'], ['$1'], ['costs $']])('refuses the placeholder in %s', (line) => {
		expect(() => installBlock(template(line), '1.2.3')).toThrow(BAD_PLACEHOLDER);
	});

	it('refuses a template without the heading', () => {
		expect(() => installBlock('## Install\n', '1.2.3')).toThrow(MISSING_TEMPLATE_HEADING);
	});

	it('fails when the template file is missing', async () => {
		const result = await run({
			root: workspace(`### Features\n\n- Alpha. (${link(4)})`),
			inputs: { 'release-version': '1.0.0', 'release-tag': 'v1.0.0', 'install-template': 'missing.md' },
			api: new ReleaseGitHub({ repository: REPO, authors: { '4': 'stickerdaniel' } })
		});
		expect(result.errors).toEqual([MISSING_TEMPLATE]);
	});
});
