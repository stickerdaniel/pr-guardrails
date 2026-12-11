import type { CompareStatus, Fetch } from '../../src/github';

export interface SearchResult {
	incomplete_results: boolean;
	total_count: number;
	items: { number: number }[];
}

export interface Failure {
	path: string;
	status: number | 'network';
}

export interface ReleaseState {
	repository: string;
	authors: Record<string, string | null>;
	merged?: Record<string, number[] | SearchResult>;
	tags?: string[];
	status?: Record<string, CompareStatus>;
	failures?: Failure[];
}

function json(value: unknown, status = 200): Response {
	return new Response(JSON.stringify(value), {
		status,
		headers: { 'content-type': 'application/json; charset=utf-8' }
	});
}

function searchResult(entry: number[] | SearchResult | undefined): SearchResult {
	if (entry === undefined) return { incomplete_results: false, total_count: 0, items: [] };
	if (!Array.isArray(entry)) return entry;
	return { incomplete_results: false, total_count: entry.length, items: entry.map((number) => ({ number })) };
}

export class ReleaseGitHub {
	readonly paths: string[] = [];
	readonly state: ReleaseState;

	constructor(state: ReleaseState) {
		this.state = state;
	}

	count(prefix: string): number {
		return this.paths.filter((path) => path.startsWith(prefix)).length;
	}

	readonly fetch: Fetch = async (input) => {
		const url = new URL(input);
		const route = `${url.pathname}${url.search}`;
		this.paths.push(route);
		const failure = this.state.failures?.find((entry) => route.startsWith(entry.path));
		if (failure?.status === 'network') throw new TypeError('fetch failed');
		if (failure !== undefined) return json({ message: 'API rate limit exceeded' }, failure.status);
		const repo = `/repos/${this.state.repository}`;
		const pull = new RegExp(`^${repo}/pulls/(\\d+)$`, 'u').exec(route);
		if (pull) {
			const login = this.state.authors[pull[1] ?? ''];
			if (login === undefined) return json({ message: 'Not Found' }, 404);
			const user = login === null ? null : { login, type: login.endsWith('[bot]') ? 'Bot' : 'User' };
			return json({ number: Number(pull[1]), user });
		}
		if (url.pathname === '/search/issues') {
			const author = /author:(\S+)/u.exec(url.searchParams.get('q') ?? '')?.[1] ?? '';
			const key = Object.keys(this.state.merged ?? {}).find((login) => login.toLowerCase() === author.toLowerCase());
			return json(searchResult(key === undefined ? undefined : this.state.merged?.[key]));
		}
		const tags = this.state.tags ?? [];
		const exact = new RegExp(`^${repo}/git/ref/tags/([^/?]+)$`, 'u').exec(route);
		if (exact) {
			const tag = decodeURIComponent(exact[1] ?? '');
			return tags.includes(tag) ? json({ ref: `refs/tags/${tag}`, object: { type: 'commit' } }) : json({ message: 'Not Found' }, 404);
		}
		const matching = new RegExp(`^${repo}/git/matching-refs/tags/([^/?]+)$`, 'u').exec(route);
		if (matching) {
			const prefix = decodeURIComponent(matching[1] ?? '');
			return json(tags.filter((tag) => tag.startsWith(prefix)).map((tag) => ({ ref: `refs/tags/${tag}` })));
		}
		const compare = new RegExp(`^${repo}/compare/([^/?]+)\\.\\.\\.([0-9a-f]{40})\\?per_page=1$`, 'u').exec(route);
		if (compare) {
			const tag = decodeURIComponent(compare[1] ?? '').replace(/^refs\/tags\//u, '');
			if (!tags.includes(tag)) return json({ message: 'Not Found' }, 404);
			return json({ status: this.state.status?.[tag] ?? 'ahead' });
		}
		return json({ message: 'Not Found' }, 404);
	};
}

export const refuseNetwork: Fetch = async (input) => {
	throw new Error(`Raw mode made a request to ${input}.`);
};
