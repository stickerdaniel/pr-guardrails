import { describe, expect, it } from 'bun:test';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import type { Fetch } from '../src/github';
import { INVALID_DRY_RUN } from '../src/main';
import { INVALID_PROJECT, INVALID_SKIP_AUTHORS } from '../src/release-comment';
import { INVALID_TAG } from '../src/release-notes';
import { runAction, virtualClock } from './fixtures/github';

const REPO = 'stickerdaniel/release-pr-probe';
const API = path.join(import.meta.dirname, 'fixtures/api');
const read = (name: string) => JSON.parse(readFileSync(path.join(API, name), 'utf8'));
const RELEASE: object = read('release.json');
const [COMMENT]: [object] = read('comments.json');
const PULL: object = read('merged-pull.json');
const PUBLISHED = Date.parse('2026-12-18T13:00:02Z');
const DAY = 86_400_000;
const MARKER = '<!-- pr-guardrails:release v4.33.0 -->';
const BOT = { login: 'github-actions[bot]', id: 41898282, type: 'Bot' };
const user = (login: string, type = 'User') => ({ login, id: 1, type });
const link = (number: number, repository = REPO) => `[#${number}](https://github.com/${repository}/pull/${number})`;
const commitOf = (number: number) => number.toString(16).padStart(40, '0');

interface Comment {
	user: object;
	body: string;
}

interface Pull {
	user?: object | null;
	merged?: boolean;
	locked?: boolean;
	status?: string;
	comments?: Comment[];
}

interface Post {
	number: number;
	body: string;
	at: number;
}

class CommentGitHub {
	readonly posts: Post[] = [];
	readonly clock = virtualClock(PUBLISHED + DAY);
	failOn: number | undefined;
	release: object | undefined = RELEASE;
	section: string;
	readonly pulls: Record<number, Pull>;

	constructor(pulls: Record<number, Pull>, section?: string) {
		this.pulls = pulls;
		this.section = section ?? Object.keys(pulls).map((number) => `- Entry. (${link(Number(number))})`).join('\n');
	}

	readonly fetch: Fetch = async (input, init) => {
		const url = new URL(input);
		const base = `/repos/${REPO}`;
		const missing = Response.json({ message: 'Not Found' }, { status: 404 });
		if (url.pathname === `${base}/releases/tags/v4.33.0`) return this.release === undefined ? missing : Response.json(this.release);
		if (url.pathname === `${base}/contents/CHANGELOG.md` && url.searchParams.get('ref') === 'refs/tags/v4.33.0') {
			const text = `# Changelog\n\n## 4.33.0 (2026-12-18)\n\n${this.section}\n\n## 4.32.0 (2026-12-11)\n\n- Older. (${link(900)})\n`;
			return Response.json({ type: 'file', encoding: 'base64', path: 'CHANGELOG.md', content: Buffer.from(text).toString('base64') });
		}
		const compare = /\/compare\/refs%2Ftags%2Fv4\.33\.0\.\.\.([0-9a-f]{40})$/u.exec(url.pathname);
		if (compare) return Response.json({ status: this.pulls[Number.parseInt(compare[1] ?? '', 16)]?.status ?? 'behind' });
		const [, kind, id, rest] = /\/(pulls|issues)\/(\d+)(\/comments)?$/u.exec(url.pathname) ?? [];
		const number = Number(id);
		const pull = this.pulls[number];
		if (pull === undefined) return missing;
		if (kind === 'pulls') {
			const { merged = true, locked = false } = pull;
			const author = pull.user === undefined ? user('mira-example') : pull.user;
			return Response.json({ ...PULL, number, merged, locked, user: author, merge_commit_sha: commitOf(number) });
		}
		if (rest === undefined) return missing;
		const comments = (pull.comments ??= []);
		if (init.method === 'POST') {
			if (this.failOn === number) return Response.json({ message: 'Server Error' }, { status: 502 });
			const { body }: { body: string } = JSON.parse(String(init.body));
			this.posts.push({ number, body, at: this.clock.now() });
			comments.push({ user: BOT, body });
			return Response.json({ ...COMMENT, body }, { status: 201 });
		}
		const page = Number(url.searchParams.get('page') ?? '1');
		const next = `<https://api.github.com${url.pathname}?per_page=100&page=${page + 1}>; rel="next"`;
		return Response.json(
			comments.slice((page - 1) * 100, page * 100).map((comment) => ({ ...COMMENT, ...comment })),
			comments.length > page * 100 ? { headers: { link: next } } : {}
		);
	};

