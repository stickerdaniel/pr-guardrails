import { readFileSync, statSync } from 'node:fs';

export class GuardrailError extends Error {}

export const INVALID_EVENT = 'Unable to read the pull request event.';
export const INVALID_REPOSITORY = 'The GitHub repository or API location is invalid.';
export const MISSING_TOKEN = 'This check needs the github.token of the job.';
export const REQUEST_FAILED = 'A GitHub API request failed.';
export const INVALID_PR_DATA = 'Unable to read current pull request data.';
export const INVALID_FILES_DATA = "Unable to read the pull request's changed files.";
export const INVALID_LABELS_DATA = "Unable to read the pull request's labels.";
export const INVALID_CONTENT_DATA = 'Unable to read a changelog fragment at the pull request head.';
export const INVALID_BODY_HTML = 'Unable to read the rendered pull request description.';
export const MAX_FILES = 3000;
export const TOO_MANY_FILES = `This pull request changes more than ${MAX_FILES} files, which the files API cannot list in full. Split it into smaller pull requests.`;
export const INCOMPLETE_FILES =
	'The changed files returned for this pull request do not match its changed_files count. Rerun the check.';
export const MOVED_DURING_CHECK =
	'The pull request head or base changed during the check. Rerun the check.';
export const OUT_OF_TIME = 'The GitHub lookups ran past their time budget. Rerun the job.';
export const INVALID_LOGIN = 'A pull request author is not a valid GitHub login.';

const API_URL = 'https://api.github.com';
const PAGE_SIZE = 100;
const MAX_LABEL_PAGES = 10;
const MAX_EVENT_BYTES = 8 * 1024 * 1024;
const MAX_RESPONSE_BYTES = 16 * 1024 * 1024;
const MAX_TITLE_LENGTH = 1_024;
const MAX_BODY_LENGTH = 1_000_000;
const FETCH_TIMEOUT_MS = 15_000;
const SEARCH_SPACING_MS = 2_000;
const MAX_TAG_PAGES = 10;
const MAX_COMMENT_PAGES = 50;
const COMPARE_STATUSES = ['ahead', 'behind', 'identical', 'diverged'] as const;
const NEXT_PAGE = /<([^>]+)>;\s*rel="next"/u;
export const LOGIN = /^[A-Za-z0-9][A-Za-z0-9-]{0,38}(?:\[bot\])?$/u;
const PULL_REQUEST_EVENTS = new Set(['pull_request', 'pull_request_target']);
const FILE_STATUSES = new Set([
	'added',
	'removed',
	'modified',
	'renamed',
	'copied',
	'changed',
	'unchanged'
]);
const ACTIONS_BOT = 'github-actions[bot]';
const SHA = /^[0-9a-f]{40}$/u;
const SHOWABLE = /^[A-Za-z0-9._/+-]{1,200}$/u;

export type Environment = Readonly<Record<string, string | undefined>>;
export type Fetch = (input: string, init: RequestInit) => Promise<Response>;
export type CompareStatus = (typeof COMPARE_STATUSES)[number];

export interface Clock {
	now: () => number;
	sleep: (ms: number) => Promise<void>;
}

export const SYSTEM_CLOCK: Clock = { now: () => Date.now(), sleep: (ms) => Bun.sleep(ms) };

export interface GitHubOptions {
	clock: Clock;
	budgetMs: number;
}

export interface MergedPulls {
	incomplete: boolean;
	total: number;
	numbers: number[];
}

export interface Author {
	login: string;
	type: string;
}

export interface PublishedRelease {
	url: string;
	publishedAt: number;
}

export interface MergedPull {
	number: number;
	author: Author;
	locked: boolean;
	mergeCommit: string | undefined;
}

export interface PullRequest {
	number: number;
	title: string;
	body: string;
	author: Author;
	headSha: string;
	baseSha: string;
	changedFiles: number;
	labels: string[];
}

export interface ChangedFile {
	filename: string;
	status: string;
	patch: string | undefined;
	previousFilename: string | undefined;
}

export interface Annotation {
	message: string;
	file?: string;
	line?: number;
	column?: number;
}

