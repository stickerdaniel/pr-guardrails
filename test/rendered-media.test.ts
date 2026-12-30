import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { INCOMPLETE_FILES, INVALID_FILES_DATA, MOVED_DURING_CHECK } from '../src/github';
import { INVALID_JSON_FIELDS, INVALID_RENDERED_PATHS } from '../src/rendered-media';
import {
	FakeGitHub,
	changedFile,
	type FileSpec,
	fakeFor,
	pages,
	pullRequestDocument,
	runAction
} from './fixtures/github';

const FIXTURES = path.join(import.meta.dirname, 'fixtures', 'rendered-media');
const RENDERED_PATHS = '**/README.md\ndocs/docker-hub.md\nchangelog.d/README.md';
const JSON_FIELDS = '{"manifest.json":"long_description"}';

function html(name: string): string {
	return readFileSync(path.join(FIXTURES, `${name}.html`), 'utf8');
}

interface MediaCase {
	body?: string;
	files: FileSpec[];
	labels?: string[];
	waiver?: string;
	fake?: FakeGitHub;
}

async function media(options: MediaCase) {
	const fake =
		options.fake ??
		fakeFor({
			files: options.files.map(changedFile),
			labels: options.labels ?? [],
			markdown: html(options.body ?? 'template')
		});
	const run = await runAction({
		inputs: {
			check: 'rendered-media',
			'rendered-paths': RENDERED_PATHS,
			'rendered-json-fields': JSON_FIELDS,
			'media-waiver-label': options.waiver ?? ''
		},
		fake
	});
	return { run, fake };
}

describe('rendered media', () => {
	it.each(['README.md', 'packages/cli/README.md', 'docs/docker-hub.md', 'changelog.d/README.md'])(
		'fails a change to %s without images',
		async (name) => {
			const { run } = await media({ files: [{ filename: name }] });
			expect(run.exitCode).toBe(1);
			expect(run.errors.at(0)).toMatch(new RegExp(`^This pull request changes ${name},`, 'u'));
		}
	);

	it.each(['table', 'img-tags', 'reference-images', 'alt-only'])(
		'passes two rendered images with Before and After in %s',
		async (body) => {
			expect((await media({ body, files: [{ filename: 'README.md' }] })).run.exitCode).toBe(0);
		}
	);

	it.each(['one-image', 'unlabelled', 'after-only', 'before-only', 'in-comment', 'inline-code', 'unclosed-fence', 'no-src', 'emoji'])(
		'fails the description %s',
		async (body) => {
			expect((await media({ body, files: [{ filename: 'README.md' }] })).run.exitCode).toBe(1);
		}
	);

	it('passes an ordinary change without calling the renderer', async () => {
		const { run, fake } = await media({
			files: [{ filename: 'docs/browser-fingerprint.md' }, { filename: 'src/server.py' }]
		});
		expect(run.exitCode).toBe(0);
		expect(fake.requests.some((request) => request.path === '/markdown')).toBe(false);
	});

	it('still needs evidence after a rename away from README.md', async () => {
		const { run } = await media({
			files: [{ filename: 'changelog.d/FORMAT.md', status: 'renamed', previous_filename: 'changelog.d/README.md' }]
		});
		expect(run.errors.at(0)).toMatch(/^This pull request changes changelog\.d\/FORMAT\.md,/u);
	});

	it('ignores a manifest change outside the configured field', async () => {
		const patch = '@@ -2 +2 @@\n-  "version": "4.1.0",\n+  "version": "4.2.0",';
		expect((await media({ files: [{ filename: 'manifest.json', patch }] })).run.exitCode).toBe(0);
	});

	it.each([
		['a field change', '@@ -7 +7 @@\n-  "long_description": "# Old",\n+  "long_description": "# New",'],
		['an unavailable patch', null]
	])('fails a manifest with %s', async (_label, patch) => {
		const { run } = await media({ files: [{ filename: 'manifest.json', patch }] });
		expect(run.errors.at(0)).toContain('For manifest.json, show the long_description field rendered as Markdown');
	});

	it('renders the current body through the GFM Markdown API with repository context', async () => {
		const fake = fakeFor({ body: 'Current body', files: [changedFile({ filename: 'README.md' })], markdown: html('table') });
		await media({ files: [], fake });
		expect(fake.requests.find((request) => request.path === '/markdown')?.body).toEqual({
			text: 'Current body',
			mode: 'gfm',
			context: 'stickerdaniel/linkedin-mcp-server'
		});
	});

	it('passes with the waiver label only when the waiver is enabled', async () => {
		const files: FileSpec[] = [{ filename: 'README.md' }];
		expect((await media({ files, labels: ['no-visual-change'] })).run.exitCode).toBe(1);
		const waived = await media({ files, labels: ['no-visual-change'], waiver: 'no-visual-change' });
		expect(waived.run.exitCode).toBe(0);
		expect((await media({ files, waiver: 'no-visual-change' })).run.errors.at(0)).toContain(
			'A maintainer adds the no-visual-change label'
		);
	});

	it('validates the file inventory before it honours the waiver', async () => {
		const pullRequest = pullRequestDocument({ changedFiles: 2, labels: ['no-visual-change'] });
		const fake = new FakeGitHub({ pullRequest, filePages: [[changedFile({ filename: 'README.md' })]], labels: [] });
		const { run } = await media({ files: [], fake, waiver: 'no-visual-change' });
		expect(run.errors).toEqual([INCOMPLETE_FILES]);
	});

	it.each([
		['a missing middle page', 300, (files: ReturnType<typeof changedFile>[]) => pages(files).filter((_, index) => index !== 1)],
		['a duplicate path', 3, (files: ReturnType<typeof changedFile>[]) => [[...files.slice(0, 2), files[1] ?? []]]]
	])('fails %s', async (_label, count, shape) => {
		const files = Array.from({ length: count }, (_, index) => changedFile({ filename: `src/module_${index}.py` }));
		const pullRequest = pullRequestDocument({ changedFiles: count });
		const fake = new FakeGitHub({ pullRequest, filePages: shape(files), labels: [] });
		expect((await media({ files: [], fake })).run.errors).toEqual([INCOMPLETE_FILES]);
	});

	it('fails an unsupported file status', async () => {
		const { run } = await media({ files: [{ filename: 'README.md', status: 'exploded' }] });
		expect(run.errors).toEqual([INVALID_FILES_DATA]);
	});

	it('fails when the head moves during pagination', async () => {
		const files = [changedFile({ filename: 'README.md' })];
		const fake = new FakeGitHub({
			pullRequest: pullRequestDocument({ changedFiles: 1 }),
			pullRequestAfterFiles: pullRequestDocument({ changedFiles: 1, headSha: 'f'.repeat(40) }),
			filePages: pages(files),
			labels: [],
			markdown: html('table')
		});
		expect((await media({ files: [], fake })).run.errors).toEqual([MOVED_DURING_CHECK]);
	});

	it.each([
		['rendered-paths', '', INVALID_RENDERED_PATHS],
		['rendered-paths', '../README.md', INVALID_RENDERED_PATHS],
		['rendered-paths', 'docs/*.md', INVALID_RENDERED_PATHS],
		['rendered-json-fields', '["manifest.json"]', INVALID_JSON_FIELDS]
	])('refuses %s %j', async (input, value, diagnostic) => {
		const run = await runAction({
			inputs: { check: 'rendered-media', 'rendered-paths': RENDERED_PATHS, [input]: value },
			fake: fakeFor({})
		});
		expect(run.errors).toEqual([diagnostic]);
	});
});
