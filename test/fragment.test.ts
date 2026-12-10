import { describe, expect, it } from 'bun:test';
import { INCOMPLETE_FILES, INVALID_FILES_DATA, TOO_MANY_FILES } from '../src/github';
import { INVALID_CATEGORIES, INVALID_DIRECTORY, INVALID_PATHS, TITLE_SOURCE } from '../src/fragment';
import { FINAL_PERIOD, INVALID_SHAPE } from '../src/title';
import {
	FakeGitHub,
	HUMAN_USER,
	NUMBER,
	RENOVATE_USER,
	changedFile,
	type FileSpec,
	fakeFor,
	pages,
	pullRequestDocument,
	runAction
} from './fixtures/github';

const SENTENCE = '@@ -0,0 +1 @@\n+Search results keep their order.';
const NO_NEWLINE = '\\ No newline at end of file';
const CODE: FileSpec = { filename: 'src/server.py', status: 'modified', patch: '@@ -1 +1 @@\n-a\n+b' };
const RENOVATE_TITLE = 'fix(deps): update dependency fastmcp to v4';
const own = (type: string) => `changelog.d/${NUMBER}.${type}.md`;
const added = (filename: string, patch: string | null = SENTENCE): FileSpec => ({ filename, status: 'added', patch });

async function fragment(
	title: string,
	files: FileSpec[],
	options: {
		user?: Record<string, string | number>;
		directory?: string;
		categories?: string;
		paths?: string;
		contents?: Map<string, string | null>;
	} = {}
) {
	const fake = fakeFor({
		title,
		files: files.map(changedFile),
		user: options.user ?? HUMAN_USER,
		...(options.contents === undefined ? {} : { contents: options.contents })
	});
	return runAction({
		inputs: {
			check: 'fragment',
			...(options.paths === undefined ? {} : { 'fragment-paths': options.paths }),
			...(options.directory === undefined ? {} : { 'fragment-directory': options.directory }),
			...(options.categories === undefined ? {} : { 'fragment-categories': options.categories })
		},
		fake
	});
}

async function inventory(changedFiles: number, filePages: ReturnType<typeof pages>, user = HUMAN_USER) {
	const fake = new FakeGitHub({
		pullRequest: pullRequestDocument({ title: RENOVATE_TITLE, changedFiles, user }),
		filePages,
		labels: []
	});
	return runAction({ inputs: { check: 'fragment' }, fake });
}

const codeFiles = (count: number) =>
	Array.from({ length: count }, (_, index) => changedFile({ ...CODE, filename: `src/module_${index}.py` }));

const missing = (type: string) =>
	`This pull request needs ${own(type)} with one user-facing sentence. If it already has a fragment of another type, rename that file and edit it. Do not run \`towncrier create\` again: a second run writes a numbered copy such as changelog.d/${NUMBER}.${type}.1.md, which this check rejects.`;
const notText = (path: string) =>
	`${path} must be a text file ending in a newline, as \`towncrier create\` writes it.`;
const tooLong = (length: number) =>
	`${own('feat')} is ${length} characters long; the limit is 90. Keep the sentence to what changes for a user and put the details in the PR description.`;