export function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function isCount(value: unknown): value is number {
	return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

export function shown(path: string): string {
	return SHOWABLE.test(path) ? path : 'a file with an unsafe name';
}

function escapeData(value: string): string {
	return value.replaceAll('%', '%25').replaceAll('\r', '%0D').replaceAll('\n', '%0A');
}

function escapeProperty(value: string): string {
	return escapeData(value).replaceAll(':', '%3A').replaceAll(',', '%2C');
}

export function errorCommand(annotation: Annotation): string {
	const properties = [
		annotation.file === undefined ? undefined : `file=${escapeProperty(annotation.file)}`,
		annotation.line === undefined ? undefined : `line=${annotation.line}`,
		annotation.column === undefined ? undefined : `col=${annotation.column}`
	].filter((property) => property !== undefined);
	const head = properties.length === 0 ? '::error' : `::error ${properties.join(',')}`;
	return `${head}::${escapeData(annotation.message)}`;
}

function fail(message: string): never {
	throw new GuardrailError(message);
}

class RequestFailure extends GuardrailError {
	readonly status: number | undefined;
	readonly endpoint: string;

	constructor(endpoint: string, status: number | undefined) {
		super(REQUEST_FAILED);
		this.endpoint = endpoint;
		this.status = status;
	}

	get detail(): string {
		const outcome = this.status === undefined ? 'got no usable response' : `returned HTTP ${this.status}`;
		return `GitHub API ${this.endpoint} ${outcome}.`;
	}
}

interface Reply {
	text: string;
	headers: Headers;
}

function described(error: unknown): unknown {
	return error instanceof RequestFailure ? new GuardrailError(error.detail) : error;
}

function parsed(reply: Reply, path: string): unknown {
	try {
		return JSON.parse(reply.text);
	} catch {
		fail(`GitHub API GET ${path.split('?')[0]} returned invalid JSON.`);
	}
}

function repositoryName(env: Environment): string {
	const repository = env.GITHUB_REPOSITORY ?? '';
	const segments = repository.split('/');
	const valid =
		segments.length === 2 &&
		segments.every(
			(segment) =>
				segment.length > 0 &&
				segment.length <= 100 &&
				segment !== '.' &&
				segment !== '..' &&
				/^[A-Za-z0-9_.-]+$/u.test(segment)
		);
	if (!valid) fail(INVALID_REPOSITORY);
	if (env.GITHUB_API_URL !== undefined && env.GITHUB_API_URL.replace(/\/$/u, '') !== API_URL) {
		fail(INVALID_REPOSITORY);
	}
	return repository;
}

export function eventPullRequestNumber(env: Environment): number {
	if (!PULL_REQUEST_EVENTS.has(env.GITHUB_EVENT_NAME ?? '')) fail(INVALID_EVENT);
	const path = env.GITHUB_EVENT_PATH;
	let event: unknown;
	try {
		if (!path || statSync(path).size > MAX_EVENT_BYTES) fail(INVALID_EVENT);
		event = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(readFileSync(path)));
	} catch {
		fail(INVALID_EVENT);
	}
	if (!isRecord(event) || !isRecord(event.pull_request)) fail(INVALID_EVENT);
	const { number } = event;
	if (!isCount(number) || number === 0 || event.pull_request.number !== number) {
		fail(INVALID_EVENT);
	}
	return number;
}

async function boundedText(response: Response): Promise<string> {
	const declared = response.headers.get('content-length');
	if (declared !== null && (!/^\d+$/u.test(declared) || Number(declared) > MAX_RESPONSE_BYTES)) {
		fail(REQUEST_FAILED);
	}
	if (response.body === null) fail(REQUEST_FAILED);
	const chunks: Uint8Array[] = [];
	let total = 0;
	const reader = response.body.getReader();
	try {
		for (;;) {
			const { done, value } = await reader.read();
			if (done) break;
			total += value.byteLength;
			if (total > MAX_RESPONSE_BYTES) {
				await reader.cancel();
				fail(REQUEST_FAILED);
			}
			chunks.push(value);
		}
	} finally {
		reader.releaseLock();
	}
	const bytes = new Uint8Array(total);
	let offset = 0;
	for (const chunk of chunks) {
		bytes.set(chunk, offset);
		offset += chunk.byteLength;
	}
	return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
}

