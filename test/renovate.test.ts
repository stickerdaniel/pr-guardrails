import { afterAll, afterEach, describe, expect, it, setSystemTime } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

process.env.LOG_LEVEL = 'fatal';

const ROOT = path.resolve(import.meta.dirname, '..');
const RENOVATE = path.join(ROOT, 'node_modules', 'renovate', 'dist');
const VALIDATOR = path.join(ROOT, 'node_modules', '.bin', 'renovate-config-validator');
const PRESET = JSON.parse(readFileSync(path.join(ROOT, 'default.json'), 'utf8'));
const OLD_SHA = 'a'.repeat(40);
const NEW_SHA = 'c'.repeat(40);
const LOCAL = mkdtempSync(path.join(tmpdir(), 'pr-guardrails-renovate-'));

const { GlobalConfig } = await import(path.join(RENOVATE, 'config/global.js'));
const { extractPackageFile } = await import(path.join(RENOVATE, 'modules/manager/index.js'));
const { doAutoReplace } = await import(path.join(RENOVATE, 'workers/repository/update/branch/auto-replace.js'));
const { isScheduledNow } = await import(path.join(RENOVATE, 'workers/repository/update/branch/schedule.js'));
const { applyPackageRules } = await import(path.join(RENOVATE, 'util/package-rules/index.js'));

GlobalConfig.set({ localDir: LOCAL });
afterEach(() => setSystemTime());
afterAll(() => rmSync(LOCAL, { recursive: true, force: true }));

const CONSUMER_CONFIG = `{\n\t"$schema": "https://docs.renovatebot.com/renovate-schema.json",\n\t"extends": ["config:best-practices", "github>stickerdaniel/pr-guardrails#${OLD_SHA}"],\n\t"description": "pr-guardrails v1.0.0"\n}\n`;
const CONSUMER_WORKFLOW = `name: PR Metadata\non:\n  pull_request_target:\n    types: [opened, edited, reopened, synchronize]\npermissions:\n  pull-requests: read\njobs:\n  metadata:\n    runs-on: ubuntu-latest\n    steps:\n      - uses: stickerdaniel/pr-guardrails@${OLD_SHA} # v1.0.0\n        with:\n          check: metadata\n`;

const CONSUMER_RELEASE = `name: Publish\non:\n  push:\n    branches: [main]\npermissions:\n  contents: read\njobs:\n  github-release:\n    permissions:\n      contents: write\n    uses: stickerdaniel/pr-guardrails/.github/workflows/github-release.yml@${OLD_SHA} # v1.0.0\n    with:\n      tag: v1.0.0\n`;

async function update(manager: string, packageFile: string, content: string, config: Record<string, unknown>) {
	mkdirSync(path.dirname(path.join(LOCAL, packageFile)), { recursive: true });
	writeFileSync(path.join(LOCAL, packageFile), content);
	const extracted = await extractPackageFile(manager, content, packageFile, config);
	const dep = extracted?.deps?.find((entry: { depName?: string }) => entry.depName === 'stickerdaniel/pr-guardrails');
	expect(dep).toMatchObject({ datasource: 'github-tags', currentValue: 'v1.0.0', currentDigest: OLD_SHA });
	const upgrade = { ...config, ...extracted, ...dep, manager, packageFile, depIndex: extracted.deps.indexOf(dep), newValue: 'v1.1.0', newDigest: NEW_SHA };
	return String(await doAutoReplace(upgrade, content, false));
}

describe('Renovate preset', () => {
	it('passes strict validation as a repository config', () => {
		const result = spawnSync(VALIDATOR, ['--strict', '--no-global', 'default.json', 'renovate.json'], {
			cwd: ROOT,
			encoding: 'utf8',
			timeout: 120_000
		});
		expect(result.status, result.stdout + result.stderr).toBe(0);
	}, 120_000);

	it('schedules regular updates before 06:00 on Monday', () => {
		setSystemTime(new Date('2026-11-30T05:30:00Z'));
		expect(isScheduledNow({ ...PRESET, timezone: 'UTC' })).toBe(true);
		setSystemTime(new Date('2026-12-01T10:00:00Z'));
		expect(isScheduledNow({ ...PRESET, timezone: 'UTC' })).toBe(false);
	});

	it('schedules GitHub advisory updates at all hours with the security label', () => {
		setSystemTime(new Date('2026-12-01T10:00:00Z'));
		const advisory = { ...PRESET, ...PRESET.vulnerabilityAlerts, timezone: 'UTC' };
		expect(isScheduledNow(advisory)).toBe(true);
		expect(advisory).toMatchObject({ enabled: true, labels: ['security'], updateNotScheduled: true });
	});

	it('moves the preset pin and its version marker to the new tagged commit', async () => {
		const updated = await update('regex', 'renovate.json', CONSUMER_CONFIG, PRESET.customManagers[0]);
		expect(updated).toContain(`"github>stickerdaniel/pr-guardrails#${NEW_SHA}"`);
		expect(updated).toContain('"description": "pr-guardrails v1.1.0"');
		expect(updated).not.toContain(OLD_SHA);
		expect(JSON.parse(updated)).toBeTruthy();
	});

	it('moves the action pin to the same tagged commit', async () => {
		const updated = await update('github-actions', '.github/workflows/metadata.yml', CONSUMER_WORKFLOW, {});
		expect(updated).toContain(`stickerdaniel/pr-guardrails@${NEW_SHA} # v1.1.0`);
		expect(updated).not.toContain(OLD_SHA);
	});

	it('moves the release workflow pin to the same tagged commit', async () => {
		const updated = await update('github-actions', '.github/workflows/publish.yml', CONSUMER_RELEASE, {});
		expect(updated).toContain(`stickerdaniel/pr-guardrails/.github/workflows/github-release.yml@${NEW_SHA} # v1.1.0`);
		expect(updated).not.toContain(OLD_SHA);
	});

	it('groups both pins in one manual pull request and disables the native preset manager', async () => {
		const dep = { depName: 'stickerdaniel/pr-guardrails', packageName: 'stickerdaniel/pr-guardrails', datasource: 'github-tags', updateType: 'minor' };
		for (const manager of ['regex', 'github-actions']) {
			expect(await applyPackageRules({ ...PRESET, ...dep, manager })).toMatchObject({ groupName: 'pr-guardrails', automerge: false });
		}
		const native = await extractPackageFile('renovate-config', CONSUMER_CONFIG, 'renovate.json', {});
		const preset = native.deps.find((entry: { depName?: string }) => entry.depName === 'stickerdaniel/pr-guardrails');
		expect(await applyPackageRules({ ...PRESET, ...preset, packageName: preset.depName, manager: 'renovate-config' })).toMatchObject({ enabled: false });
	});
});