describe('fragment requirement', () => {
	it.each([
		['feat: Add company search', 'feat'],
		['fix: Keep search order', 'fix'],
		['fix(deps): Raise vulnerable floors', 'fix'],
		['feat!: Replace the public contract', 'breaking'],
		['fix(scope)!: Change the error shape', 'breaking'],
		['docs!: Remove an old workflow', 'breaking']
	])('requires the own fragment for %s', async (title, type) => {
		expect((await fragment(title, [CODE])).errors).toEqual([missing(type)]);
		expect((await fragment(title, [CODE, added(own(type))])).exitCode).toBe(0);
	});

	it('requires breaking even when feat and fix fragments exist', async () => {
		const run = await fragment('feat!: Replace it', [CODE, added(own('feat'))]);
		expect(run.errors).toEqual([missing('breaking')]);
	});

	it.each(['fix: Handle bangs!', 'fix(parser!): Handle punctuation'])(
		'treats a bang outside the marker as not breaking: %s',
		async (title) => {
			expect((await fragment(title, [added(own('breaking'))])).errors).toEqual([missing('fix')]);
		}
	);

	it('ignores the fragment of another pull request', async () => {
		const run = await fragment('feat: Add company search', [added('changelog.d/999.feat.md')]);
		expect(run.errors).toEqual([missing('feat')]);
	});

	it.each(['modified', 'renamed', 'removed'])('does not count an own fragment with status %s', async (status) => {
		const file: FileSpec = { filename: own('feat'), status, patch: SENTENCE, ...(status === 'renamed' ? { previous_filename: 'changelog.d/1.feat.md' } : {}) };
		expect((await fragment('feat: Add company search', [file])).errors).toContain(missing('feat'));
	});

	it.each([
		'docs: Explain setup',
		'style: Reformat',
		'refactor: Split the module',
		'test: Cover the gate',
		'chore: Bump version to 4.26.0',
		'chore(deps): Update pytest',
		'perf: Cache the parse',
		'ci: Pin an action'
	])('needs no fragment for %s', async (title) => {
		expect((await fragment(title, [CODE])).exitCode).toBe(0);
	});

	it('fails a second surviving own-number fragment', async () => {
		const run = await fragment('feat!: Replace it', [added(own('breaking')), added(own('feat'))]);
		expect(run.errors).toEqual([
			`This pull request has 2 fragments of its own. Keep exactly one changelog.d/${NUMBER}.<type>.md file.`
		]);
	});

	it('honours a custom fragment directory', async () => {
		const run = await fragment('feat: Add it', [added(`notes/changes/${NUMBER}.feat.md`)], { directory: 'notes/changes/' });
		expect(run.exitCode).toBe(0);
	});

	it.each(['', '/abs', '../up', 'a/../b'])('refuses the directory %j', async (directory) => {
		expect((await fragment('feat: Add it', [], { directory })).errors).toEqual([INVALID_DIRECTORY]);
	});
});

describe('fragment categories', () => {
	const towncrier = JSON.stringify({ feat: 'added', fix: 'fixed', perf: 'fixed' });
	const withBreaking = JSON.stringify({ breaking: 'removal', feat: 'feature' });

	it.each([
		['feat: Add company search', 'added'],
		['fix: Keep search order', 'fixed'],
		['perf: Cache the parse', 'fixed'],
		['feat!: Replace the public contract', 'added']
	])('requires the mapped category for %s', async (title, category) => {
		expect((await fragment(title, [CODE], { categories: towncrier })).errors).toEqual([missing(category)]);
		expect((await fragment(title, [CODE, added(own(category))], { categories: towncrier })).exitCode).toBe(0);
	});

	it.each(['docs: Explain setup', 'docs!: Remove an old workflow'])('needs no fragment for the unmapped %s', async (title) => {
		expect((await fragment(title, [CODE], { categories: towncrier })).exitCode).toBe(0);
	});

	it.each([
		['feat!: Replace it', 'removal'],
		['chore!: Drop Python 3.11', 'removal'],
		['feat: Add it', 'feature']
	])('maps breaking before the type: %s', async (title, category) => {
		expect((await fragment(title, [CODE], { categories: withBreaking })).errors).toEqual([missing(category)]);
	});

	it('names only the mapped categories for a fragment of another category', async () => {
		const run = await fragment('feat: Add it', [added(own('added')), added('changelog.d/7.feat.md')], { categories: towncrier });
		expect(run.errors).toEqual([
			'changelog.d/7.feat.md is not a fragment name. Use changelog.d/<PR number>.<type>.md with a type of added, fixed.'
		]);
	});

	it.each(['nope', '[]', '{}', '{"feature":"added"}', '{"feat":"Added"}', '{"feat":"a.b"}', '{"feat":""}', '{"feat":1}'])(
		'refuses the map %s',
		async (categories) => {
			expect((await fragment('feat: Add it', [CODE], { categories })).errors).toEqual([INVALID_CATEGORIES]);
		}
	);
});

