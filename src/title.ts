import type { Author } from './github';

export const ALLOWED_TYPES = [
	'feat',
	'fix',
	'docs',
	'style',
	'refactor',
	'test',
	'chore',
	'perf',
	'ci'
] as const;

export type TitleType = (typeof ALLOWED_TYPES)[number];

export const SUBJECT_LIMIT = 50;
export const UNSAFE_CHARACTER = 'PR title contains an unsafe character.';
export const INVALID_SHAPE = 'PR title must use an accepted conventional-commit shape.';
export const UNSUPPORTED_TYPE = 'PR title uses an unsupported type.';
export const INVALID_SCOPE = 'PR title has an invalid scope.';
export const INVALID_SUBJECT = 'PR title has an invalid subject.';
export const FINAL_PERIOD = 'PR title subject must not end with an ASCII period.';
export const LOWERCASE_SUBJECT = 'PR title subject must start with an uppercase letter.';
export const LONG_SUBJECT = `PR title subject must be at most ${SUBJECT_LIMIT} characters.`;
export const HINT =
	'Expected: type: Subject, type(scope): Subject, type!: Subject, or type(scope)!: Subject. ' +
	`Allowed types: ${ALLOWED_TYPES.join(', ')}. ` +
	`The subject starts with an uppercase letter and has at most ${SUBJECT_LIMIT} characters.`;

export const RENOVATE: Author = { login: 'renovate[bot]', type: 'Bot' };

export interface TitleShape {
	type: string;
	scope: string | undefined;
	breaking: boolean;
	subject: string;
}

export interface ConventionalTitle extends TitleShape {
	type: TitleType;
}

export type TitleParse =
	| { valid: true; title: ConventionalTitle }
	| { valid: false; diagnostic: string };

const TITLE = /^(?<type>[a-z]+)(?:\((?<scope>[^()]*)\))?(?<breaking>!)?: (?<subject>.*)$/u;
const NON_SUBSTANTIVE = /[\p{C}\p{M}\p{Z}]/u;
const INVALID_BOUNDARY = /[\p{Cf}\p{Z}]/u;
const UPPERCASE_START = /^[\p{Lu}\p{Lt}]/u;
const UNSAFE_CODEPOINTS = new Set([
	0x061c, 0x200b, 0x200e, 0x200f, 0x202a, 0x202b, 0x202c, 0x202d, 0x202e, 0x2028, 0x2029, 0x2060,
	0x2066, 0x2067, 0x2068, 0x2069, 0xfeff, 0xfffd
]);

function isUnsafe(character: string): boolean {
	const codepoint = character.codePointAt(0) ?? 0;
	return (
		codepoint <= 0x001f ||
		(codepoint >= 0x007f && codepoint <= 0x009f) ||
		UNSAFE_CODEPOINTS.has(codepoint)
	);
}

function lastSubstantive(value: string): string | undefined {
	return Array.from(value).findLast((character) => !NON_SUBSTANTIVE.test(character));
}

function hasInvalidBoundary(value: string): boolean {
	const characters = Array.from(value);
	const first = characters.at(0);
	const last = characters.at(-1);
	return (
		first !== undefined &&
		last !== undefined &&
		(INVALID_BOUNDARY.test(first) || INVALID_BOUNDARY.test(last))
	);
}

export function titleShape(title: string): TitleShape | undefined {
	const groups = TITLE.exec(title)?.groups;
	if (groups?.type === undefined || groups.subject === undefined) return undefined;
	return {
		type: groups.type,
		scope: groups.scope,
		breaking: groups.breaking !== undefined,
		subject: groups.subject
	};
}

export function parseTitle(title: string): TitleParse {
	if (Array.from(title).some(isUnsafe)) return { valid: false, diagnostic: UNSAFE_CHARACTER };
	const shape = titleShape(title);
	if (shape === undefined) return { valid: false, diagnostic: INVALID_SHAPE };
	const type = ALLOWED_TYPES.find((allowed) => allowed === shape.type);
	if (type === undefined) return { valid: false, diagnostic: UNSUPPORTED_TYPE };
	if (
		shape.scope !== undefined &&
		(lastSubstantive(shape.scope) === undefined || hasInvalidBoundary(shape.scope))
	) {
		return { valid: false, diagnostic: INVALID_SCOPE };
	}
	const last = lastSubstantive(shape.subject);
	if (last === undefined) return { valid: false, diagnostic: INVALID_SUBJECT };
	if (last === '.') return { valid: false, diagnostic: FINAL_PERIOD };
	if (hasInvalidBoundary(shape.subject)) return { valid: false, diagnostic: INVALID_SUBJECT };
	return { valid: true, title: { ...shape, type } };
}

export function styleDiagnostic(title: ConventionalTitle): string | undefined {
	if (!UPPERCASE_START.test(title.subject)) return LOWERCASE_SUBJECT;
	if (Array.from(title.subject).length > SUBJECT_LIMIT) return LONG_SUBJECT;
	return undefined;
}

export function isRenovate(author: Author): boolean {
	return author.login === RENOVATE.login && author.type === RENOVATE.type;
}

export function titleDiagnostic(title: string, author: Author): string | undefined {
	const parsed = parseTitle(title);
	if (!parsed.valid) return parsed.diagnostic;
	return isRenovate(author) ? undefined : styleDiagnostic(parsed.title);
}
