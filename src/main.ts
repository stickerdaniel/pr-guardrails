import { englishDiagnostics, englishPassNote, evaluateMetadata } from './english/metadata';
import { appendFileSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { checkFragments, isRelativePath, parseCategories, parseDirectory, parsePaths } from './fragment';
import {
	type Annotation,
	type Environment,
	type Clock,
	type Fetch,
	GitHub,
	GuardrailError,
	SYSTEM_CLOCK,
	errorCommand,
	eventPullRequestNumber,
	isRecord
} from './github';
import { planLabels } from './labels';
import {
	COMPOSE_BUDGET_MS,
	INVALID_TAG,
	INVALID_TEMPLATE,
	NEEDS_RELEASE_TAG,
	composeRelease,
	fixHeading,
	changelogSections,
	installBlock,
	parseTag,
	parseVersion,
	releaseNotes,
	tagPrefix
} from './release-notes';
import { commentOnRelease, freshReleaseUrl, parseProject, parseSkipAuthors } from './release-comment';
import { INVALID_BRANCH, nextVersion, releasePrBody, releaseTitle } from './release-pr';
import { checkRegressionGuard } from './regression';
import { hasComparison, mediaDiagnostic, parseRenderedPolicy, renderedFiles } from './rendered-media';
import { HINT, isRenovate, titleDiagnostic } from './title';
import { parseVerdictInput, verdictDiagnostics } from './verdict';
import { lintWorkflows, parseExceptions } from './workflow-lint';

export const MODES = [
	'metadata',
	'labels',
	'rendered-media',
	'fragment',
	'release-notes',
	'next-version',
	'release-pr-body',
	'release-comment',
	'verdict',
	'workflow-lint'
] as const;
export type Mode = (typeof MODES)[number];

export const INPUT_NAMES = [
	'check',
	'metadata-checks',
	'rendered-paths',
	'rendered-json-fields',
	'media-waiver-label',
	'fragment-directory',
	'fragment-categories',
	'fragment-paths',
	'release-version',
	'changelog',
	'notes-file',
	'release-tag',
	'previous-tag',
	'install-template',
	'notes-artifact',
	'first-version',
	'tag-prefix',
	'release-branch',
	'release-entries',
	'release-pinned',
	'project',
	'skip-authors',
	'dry-run',
	'expected-jobs',
	'job-results',
	'workflow-exceptions'
] as const;
export type InputName = (typeof INPUT_NAMES)[number];
export type Inputs = Readonly<Record<InputName, string>>;

export const METADATA_CHECKS = ['title', 'english', 'regression'] as const;
type MetadataCheck = (typeof METADATA_CHECKS)[number];

export const INVALID_INPUTS = 'The action inputs could not be read.';
export const UNKNOWN_INPUT = 'The action received an input it does not define.';
export const INVALID_MODE = `check must be one of ${MODES.join(', ')}.`;
export const INVALID_METADATA_CHECKS = `metadata-checks must be a comma-separated subset of ${METADATA_CHECKS.join(', ')}.`;
export const MISSING_WORKSPACE = 'This check needs GITHUB_WORKSPACE.';
export const INVALID_CHANGELOG = 'changelog must be a repository-relative file such as CHANGELOG.md.';
export const MISSING_NOTES_FILE = 'This check needs notes-file.';
export const MISSING_CHANGELOG = 'The changelog could not be read.';
export const MISSING_TEMPLATE = 'The release-notes check could not read install-template.';
export const INVALID_NOTES_ARTIFACT = 'notes-artifact must be an artifact name without surrounding whitespace.';
export const NEEDS_COMPOSED_NOTES = 'notes-artifact needs check: release-notes with a release-tag.';
export const INVALID_ENTRIES = 'release-entries must be the entries output of the next-version check.';
export const INVALID_DRY_RUN = 'dry-run must be true or false.';
export const MISSING_ACTIONLINT = 'The workflow-lint check could not find actionlint.';
export const UNEXPECTED_FAILURE = 'PR Guardrails failed unexpectedly.';

export interface Runtime {
	env: Environment;
	fetch: Fetch;
	clock: Clock;
	print: (line: string) => void;
}

interface Outcome {
	errors: Annotation[];
	notes: string[];
	outputs?: Readonly<Record<string, string>>;
	summary?: readonly string[];
}

const errors = (messages: readonly string[], notes: string[] = []): Outcome => ({
	errors: messages.map((message) => ({ message })),
	notes
});

function parseInputs(env: Environment): Inputs {
	let value: unknown;
	try {
		value = JSON.parse(env.GUARDRAILS_INPUTS ?? '');
	} catch {
		throw new GuardrailError(INVALID_INPUTS);
	}
	if (!isRecord(value)) throw new GuardrailError(INVALID_INPUTS);
	const known = new Set<string>(INPUT_NAMES);
	if (Object.keys(value).some((key) => !known.has(key))) throw new GuardrailError(UNKNOWN_INPUT);
	const read = (name: InputName): string => {
		const input = value[name];
		if (typeof input !== 'string') throw new GuardrailError(INVALID_INPUTS);
		return input;
	};
	return {
		check: read('check'),
		'metadata-checks': read('metadata-checks'),
		'rendered-paths': read('rendered-paths'),
		'rendered-json-fields': read('rendered-json-fields'),
		'media-waiver-label': read('media-waiver-label'),
		'fragment-directory': read('fragment-directory'),
		'fragment-categories': read('fragment-categories'),
		'fragment-paths': read('fragment-paths'),
		'release-version': read('release-version'),
		changelog: read('changelog'),
		'notes-file': read('notes-file'),
		'release-tag': read('release-tag'),
		'previous-tag': read('previous-tag'),
		'install-template': read('install-template'),
		'notes-artifact': read('notes-artifact'),
		'first-version': read('first-version'),
		'tag-prefix': read('tag-prefix'),
		'release-branch': read('release-branch'),
		'release-entries': read('release-entries'),
		'release-pinned': read('release-pinned'),
		project: read('project'),
		'skip-authors': read('skip-authors'),
		'dry-run': read('dry-run'),
		'expected-jobs': read('expected-jobs'),
		'job-results': read('job-results'),
		'workflow-exceptions': read('workflow-exceptions')
	};
}

function parseMode(check: string): Mode {
	const mode = MODES.find((candidate) => candidate === check.trim());
	if (mode === undefined) throw new GuardrailError(INVALID_MODE);
	return mode;
}

function parseMetadataChecks(value: string): ReadonlySet<MetadataCheck> {
	const names = value.split(',').map((name) => name.trim());
	const checks = names.map((name) => METADATA_CHECKS.find((check) => check === name));
	if (
		checks.length === 0 ||
		!checks.every((check) => check !== undefined) ||
		new Set(checks).size !== checks.length
	) {
		throw new GuardrailError(INVALID_METADATA_CHECKS);
	}
	return new Set(checks);
}

async function metadata(inputs: Inputs, runtime: Runtime): Promise<Outcome> {
	const checks = parseMetadataChecks(inputs['metadata-checks']);
	const github = new GitHub(runtime.env, runtime.fetch);
	const pullRequest = await github.pullRequest(eventPullRequestNumber(runtime.env));
	const messages: string[] = [];
	const notes: string[] = [];
	if (checks.has('title')) {
		const diagnostic = titleDiagnostic(pullRequest.title, pullRequest.author);
		if (diagnostic === undefined) notes.push('PR title passed.');
		else messages.push(diagnostic, HINT);
	}
	if (checks.has('english')) {
		const result = evaluateMetadata(pullRequest);
		const findings = englishDiagnostics(result);
		if (findings.length === 0) notes.push(englishPassNote(result));
		messages.push(...findings);
	}
	if (checks.has('regression')) {
		const result = checkRegressionGuard({
			title: pullRequest.title,
			body: pullRequest.body,
			author: pullRequest.author.login
		});
		if (result.valid) notes.push(result.message);
		else messages.push(result.message);
	}
	return errors(messages, notes);
}

async function labels(runtime: Runtime): Promise<Outcome> {
	const github = new GitHub(runtime.env, runtime.fetch);
	const number = eventPullRequestNumber(runtime.env);
	const pullRequest = await github.pullRequest(number);
	const plan = planLabels(pullRequest.title, pullRequest.author, await github.labels(number));
	for (const label of plan.remove) await github.removeLabel(number, label);
	for (const label of plan.add) await github.addLabel(number, label);
	const summary =
		plan.desired === undefined
			? 'The title derives no label; derived labels are cleared.'
			: `The title derives the ${plan.desired} label.`;
	return errors([], [summary, `Added ${plan.add.length} and removed ${plan.remove.length} label(s).`]);
}

async function renderedMedia(inputs: Inputs, runtime: Runtime): Promise<Outcome> {
	const policy = parseRenderedPolicy(
		inputs['rendered-paths'],
		inputs['rendered-json-fields'],
		inputs['media-waiver-label']
	);
	const github = new GitHub(runtime.env, runtime.fetch);
	const pullRequest = await github.pullRequest(eventPullRequestNumber(runtime.env));
	const changed = renderedFiles(policy, await github.changedFiles(pullRequest));
	if (changed.length === 0) return errors([], ['No rendered file changed.']);
	if (policy.waiverLabel !== undefined && pullRequest.labels.includes(policy.waiverLabel)) {
		return errors([], ['The media waiver label is present.']);
	}
	if (hasComparison(await github.renderMarkdown(pullRequest.body))) {
		return errors([], ['The description shows before and after images.']);
	}
	return errors([mediaDiagnostic(policy, changed)]);
}

async function fragment(inputs: Inputs, runtime: Runtime): Promise<Outcome> {
	const directory = parseDirectory(inputs['fragment-directory']);
	const categories = parseCategories(inputs['fragment-categories']);
	const paths = parsePaths(inputs['fragment-paths']);
	const github = new GitHub(runtime.env, runtime.fetch);
	const pullRequest = await github.pullRequest(eventPullRequestNumber(runtime.env));
	const files = await github.changedFiles(pullRequest);
	const messages = await checkFragments({
		number: pullRequest.number,
		title: pullRequest.title,
		exempt: isRenovate(pullRequest.author),
		files,
		directory,
		paths,
		categories,
		read: (file) => github.fileText(file, pullRequest.headSha)
	});
	return errors(messages, messages.length === 0 ? ['Changelog fragments passed.'] : []);
}

function readOptional(file: string): string | undefined {
	try {
		return readFileSync(file, 'utf8');
	} catch {
		return undefined;
	}
}

interface Changelog {
	workspace: string;
	changelogPath: string;
	changelog: string;
}

function readChangelog(inputs: Inputs, env: Environment): Changelog {
	const changelogPath = inputs.changelog.trim();
	if (!isRelativePath(changelogPath)) throw new GuardrailError(INVALID_CHANGELOG);
	const workspace = env.GITHUB_WORKSPACE ?? '';
	if (workspace === '') throw new GuardrailError(MISSING_WORKSPACE);
	const changelog = readOptional(path.join(workspace, changelogPath));
	if (changelog === undefined) throw new GuardrailError(MISSING_CHANGELOG);
	return { workspace, changelogPath, changelog };
}

function pendingFragments(workspace: string, directory: string): string[] {
	let entries: string[];
	try {
		entries = readdirSync(path.join(workspace, directory));
	} catch {
		entries = [];
	}
	return entries.filter((name) => name !== 'README.md' && !name.startsWith('.')).sort();
}

function notesFileOf(inputs: Inputs): string {
	const notesFile = inputs['notes-file'].trim();
	if (notesFile === '') throw new GuardrailError(MISSING_NOTES_FILE);
	return notesFile;
}

function releaseBranch(inputs: Inputs): string {
	const branch = inputs['release-branch'].trim();
	if (!isRelativePath(branch)) throw new GuardrailError(INVALID_BRANCH);
	return branch;
}

async function next(inputs: Inputs, runtime: Runtime): Promise<Outcome> {
	const { workspace, changelog } = readChangelog(inputs, runtime.env);
	const fragments = pendingFragments(workspace, parseDirectory(inputs['fragment-directory']));
	const found = nextVersion({
		changelog,
		fragments,
		categories: parseCategories(inputs['fragment-categories']),
		requested: inputs['release-version'],
		first: inputs['first-version'],
		openBody: await new GitHub(runtime.env, runtime.fetch).releasePullBody(releaseBranch(inputs))
	});
	if (found === undefined) {
		return { ...errors([], ['No changelog fragment is pending, so there is no release.']), outputs: { release: 'false' } };
	}
	const { version, pinned } = found;
	const title = releaseTitle(inputs['tag-prefix'].trim(), version);
	return {
		...errors([], [`${title}, ${pinned ? 'a version set by hand' : 'computed'} for ${fragments.length} fragment(s).`]),
		outputs: { release: 'true', version, pinned: String(pinned), entries: String(fragments.length) }
	};
}

function releasePr(inputs: Inputs, runtime: Runtime): Outcome {
	const { env } = runtime;
	const { workspace, changelogPath, changelog } = readChangelog(inputs, env);
	const notesFile = notesFileOf(inputs);
	const entries = inputs['release-entries'].trim();
	if (!/^[1-9]\d*$/u.test(entries)) throw new GuardrailError(INVALID_ENTRIES);
	const body = releasePrBody({
		changelog,
		changelogPath,
		version: inputs['release-version'],
		tagPrefix: inputs['tag-prefix'].trim(),
		entries: Number(entries),
		pinned: inputs['release-pinned'].trim() === 'true',
		repository: env.GITHUB_REPOSITORY ?? '',
		base: env.GITHUB_BASE_REF || (env.GITHUB_REF_NAME ?? ''),
		branch: releaseBranch(inputs)
	});
	writeFileSync(path.resolve(workspace, notesFile), body);
	return errors([], [`The release PR body is in ${notesFile}.`]);
}

async function releaseComment(inputs: Inputs, runtime: Runtime): Promise<Outcome> {
	const { env, clock } = runtime;
	const version = parseVersion(inputs['release-version']);
	const tag = parseTag(inputs['release-tag']);
	if (tag !== inputs['release-tag']) throw new GuardrailError(INVALID_TAG);
	tagPrefix(tag, version);
	const changelogPath = inputs.changelog.trim();
	if (!isRelativePath(changelogPath)) throw new GuardrailError(INVALID_CHANGELOG);
	const dryRun = inputs['dry-run'].trim();
	if (dryRun !== 'true' && dryRun !== 'false') throw new GuardrailError(INVALID_DRY_RUN);
	const github = new GitHub(env, runtime.fetch);
	const request = {
		tag,
		project: parseProject(inputs.project),
		skipAuthors: parseSkipAuthors(inputs['skip-authors'], github.repository.split('/')[0] ?? ''),
		dryRun: dryRun === 'true'
	};
	const url = await freshReleaseUrl(github, tag, clock.now());
	const changelog = await github.fileText(changelogPath, encodeURIComponent(`refs/tags/${tag}`));
	const sections = changelogSections(changelog ?? '').filter((section) => section.version === version);
	const [section] = sections;
	if (section === undefined || sections.length !== 1) {
		throw new GuardrailError(`${changelogPath} at ${tag} has ${sections.length} sections for ${version}; the comments need exactly one.`);
	}
	const result = await commentOnRelease(github, clock, section.rows.join('\n'), url, request);
	const notes = result.decisions.length === 0 ? [`The ${tag} section links no pull request.`] : result.decisions;
	return { ...errors(result.errors, notes), summary: notes };
}

async function release(inputs: Inputs, runtime: Runtime): Promise<Outcome> {
	const version = parseVersion(inputs['release-version']);
	const directory = parseDirectory(inputs['fragment-directory']);
	const notesFile = notesFileOf(inputs);
	const releaseTag = inputs['release-tag'].trim();
	const previousTag = inputs['previous-tag'].trim();
	const templatePath = inputs['install-template'].trim();
	if (releaseTag === '' && (previousTag !== '' || templatePath !== '')) throw new GuardrailError(NEEDS_RELEASE_TAG);
	if (templatePath !== '' && !isRelativePath(templatePath)) throw new GuardrailError(INVALID_TEMPLATE);
	const { workspace, changelogPath, changelog } = readChangelog(inputs, runtime.env);
	const pending = pendingFragments(workspace, directory);
	const result = releaseNotes({ version, changelog, changelogPath, directory, pending });
	if (!result.valid) return errors(result.errors);
	const passed = `The ${version} release notes passed and are in ${notesFile}.`;
	if (releaseTag === '') {
		writeFileSync(path.resolve(workspace, notesFile), result.notes);
		return errors([], [passed]);
	}
	const template = templatePath === '' ? undefined : readOptional(path.join(workspace, templatePath));
	if (templatePath !== '' && template === undefined) throw new GuardrailError(MISSING_TEMPLATE);
	const fix = fixHeading((file) => readOptional(path.join(workspace, file)), directory, changelogPath);
	const github = new GitHub(runtime.env, runtime.fetch, { clock: runtime.clock, budgetMs: COMPOSE_BUDGET_MS });
	const composed = await composeRelease(github, {
		section: result.notes,
		version,
		releaseTag,
		previousTag,
		sha: runtime.env.GITHUB_SHA,
		install: template === undefined ? undefined : installBlock(template, version),
		fix
	});
	github.requireTimeLeft();
	writeFileSync(path.resolve(workspace, notesFile), composed.body);
	return errors([], [...composed.notes, passed]);
}

function verdict(inputs: Inputs): Outcome {
	const input = parseVerdictInput(inputs['expected-jobs'], inputs['job-results']);
	if (!input.valid) return errors([input.diagnostic]);
	const messages = verdictDiagnostics(input.expected, input.results);
	return errors(messages, messages.length === 0 ? [`All ${input.expected.length} required job(s) succeeded.`] : []);
}

function workflowLint(inputs: Inputs, runtime: Runtime): Outcome {
	const exceptions = parseExceptions(inputs['workflow-exceptions']);
	const actionlint = runtime.env.GUARDRAILS_ACTIONLINT ?? '';
	if (actionlint === '') throw new GuardrailError(MISSING_ACTIONLINT);
	const workspace = runtime.env.GITHUB_WORKSPACE ?? '';
	const found = lintWorkflows({ workspace, actionlint, exceptions });
	return { errors: found, notes: found.length === 0 ? ['Workflows passed.'] : [] };
}

async function outcome(runtime: Runtime): Promise<Outcome> {
	const inputs = parseInputs(runtime.env);
	const mode = parseMode(inputs.check);
	const artifact = inputs['notes-artifact'];
	if (artifact !== '') {
		if (artifact.trim() !== artifact) throw new GuardrailError(INVALID_NOTES_ARTIFACT);
		if (mode !== 'release-notes' || inputs['release-tag'].trim() === '') throw new GuardrailError(NEEDS_COMPOSED_NOTES);
	}
	switch (mode) {
		case 'metadata':
			return metadata(inputs, runtime);
		case 'labels':
			return labels(runtime);
		case 'rendered-media':
			return renderedMedia(inputs, runtime);
		case 'fragment':
			return fragment(inputs, runtime);
		case 'release-notes':
			return release(inputs, runtime);
		case 'next-version':
			return next(inputs, runtime);
		case 'release-pr-body':
			return releasePr(inputs, runtime);
		case 'release-comment':
			return releaseComment(inputs, runtime);
		case 'verdict':
			return verdict(inputs);
		case 'workflow-lint':
			return workflowLint(inputs, runtime);
	}
}

export async function runGuardrails(runtime: Runtime): Promise<number> {
	let result: Outcome;
	try {
		result = await outcome(runtime);
	} catch (error) {
		result = errors([error instanceof GuardrailError ? error.message : UNEXPECTED_FAILURE]);
	}
	for (const note of result.notes) runtime.print(note);
	const outputFile = runtime.env.GITHUB_OUTPUT ?? '';
	if (outputFile !== '') {
		for (const [name, value] of Object.entries(result.outputs ?? {})) appendFileSync(outputFile, `${name}=${value}\n`);
	}
	const summaryFile = runtime.env.GITHUB_STEP_SUMMARY ?? '';
	if (summaryFile !== '' && result.summary !== undefined) {
		appendFileSync(summaryFile, `${result.summary.map((row) => `- ${row}`).join('\n')}\n`);
	}
	for (const annotation of result.errors) runtime.print(errorCommand(annotation));
	return result.errors.length === 0 ? 0 : 1;
}

if (import.meta.main) {
	process.exit(
		await runGuardrails({ env: process.env, fetch, clock: SYSTEM_CLOCK, print: (line) => console.log(line) })
	);
}
