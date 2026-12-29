import path from 'node:path';
import { MAX_FRAGMENT_CHARS, sentence } from './fragment';
import { type GitHub, GuardrailError, type MergedPulls, isRecord } from './github';

export const INVALID_VERSION = 'release-version must be a version such as 1.2.3 or 1.2.3-rc.1.';

const VERSION = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/u;
const HEADING = /^## (?:(?<dated>\S+) \(.*\)|\[(?<bracketed>[^\]]+)\] - .*)$/u;
const BULLET = /^[-*] /u;
const CONTINUATION = /^\s+\S/u;
const PULL_CREDIT = String.raw`\[#\d+\]\([^()\s]+\)(?: by @[A-Za-z0-9-]+)?`;
const ATTRIBUTION = new RegExp(String.raw` \(${PULL_CREDIT}(?:, ${PULL_CREDIT})*\)$`, 'u');

export interface ReleaseNotesInput {
	version: string;
	changelog: string;
	changelogPath: string;
	directory: string;
	pending: readonly string[];
}

export type ReleaseNotes = { valid: true; notes: string } | { valid: false; errors: string[] };

export function parseVersion(value: string): string {
	const version = value.trim().replace(/^v/u, '');
	if (!VERSION.test(version)) throw new GuardrailError(INVALID_VERSION);
	return version;
}

function entries(section: readonly string[]): string[] {
	const found: string[] = [];
	let open = false;
	for (const row of section) {
		if (BULLET.test(row)) found.push(row.slice(2));
		else if (open && CONTINUATION.test(row)) found[found.length - 1] += `\n${row}`;
		open = BULLET.test(row) || (open && CONTINUATION.test(row));
	}
	return found;
}

function bullets(section: readonly string[]): string[] {
	return entries(section).map((entry) => sentence(entry).replace(ATTRIBUTION, ''));
}

export interface ChangelogSection {
	version: string;
	rows: string[];
}

export function changelogSections(changelog: string): ChangelogSection[] {
	const rows = changelog.split(/\r?\n/u);
	return rows.flatMap((row, index) => {
		const groups = HEADING.exec(row)?.groups;
		const version = groups?.dated ?? groups?.bracketed ?? '';
		if (!VERSION.test(version)) return [];
		const end = rows.findIndex((next, position) => position > index && next.startsWith('## '));
		return [{ version, rows: rows.slice(index + 1, end === -1 ? undefined : end) }];
	});
}

export function releaseNotes(input: ReleaseNotesInput): ReleaseNotes {
	const { version, changelogPath, directory } = input;
	const errors: string[] = [];
	if (input.pending.length > 0) {
		errors.push(
			`${directory} still holds ${input.pending.join(', ')}. Run towncrier build --version ${version} and commit the folded changelog.`
		);
	}
	const sections = changelogSections(input.changelog).filter((section) => section.version === version);
	const section = sections[0]?.rows ?? [];
	if (sections.length !== 1) {
		errors.push(`${changelogPath} has ${sections.length} sections "## ${version} (<date>)"; a release needs exactly one.`);
		return { valid: false, errors };
	}
	const notes = section.join('\n').trim();
	if (notes === '') errors.push(`The ${version} section of ${changelogPath} is empty.`);
	for (const text of bullets(section)) {
		const length = Array.from(text).length;
		if (length > MAX_FRAGMENT_CHARS) {
			errors.push(
				`A ${version} entry in ${changelogPath} is ${length} characters long without its PR link; the limit is ${MAX_FRAGMENT_CHARS}: ${Array.from(text).slice(0, 40).join('')}...`
			);
		}
	}
	return errors.length === 0 ? { valid: true, notes: `${notes}\n` } : { valid: false, errors };
}

export const NEEDS_RELEASE_TAG = 'previous-tag and install-template need release-tag.';
export const INVALID_TAG = 'release-tag and previous-tag must be tag names such as v1.2.3 or pkg@1.2.3.';
export const INVALID_TEMPLATE = 'install-template must be a repository-relative file such as .github/RELEASE_NOTES_TEMPLATE.md.';
export const INVALID_SHA = 'previous-tag: auto needs GITHUB_SHA to be the commit of this release.';
export const MISSING_TEMPLATE_HEADING = 'The install template has no `## Install or update` heading.';
export const BAD_PLACEHOLDER = 'The install template has a placeholder other than $VERSION, ${VERSION} or $$.';
export const COMPOSE_BUDGET_MS = 180_000;

