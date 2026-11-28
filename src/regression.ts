import { titleShape } from './title';

export interface RegressionInput {
	title: string;
	body: string;
	author: string;
}

export interface RegressionResult {
	required: boolean;
	valid: boolean;
	message: string;
}

export const MISSING_VERDICT =
	'Put a plain-text `Regression guard: added <name>`, `covered by <name>`, or `not warranted, <reason>` verdict at the start of the body, immediately after an optional `Closes #N` line, and replace the placeholder.';

const ISSUE_CLOSURE = /^Closes #\d+$/u;
const VERDICT = /^Regression guard: (?:(added|covered by) (.+)|not warranted, (.+))$/u;
const PLACEHOLDERS = new Set(['name', 'one-line reason', 'reason', 'todo', 'tbd', 'fixme']);
const INVISIBLE = /[\p{Cc}\p{Cf}\p{Default_Ignorable_Code_Point}]/u;

function firstVerdictLine(body: string): string | undefined {
	const lines = body.replaceAll('\r\n', '\n').replaceAll('\r', '\n').split('\n');
	let index = lines.findIndex((line) => line.trim() !== '');
	if (index === -1) return undefined;
	if (ISSUE_CLOSURE.test(lines[index] ?? '')) {
		index += 1;
		while (index < lines.length && lines[index]?.trim() === '') index += 1;
	}
	return lines[index];
}

function isPlaceholder(payload: string): boolean {
	const normalized = payload
		.normalize('NFKC')
		.normalize('NFD')
		.replace(/\p{M}/gu, '')
		.toLowerCase()
		.replace(/^[^a-z0-9]+|[^a-z0-9]+$/gu, '');
	return PLACEHOLDERS.has(normalized);
}

export function checkRegressionGuard(input: RegressionInput): RegressionResult {
	if (input.author.endsWith('[bot]') || input.author.startsWith('app/')) {
		return { required: false, valid: true, message: 'Bot-authored PR; verdict not required.' };
	}
	if (titleShape(input.title)?.type !== 'fix') {
		return {
			required: false,
			valid: true,
			message: 'Not a conventional fix PR; verdict not required.'
		};
	}
	const line = firstVerdictLine(input.body);
	const match = line === undefined ? null : VERDICT.exec(line);
	const payload = match ? (match[2] ?? match[3] ?? '') : '';
	if (
		!match ||
		payload !== payload.trim() ||
		!/[A-Za-z0-9]/u.test(payload) ||
		isPlaceholder(payload) ||
		INVISIBLE.test(payload)
	) {
		return { required: true, valid: false, message: MISSING_VERDICT };
	}
	return { required: true, valid: true, message: 'Regression guard verdict found.' };
}
