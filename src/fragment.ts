import { type ChangedFile, GuardrailError, isRecord, shown } from './github';
import { ALLOWED_TYPES, type TitleType, parseTitle } from './title';

export const BREAKING = 'breaking';
export type CategoryKey = TitleType | typeof BREAKING;
export type CategoryMap = ReadonlyMap<CategoryKey, string>;

export const DEFAULT_CATEGORIES: CategoryMap = new Map([
	[BREAKING, 'breaking'],
	['feat', 'feat'],
	['fix', 'fix']
]);

export const MAX_FRAGMENT_CHARS = 90;
export const INVALID_DIRECTORY =
	'fragment-directory must be a repository-relative directory such as changelog.d.';
export const INVALID_PATHS =
	'fragment-paths must list repository-relative directories, one per line, such as packages/cli.';
export const INVALID_CATEGORIES = `fragment-categories must be a JSON object that maps ${BREAKING} or a title type (${ALLOWED_TYPES.join(', ')}) to a lowercase category name.`;
export const TITLE_SOURCE = 'This check reads the changelog fragment type from the PR title.';

const README = 'README.md';
const NO_EOF_NEWLINE = '\\ No newline at end of file';
const GITLINK = /^\+Subproject commit [0-9a-f]{40}$/u;
const DIRECTORY = /^[A-Za-z0-9._-]+(?:\/[A-Za-z0-9._-]+)*$/u;
const LINE_BREAK = /\r\n|[\n\r\v\f\x1c-\x1e\x85\u{2028}\u{2029}]/u;
const CATEGORY = /^[a-z][a-z0-9_-]*$/u;
const CATEGORY_KEYS: ReadonlySet<string> = new Set<CategoryKey>([BREAKING, ...ALLOWED_TYPES]);

const isCategoryKey = (key: string): key is CategoryKey => CATEGORY_KEYS.has(key);

export type ReadText = (path: string) => Promise<string | undefined>;

export interface FragmentInput {
	number: number;
	title: string;
	exempt: boolean;
	files: readonly ChangedFile[];
	directory: string;
	paths: readonly string[];
	categories: CategoryMap;
	read: ReadText;
}

export function isRelativePath(value: string): boolean {
	return DIRECTORY.test(value) && !value.split('/').some((segment) => /^\.+$/u.test(segment));
}

export function parseDirectory(value: string): string {
	const directory = value.trim().replace(/\/+$/u, '');
	if (!isRelativePath(directory)) throw new GuardrailError(INVALID_DIRECTORY);
	return directory;
}

export function parsePaths(value: string): string[] {
	const paths = value
		.split(/\r?\n/u)
		.map((line) => line.trim().replace(/\/+$/u, ''))
		.filter((line) => line !== '');
	if (!paths.every(isRelativePath)) throw new GuardrailError(INVALID_PATHS);
	return paths;
}

export function parseCategories(value: string): CategoryMap {
	if (value.trim() === '') return DEFAULT_CATEGORIES;
	let parsed: unknown;
	try {
		parsed = JSON.parse(value);
	} catch {
		throw new GuardrailError(INVALID_CATEGORIES);
	}
	if (!isRecord(parsed)) throw new GuardrailError(INVALID_CATEGORIES);
	const entries = Object.entries(parsed);
	if (entries.length === 0) throw new GuardrailError(INVALID_CATEGORIES);
	const categories = new Map<CategoryKey, string>();
	for (const [key, category] of entries) {
		if (!isCategoryKey(key) || typeof category !== 'string' || !CATEGORY.test(category)) {
			throw new GuardrailError(INVALID_CATEGORIES);
		}
		categories.set(key, category);
	}
	return categories;
}

function lines(text: string): string[] {
	const split = text.split(new RegExp(LINE_BREAK, 'gu'));
	return split.at(-1) === '' ? split.slice(0, -1) : split;
}

function hasTextPatch(file: ChangedFile): boolean {
	if (file.patch === undefined) return file.status === 'renamed';
	const patchLines = lines(file.patch);
	const added = patchLines.filter((line) => line.startsWith('+'));
	if (added.length === 1 && GITLINK.test(added[0] ?? '')) return false;
	const last = patchLines.at(-1);
	const beforeLast = patchLines.at(-2);
	if (last === NO_EOF_NEWLINE && beforeLast !== undefined) {
		return !beforeLast.startsWith('+') && !beforeLast.startsWith(' ');
	}
	return true;
}

