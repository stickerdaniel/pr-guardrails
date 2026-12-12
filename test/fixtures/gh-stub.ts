import { readFileSync, writeFileSync } from 'node:fs';

export interface GitObject {
	type: 'commit' | 'tag';
	sha: string;
}

export interface StubRelease {
	tag_name: string;
	draft: boolean;
	body: string;
	prerelease?: boolean;
	latest?: string;
}

export interface StubState {
	repository: string;
	refs: Record<string, GitObject>;
	tagObjects: Record<string, GitObject>;
	releases: StubRelease[];
	log: string[];
	faults: {
		refReadStatus?: number;
		createStatus?: number;
		createLeaves?: GitObject;
		moveTagAfterReads?: { reads: number; to: GitObject | null };
		moveTagOnRelease?: GitObject | null;
		listStatus?: number;
		releaseCreateFails?: boolean;
		storedBody?: string;
	};
	reads: number;
}

const PAGE = 30;
const file = process.env.GH_STATE ?? '';
const state: StubState = JSON.parse(readFileSync(file, 'utf8'));
const args = process.argv.slice(2);
state.log.push(args.join(' '));

function finish(code: number, stdout = '', stderr = ''): never {
	writeFileSync(file, JSON.stringify(state));
	if (stdout !== '') process.stdout.write(stdout);
	if (stderr !== '') process.stderr.write(stderr);
	process.exit(code);
}

const httpError = (status: number) => finish(1, '', `gh: request failed (HTTP ${status})\n`);
const flag = (name: string) => {
	const index = args.indexOf(name);
	return index === -1 ? undefined : args[index + 1];
};

function api(): never {
	const method = flag('-X') ?? 'GET';
	const paginate = args.includes('--paginate');
	const route = args.find((arg) => arg.startsWith(`repos/${state.repository}/`));
	if (route === undefined) finish(2, '', `unexpected api call: ${args.join(' ')}\n`);
	const rest = route.slice(`repos/${state.repository}/`.length);

	if (method === 'GET' && rest.startsWith('git/ref/tags/')) {
		if (state.faults.refReadStatus !== undefined) httpError(state.faults.refReadStatus);
		const tag = rest.slice('git/ref/tags/'.length);
		const object = state.refs[tag];
		state.reads += 1;
		const move = state.faults.moveTagAfterReads;
		if (move !== undefined && state.reads === move.reads) {
			if (move.to === null) delete state.refs[tag];
			else state.refs[tag] = move.to;
		}
		if (object === undefined) finish(1, '', 'gh: Not Found (HTTP 404)\n');
		finish(0, JSON.stringify({ ref: `refs/tags/${tag}`, object }));
	}
	if (method === 'GET' && rest.startsWith('git/tags/')) {
		const object = state.tagObjects[rest.slice('git/tags/'.length)];
		if (object === undefined) finish(1, '', 'gh: Not Found (HTTP 404)\n');
		finish(0, JSON.stringify({ object }));
	}
	if (method === 'POST' && rest === 'git/refs') {
		const fields = Object.fromEntries(
			args.flatMap((arg, index) => (args[index - 1] === '-f' ? [arg.split(/=(.*)/su).slice(0, 2)] : []))
		);
		const tag = String(fields.ref).replace(/^refs\/tags\//u, '');
		if (state.faults.createStatus !== undefined) {
			if (state.faults.createLeaves !== undefined) state.refs[tag] = state.faults.createLeaves;
			httpError(state.faults.createStatus);
		}
		if (state.refs[tag] !== undefined) httpError(422);
		state.refs[tag] = { type: 'commit', sha: String(fields.sha) };
		finish(0, '{}');
	}
	if (method === 'GET' && rest.startsWith('releases?')) {
		if (state.faults.listStatus !== undefined) httpError(state.faults.listStatus);
		const pages: StubRelease[][] = [];
		for (let start = 0; start < Math.max(state.releases.length, 1); start += PAGE) {
			pages.push(state.releases.slice(start, start + PAGE));
		}
		if (!paginate) finish(0, JSON.stringify(pages[0]));
		finish(0, JSON.stringify(args.includes('--slurp') ? pages : pages.flat()));
	}
	if (method === 'GET' && rest.startsWith('releases/tags/')) {
		const release = state.releases.find((entry) => entry.tag_name === rest.slice('releases/tags/'.length) && !entry.draft);
		if (release === undefined) finish(1, '', 'gh: Not Found (HTTP 404)\n');
		finish(0, JSON.stringify(release));
	}
	finish(2, '', `unexpected api call: ${args.join(' ')}\n`);
}

function releaseCreate(): never {
	const tag = args[2] ?? '';
	if (state.faults.releaseCreateFails) finish(1, '', 'HTTP 500: release create failed\n');
	if (args.includes('--verify-tag') && state.refs[tag] === undefined) finish(1, '', `tag ${tag} doesn't exist in the repo\n`);
	const notes = flag('--notes-file');
	const option = (name: string) => args.find((arg) => arg.startsWith(`${name}=`))?.slice(name.length + 1);
	const release: StubRelease = {
		tag_name: tag,
		draft: false,
		body: state.faults.storedBody ?? readFileSync(String(notes), 'utf8'),
		prerelease: option('--prerelease') === 'true'
	};
	const latest = option('--latest');
	if (latest !== undefined) release.latest = latest;
	state.releases.unshift(release);
	const moved = state.faults.moveTagOnRelease;
	if (moved !== undefined) {
		if (moved === null) delete state.refs[tag];
		else state.refs[tag] = moved;
	}
	finish(0, `https://github.com/${state.repository}/releases/tag/${tag}\n`);
}

if (args[0] === 'api') api();
if (args[0] === 'release' && args[1] === 'create') releaseCreate();
finish(2, '', `unexpected gh call: ${args.join(' ')}\n`);