describe('fragment content', () => {
	it('passes 90 characters and fails 91', async () => {
		expect((await fragment('feat: Add it', [added(own('feat'), `@@ -0,0 +1 @@\n+  ${'x'.repeat(90)}  `)])).exitCode).toBe(0);
		expect((await fragment('feat: Add it', [added(own('feat'), `@@ -0,0 +1 @@\n+${'x'.repeat(91)}`)])).errors).toEqual([tooLong(91)]);
		expect((await fragment('feat: Add it', [added(own('feat'), `@@ -0,0 +1 @@\n+${'é'.repeat(90)}`)])).exitCode).toBe(0);
	});

	it('counts joined lines', async () => {
		const patch = `@@ -0,0 +1,2 @@\n+${'x'.repeat(45)}  \n+  ${'y'.repeat(45)}`;
		expect((await fragment('feat: Add it', [added(own('feat'), patch)])).errors).toEqual([tooLong(91)]);
	});

	it('fails an empty fragment', async () => {
		expect((await fragment('feat: Add it', [added(own('feat'), '@@ -0,0 +1,2 @@\n+   \n+\t')])).errors).toEqual([
			`${own('feat')} is empty. Write one user-facing sentence.`
		]);
	});

	it.each([
		['a symlink', `@@ -0,0 +1 @@\n+AGENTS.md\n${NO_NEWLINE}`],
		['a missing final newline', `@@ -0,0 +1,2 @@\n+Search results keep\n+their order.\n${NO_NEWLINE}`],
		['no patch', null],
		['a gitlink', '@@ -0,0 +1 @@\n+Subproject commit 58cbf0ee1310fc42df6e8e244db023d4da052e4d']
	])('fails %s', async (_label, patch) => {
		expect((await fragment('feat: Add it', [CODE, added(own('feat'), patch)])).errors).toEqual([notText(own('feat'))]);
	});

	it.each([
		`@@ -1 +1 @@\n-Old text.\n${NO_NEWLINE}\n+Old text.`,
		`@@ -1,2 +1 @@\n Old text.\n-Dropped line.\n${NO_NEWLINE}`
	])('passes a modified fragment that gains its final newline', async (patch) => {
		expect((await fragment('docs: Explain setup', [{ filename: 'changelog.d/1076.fix.md', status: 'modified', patch }])).exitCode).toBe(0);
	});

	it('fails a modified gitlink fragment on an exempt title', async () => {
		const patch = '@@ -1 +1 @@\n-Subproject commit d03662f0984f652b60e7ddce53d3868002275197\n+Subproject commit 97bf890db679505a14dfe547a5e77bb2bd05dc90';
		const run = await fragment('docs: Explain setup', [{ filename: 'changelog.d/1076.fix.md', status: 'modified', patch }]);
		expect(run.errors).toEqual([notText('changelog.d/1076.fix.md')]);
	});

	it('fails a fragment directory replaced by a file', async () => {
		const run = await fragment('docs: Explain setup', [added('changelog.d', `@@ -0,0 +1 @@\n+notes\n${NO_NEWLINE}`)]);
		expect(run.errors).toEqual(['The fragment directory changelog.d must stay a directory.']);
	});

	it.each([
		'changelog.d/1562.feature.md',
		'changelog.d/1562.feat.1.md',
		'changelog.d/1562.feat',
		'changelog.d/notes.md',
		'changelog.d/sub/1562.feat.md',
		'changelog.d/01562.feat.md',
		'changelog.d/0.fix.md'
	])('fails the malformed name %s', async (name) => {
		const run = await fragment('feat: Add it', [added(own('feat')), added(name)]);
		expect(run.errors.at(0)).toStartWith(`${name} is not a fragment name.`);
	});

	it('allows a release to remove every fragment and edit the README', async () => {
		const run = await fragment('chore: Bump version to 4.26.0', [
			{ filename: 'changelog.d/1076.fix.md', status: 'removed', patch: '@@ -1 +0,0 @@\n-Old.' },
			{ filename: 'changelog.d/weird-name.md', status: 'removed', patch: '@@ -1 +0,0 @@\n-Old.' },
			{ filename: 'changelog.d/README.md', status: 'modified' }
		]);
		expect(run.exitCode).toBe(0);
	});

	it('does not echo an unsafe file name', async () => {
		const run = await fragment('docs: Explain setup', [added('changelog.d/x\n::warning::forged.md')]);
		expect(run.lines.join('\n')).not.toContain('::warning::');
		expect(run.errors.at(0)).toStartWith('a file with an unsafe name');
	});
});