const CATEGORY = '### ';
const BOT_SUFFIX = '[bot]';
const NEW_CONTRIBUTORS = '**New contributors 🎉** ';
const INSTALL_HEADING = /^## Install or update$/mu;
const PLACEHOLDER = /\$(?:(\$)|([_A-Za-z][_A-Za-z0-9]*)|\{([_A-Za-z][_A-Za-z0-9]*)\}|)/gu;
const TAG = /^[A-Za-z0-9@][A-Za-z0-9@._+/-]{0,199}$/u;
const SHA = /^[0-9a-f]{40}$/u;
const MAX_SEARCH_RESULTS = 100;

export interface Compare {
	previous: string;
	release: string;
}

export interface Composition {
	section: string;
	repository: string;
	authors: ReadonlyMap<string, string>;
	newcomers: ReadonlySet<string>;
	fixHeading: string | undefined;
	install: string | undefined;
	compare: Compare | undefined;
}

const folded = (login: string): string => login.toLowerCase();

function pullLink(repository: string): RegExp {
	const escaped = repository.replace(/[.*+?^${}()|[\]\\/]/gu, '\\$&');
	return new RegExp(`\\[#([1-9][0-9]*)\\]\\(https://github\\.com/${escaped}/pull/\\1\\)`, 'gu');
}

export function linkedPullRequests(section: string, repository: string): string[] {
	return [...new Set(Array.from(section.matchAll(pullLink(repository)), (match) => match[1] ?? ''))];
}

export function creditedPullRequests(section: readonly string[], repository: string): string[] {
	const credits = entries(section).map((entry) => ATTRIBUTION.exec(sentence(entry))?.[0] ?? '');
	return linkedPullRequests(credits.join('\n'), repository);
}

function credit(section: string, repository: string, authors: ReadonlyMap<string, string>) {
	const contributors: string[] = [];
	const text = section.replace(pullLink(repository), (link: string, number: string) => {
		const login = authors.get(number);
		if (login === undefined) throw new GuardrailError(`No author was looked up for #${number}.`);
		if (login.endsWith(BOT_SUFFIX)) return link;
		if (!contributors.includes(login)) contributors.push(login);
		return `${link} by @${login}`;
	});
	return { text, contributors };
}

function layout(section: string, fixes: string | undefined): string {
	const lines = section.split('\n');
	const starts = lines.flatMap((line, index) => (line.startsWith(CATEGORY) ? [index] : []));
	const first = starts[0];
	if (first === undefined) return section;
	const categories = starts.map((start, index) => ({
		name: (lines[start] ?? '').slice(CATEGORY.length),
		body: lines.slice(start + 1, starts[index + 1] ?? lines.length).join('\n').trim()
	}));
	const names = categories.map(({ name }) => name.trim());
	const fold = fixes !== undefined && names.includes(fixes) && names.some((name) => name !== fixes);
	const parts = categories.map(({ name, body }) => {
		if (!fold || name.trim() !== fixes) return `## ${name}\n\n${body}`.trimEnd();
		const count = body.split('\n').filter((line) => line.startsWith('- ')).length;
		return `<details>\n<summary><b>${fixes} (${count})</b></summary>\n\n${body}\n\n</details>`;
	});
	return [lines.slice(0, first).join('\n').trim(), ...parts].filter((part) => part !== '').join('\n\n');
}

export function compareLine(repository: string, compare: Compare): string {
	const range = `${encodeURIComponent(compare.previous)}...${encodeURIComponent(compare.release)}`;
	return `**Full Changelog**: https://github.com/${repository}/compare/${range}`;
}

export function compose(input: Composition): string {
	const { text, contributors } = credit(input.section.trim(), input.repository, input.authors);
	const parts = [layout(text, input.fixHeading)];
	if (input.install !== undefined) parts.push(input.install);
	const newcomers = contributors.filter((login) => input.newcomers.has(folded(login)));
	if (newcomers.length > 0) parts.push(NEW_CONTRIBUTORS + newcomers.map((login) => `@${login}`).join(', '));
	if (input.compare !== undefined) parts.push(compareLine(input.repository, input.compare));
	return `${parts.join('\n\n')}\n`;
}

