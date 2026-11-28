import { parseFragment } from 'parse5';
import type { DefaultTreeAdapterTypes } from 'parse5';
import { type ChangedFile, GuardrailError, isRecord, shown } from './github';

export const INVALID_RENDERED_PATHS =
	'rendered-paths must list literal paths, directory prefixes ending in / or **/<file name> patterns, one per line.';
export const INVALID_JSON_FIELDS =
	'rendered-json-fields must be a JSON object that maps a file path to a field name.';
export const MIN_IMAGES = 2;
const MAX_NAMES = 10;
const BEFORE = /(?<![\p{L}\p{N}_])before(?![\p{L}\p{N}_])/iu;
const AFTER = /(?<![\p{L}\p{N}_])after(?![\p{L}\p{N}_])/iu;
const PATH_SEGMENT = /^[^\s*?[\]\\]+$/u;

export type RenderedPattern =
	| { kind: 'path'; path: string }
	| { kind: 'directory'; prefix: string }
	| { kind: 'basename'; name: string };

export interface RenderedPolicy {
	patterns: RenderedPattern[];
	jsonFields: ReadonlyMap<string, string>;
	waiverLabel: string | undefined;
}

function validRelativePath(path: string): boolean {
	const segments = path.split('/');
	return segments.every(
		(segment) => segment !== '' && segment !== '.' && segment !== '..' && PATH_SEGMENT.test(segment)
	);
}

function parsePattern(line: string): RenderedPattern {
	if (line.startsWith('**/')) {
		const name = line.slice(3);
		if (name.includes('/') || !validRelativePath(name)) throw new GuardrailError(INVALID_RENDERED_PATHS);
		return { kind: 'basename', name };
	}
	if (line.endsWith('/')) {
		if (!validRelativePath(line.slice(0, -1))) throw new GuardrailError(INVALID_RENDERED_PATHS);
		return { kind: 'directory', prefix: line };
	}
	if (!validRelativePath(line)) throw new GuardrailError(INVALID_RENDERED_PATHS);
	return { kind: 'path', path: line };
}

export function parseRenderedPolicy(
	paths: string,
	jsonFields: string,
	waiverLabel: string
): RenderedPolicy {
	const lines = paths
		.split(/\r?\n/u)
		.map((line) => line.trim())
		.filter(Boolean);
	if (lines.length === 0) throw new GuardrailError(INVALID_RENDERED_PATHS);
	const fields = new Map<string, string>();
	if (jsonFields.trim() !== '') {
		let parsed: unknown;
		try {
			parsed = JSON.parse(jsonFields);
		} catch {
			throw new GuardrailError(INVALID_JSON_FIELDS);
		}
		if (!isRecord(parsed)) throw new GuardrailError(INVALID_JSON_FIELDS);
		for (const [path, field] of Object.entries(parsed)) {
			if (!validRelativePath(path) || typeof field !== 'string' || field === '') {
				throw new GuardrailError(INVALID_JSON_FIELDS);
			}
			fields.set(path, field);
		}
	}
	const label = waiverLabel.trim();
	return {
		patterns: lines.map(parsePattern),
		jsonFields: fields,
		waiverLabel: label === '' ? undefined : label
	};
}

function matches(pattern: RenderedPattern, path: string): boolean {
	switch (pattern.kind) {
		case 'path':
			return path === pattern.path;
		case 'directory':
			return path.startsWith(pattern.prefix);
		case 'basename':
			return path === pattern.name || path.endsWith(`/${pattern.name}`);
	}
}

function escapeRegExp(value: string): string {
	return value.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&');
}

function fieldChanged(file: ChangedFile, field: string): boolean {
	if (file.patch === undefined) return true;
	const line = new RegExp(`^[+-]\\s*${escapeRegExp(JSON.stringify(field))}\\s*:`, 'u');
	return file.patch.split('\n').some((patchLine) => line.test(patchLine));
}

export function renderedFiles(policy: RenderedPolicy, files: readonly ChangedFile[]): string[] {
	const isRendered = (path: string | undefined): boolean =>
		path !== undefined && policy.patterns.some((pattern) => matches(pattern, path));
	const jsonField = (path: string | undefined): string | undefined =>
		path === undefined ? undefined : policy.jsonFields.get(path);
	return files
		.filter((file) => {
			if (isRendered(file.filename) || isRendered(file.previousFilename)) return true;
			const field = jsonField(file.filename) ?? jsonField(file.previousFilename);
			return field !== undefined && fieldChanged(file, field);
		})
		.map((file) => file.filename);
}

type Node = DefaultTreeAdapterTypes.ChildNode;

interface Evidence {
	images: number;
	text: string[];
}

function collect(nodes: readonly Node[], evidence: Evidence): void {
	for (const node of nodes) {
		if (node.nodeName === '#text' && 'value' in node) {
			evidence.text.push(node.value);
			continue;
		}
		if (!('tagName' in node)) continue;
		if (node.tagName === 'img') {
			const attribute = (name: string): string =>
				node.attrs.find((attr) => attr.name === name)?.value ?? '';
			const emoji = attribute('class').split(/\s+/u).includes('emoji');
			if (attribute('src') !== '' && !emoji) {
				evidence.images++;
				evidence.text.push(attribute('alt'));
			}
		}
		collect(node.childNodes, evidence);
	}
}

export function hasComparison(bodyHtml: string): boolean {
	const evidence: Evidence = { images: 0, text: [] };
	collect(parseFragment(bodyHtml).childNodes, evidence);
	const text = evidence.text.join(' ');
	return evidence.images >= MIN_IMAGES && BEFORE.test(text) && AFTER.test(text);
}

export function mediaDiagnostic(policy: RenderedPolicy, changed: readonly string[]): string {
	const names = changed.slice(0, MAX_NAMES).map(shown);
	const more = changed.length - MAX_NAMES;
	const listed = more > 0 ? `${names.join(', ')} and ${more} more` : names.join(', ');
	const json = changed
		.map((path) => ({ path, field: policy.jsonFields.get(path) }))
		.filter((entry) => entry.field !== undefined)
		.map(
			(entry) =>
				` For ${shown(entry.path)}, show the ${entry.field} field rendered as Markdown, not the JSON source.`
		);
	const waiver =
		policy.waiverLabel === undefined
			? ''
			: ` A maintainer adds the ${policy.waiverLabel} label when the rendered page does not change.`;
	return `This pull request changes ${listed}, which readers see rendered. Add a before and an after screenshot of every changed section to the PR description.${json.join('')}${waiver}`;
}