	run(inputs: Record<string, string> = {}) {
		return runAction({
			inputs: {
				check: 'release-comment',
				'release-tag': 'v4.33.0',
				'release-version': '4.33.0',
				project: 'Release PR probe',
				...inputs
			},
			fetch: this.fetch,
			clock: this.clock,
			env: { GITHUB_REPOSITORY: REPO }
		});
	}
}

const numbers = (api: CommentGitHub) => api.posts.map(({ number }) => number);

describe('release comment', () => {
	it('posts the text byte for byte, once per second', async () => {
		const api = new CommentGitHub({ 1: {}, 2: { user: user('Second-Example') } });
		const run = await api.run();
		const url = 'https://github.com/stickerdaniel/linkedin-mcp-server/releases/tag/v4.33.0';
		expect(run.errors).toEqual([]);
		expect(api.posts.map(({ body }) => body)).toEqual([
			`Hey @mira-example, your change is live in [v4.33.0](${url}). Thanks for contributing to Release PR probe!\n${MARKER}`,
			`Hey @Second-Example, your change is live in [v4.33.0](${url}). Thanks for contributing to Release PR probe!\n${MARKER}`
		]);
		expect((api.posts[1]?.at ?? 0) - (api.posts[0]?.at ?? 0)).toBe(1_000);
		expect(run.lines).toEqual(['#1: commented for mira-example.', '#2: commented for Second-Example.']);
	});

	it.each<[string, Pull, string]>([
		['an unmerged pull request', { merged: false }, 'it is not merged'],
		['a merge outside the tag', { status: 'ahead' }, 'its merge commit is not in v4.33.0'],
		['a merge into another branch', { status: 'diverged' }, 'its merge commit is not in v4.33.0'],
		['the owner', { user: user('StickerDaniel') }, 'StickerDaniel is the repository owner or in skip-authors'],
		['a login in skip-authors', { user: user('Helper-Example') }, 'Helper-Example is the repository owner or in skip-authors'],
		['a bot', { user: user('renovate[bot]', 'Bot') }, 'the author is a bot'],
		['a bot account without the suffix', { user: user('Copilot', 'Bot') }, 'the author is a bot'],
		['ghost', { user: user('ghost') }, 'the account is deleted'],
		['a deleted account without a login', { user: null }, 'the account is deleted'],
		['a login outside the pattern', { user: user('mira example') }, 'the author has no valid login'],
		['a locked pull request', { locked: true }, 'it is locked']
	])('skips %s', async (_label, pull, reason) => {
		const api = new CommentGitHub({ 1: pull });
		const run = await api.run({ 'skip-authors': 'someone, helper-example' });
		expect([run.errors, run.lines, api.posts]).toEqual([[], [`#1: skipped, ${reason}.`], []]);
	});

	it('comments for the owner only with skip-authors none', async () => {
		const api = new CommentGitHub({ 1: { user: user('stickerdaniel') } });
		await api.run({ 'skip-authors': 'none' });
		expect(numbers(api)).toEqual([1]);
	});

	it('reads the pull requests of this section and this repository only', async () => {
		const api = new CommentGitHub({ 1: {}, 2: {}, 900: {} }, `- Entry. (${link(1)}, ${link(1)})\n- Other. (${link(2, 'o/r')})\n- Bare #2.`);
		await api.run();
		expect(numbers(api)).toEqual([1]);
	});

	it('reads only the credit at the end of an entry', async () => {
		const section = [
			`- Undo ${link(3)} and (${link(4)}) again. (${link(1)})`,
			`- Long entry\n  over two lines.\n  (${link(2)} by @mira-example, ${link(5)} by @Second-Example)`,
			`\nSee ${link(6)}. (${link(7)})`
		].join('\n');
		const api = new CommentGitHub({ 1: {}, 2: {}, 3: {}, 4: {}, 5: {}, 6: {}, 7: {} }, section);
		await api.run();
		expect(numbers(api)).toEqual([1, 2, 5]);
	});

	it('comments once on a pull request that a second link spells with a zero', async () => {
		const zero = `[#01](https://github.com/${REPO}/pull/01)`;
		const api = new CommentGitHub({ 1: {} }, `- Entry. (${link(1)})\n- Again. (${zero})`);
		await api.run();
		expect(numbers(api)).toEqual([1]);
	});

	it('posts nothing on a second run', async () => {
		const api = new CommentGitHub({ 1: {}, 2: {} });
		await api.run();
		const second = await api.run();
		expect(numbers(api)).toEqual([1, 2]);
		expect(second.lines).toEqual(['#1: skipped, it already has the comment.', '#2: skipped, it already has the comment.']);
	});

	it('finds the marker on page 2 of the comments', async () => {
		const chatter = Array.from({ length: 100 }, () => ({ user: user('mira-example'), body: 'Thanks.' }));
		const api = new CommentGitHub({ 1: { comments: [...chatter, { user: BOT, body: `Text.\r\n${MARKER}` }] } });
		await api.run();
		expect(api.posts).toEqual([]);
	});

	it.each<[string, Comment]>([
		['a marker by a person', { user: user('mira-example'), body: MARKER }],
		['the marker of another version', { user: BOT, body: '<!-- pr-guardrails:release v4.32.0 -->' }]
	])('posts in spite of %s', async (_label, comment) => {
		const api = new CommentGitHub({ 1: { comments: [comment] } });
		await api.run();
		expect(numbers(api)).toEqual([1]);
	});

	it('goes on after a failed post, ends red, and a rerun posts only what is missing', async () => {
		const api = new CommentGitHub({ 1: {}, 2: {}, 3: {} });
		api.failOn = 2;
		const first = await api.run();
		expect([first.exitCode, first.errors, numbers(api)]).toEqual([
			1,
			[`The comment on #2 failed. GitHub API POST /repos/${REPO}/issues/2/comments returned HTTP 502. Rerun the job to post what is missing.`],
			[1, 3]
		]);
		api.failOn = undefined;
		expect([(await api.run()).exitCode, numbers(api)]).toEqual([0, [1, 3, 2]]);
	});

	it('posts nothing when a lookup fails', async () => {
		const api = new CommentGitHub({ 1: {} }, `- Entry. (${link(1)})\n- Gone. (${link(404)})`);
		expect((await api.run()).errors).toEqual([`GitHub API GET /repos/${REPO}/pulls/404 returned HTTP 404.`]);
		expect(api.posts).toEqual([]);
	});

	it('lists the comments of a dry run and posts none', async () => {
		const api = new CommentGitHub({ 1: {} });
		const run = await api.run({ 'dry-run': 'true' });
		expect([run.exitCode, run.lines, api.posts]).toEqual([0, ['#1: would comment for mira-example.'], []]);
	});

	it('takes 50 comments and stops before the first of 51', async () => {
		const pulls = (count: number) => Object.fromEntries(Array.from({ length: count }, (_, index) => [index + 1, {}]));
		const allowed = new CommentGitHub(pulls(50));
		await allowed.run();
		expect(allowed.posts).toHaveLength(50);
		const refused = new CommentGitHub(pulls(51));
		expect((await refused.run()).errors).toEqual(['51 comments are more than the limit of 50; nothing was posted.']);
		expect(refused.posts).toEqual([]);
	});

	it.each<[string, (api: CommentGitHub) => void, string]>([
		['a missing release', (api) => (api.release = undefined), 'v4.33.0 has no published release.'],
		['a draft', (api) => (api.release = { ...RELEASE, draft: true, published_at: null }), 'v4.33.0 has no published release.'],
		['an old release', (api) => void api.clock.sleep(6 * DAY + 1), 'The v4.33.0 release is 7 days old; comments stop after 7 days.']
	])('fails %s before any post', async (_label, change, message) => {
		const api = new CommentGitHub({ 1: {} });
		change(api);
		expect((await api.run()).errors).toEqual([message]);
		expect(api.posts).toEqual([]);
	});

	it.each([
		['project', { project: 'a](https://example.com) @someone' }, INVALID_PROJECT],
		['project', { project: '' }, INVALID_PROJECT],
		['skip-authors', { 'skip-authors': '@someone' }, INVALID_SKIP_AUTHORS],
		['dry-run', { 'dry-run': 'yes' }, INVALID_DRY_RUN],
		['release-tag', { 'release-tag': ' v4.33.0' }, INVALID_TAG],
		['release-version', { 'release-version': '4.32.0' }, 'release-tag v4.33.0 does not end in the version 4.32.0.']
	])('refuses an invalid %s', async (_name, inputs, message) => {
		const api = new CommentGitHub({ 1: {} });
		expect([(await api.run(inputs)).errors, api.posts]).toEqual([[message], []]);
	});

	it('fails a changelog without the section of the version', async () => {
		const api = new CommentGitHub({ 1: {} });
		api.section = `- Entry. (${link(1)})\n\n## 4.33.0 (2026-12-17)\n\n- Twice.`;
		expect((await api.run()).errors).toEqual([
			'CHANGELOG.md at v4.33.0 has 2 sections for 4.33.0; the comments need exactly one.'
		]);
		expect(api.posts).toEqual([]);
	});
});