export function installBlock(template: string, version: string): string {
	if (!INSTALL_HEADING.test(template)) throw new GuardrailError(MISSING_TEMPLATE_HEADING);
	return template
		.replace(PLACEHOLDER, (_match, escaped?: string, named?: string, braced?: string) => {
			if (escaped !== undefined) return '$';
			if ((named ?? braced) === 'VERSION') return version;
			throw new GuardrailError(BAD_PLACEHOLDER);
		})
		.trim();
}

export function isNewcomer(merged: MergedPulls, own: readonly number[], section: ReadonlySet<number>): boolean {
	const numbers = new Set(merged.numbers);
	return (
		!merged.incomplete &&
		merged.total <= MAX_SEARCH_RESULTS &&
		merged.total === numbers.size &&
		numbers.size > 0 &&
		own.every((number) => numbers.has(number)) &&
		[...numbers].every((number) => section.has(number))
	);
}

export function parseTag(value: string): string {
	const tag = value.trim();
	if (!TAG.test(tag) || tag.includes('..') || tag.includes('//') || tag.endsWith('/')) throw new GuardrailError(INVALID_TAG);
	return tag;
}

export function tagPrefix(tag: string, version: string): string {
	if (!tag.endsWith(version)) throw new GuardrailError(`release-tag ${tag} does not end in the version ${version}.`);
	const prefix = tag.slice(0, -version.length);
	if (prefix === '') throw new GuardrailError(`previous-tag: auto needs a tag prefix such as v; release-tag ${tag} has none.`);
	return prefix;
}

export function predecessors(tags: readonly string[], prefix: string, version: string): string[] {
	const stable = !version.includes('-');
	return tags
		.filter((tag) => tag.startsWith(prefix))
		.map((tag) => ({ tag, version: tag.slice(prefix.length) }))
		.filter((candidate) => VERSION.test(candidate.version))
		.filter((candidate) => !stable || !candidate.version.includes('-'))
		.filter((candidate) => Bun.semver.order(candidate.version, version) < 0)
		.sort((a, b) => Bun.semver.order(b.version, a.version))
		.map(({ tag }) => tag);
}

export type ReadFile = (relative: string) => string | undefined;

export interface FixHeading {
	heading: string | undefined;
	source: string | undefined;
}

function towncrierTable(file: string, text: string, required: boolean): Record<string, unknown> | undefined {
	let document: unknown;
	try {
		document = Bun.TOML.parse(text);
	} catch {
		throw new GuardrailError(`${file} is not valid TOML.`);
	}
	const table = isRecord(document) && isRecord(document.tool) ? document.tool.towncrier : undefined;
	if (isRecord(table)) return table;
	if (required || table !== undefined) throw new GuardrailError(`${file} has no [tool.towncrier] table.`);
	return undefined;
}

function resolvesTo(file: string, table: Record<string, unknown>, key: string, base: string, expected: string, input: string) {
	const value = table[key];
	const resolved = typeof value === 'string' ? path.posix.join(base, value) : undefined;
	if (resolved !== path.posix.normalize(expected)) {
		throw new GuardrailError(`${file} sets ${key} to ${resolved ?? 'nothing'}, but ${input} is ${expected}.`);
	}
}

export function fixHeading(read: ReadFile, directory: string, changelog: string): FixHeading {
	const base = path.posix.dirname(directory);
	const configs = [
		{ file: path.posix.join(base, 'towncrier.toml'), required: true },
		{ file: path.posix.join(base, 'pyproject.toml'), required: false }
	];
	for (const { file, required } of configs) {
		const text = read(file);
		if (text === undefined) continue;
		const table = towncrierTable(file, text, required);
		if (table === undefined) continue;
		resolvesTo(file, table, 'directory', base, directory, 'fragment-directory');
		resolvesTo(file, table, 'filename', base, changelog, 'changelog');
		const types = table.type ?? [];
		if (!Array.isArray(types) || !types.every(isRecord)) throw new GuardrailError(`${file} has a malformed towncrier type list.`);
		const fixes = types.filter((type) => type.directory === 'fix');
		if (fixes.length > 1) throw new GuardrailError(`${file} has ${fixes.length} towncrier types with directory fix; the fold needs one.`);
		const name = fixes[0]?.name;
		if (fixes.length === 1 && (typeof name !== 'string' || name === '')) {
			throw new GuardrailError(`${file} has a towncrier type with directory fix and no name.`);
		}
		return { heading: typeof name === 'string' ? name : undefined, source: file };
	}
	return { heading: undefined, source: undefined };
}

