import { MAX_FRAGMENT_CHARS, sentence } from './fragment';
import { GuardrailError } from './github';

export const INVALID_VERSION = 'release-version must be a version such as 1.2.3 or 1.2.3-rc.1.';

const VERSION = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/u;
const BULLET = /^[-*] /u;
const CONTINUATION = /^\s+\S/u;
const ATTRIBUTION = / \(\[#\d+\]\([^()\s]+\)(?:, \[#\d+\]\([^()\s]+\))*\)$/u;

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

function bullets(section: readonly string[]): string[] {
	const found: string[] = [];
	let open = false;
	for (const row of section) {
		if (BULLET.test(row)) found.push(row.slice(2));
		else if (open && CONTINUATION.test(row)) found[found.length - 1] += `\n${row}`;
		open = BULLET.test(row) || (open && CONTINUATION.test(row));
	}
	return found.map((bullet) => sentence(bullet).replace(ATTRIBUTION, ''));
}

export function releaseNotes(input: ReleaseNotesInput): ReleaseNotes {
	const { version, changelogPath, directory } = input;
	const errors: string[] = [];
	if (input.pending.length > 0) {
		errors.push(
			`${directory} still holds ${input.pending.join(', ')}. Run towncrier build --version ${version} and commit the folded changelog.`
		);
	}
	const rows = input.changelog.split(/\r?\n/u);
	const heading = `## ${version} (`;
	const starts = rows.flatMap((row, index) => (row.startsWith(heading) && row.endsWith(')') ? [index] : []));
	if (starts.length !== 1) {
		errors.push(`${changelogPath} has ${starts.length} sections "${heading}<date>)"; a release needs exactly one.`);
		return { valid: false, errors };
	}
	const start = (starts[0] ?? 0) + 1;
	const end = rows.findIndex((row, index) => index >= start && row.startsWith('## '));
	const section = rows.slice(start, end === -1 ? undefined : end);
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
