import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { parse } from 'yaml';
import type { Clock, Fetch } from '../../src/github';
import type { Runtime } from '../../src/main';

export const REPOSITORY = 'stickerdaniel/linkedin-mcp-server';
export const NUMBER = 1562;
const ROOT = path.resolve(import.meta.dirname, '../..');
const API = path.join(import.meta.dirname, 'api');

type Json = string | number | boolean | null | Json[] | { [key: string]: Json };
type JsonObject = { [key: string]: Json };

function readJson(name: string): Json {
	return JSON.parse(readFileSync(path.join(API, name), 'utf8'));
}

function objectAt(value: Json, index: number): JsonObject {
	const entry = Array.isArray(value) ? value[index] : undefined;
	if (entry === undefined || entry === null || typeof entry !== 'object' || Array.isArray(entry)) {
		throw new TypeError('fixture shape');
	}
	return entry;
}

const PULL_REQUEST = objectAt([readJson('pull-request.json')], 0);
const LABEL = objectAt(readJson('labels.json'), 0);
const ADDED_FILE = objectAt(readJson('files.json'), 0);
const MODIFIED_FILE = objectAt(readJson('files.json'), 1);

export const RENOVATE_USER = { login: 'renovate[bot]', id: 29139614, type: 'Bot' };
export const HUMAN_USER = { login: 'octocat', id: 1, type: 'User' };

export interface FileSpec {
	filename: string;
	status?: string;
	patch?: string | null;
	previous_filename?: string;
	content?: string | null;
}

const NO_NEWLINE = '\\ No newline at end of file';

export function finalText(patch: string): string {
	const kept: string[] = [];
	let previous = '';
	let newline = true;
	for (const row of patch.split('\n')) {
		if (row === NO_NEWLINE) {
			if (!previous.startsWith('-')) newline = false;
		} else if (!row.startsWith('@@') && !row.startsWith('-')) {
			kept.push(row.slice(1));
			newline = true;
		}
		previous = row;
	}
	return `${kept.join('\n')}${newline ? '\n' : ''}`;
}

export function changedFile(spec: FileSpec): JsonObject {
	const status = spec.status ?? 'modified';
	const template = status === 'added' ? ADDED_FILE : MODIFIED_FILE;
	const { patch: templatePatch, ...rest } = template;
	const entry: JsonObject = { ...rest, filename: spec.filename, status };
	const patch = spec.patch === undefined ? templatePatch : spec.patch;
	if (patch !== null && patch !== undefined) entry.patch = patch;
	if (spec.previous_filename !== undefined) entry.previous_filename = spec.previous_filename;
	return entry;
}

export interface PullRequestSpec {
	title?: string;
	body?: string | null;
	user?: JsonObject;
	labels?: string[];
	changedFiles?: number;
	headSha?: string;
	number?: number;
	baseRepository?: string;
}

export function labelObject(name: string): JsonObject {
	return { ...LABEL, name, url: `https://api.github.com/repos/${REPOSITORY}/labels/${encodeURIComponent(name)}` };
}

export function pullRequestDocument(spec: PullRequestSpec = {}): JsonObject {
	const base = objectAt([PULL_REQUEST.base ?? null], 0);
	const head = objectAt([PULL_REQUEST.head ?? null], 0);
	const baseRepo = objectAt([base.repo ?? null], 0);
	return {
		...PULL_REQUEST,
		number: spec.number ?? NUMBER,
		title: spec.title ?? 'fix(person): Load all skills with wheel scroll',
		body: spec.body === undefined ? 'This changes the person loader.' : spec.body,
		user: spec.user ?? { ...objectAt([PULL_REQUEST.user ?? null], 0) },
		labels: (spec.labels ?? []).map(labelObject),
		changed_files: spec.changedFiles ?? 0,
		head: { ...head, sha: spec.headSha ?? String(head.sha) },
		base: { ...base, repo: { ...baseRepo, full_name: spec.baseRepository ?? REPOSITORY } }
	};
}

export interface RecordedRequest {
	method: string;
	path: string;
	body: Json | undefined;
}