export type ReleaseApi = Pick<
	GitHub,
	'repository' | 'pullAuthor' | 'mergedPullNumbers' | 'tagExists' | 'matchingTags' | 'compareStatus'
>;

export interface ReleaseRequest {
	section: string;
	version: string;
	releaseTag: string;
	previousTag: string;
	sha: string | undefined;
	install: string | undefined;
	fix: FixHeading;
}

export interface ComposedRelease {
	body: string;
	notes: string[];
}

async function previous(api: ReleaseApi, request: ReleaseRequest): Promise<string | undefined> {
	if (request.previousTag === '') return undefined;
	if (request.previousTag !== 'auto') {
		const tag = parseTag(request.previousTag);
		if (!(await api.tagExists(tag))) throw new GuardrailError(`previous-tag ${tag} is not a tag in ${api.repository}.`);
		return tag;
	}
	const prefix = tagPrefix(request.releaseTag, request.version);
	if (request.sha === undefined || !SHA.test(request.sha)) throw new GuardrailError(INVALID_SHA);
	for (const tag of predecessors(await api.matchingTags(prefix), prefix, request.version)) {
		const status = await api.compareStatus(tag, request.sha);
		if (status === 'ahead' || status === 'identical') return tag;
	}
	return undefined;
}

async function authorsOf(api: ReleaseApi, numbers: readonly string[]): Promise<Map<string, string>> {
	const authors = new Map<string, string>();
	for (const number of numbers) authors.set(number, await api.pullAuthor(Number(number)));
	return authors;
}

async function newcomersOf(api: ReleaseApi, authors: ReadonlyMap<string, string>): Promise<Set<string>> {
	const owner = folded(api.repository.split('/')[0] ?? '');
	const section = new Set([...authors.keys()].map(Number));
	const owned = new Map<string, { login: string; numbers: number[] }>();
	for (const [number, login] of authors) {
		if (login.endsWith(BOT_SUFFIX) || folded(login) === owner) continue;
		const entry = owned.get(folded(login)) ?? { login, numbers: [] };
		entry.numbers.push(Number(number));
		owned.set(folded(login), entry);
	}
	const newcomers = new Set<string>();
	for (const [key, { login, numbers }] of owned) {
		if (isNewcomer(await api.mergedPullNumbers(login), numbers, section)) newcomers.add(key);
	}
	return newcomers;
}

export async function composeRelease(api: ReleaseApi, request: ReleaseRequest): Promise<ComposedRelease> {
	const releaseTag = parseTag(request.releaseTag);
	tagPrefix(releaseTag, request.version);
	const previousTag = await previous(api, { ...request, releaseTag });
	const authors = await authorsOf(api, linkedPullRequests(request.section, api.repository));
	const newcomers = await newcomersOf(api, authors);
	const compare = previousTag === undefined ? undefined : { previous: previousTag, release: releaseTag };
	const body = compose({
		section: request.section,
		repository: api.repository,
		authors,
		newcomers,
		fixHeading: request.fix.heading,
		install: request.install,
		compare
	});
	const notes = [
		compare === undefined
			? request.previousTag === 'auto'
				? `No earlier tag is an ancestor of ${request.sha}; the notes have no compare link.`
				: 'previous-tag is empty; the notes have no compare link.'
			: `The notes compare ${compare.previous}...${compare.release}.`,
		request.fix.heading === undefined
			? 'No towncrier type has directory fix, so no category is folded.'
			: `Bug fixes fold under "${request.fix.heading}" from ${request.fix.source}.`,
		`Credited ${authors.size} pull request(s); ${newcomers.size} new contributor(s).`
	];
	return { body, notes };
}