export function sentence(text: string): string {
	return lines(text)
		.map((line) => line.trim())
		.join(' ')
		.trim();
}

export function requiredCategory(title: string, categories: CategoryMap): string | undefined {
	const parsed = parseTitle(title);
	if (!parsed.valid) return undefined;
	if (parsed.title.breaking && categories.has(BREAKING)) return categories.get(BREAKING);
	return categories.get(parsed.title.type);
}

const within = (path: string, directory: string) => path.startsWith(`${directory}/`);

function needsFragment(input: FragmentInput): boolean {
	if (input.paths.length === 0) return true;
	return input.files.some((file) =>
		[file.filename, file.previousFilename].some(
			(path) =>
				path !== undefined &&
				!within(path, input.directory) &&
				input.paths.some((prefix) => within(path, prefix))
		)
	);
}

async function contentError(file: ChangedFile, read: ReadText): Promise<string | undefined> {
	const notText = `${shown(file.filename)} must be a text file ending in a newline, as \`towncrier create\` writes it.`;
	if (!hasTextPatch(file)) return notText;
	const text = await read(file.filename);
	if (text === undefined || !text.endsWith('\n')) return notText;
	const length = Array.from(sentence(text)).length;
	if (length === 0) return `${shown(file.filename)} is empty. Write one user-facing sentence.`;
	if (length > MAX_FRAGMENT_CHARS) {
		return `${shown(file.filename)} is ${length} characters long; the limit is ${MAX_FRAGMENT_CHARS}. Keep the sentence to what changes for a user and put the details in the PR description.`;
	}
	return undefined;
}

export async function checkFragments(input: FragmentInput): Promise<string[]> {
	const { categories, directory, files, number } = input;
	const names = [...new Set(categories.values())].sort();
	const fragmentName = new RegExp(`^[1-9][0-9]*\\.(?:${names.join('|')})\\.md$`, 'u');
	const prefix = `${directory}/`;
	const own = `${prefix}${number}.`;
	const errors: string[] = [];
	const surviving = files.filter((file) => file.status !== 'removed');

	if (surviving.some((file) => file.filename === directory)) {
		errors.push(`The fragment directory ${shown(directory)} must stay a directory.`);
	}

	for (const file of surviving) {
		if (!file.filename.startsWith(prefix)) continue;
		const fragment = file.filename.slice(prefix.length);
		if (fragment === README) continue;
		if (!fragmentName.test(fragment)) {
			errors.push(
				`${shown(file.filename)} is not a fragment name. Use ${prefix}<PR number>.<type>.md with a type of ${names.join(', ')}.`
			);
			continue;
		}
		const error = await contentError(file, input.read);
		if (error !== undefined) errors.push(error);
	}

	const ownFragments = surviving.filter(
		(file) => file.filename.startsWith(own) && fragmentName.test(file.filename.slice(prefix.length))
	);
	if (ownFragments.length > 1) {
		errors.push(
			`This pull request has ${ownFragments.length} fragments of its own. Keep exactly one ${own}<type>.md file.`
		);
	}

	if (!needsFragment(input)) return errors;
	const parsed = parseTitle(input.title);
	if (!parsed.valid) {
		if (!input.exempt) errors.push(`${parsed.diagnostic} ${TITLE_SOURCE}`);
		return errors;
	}
	const required = requiredCategory(input.title, categories);
	if (required === undefined) return errors;
	if (input.exempt && !surviving.some((file) => file.filename.startsWith(own))) return errors;

	const expected = `${own}${required}.md`;
	if (!files.some((file) => file.filename === expected && file.status === 'added')) {
		errors.push(
			`This pull request needs ${expected} with one user-facing sentence. If it already has a fragment of another type, rename that file and edit it. Do not run \`towncrier create\` again: a second run writes a numbered copy such as ${own}${required}.1.md, which this check rejects.`
		);
	}
	return errors;
}
