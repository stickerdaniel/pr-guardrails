import { englishDiagnostics, englishPassNote, evaluateMetadata } from './english/metadata';
import { checkFragments, parseCategories, parseDirectory } from './fragment';
import {
	type Annotation,
	type Environment,
	type Fetch,
	GitHub,
	GuardrailError,
	errorCommand,
	eventPullRequestNumber,
	isRecord
} from './github';
import { planLabels } from './labels';
import { checkRegressionGuard } from './regression';
import { hasComparison, mediaDiagnostic, parseRenderedPolicy, renderedFiles } from './rendered-media';
import { HINT, isRenovate, titleDiagnostic } from './title';
import { parseVerdictInput, verdictDiagnostics } from './verdict';
import { lintWorkflows, parseExceptions } from './workflow-lint';

export const MODES = ['metadata', 'labels', 'rendered-media', 'fragment', 'verdict', 'workflow-lint'] as const;
export type Mode = (typeof MODES)[number];

export const INPUT_NAMES = [
	'check',
	'metadata-checks',
	'rendered-paths',
	'rendered-json-fields',
	'media-waiver-label',
	'fragment-directory',
	'fragment-categories',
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
export const MISSING_ACTIONLINT = 'The workflow-lint check could not find actionlint.';
export const UNEXPECTED_FAILURE = 'PR Guardrails failed unexpectedly.';

export interface Runtime {
	env: Environment;
	fetch: Fetch;
	print: (line: string) => void;
}

interface Outcome {
	errors: Annotation[];
	notes: string[];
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
	const github = new GitHub(runtime.env, runtime.fetch);
	const pullRequest = await github.pullRequest(eventPullRequestNumber(runtime.env));
	const files = await github.changedFiles(pullRequest);
	const messages = checkFragments({
		number: pullRequest.number,
		title: pullRequest.title,
		exempt: isRenovate(pullRequest.author),
		files,
		directory,
		categories
	});
	return errors(messages, messages.length === 0 ? ['Changelog fragments passed.'] : []);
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
	switch (parseMode(inputs.check)) {
		case 'metadata':
			return metadata(inputs, runtime);
		case 'labels':
			return labels(runtime);
		case 'rendered-media':
			return renderedMedia(inputs, runtime);
		case 'fragment':
			return fragment(inputs, runtime);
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
	for (const annotation of result.errors) runtime.print(errorCommand(annotation));
	return result.errors.length === 0 ? 0 : 1;
}

if (import.meta.main) {
	process.exit(
		await runGuardrails({ env: process.env, fetch, print: (line) => console.log(line) })
	);
}