describe('fragment Renovate exemption', () => {
	it('passes a verified Renovate update without its own fragment', async () => {
		expect((await fragment(RENOVATE_TITLE, [CODE], { user: RENOVATE_USER })).exitCode).toBe(0);
	});

	it.each([
		{ login: 'renovate[bot]', type: 'User' },
		{ login: 'renovate', type: 'Bot' },
		HUMAN_USER
	])('requires the fragment from %j', async (user) => {
		expect((await fragment(RENOVATE_TITLE, [CODE], { user })).errors).toEqual([missing('fix')]);
	});

	it('requires a fragment a Renovate pull request carries to match its title', async () => {
		expect((await fragment(RENOVATE_TITLE, [CODE, added(own('fix'))], { user: RENOVATE_USER })).exitCode).toBe(0);
		expect((await fragment(RENOVATE_TITLE, [CODE, added(own('feat'))], { user: RENOVATE_USER })).errors).toEqual([missing('fix')]);
		const renamed: FileSpec = { filename: own('feat'), status: 'renamed', patch: SENTENCE, previous_filename: 'changelog.d/9.feat.md' };
		expect((await fragment(RENOVATE_TITLE, [CODE, renamed], { user: RENOVATE_USER })).errors).toEqual([missing('fix')]);
	});

	it('still checks the fragment text of a Renovate pull request', async () => {
		const run = await fragment(RENOVATE_TITLE, [CODE, added(own('fix'), '@@ -0,0 +1 @@\n+')], { user: RENOVATE_USER });
		expect(run.errors).toEqual([`${own('fix')} is empty. Write one user-facing sentence.`]);
	});
});

describe('fragment file inventory', () => {
	it('fails more files than the API lists, also for Renovate', async () => {
		expect((await inventory(3001, pages(codeFiles(3000)), RENOVATE_USER)).errors).toEqual([TOO_MANY_FILES]);
	});

	it('passes 3000 listed files', async () => {
		expect((await inventory(3000, pages(codeFiles(3000)), RENOVATE_USER)).exitCode).toBe(0);
	});

	it('fails a missing middle page for Renovate', async () => {
		const filePages = pages(codeFiles(300)).filter((_, index) => index !== 1);
		expect((await inventory(300, filePages, RENOVATE_USER)).errors).toEqual([INCOMPLETE_FILES]);
	});

	it.each([2, 3])('fails a repeated entry with %i declared files', async (declared) => {
		const [first, second] = codeFiles(2);
		expect((await inventory(declared, [[first ?? null, second ?? null, second ?? null]], RENOVATE_USER)).errors).toEqual([INCOMPLETE_FILES]);
	});

	it.each([
		[{ files: [] }],
		[[[{ status: 'added' }]]],
		[[[{ filename: 'a.md', status: null }]]],
		[[[{ filename: 'a.md', status: 'added', patch: 1 }]]]
	])('fails malformed file data %j', async (filePages) => {
		const value = Array.isArray(filePages) ? filePages : [filePages];
		expect((await inventory(1, value)).errors).toEqual([INVALID_FILES_DATA]);
	});
});

describe('fragment title', () => {
	it.each([
		['feat: Add caching.', FINAL_PERIOD],
		['Add caching', INVALID_SHAPE]
	])('fails the invalid title %j instead of waiving the fragment', async (title, diagnostic) => {
		expect((await fragment(title, [CODE])).errors).toEqual([`${diagnostic} ${TITLE_SOURCE}`]);
	});

	it('lets Renovate keep an invalid title', async () => {
		expect((await fragment('Update dependency x.', [CODE], { user: RENOVATE_USER })).exitCode).toBe(0);
	});

	it('follows a title-only edit from docs to fix', async () => {
		expect((await fragment('docs: Update cache', [CODE])).exitCode).toBe(0);
		expect((await fragment('fix: Update cache', [CODE])).errors).toEqual([missing('fix')]);
	});
});

