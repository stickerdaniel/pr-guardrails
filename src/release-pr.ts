import { BREAKING, type CategoryMap } from './fragment';
import { GuardrailError, shown } from './github';
import { changelogSections, parseVersion } from './release-notes';

export const UNSTABLE_VERSION = 'release-version must be a stable version such as 1.2.3.';
export const INVALID_FIRST_VERSION = 'first-version must be a stable version such as 0.1.0.';
export const MISSING_FIRST_VERSION = 'The changelog has no released version yet. Set first-version, such as 0.1.0.';
export const PRERELEASE_SECTION = 'The newest changelog section is a prerelease. Set release-version.';
export const INVALID_BRANCH = 'release-branch must be a branch name such as release/next.';
export const MAX_BODY_CHARS = 60_000;

const STABLE = /^\d+\.\d+\.\d+$/u;
const MARKER = /^<!-- pr-guardrails:version (\d+\.\d+\.\d+) -->/u;
const FRAGMENT = /^[1-9][0-9]*\.([a-z][a-z0-9_-]*)\.md$/u;
const ENCODED_AT = /&(?:#0*64|#x0*40|commat);?/giu;
const CREDIT = /\bby @([A-Za-z0-9][A-Za-z0-9-]{0,38})(?![\w/[-])/gu;
const MENTION = /(?<![A-Za-z0-9])@/gu;

export interface NextVersionInput {
	changelog: string;
	fragments: readonly string[];
	categories: CategoryMap;
	requested: string;
	first: string;
	openBody: string | undefined;
}

export interface NextVersion {
	version: string;
	pinned: boolean;
}

function stable(value: string, message: string): string {
	const version = value.trim().replace(/^v/u, '');
	if (!STABLE.test(version)) throw new GuardrailError(message);
	return version;
}

function fragmentTypes(fragments: readonly string[], categories: CategoryMap): Set<string> {
	const known = new Set(categories.values());
	return new Set(
		fragments.map((name) => {
			const type = FRAGMENT.exec(name)?.[1];
			if (type === undefined || !known.has(type)) {
				throw new GuardrailError(
					`${shown(name)} is not a fragment name. Use <PR number>.<type>.md with a type of ${[...known].sort().join(', ')}.`
				);
			}
			return type;
		})
	);
}

function bump(newest: string, types: ReadonlySet<string>, categories: CategoryMap): string {
	const [major = 0, minor = 0, patch = 0] = newest.split('.').map(Number);
	const has = (key: typeof BREAKING | 'feat') => types.has(categories.get(key) ?? '');
	if (major > 0 && has(BREAKING)) return `${major + 1}.0.0`;
	if (has(BREAKING) || has('feat')) return `${major}.${minor + 1}.0`;
	return `${major}.${minor}.${patch + 1}`;
}

export function nextVersion(input: NextVersionInput): NextVersion | undefined {
	const types = fragmentTypes(input.fragments, input.categories);
	if (types.size === 0) return undefined;
	const newest = changelogSections(input.changelog)[0]?.version;
	const isHigher = (version: string) => newest === undefined || Bun.semver.order(version, newest) > 0;
	if (input.requested.trim() !== '') {
		const version = stable(input.requested, UNSTABLE_VERSION);
		if (!isHigher(version)) {
			throw new GuardrailError(`release-version ${version} is not higher than ${newest}, the newest changelog section.`);
		}
		return { version, pinned: true };
	}
	const kept = MARKER.exec(input.openBody ?? '')?.[1];
	if (kept !== undefined && isHigher(kept)) return { version: kept, pinned: true };
	if (newest === undefined) {
		if (input.first.trim() === '') throw new GuardrailError(MISSING_FIRST_VERSION);
		return { version: stable(input.first, INVALID_FIRST_VERSION), pinned: false };
	}
	if (!STABLE.test(newest)) throw new GuardrailError(PRERELEASE_SECTION);
	return { version: bump(newest, types, input.categories), pinned: false };
}

export function withoutMentions(markdown: string): string {
	return markdown
		.replace(ENCODED_AT, '@')
		.replace(CREDIT, 'by [$1](https://github.com/$1)')
		.replace(MENTION, '@&#8203;');
}

export function releaseTitle(tagPrefix: string, version: string): string {
	const title = `chore(release): Release ${tagPrefix}${version}`;
	if (withoutMentions(title) !== title) throw new GuardrailError(`tag-prefix ${tagPrefix} would mention an account in the title.`);
	return title;
}

export interface BodyInput {
	changelog: string;
	changelogPath: string;
	version: string;
	tagPrefix: string;
	entries: number;
	pinned: boolean;
	repository: string;
	base: string;
	branch: string;
}

function changelogDiff(input: BodyInput): string {
	const ref = (name: string) => name.split('/').map(encodeURIComponent).join('/');
	const file = new Bun.CryptoHasher('sha256').update(input.changelogPath).digest('hex');
	return `https://github.com/${input.repository}/compare/${ref(input.base)}...${ref(input.branch)}#diff-${file}`;
}

export function releasePrBody(input: BodyInput): string {
	const version = parseVersion(input.version);
	const sections = changelogSections(input.changelog).filter((section) => section.version === version);
	const text = sections[0]?.rows.join('\n').trim() ?? '';
	if (sections.length !== 1 || text === '') {
		throw new GuardrailError(
			`${input.changelogPath} has ${sections.length === 1 ? 'an empty section' : `${sections.length} sections`} for ${version} after the prepare command; the release needs exactly one with entries.`
		);
	}
	const count = `${input.entries} changelog ${input.entries === 1 ? 'entry' : 'entries'}`;
	const head = [
		...(input.pinned ? [`<!-- pr-guardrails:version ${version} -->`] : []),
		`Merging this pull request releases ${input.tagPrefix}${version} with ${count}.`
	].join('\n\n');
	const body = `${head}\n\n${withoutMentions(text)}\n`;
	if (body.length <= MAX_BODY_CHARS) return body;
	const more = `\n\n[The changelog diff](${changelogDiff(input)}) has all entries.\n`;
	return body.slice(0, body.lastIndexOf('\n', MAX_BODY_CHARS - more.length)) + more;
}