function parseAuthor(value: unknown): Author | undefined {
	if (!isRecord(value)) return undefined;
	const { login, type } = value;
	return typeof login === 'string' && typeof type === 'string' ? { login, type } : undefined;
}

function parseLabelNames(value: unknown): string[] | undefined {
	if (!Array.isArray(value)) return undefined;
	const names = value.map((label) =>
		isRecord(label) && typeof label.name === 'string' ? label.name : undefined
	);
	return names.every((name) => name !== undefined) ? names : undefined;
}

function sha(value: unknown): string | undefined {
	return isRecord(value) && typeof value.sha === 'string' && SHA.test(value.sha)
		? value.sha
		: undefined;
}

function parseChangedFile(value: unknown): ChangedFile {
	if (!isRecord(value)) fail(INVALID_FILES_DATA);
	const { filename, status, patch, previous_filename: previous } = value;
	if (typeof filename !== 'string' || typeof status !== 'string' || !FILE_STATUSES.has(status)) {
		fail(INVALID_FILES_DATA);
	}
	if (patch !== undefined && patch !== null && typeof patch !== 'string') fail(INVALID_FILES_DATA);
	if (previous !== undefined && typeof previous !== 'string') fail(INVALID_FILES_DATA);
	if ((status === 'renamed' || status === 'copied') && previous === undefined) {
		fail(INVALID_FILES_DATA);
	}
	return {
		filename,
		status,
		patch: typeof patch === 'string' ? patch : undefined,
		previousFilename: previous
	};
}

export class GitHub {
	readonly repository: string;
	readonly #token: string;
	readonly #fetch: Fetch;
	readonly #clock: Clock;
	readonly #deadline: number;
	#lastSearch: number | undefined;

	constructor(env: Environment, fetcher: Fetch, options: GitHubOptions = { clock: SYSTEM_CLOCK, budgetMs: Infinity }) {
		this.repository = repositoryName(env);
		const token = env.GUARDRAILS_TOKEN ?? '';
		if (token === '') fail(MISSING_TOKEN);
		this.#token = token;
		this.#fetch = fetcher;
		this.#clock = options.clock;
		this.#deadline = options.clock.now() + options.budgetMs;
	}

