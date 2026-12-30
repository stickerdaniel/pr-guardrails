import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { INPUT_NAMES } from '../src/main';

const ROOT = path.resolve(import.meta.dirname, '..');
const BUNDLE = path.join(ROOT, 'run', 'index.mjs');
const SCRATCH = mkdtempSync(path.join(tmpdir(), 'pr-guardrails-bundle-'));
afterAll(() => rmSync(SCRATCH, { recursive: true, force: true }));

interface BundledPackage {
	name: string;
	attribution: (version: string) => string;
	license: string;
}

const BUNDLED: BundledPackage[] = [
	{ name: 'eld', attribution: (version) => `| Efficient Language Detector (ELD) | ${version} |`, license: 'eld-LICENSE.txt' },
	{ name: 'marked', attribution: (version) => `| Marked | ${version} |`, license: 'marked-LICENSE.txt' },
	{ name: 'parse5', attribution: (version) => `| parse5 | ${version} |`, license: 'parse5-LICENSE.txt' },
	{ name: 'entities', attribution: (version) => `| entities | ${version} |`, license: 'entities-LICENSE.txt' },
	{ name: 'yaml', attribution: (version) => `| yaml | ${version} |`, license: 'yaml-LICENSE.txt' }
];

function rebuild(): { bundle: string; packages: string[] } {
	const outfile = path.join(SCRATCH, 'index.mjs');
	const metafile = path.join(SCRATCH, 'meta.json');
	const build = spawnSync(
		'bun',
		['build', 'src/index.ts', '--target=node', '--minify', `--outfile=${outfile}`, `--metafile=${metafile}`],
		{ cwd: ROOT, encoding: 'utf8', timeout: 120_000 }
	);
	expect(build.status, build.stderr).toBe(0);
	const meta: { inputs: Record<string, unknown> } = JSON.parse(readFileSync(metafile, 'utf8'));
	const packages = new Set(
		Object.keys(meta.inputs).flatMap((input) => {
			const name = /node_modules\/((?:@[^/]+\/)?[^/]+)\//u.exec(input)?.[1];
			return name === undefined ? [] : [name];
		})
	);
	return { bundle: readFileSync(outfile, 'utf8'), packages: [...packages].sort() };
}

function noticeProblems(notices: string, packages: readonly string[]): string[] {
	const listed = BUNDLED.map((entry) => entry.name).sort();
	const problems = packages.join() === listed.join() ? [] : [`bundled ${packages.join()} but notices list ${listed.join()}`];
	for (const entry of BUNDLED) {
		const directory = path.join(ROOT, 'node_modules', entry.name);
		const manifest: { version: string } = JSON.parse(readFileSync(path.join(directory, 'package.json'), 'utf8'));
		if (!notices.includes(entry.attribution(manifest.version))) problems.push(`notices lack ${entry.name} ${manifest.version}`);
		const shipped = readFileSync(path.join(ROOT, 'licenses', entry.license), 'utf8');
		const upstream = ['LICENSE', 'LICENSE.md'].map((file) => path.join(directory, file)).find(existsSync);
		if (upstream === undefined || readFileSync(upstream, 'utf8') !== shipped) problems.push(`${entry.license} differs from ${entry.name}`);
		if (existsSync(path.join(directory, 'NOTICE'))) problems.push(`${entry.name} ships a NOTICE`);
	}
	return problems;
}

describe('shipped bundle', () => {
	const rebuilt = rebuild();
	const notices = readFileSync(path.join(ROOT, 'THIRD-PARTY-NOTICES.md'), 'utf8');

	it('is the byte-for-byte build of the current source', () => {
		expect(rebuilt.bundle === readFileSync(BUNDLE, 'utf8')).toBe(true);
	});

	it('prints every error to a slow reader', () => {
		const jobs = Array.from({ length: 3000 }, (_, index) => `job${index}`);
		const inputs = Object.fromEntries(INPUT_NAMES.map((name) => [name, '']));
		Object.assign(inputs, { check: 'verdict', 'expected-jobs': JSON.stringify(jobs), 'job-results': '{}' });
		const run = spawnSync('bash', ['-o', 'pipefail', '-c', 'node "$BUNDLE" | (sleep 1; cat)'], {
			encoding: 'utf8',
			env: { PATH: process.env.PATH, BUNDLE, INPUT_INPUTS: JSON.stringify(inputs) }
		});
		expect(run.status).toBe(1);
		expect(run.stdout.match(/has no result in this run/gu)).toHaveLength(jobs.length);
	});

	it('records the license and version of every bundled package', () => {
		expect(noticeProblems(notices, rebuilt.packages)).toEqual([]);
	});

	it('rejects notices for another version', () => {
		const stale = notices.replace(/\| Marked \| [^|]+ \|/u, '| Marked | 0.0.0 |');
		expect(noticeProblems(stale, rebuilt.packages)).toEqual(['notices lack marked 18.3.0']);
	});
});