export interface FakeState {
	pullRequest: JsonObject;
	pullRequestAfterFiles?: JsonObject;
	filePages: Json[];
	labels: string[];
	contents?: Map<string, string | null>;
	markdown?: string;
	failPaths?: string[];
	replacements?: { prefix: string; value: Json }[];
}

function json(value: Json, status = 200): Response {
	return new Response(JSON.stringify(value), {
		status,
		headers: { 'content-type': 'application/json; charset=utf-8' }
	});
}

export class FakeGitHub {
	readonly requests: RecordedRequest[] = [];
	readonly state: FakeState;
	#pullRequestReads = 0;

	constructor(state: FakeState) {
		this.state = state;
	}

	get writes(): RecordedRequest[] {
		return this.requests.filter((request) => request.method !== 'GET' && request.path !== '/markdown');
	}

	readonly fetch: Fetch = async (input, init) => {
		const url = new URL(input);
		const method = init.method ?? 'GET';
		const body = typeof init.body === 'string' ? JSON.parse(init.body) : undefined;
		const route = `${url.pathname}${url.search}`;
		this.requests.push({ method, path: route, body });
		if (url.origin !== 'https://api.github.com') return json({ message: 'Not Found' }, 404);
		if (this.state.failPaths?.some((fail) => route.startsWith(fail))) {
			return json({ message: 'Server Error' }, 500);
		}
		const replacement = this.state.replacements?.find((entry) => route.startsWith(entry.prefix));
		if (replacement !== undefined) return json(replacement.value);
		const prefix = `/repos/${REPOSITORY}`;
		const number = NUMBER;
		if (method === 'GET' && route === `${prefix}/pulls/${number}`) {
			this.#pullRequestReads++;
			const after = this.state.pullRequestAfterFiles;
			return json(after !== undefined && this.#pullRequestReads > 1 ? after : this.state.pullRequest);
		}
		const contents = new RegExp(`^${prefix}/contents/(.+)\\?ref=([0-9a-f]{40})$`).exec(route);
		if (method === 'GET' && contents) {
			const file = (contents[1] ?? '').split('/').map(decodeURIComponent).join('/');
			const text = this.state.contents?.get(file);
			if (text === undefined) return json({ message: 'Not Found' }, 404);
			if (text === null) return json({ type: 'symlink', path: file, target: 'AGENTS.md' });
			return json({ type: 'file', encoding: 'base64', path: file, content: Buffer.from(text).toString('base64') });
		}
		const files = new RegExp(`^${prefix}/pulls/${number}/files\\?per_page=100&page=(\\d+)$`).exec(route);
		if (method === 'GET' && files) return json(this.state.filePages[Number(files[1]) - 1] ?? []);
		const labels = new RegExp(`^${prefix}/issues/${number}/labels\\?per_page=100&page=(\\d+)$`).exec(route);
		if (method === 'GET' && labels) {
			const page = Number(labels[1]);
			return json(this.state.labels.slice((page - 1) * 100, page * 100).map(labelObject));
		}
		if (method === 'POST' && url.pathname === `${prefix}/issues/${number}/labels`) {
			const added = body !== null && typeof body === 'object' && !Array.isArray(body) ? body.labels : undefined;
			for (const name of Array.isArray(added) ? added : []) {
				if (typeof name === 'string' && !this.state.labels.includes(name)) this.state.labels.push(name);
			}
			return json(this.state.labels.map(labelObject));
		}
		const removed = new RegExp(`^${prefix}/issues/${number}/labels/([^/?]+)$`).exec(url.pathname);
		if (method === 'DELETE' && removed) {
			const name = decodeURIComponent(removed[1] ?? '');
			if (!this.state.labels.includes(name)) return json({ message: 'Label does not exist' }, 404);
			this.state.labels = this.state.labels.filter((label) => label !== name);
			return json(this.state.labels.map(labelObject));
		}
		if (method === 'POST' && route === '/markdown' && this.state.markdown !== undefined) {
			return new Response(this.state.markdown, {
				status: 200,
				headers: { 'content-type': 'text/html;charset=utf-8' }
			});
		}
		return json({ message: 'Not Found' }, 404);
	};
}

export function pages(files: Json[]): Json[] {
	const result: Json[] = [];
	for (let index = 0; index < files.length; index += 100) result.push(files.slice(index, index + 100));
	return result.length === 0 ? [[]] : result;
}

export function fakeFor(
	spec: PullRequestSpec & { files?: JsonObject[]; contents?: Map<string, string | null>; markdown?: string; existingLabels?: string[] }
): FakeGitHub {
	const files = spec.files ?? [];
	const contents = new Map(spec.contents ?? []);
	for (const file of files) {
		const { filename, patch } = file;
		if (typeof filename === 'string' && typeof patch === 'string' && !contents.has(filename)) {
			contents.set(filename, finalText(patch));
		}
	}
	return new FakeGitHub({
		pullRequest: pullRequestDocument({ changedFiles: files.length, ...spec }),
		filePages: pages(files),
		labels: [...(spec.existingLabels ?? [])],
		contents,
		...(spec.markdown === undefined ? {} : { markdown: spec.markdown })
	});
}

const ACTION = parse(readFileSync(path.join(ROOT, 'action.yml'), 'utf8'));

export function actionDefaults(): Record<string, string> {
	const inputs = typeof ACTION === 'object' && ACTION !== null ? ACTION.inputs : undefined;
	const defaults: Record<string, string> = {};
	for (const [name, input] of Object.entries(inputs ?? {})) {
		const value = typeof input === 'object' && input !== null && 'default' in input ? input.default : '';
		defaults[name] = typeof value === 'string' ? value : '';
	}
	return defaults;
}

const EVENTS = mkdtempSync(path.join(tmpdir(), 'pr-guardrails-events-'));
process.on('exit', () => rmSync(EVENTS, { recursive: true, force: true }));
let eventCount = 0;

export function eventFile(number = NUMBER, stale: { title?: string; body?: string | null } = {}): string {
	eventCount++;
	const file = path.join(EVENTS, `event-${eventCount}.json`);
	writeFileSync(
		file,
		JSON.stringify({
			action: 'edited',
			number,
			pull_request: {
				number,
				title: stale.title ?? 'feat: Stale event title',
				body: stale.body ?? 'Stale event body.'
			},
			repository: { full_name: REPOSITORY }
		})
	);
	return file;
}

export interface ActionRun {
	exitCode: number;
	lines: string[];
	errors: string[];
}

export type Runner = (runtime: Runtime) => Promise<number>;

export function virtualClock(start = 0): Clock & { elapsed: () => number } {
	let now = start;
	return {
		now: () => now,
		sleep: async (ms) => {
			now += ms;
		},
		elapsed: () => now - start
	};
}

export interface RunOptions {
	inputs: Record<string, string>;
	fake?: FakeGitHub;
	fetch?: Fetch;
	clock?: Clock;
	env?: Record<string, string | undefined>;
	eventPath?: string;
	runner?: Runner;
}

export async function runAction(options: RunOptions): Promise<ActionRun> {
	const { runGuardrails } = await import('../../src/main');
	const runner = options.runner ?? runGuardrails;
	const lines: string[] = [];
	const fake = options.fake ?? new FakeGitHub({ pullRequest: pullRequestDocument(), filePages: [[]], labels: [] });
	const exitCode = await runner({
		env: {
			GITHUB_EVENT_NAME: 'pull_request_target',
			GITHUB_EVENT_PATH: options.eventPath ?? eventFile(),
			GITHUB_REPOSITORY: REPOSITORY,
			GITHUB_API_URL: 'https://api.github.com',
			GUARDRAILS_TOKEN: 'ghs_test',
			GUARDRAILS_INPUTS: JSON.stringify({ ...actionDefaults(), ...options.inputs }),
			...options.env
		},
		fetch: options.fetch ?? fake.fetch,
		clock: options.clock ?? virtualClock(),
		print: (line) => lines.push(line)
	});
	return {
		exitCode,
		lines,
		errors: lines.filter((line) => line.startsWith('::error')).map((line) => line.replace(/^::error[^:]*::/u, ''))
	};
}