	#remaining(): number {
		const remaining = this.#deadline - this.#clock.now();
		if (remaining <= 0) fail(OUT_OF_TIME);
		return remaining;
	}

	requireTimeLeft(): void {
		this.#remaining();
	}

	async #request(
		method: 'GET' | 'POST' | 'DELETE',
		path: string,
		accept: 'json' | 'html',
		body?: unknown
	): Promise<string> {
		return (await this.#send(method, path, accept, body)).text;
	}

	async #send(
		method: 'GET' | 'POST' | 'DELETE',
		path: string,
		accept: 'json' | 'html',
		body?: unknown
	): Promise<Reply> {
		const endpoint = `${method} ${path.split('?')[0]}`;
		const timeout = Math.min(FETCH_TIMEOUT_MS, this.#remaining());
		let response: Response;
		try {
			response = await this.#fetch(`${API_URL}${path}`, {
				method,
				headers: {
					Accept: accept === 'json' ? 'application/vnd.github+json' : 'text/html',
					Authorization: `Bearer ${this.#token}`,
					'User-Agent': 'pr-guardrails',
					'X-GitHub-Api-Version': '2022-11-28',
					...(body === undefined ? {} : { 'Content-Type': 'application/json' })
				},
				body: body === undefined ? null : JSON.stringify(body),
				redirect: 'error',
				signal: AbortSignal.timeout(timeout)
			});
		} catch {
			throw new RequestFailure(endpoint, undefined);
		}
		const type = response.headers.get('content-type') ?? '';
		const expected = accept === 'json' ? /^application\/json(?:\s*;|$)/iu : /^text\/html(?:\s*;|$)/iu;
		if ((response.status !== 200 && response.status !== 201) || response.redirected || !expected.test(type)) {
			throw new RequestFailure(endpoint, response.status);
		}
		try {
			return { text: await boundedText(response), headers: response.headers };
		} catch {
			throw new RequestFailure(endpoint, undefined);
		}
	}

	async #lookup(path: string): Promise<{ value: unknown; next: string | undefined }> {
		let reply: Reply;
		try {
			reply = await this.#send('GET', path, 'json');
		} catch (error) {
			throw described(error);
		}
		const link = NEXT_PAGE.exec(reply.headers.get('link') ?? '')?.[1];
		const next = link?.startsWith(`${API_URL}/`) ? link.slice(API_URL.length) : undefined;
		return { value: parsed(reply, path), next };
	}

	async #json(method: 'GET' | 'POST' | 'DELETE', path: string, body?: unknown): Promise<unknown> {
		const text = await this.#request(method, path, 'json', body);
		try {
			return JSON.parse(text);
		} catch {
			fail(REQUEST_FAILED);
		}
	}

	async pullRequest(number: number): Promise<PullRequest> {
		const value = await this.#json('GET', `/repos/${this.repository}/pulls/${number}`);
		if (!isRecord(value) || value.number !== number) fail(INVALID_PR_DATA);
		const { title, body, base, labels, changed_files: changedFiles } = value;
		const author = parseAuthor(value.user);
		const labelNames = parseLabelNames(labels);
		const headSha = sha(value.head);
		const baseSha = sha(base);
		if (
			!isRecord(base) ||
			!isRecord(base.repo) ||
			base.repo.full_name !== this.repository ||
			typeof title !== 'string' ||
			title.length === 0 ||
			title.length > MAX_TITLE_LENGTH ||
			(body !== null && typeof body !== 'string') ||
			(typeof body === 'string' && body.length > MAX_BODY_LENGTH) ||
			author === undefined ||
			labelNames === undefined ||
			headSha === undefined ||
			baseSha === undefined ||
			!isCount(changedFiles)
		) {
			fail(INVALID_PR_DATA);
		}
		return {
			number,
			title,
			body: body ?? '',
			author,
			headSha,
			baseSha,
			changedFiles,
			labels: labelNames
		};
	}

	async releasePullBody(branch: string): Promise<string | undefined> {
		const head = encodeURIComponent(`${this.repository.split('/')[0]}:${branch}`);
		const { value } = await this.#lookup(`/repos/${this.repository}/pulls?state=open&head=${head}&per_page=${PAGE_SIZE}`);
		if (!Array.isArray(value)) fail('GitHub API GET pulls returned an unexpected shape.');
		const pull = value.filter(isRecord).find(
			({ head, user }) =>
				isRecord(head) &&
				head.ref === branch &&
				isRecord(head.repo) &&
				head.repo.full_name === this.repository &&
				parseAuthor(user)?.login === ACTIONS_BOT
		);
		return typeof pull?.body === 'string' ? pull.body : undefined;
	}

	async changedFiles(pullRequest: PullRequest): Promise<ChangedFile[]> {
		if (pullRequest.changedFiles > MAX_FILES) fail(TOO_MANY_FILES);
		const pages = Math.max(1, Math.ceil(pullRequest.changedFiles / PAGE_SIZE));
		const files: ChangedFile[] = [];
		for (let page = 1; page <= pages; page++) {
			const value = await this.#json(
				'GET',
				`/repos/${this.repository}/pulls/${pullRequest.number}/files?per_page=${PAGE_SIZE}&page=${page}`
			);
			if (!Array.isArray(value)) fail(INVALID_FILES_DATA);
			files.push(...value.map(parseChangedFile));
		}
		const names = new Set(files.map((file) => file.filename));
		if (names.size !== files.length || files.length !== pullRequest.changedFiles) {
			fail(INCOMPLETE_FILES);
		}
		const after = await this.pullRequest(pullRequest.number);
		if (
			after.headSha !== pullRequest.headSha ||
			after.baseSha !== pullRequest.baseSha ||
			after.changedFiles !== pullRequest.changedFiles
		) {
			fail(MOVED_DURING_CHECK);
		}
		return files;
	}

	async fileText(path: string, ref: string): Promise<string | undefined> {
		const encoded = path.split('/').map(encodeURIComponent).join('/');
		const value = await this.#json('GET', `/repos/${this.repository}/contents/${encoded}?ref=${ref}`);
		if (!isRecord(value) || value.path !== path) fail(INVALID_CONTENT_DATA);
		const { type, encoding, content } = value;
		if (type !== 'file' || encoding !== 'base64' || typeof content !== 'string') return undefined;
		try {
			return new TextDecoder('utf-8', { fatal: true }).decode(Buffer.from(content, 'base64'));
		} catch {
			return undefined;
		}
	}

	async labels(number: number): Promise<string[]> {
		const names: string[] = [];
		for (let page = 1; page <= MAX_LABEL_PAGES; page++) {
			const value = await this.#json(
				'GET',
				`/repos/${this.repository}/issues/${number}/labels?per_page=${PAGE_SIZE}&page=${page}`
			);
			const pageNames = parseLabelNames(value);
			if (pageNames === undefined) fail(INVALID_LABELS_DATA);
			names.push(...pageNames);
			if (pageNames.length < PAGE_SIZE) return names;
		}
		fail(INVALID_LABELS_DATA);
	}

	async addLabel(number: number, name: string): Promise<void> {
		await this.#json('POST', `/repos/${this.repository}/issues/${number}/labels`, {
			labels: [name]
		});
	}

	async removeLabel(number: number, name: string): Promise<void> {
		await this.#json(
			'DELETE',
			`/repos/${this.repository}/issues/${number}/labels/${encodeURIComponent(name)}`
		);
	}

	async pullAuthor(number: number): Promise<string> {
		const { value } = await this.#lookup(`/repos/${this.repository}/pulls/${number}`);
		if (!isRecord(value) || value.number !== number) fail(`GitHub API returned another pull request for #${number}.`);
		const login = isRecord(value.user) ? value.user.login : undefined;
		if (typeof login !== 'string' || !LOGIN.test(login)) fail(INVALID_LOGIN);
		return login;
	}

	async mergedPullNumbers(login: string): Promise<MergedPulls> {
		if (!LOGIN.test(login)) fail(INVALID_LOGIN);
		if (this.#lastSearch !== undefined) {
			const wait = this.#lastSearch + SEARCH_SPACING_MS - this.#clock.now();
			if (wait >= this.#remaining()) fail(OUT_OF_TIME);
			if (wait > 0) await this.#clock.sleep(wait);
		}
		this.#lastSearch = this.#clock.now();
		const query = encodeURIComponent(`repo:${this.repository} is:pr is:merged author:${login}`);
		const { value } = await this.#lookup(`/search/issues?q=${query}&per_page=${PAGE_SIZE}`);
		const items = isRecord(value) && Array.isArray(value.items) ? value.items : undefined;
		const numbers = items?.map((item) => (isRecord(item) && isCount(item.number) ? item.number : undefined));
		if (
			!isRecord(value) ||
			typeof value.incomplete_results !== 'boolean' ||
			!isCount(value.total_count) ||
			numbers === undefined ||
			!numbers.every((number) => number !== undefined)
		) {
			fail('GitHub API GET /search/issues returned an unexpected shape.');
		}
		return { incomplete: value.incomplete_results, total: value.total_count, numbers };
	}

	async tagExists(tag: string): Promise<boolean> {
		const path = `/repos/${this.repository}/git/ref/tags/${encodeURIComponent(tag)}`;
		let reply: Reply;
		try {
			reply = await this.#send('GET', path, 'json');
		} catch (error) {
			if (error instanceof RequestFailure && error.status === 404) return false;
			throw described(error);
		}
		const value = parsed(reply, path);
		return isRecord(value) && value.ref === `refs/tags/${tag}`;
	}

	async matchingTags(prefix: string): Promise<string[]> {
		const tags: string[] = [];
		let path: string | undefined = `/repos/${this.repository}/git/matching-refs/tags/${encodeURIComponent(prefix)}`;
		for (let page = 0; path !== undefined; page++) {
			if (page === MAX_TAG_PAGES) fail(`More than ${MAX_TAG_PAGES} pages of tags start with ${prefix}.`);
			const { value, next }: { value: unknown; next: string | undefined } = await this.#lookup(path);
			const refs = Array.isArray(value) ? value.map((entry) => (isRecord(entry) ? entry.ref : undefined)) : undefined;
			if (refs === undefined || !refs.every((ref): ref is string => typeof ref === 'string' && ref.startsWith('refs/tags/'))) {
				fail('GitHub API GET matching-refs returned an unexpected shape.');
			}
			tags.push(...refs.map((ref) => ref.slice('refs/tags/'.length)).filter((tag) => tag.startsWith(prefix)));
			path = next;
		}
		return tags;
	}

	async compareStatus(tag: string, head: string): Promise<CompareStatus> {
		const base = encodeURIComponent(`refs/tags/${tag}`);
		const { value } = await this.#lookup(`/repos/${this.repository}/compare/${base}...${head}?per_page=1`);
		const status = COMPARE_STATUSES.find((candidate) => isRecord(value) && value.status === candidate);
		if (status === undefined) fail('GitHub API GET compare returned an unexpected status.');
		return status;
	}

	async publishedRelease(tag: string): Promise<PublishedRelease | undefined> {
		const path = `/repos/${this.repository}/releases/tags/${encodeURIComponent(tag)}`;
		let reply: Reply;
		try {
			reply = await this.#send('GET', path, 'json');
		} catch (error) {
			if (error instanceof RequestFailure && error.status === 404) return undefined;
			throw described(error);
		}
		const value = parsed(reply, path);
		if (!isRecord(value) || value.tag_name !== tag || typeof value.html_url !== 'string') {
			fail('GitHub API GET release returned an unexpected shape.');
		}
		const publishedAt = typeof value.published_at === 'string' ? Date.parse(value.published_at) : NaN;
		if (value.draft !== false || Number.isNaN(publishedAt)) return undefined;
		return { url: value.html_url, publishedAt };
	}

	async mergedPull(number: number): Promise<MergedPull> {
		const { value } = await this.#lookup(`/repos/${this.repository}/pulls/${number}`);
		if (
			!isRecord(value) ||
			value.number !== number ||
			typeof value.merged !== 'boolean' ||
			typeof value.locked !== 'boolean'
		) {
			fail(`GitHub API returned an unexpected shape for #${number}.`);
		}
		const mergeCommit = value.merged ? sha({ sha: value.merge_commit_sha }) : undefined;
		if (value.merged && mergeCommit === undefined) fail(`GitHub API returned no merge commit for #${number}.`);
		return {
			number,
			author: parseAuthor(value.user) ?? { login: 'ghost', type: 'User' },
			locked: value.locked,
			mergeCommit
		};
	}

	async botComments(number: number): Promise<string[]> {
		const bodies: string[] = [];
		let path: string | undefined = `/repos/${this.repository}/issues/${number}/comments?per_page=${PAGE_SIZE}`;
		for (let page = 0; path !== undefined; page++) {
			if (page === MAX_COMMENT_PAGES) fail(`#${number} has more than ${MAX_COMMENT_PAGES} pages of comments.`);
			const { value, next }: { value: unknown; next: string | undefined } = await this.#lookup(path);
			if (!Array.isArray(value)) fail(`GitHub API returned an unexpected shape for the comments of #${number}.`);
			for (const comment of value.filter(isRecord)) {
				if (parseAuthor(comment.user)?.login === ACTIONS_BOT && typeof comment.body === 'string') bodies.push(comment.body);
			}
			path = next;
		}
		return bodies;
	}

	async addComment(number: number, body: string): Promise<void> {
		try {
			await this.#send('POST', `/repos/${this.repository}/issues/${number}/comments`, 'json', { body });
		} catch (error) {
			throw described(error);
		}
	}

	async renderMarkdown(text: string): Promise<string> {
		try {
			return await this.#request('POST', '/markdown', 'html', {
				text,
				mode: 'gfm',
				context: this.repository
			});
		} catch {
			fail(INVALID_BODY_HTML);
		}
	}
}