describe('fragment final content', () => {
	const pending = 'changelog.d/1594.fix.md';
	const longer = `${'x'.repeat(91)}\n`;

	it('fails a pending fragment a later pull request grows to 91 characters', async () => {
		const edit: FileSpec = { filename: pending, status: 'modified', patch: '@@ -1 +1 @@\n-Short.\n+Longer.' };
		const run = await fragment('docs: Improve a release note', [edit], { contents: new Map([[pending, longer]]) });
		expect(run.errors).toEqual([`${pending} is 91 characters long; the limit is 90. Keep the sentence to what changes for a user and put the details in the PR description.`]);
	});

	it('fails a renamed and edited pending fragment over the limit', async () => {
		const renamed: FileSpec = { filename: 'changelog.d/1594.feat.md', status: 'renamed', previous_filename: pending, patch: '@@ -1 +1 @@\n-Short.\n+Longer.' };
		const run = await fragment('docs: Recategorize a note', [renamed], { contents: new Map([['changelog.d/1594.feat.md', longer]]) });
		expect(run.errors.at(0)).toStartWith('changelog.d/1594.feat.md is 91 characters long');
	});

	it('reads a pure rename without a patch', async () => {
		const renamed: FileSpec = { filename: 'changelog.d/1594.feat.md', status: 'renamed', previous_filename: pending, patch: null };
		const ok = new Map([['changelog.d/1594.feat.md', 'Search results keep their order.\n']]);
		expect((await fragment('docs: Recategorize a note', [renamed], { contents: ok })).exitCode).toBe(0);
		const tooLongRun = await fragment('docs: Recategorize a note', [renamed], { contents: new Map([['changelog.d/1594.feat.md', longer]]) });
		expect(tooLongRun.errors.at(0)).toStartWith('changelog.d/1594.feat.md is 91 characters long');
		const link = await fragment('docs: Recategorize a note', [renamed], { contents: new Map([['changelog.d/1594.feat.md', null]]) });
		expect(link.errors).toEqual([notText('changelog.d/1594.feat.md')]);
	});
});

describe('fragment paths', () => {
	const cli = 'packages/create-saas-starter';
	const plugin = 'packages/eslint-plugin';
	const at = (filename: string, status = 'modified', previous?: string): FileSpec => ({
		filename,
		status,
		patch: '@@ -1 +1 @@\n-a\n+b',
		...(previous === undefined ? {} : { previous_filename: previous })
	});
	const run = (files: FileSpec[], pkg = plugin) =>
		fragment('fix(lint): Keep the rule', files, { paths: `${pkg}/\n`, directory: `${pkg}/changelog.d` });
	const need = (pkg: string) =>
		`This pull request needs ${pkg}/changelog.d/${NUMBER}.fix.md with one user-facing sentence. If it already has a fragment of another type, rename that file and edit it. Do not run \`towncrier create\` again: a second run writes a numbered copy such as ${pkg}/changelog.d/${NUMBER}.fix.1.md, which this check rejects.`;

	it('keeps the repository-wide requirement when empty', async () => {
		expect((await fragment('fix: Keep it', [at('apps/web/src/app.ts')], { paths: '' })).errors).toEqual([missing('fix')]);
	});

	it('requires a fragment only for a change under a listed directory', async () => {
		expect((await run([at('apps/web/src/app.ts')])).exitCode).toBe(0);
		expect((await run([at(`${plugin}/src/index.js`)])).errors).toEqual([need(plugin)]);
		expect((await run([at(`${plugin}/src/index.js`), added(`${plugin}/changelog.d/${NUMBER}.fix.md`)])).exitCode).toBe(0);
	});

	it('matches whole directory names only', async () => {
		expect((await run([at(`${plugin}-example/index.js`)])).exitCode).toBe(0);
	});

	it.each([
		['out of', 'apps/web/rule.js', `${plugin}/src/rule.js`],
		['into', `${plugin}/src/rule.js`, 'apps/web/rule.js']
	])('counts a move %s a listed directory', async (_label, filename, previous) => {
		expect((await run([at(filename, 'renamed', previous)])).errors).toEqual([need(plugin)]);
	});

	it('requires a fragment in each package directory a pull request changes', async () => {
		const files = [at(`${cli}/src/index.ts`), at(`${plugin}/src/index.js`), added(`${plugin}/changelog.d/${NUMBER}.fix.md`)];
		expect((await run(files, cli)).errors).toEqual([need(cli)]);
		expect((await run(files, plugin)).exitCode).toBe(0);
	});

	it('validates a changed fragment even when no listed code changed', async () => {
		const long = added(`${plugin}/changelog.d/7.fix.md`, `@@ -0,0 +1 @@\n+${'x'.repeat(91)}`);
		expect((await run([long])).errors.at(0)).toStartWith(`${plugin}/changelog.d/7.fix.md is 91 characters long`);
	});

	it('does not count a fragment edit as a package change', async () => {
		expect((await run([at(`${plugin}/changelog.d/7.fix.md`)])).exitCode).toBe(0);
	});

	it.each(['/abs', '../up', 'a/../b'])('refuses the path %j', async (bad) => {
		expect((await fragment('fix: Keep it', [CODE], { paths: bad })).errors).toEqual([INVALID_PATHS]);
	});
});
