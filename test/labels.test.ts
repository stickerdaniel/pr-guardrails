import { describe, expect, it } from 'bun:test';
import { INVALID_LABELS_DATA } from '../src/github';
import { DERIVED_LABELS } from '../src/labels';
import { HUMAN_USER, NUMBER, RENOVATE_USER, eventFile, fakeFor, runAction } from './fixtures/github';

const LABELS_PATH = `/repos/stickerdaniel/linkedin-mcp-server/issues/${NUMBER}/labels`;

async function label(
	title: string,
	existing: string[],
	eventTitle?: string,
	user: Record<string, string | number> = RENOVATE_USER
) {
	const fake = fakeFor({ title, existingLabels: existing, user });
	const run = await runAction({
		inputs: { check: 'labels' },
		fake,
		eventPath: eventFile(NUMBER, eventTitle === undefined ? {} : { title: eventTitle })
	});
	return { run, fake, final: new Set(fake.state.labels) };
}

describe('labels', () => {
	it.each([
		['refactor: Keep internals tidy', 'refactoring'],
		['refactor(config)!: Change configuration', 'breaking-change'],
		['feat!: Replace the public contract', 'breaking-change'],
		['fix(deps): update all major dependencies (major)', 'dependencies'],
		['chore(deps): lock file maintenance', 'dependencies'],
		['fix(deps)!: Drop the old runtime', 'breaking-change'],
		['fix(deps-dev): Keep the scope exact', 'bug'],
		['feat(deps): Add a dependency-backed feature', 'enhancement'],
		['feat: Add search', 'enhancement'],
		['fix: Keep order', 'bug'],
		['docs: Explain setup', 'documentation'],
		['chore: Bump version', 'chore'],
		['ci: Pin an action', 'chore'],
		['style: Reformat', 'chore'],
		['test: Cover the gate', 'chore'],
		['perf: Cache the parse', 'chore']
	])('maps %s to %s and keeps unrelated labels', async (title, expected) => {
		const existing = [...DERIVED_LABELS.filter((name) => name !== expected), 'security', 'no-visual-change'];
		const { run, fake, final } = await label(title, existing);
		expect(run.exitCode).toBe(0);
		expect(final).toEqual(new Set([expected, 'security', 'no-visual-change']));
		const touched = fake.writes.map((request) =>
			request.method === 'POST' ? `add ${JSON.stringify(request.body)}` : `remove ${request.path.slice(LABELS_PATH.length + 1)}`
		);
		expect(touched).toEqual([
			...DERIVED_LABELS.filter((name) => name !== expected).map((name) => `remove ${encodeURIComponent(name)}`),
			`add ${JSON.stringify({ labels: [expected] })}`
		]);
	});

	it('makes no writes on a repeated run', async () => {
		const first = await label('fix: Keep order', ['triage']);
		expect(first.final).toEqual(new Set(['bug', 'triage']));
		const second = await label('fix: Keep order', [...first.final]);
		expect(second.run.exitCode).toBe(0);
		expect(second.fake.writes).toEqual([]);
	});

	it('maps the current title and removes the label of the stale event title', async () => {
		const { final } = await label('fix: Keep order', ['enhancement'], 'feat: Old event title');
		expect(final).toEqual(new Set(['bug']));
	});

	it.each([
		'fix: Subject.',
		'build: Unsupported',
		'fix: \u{A0}Boundary',
		'fix: Invisible\u{200B}',
		'fix: First line\nsecond line',
		'fix: Before\rAfter'
	])('clears derived labels for the invalid title %j without failing', async (title) => {
		const { run, fake, final } = await label(title, [...DERIVED_LABELS, 'triage']);
		expect(run.exitCode).toBe(0);
		expect(run.errors).toEqual([]);
		expect(final).toEqual(new Set(['triage']));
		expect(fake.writes.every((request) => request.method === 'DELETE')).toBe(true);
	});

	it.each([
		['a lowercase subject', 'fix: lower case title'],
		['a 51-code-point subject', `fix: ${'A'.repeat(51)}`]
	])('clears derived labels for a human title with %s and keeps unrelated labels', async (_label, title) => {
		const { run, fake, final } = await label(title, ['enhancement', 'bug', 'security'], undefined, HUMAN_USER);
		expect(run).toMatchObject({ exitCode: 0, errors: [] });
		expect(final).toEqual(new Set(['security']));
		expect(fake.writes.map((request) => request.method)).toEqual(['DELETE', 'DELETE']);
		const renovate = await label(title, ['enhancement'], undefined, RENOVATE_USER);
		expect(renovate.final).toEqual(new Set(['bug']));
	});

	it('reads every label page before it plans', async () => {
		const many = Array.from({ length: 150 }, (_, index) => `area-${index}`);
		const { final, fake } = await label('docs: Explain setup', [...many, 'bug']);
		expect(final).toEqual(new Set([...many, 'documentation']));
		expect(fake.requests.filter((request) => request.path.includes('/labels?'))).toHaveLength(2);
	});

	it('fails without writes when the labels response is malformed', async () => {
		const fake = fakeFor({ title: 'fix: Keep order', existingLabels: ['bug'] });
		fake.state.replacements = [{ prefix: `${LABELS_PATH}?`, value: { labels: [] } }];
		const run = await runAction({ inputs: { check: 'labels' }, fake });
		expect(run).toMatchObject({ exitCode: 1, errors: [INVALID_LABELS_DATA] });
		expect(fake.writes).toEqual([]);
	});
});
