import { spawnSync } from 'node:child_process';
import { lstatSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { parse } from 'yaml';
import { type Annotation, GuardrailError, isRecord, shown } from './github';

export const INVALID_EXCEPTIONS =
	'workflow-exceptions must be a JSON array of {path, job, event, permissions, checkout} entries.';
export const ACTIONLINT_FAILED = 'actionlint could not check the workflows.';
export const INVALID_WORKSPACE = 'GITHUB_WORKSPACE does not hold a readable checkout.';

const WORKFLOW_DIRECTORY = '.github/workflows';
const PRIVILEGED_EVENTS = ['pull_request_target', 'workflow_run'] as const;
const EXCEPTION_EVENTS = [...PRIVILEGED_EVENTS, 'pull_request'] as const;
const PULL_REQUEST_EVENTS = new Set([
	'pull_request',
	'pull_request_review',
	'pull_request_review_comment',
	...PRIVILEGED_EVENTS
]);
const SCOPES = new Set([
	'actions',
	'artifact-metadata',
	'attestations',
	'checks',
	'contents',
	'deployments',
	'discussions',
	'id-token',
	'issues',
	'models',
	'packages',
	'pages',
	'pull-requests',
	'repository-projects',
	'security-events',
	'statuses'
]);
const EXCEPTION_KEYS = new Set(['path', 'job', 'event', 'permissions', 'checkout']);
const JOB_ID = /^[A-Za-z_][A-Za-z0-9_-]*$/u;
const FULL_SHA = /^[0-9a-f]{40}$/u;
const REMOTE_ACTION = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+(?:\/[^@\s]+)?@(?<ref>[^@\s]+)$/u;
const DOCKER_DIGEST = /^docker:\/\/[^@\s]+@sha256:[0-9a-f]{64}$/u;
const SAFE_EVENT_VALUES = new Set([
	'event.number',
	'event.pull_request.number',
	'event.pull_request.head.sha',
	'event.pull_request.base.sha',
	'event.workflow_run.head_sha'
]);
const STRING_LITERAL = /'(?:[^']|'')*'/gu;
const GITHUB_CONTEXT = /github/giu;
const IDENTIFIER_CHARACTER = /[A-Za-z0-9_-]/u;
const MEMBER = /^\s*\.\s*/u;
const NAME = /^[A-Za-z_][A-Za-z0-9_-]*/u;
const CANDIDATE_FETCH = /gh\s+pr\s+checkout|refs\/pull\/|pull\/\$\{\{/u;
const TRUSTED_REFS = new Set(['${{ github.workflow_sha }}', '${{ github.sha }}']);
const MATRIX_RUNNER = /^\$\{\{\s*matrix\.([A-Za-z_][\w-]*)\s*\}\}$/u;
const HOSTED_RUNNER =
	/^(?:ubuntu-(?:latest|slim|\d{2}\.\d{2}(?:-arm)?)|windows-(?:latest|\d{4}(?:-vs\d{4})?|11-arm)|macos-(?:latest|\d{2})(?:-(?:intel|large|xlarge))?)$/u;
const MAX_CALL_DEPTH = 10;
const PRIVILEGED_EVENT_RULE =
	'Under a privileged event, a workflow takes from the event only the pull request number and the head and base SHA, outside if, name and run-name.';
const UNREAD_PATH = /^(?:steps\[\d+\]\.)?(?:if|name)$|^steps\[\d+\]\.run$/u;
const UNREAD_WORKFLOW_KEYS = new Set(['run-name', 'jobs']);
const QUEUE_IGNORE =
	'^unexpected.key."queue".for."concurrency".section[.].expected.one.of."cancel-in-progress",."group"$';
const CACHE_MODE_IGNORE = '^unexpected.key."cache-mode".for."(workflow|job)".section[.]';
const SELF_ACTION_IGNORE = '^specifying.action."[$]/[^"@]*".in.invalid.format.because.ref.is.missing[.]';
const LOCAL_ACTION = /^[.$]\//u;

type ExceptionEvent = (typeof EXCEPTION_EVENTS)[number];

export interface WorkflowException {
	path: string;
	job: string;
	event: ExceptionEvent;
	permissions: ReadonlySet<string>;
	checkout: boolean;
}

interface Permissions {
	writes: string[];
}

interface Location {
	file: string;
	job: string;
}

interface ActionStep {
	label: string;
	step: Record<string, unknown>;
}

interface Scan {
	workspace: string;
	errors: Annotation[];
	actionSteps: Map<string, readonly ActionStep[]>;
}

function fail(message: string): never {
	throw new GuardrailError(message);
}

export function parseExceptions(text: string): WorkflowException[] {
	if (text.trim() === '') return [];
	let value: unknown;
	try {
		value = JSON.parse(text);
	} catch {
		fail(INVALID_EXCEPTIONS);
	}
	if (!Array.isArray(value)) fail(INVALID_EXCEPTIONS);
	return value.map((entry): WorkflowException => {
		if (!isRecord(entry) || Object.keys(entry).some((key) => !EXCEPTION_KEYS.has(key))) {
			fail(INVALID_EXCEPTIONS);
		}
		const { path: file, job, event, permissions, checkout } = entry;
		const excepted = EXCEPTION_EVENTS.find((name) => name === event);
		if (
			typeof file !== 'string' ||
			!file.startsWith(`${WORKFLOW_DIRECTORY}/`) ||
			!/^[A-Za-z0-9._/-]+\.ya?ml$/u.test(file) ||
			file.split('/').some((segment) => segment === '..' || segment === '.') ||
			typeof job !== 'string' ||
			!JOB_ID.test(job) ||
			excepted === undefined ||
			(checkout !== undefined && typeof checkout !== 'boolean') ||
			(permissions !== undefined && !isRecord(permissions))
		) {
			fail(INVALID_EXCEPTIONS);
		}
		const scopes = Object.entries(permissions ?? {});
		if (scopes.some(([scope, level]) => !SCOPES.has(scope) || level !== 'write')) {
			fail(INVALID_EXCEPTIONS);
		}
		return {
			path: file,
			job,
			event: excepted,
			permissions: new Set(scopes.map(([scope]) => scope)),
			checkout: checkout ?? false
		};
	});
}

function readRegularFile(workspace: string, relative: string): string | undefined {
	let current = workspace;
	for (const segment of relative.split('/')) {
		current = path.join(current, segment);
		try {
			const stat = lstatSync(current);
			if (stat.isSymbolicLink()) return undefined;
		} catch {
			return undefined;
		}
	}
	try {
		if (!lstatSync(current).isFile()) return undefined;
		return new TextDecoder('utf-8', { fatal: true }).decode(readFileSync(current));
	} catch {
		return undefined;
	}
}

function parseYaml(text: string): unknown {
	try {
		return parse(text, { prettyErrors: false, maxAliasCount: 100 });
	} catch {
		return undefined;
	}
}

function events(on: unknown): string[] | undefined {
	if (typeof on === 'string') return [on];
	if (Array.isArray(on)) return on.every((event) => typeof event === 'string') ? on : undefined;
	if (isRecord(on)) return Object.keys(on);
	return undefined;
}

function parsePermissions(value: unknown): Permissions | undefined {
	if (value === 'read-all') return { writes: [] };
	if (value === 'write-all') return { writes: ['write-all'] };
	if (!isRecord(value)) return undefined;
	return {
		writes: Object.entries(value)
			.filter(([, level]) => level === 'write')
			.map(([scope]) => scope)
	};
}

interface JobContext {
	triggers: readonly string[];
	ceiling: Permissions | undefined;
	caller: string | undefined;
	chain: readonly string[];
	workflow: Record<string, unknown>;
	workflowPermissions: Permissions | undefined;
}

function calledFrom(context: JobContext): string {
	return context.caller === undefined ? '' : ` called from ${context.caller}`;
}

function jobLabel(location: Location, context: JobContext): string {
	return `${shown(location.file)}: job ${shown(location.job)}${calledFrom(context)}`;
}

function stepLabel(location: Location, index: number, context: JobContext): string {
	return `${shown(location.file)}: step ${index + 1} of job ${shown(location.job)}${calledFrom(context)}`;
}

function checkRemoteRef(ref: string, label: string, scan: Scan): void {
	if (ref.includes('${{')) {
		scan.errors.push({ message: `${label} uses a reference built from an expression.` });
		return;
	}
	if (ref.startsWith('docker://')) {
		if (!DOCKER_DIGEST.test(ref)) {
			scan.errors.push({ message: `${label} uses a Docker image without a sha256 digest.` });
		}
		return;
	}
	const pinned = REMOTE_ACTION.exec(ref)?.groups?.ref;
	if (pinned === undefined || !FULL_SHA.test(pinned)) {
		scan.errors.push({ message: `${label} uses a reference that is not a full commit SHA.` });
	}
}

function expressions(text: string): string[] {
	const found: string[] = [];
	let start = text.indexOf('${{');
	while (start !== -1) {
		let cursor = start + 3;
		let end = -1;
		while (cursor < text.length) {
			if (text[cursor] === "'") {
				const literal = text.slice(cursor).match(/^'(?:[^']|'')*'?/u)?.[0] ?? "'";
				cursor += literal.length;
			} else if (text.startsWith('}}', cursor)) {
				end = cursor;
				break;
			} else {
				cursor++;
			}
		}
		found.push(text.slice(start + 3, end === -1 ? text.length : end));
		if (end === -1) break;
		start = text.indexOf('${{', end + 2);
	}
	return found;
}

function isReadableGithubUse(code: string, start: number): boolean {
	let cursor = start + 'github'.length;
	const names: string[] = [];
	for (;;) {
		const member = MEMBER.exec(code.slice(cursor));
		if (member === null) break;
		const name = NAME.exec(code.slice(cursor + member[0].length));
		if (name === null) return false;
		names.push(name[0].toLowerCase());
		cursor += member[0].length + name[0].length;
	}
	const [first] = names;
	if (first === undefined || first === 'head_ref') return false;
	if (first !== 'event') return true;
	return !/^\s*\[/u.test(code.slice(cursor)) && SAFE_EVENT_VALUES.has(names.join('.'));
}

function refusesGithubUse(expression: string): boolean {
	const code = expression.replace(STRING_LITERAL, (literal) => ' '.repeat(literal.length));
	return [...code.matchAll(GITHUB_CONTEXT)].some((match) => {
		const before = code.slice(0, match.index).trimEnd().at(-1);
		const after = code[match.index + match[0].length];
		const isContext =
			before !== '.' &&
			!(before !== undefined && IDENTIFIER_CHARACTER.test(code[match.index - 1] ?? '')) &&
			!(after !== undefined && IDENTIFIER_CHARACTER.test(after));
		return isContext && !isReadableGithubUse(code, match.index);
	});
}

function holdsEventText(value: unknown): boolean {
	return typeof value === 'string' && expressions(value).some(refusesGithubUse);
}

function eventTextPaths(value: unknown, path: string): string[] {
	if (UNREAD_PATH.test(path)) return [];
	if (Array.isArray(value)) return value.flatMap((item, index) => eventTextPaths(item, `${path}[${index}]`));
	if (isRecord(value)) {
		return Object.entries(value).flatMap(([key, item]) => eventTextPaths(item, path === '' ? key : `${path}.${key}`));
	}
	return holdsEventText(value) ? [path] : [];
}

function checkRunText(run: unknown, label: string, scan: Scan): void {
	if (holdsEventText(run)) {
		scan.errors.push({ message: `${label} interpolates event data in a shell script.` });
	}
}

function localActionSteps(reference: string, label: string, scan: Scan): readonly ActionStep[] {
	const relative = path.posix.normalize(reference.slice(2)).replace(/\/$/u, '');
	if (relative.startsWith('..') || path.posix.isAbsolute(relative)) {
		scan.errors.push({ message: `${label} uses a local action outside the checkout.` });
		return [];
	}
	const directory = relative === '.' ? '' : `${relative}/`;
	const key = directory === '' ? '.' : relative;
	const visited = scan.actionSteps.get(key);
	if (visited !== undefined) return visited;
	scan.actionSteps.set(key, []);
	const found = readLocalAction(directory, label, scan);
	scan.actionSteps.set(key, found);
	return found;
}

function readLocalAction(directory: string, label: string, scan: Scan): ActionStep[] {
	const manifestPath = [`${directory}action.yml`, `${directory}action.yaml`].find(
		(candidate) => readRegularFile(scan.workspace, candidate) !== undefined
	);
	const manifest =
		manifestPath === undefined ? undefined : parseYaml(readRegularFile(scan.workspace, manifestPath) ?? '');
	if (manifestPath === undefined || !isRecord(manifest) || !isRecord(manifest.runs)) {
		scan.errors.push({ message: `${label} uses a local action that could not be read.` });
		return [];
	}
	const { using, steps, image } = manifest.runs;
	if (using === 'docker' && typeof image === 'string' && image.startsWith('docker://')) {
		checkRemoteRef(image, `${shown(manifestPath)}: runs.image`, scan);
	}
	if (using !== 'composite') return [];
	if (!Array.isArray(steps)) {
		scan.errors.push({ message: `${shown(manifestPath)} has no composite steps.` });
		return [];
	}
	return steps.flatMap((step, index): ActionStep[] => {
		const stepName = `${shown(manifestPath)}: step ${index + 1}`;
		if (!isRecord(step)) return [];
		const nested = typeof step.uses === 'string' ? checkUses(step.uses, stepName, scan) : [];
		checkRunText(step.run, stepName, scan);
		return [{ label: stepName, step }, ...nested];
	});
}

function checkUses(reference: string, label: string, scan: Scan): readonly ActionStep[] {
	if (LOCAL_ACTION.test(reference)) return localActionSteps(reference, label, scan);
	checkRemoteRef(reference, label, scan);
	return [];
}

function runnerLabels(job: Record<string, unknown>): string[] | undefined {
	const runsOn = job['runs-on'];
	const literal = typeof runsOn === 'string' ? [runsOn] : runsOn;
	if (!Array.isArray(literal) || literal.length === 0) return undefined;
	if (!literal.every((label): label is string => typeof label === 'string')) return undefined;
	const matrixKey = literal.length === 1 ? MATRIX_RUNNER.exec(literal[0] ?? '')?.[1] : undefined;
	if (matrixKey === undefined) return literal;
	const strategy = job.strategy;
	const matrix = isRecord(strategy) ? strategy.matrix : undefined;
	if (!isRecord(matrix)) return undefined;
	const listed = matrix[matrixKey];
	const included = Array.isArray(matrix.include)
		? matrix.include.flatMap((entry) => (isRecord(entry) && matrixKey in entry ? [entry[matrixKey]] : []))
		: [];
	const values = [...(Array.isArray(listed) ? listed : []), ...included];
	if (values.length === 0 || !values.every((value): value is string => typeof value === 'string')) {
		return undefined;
	}
	return values;
}

function isTrustedCheckout(step: Record<string, unknown>): boolean {
	const options = isRecord(step.with) ? step.with : {};
	const ref = options.ref;
	const repository = options.repository;
	return (
		(ref === undefined || (typeof ref === 'string' && (TRUSTED_REFS.has(ref.trim()) || FULL_SHA.test(ref)))) &&
		(repository === undefined || repository === '${{ github.repository }}') &&
		options['persist-credentials'] === false
	);
}

function intersect(left: readonly string[], right: readonly string[]): string[] {
	if (left.includes('write-all')) return [...right];
	if (right.includes('write-all')) return [...left];
	return left.filter((scope) => right.includes(scope));
}

function narrow(permissions: Permissions | undefined, ceiling: Permissions | undefined): Permissions | undefined {
	if (ceiling === undefined) return permissions;
	if (permissions === undefined) return ceiling;
	return { writes: intersect(permissions.writes, ceiling.writes) };
}

function checkCalledWorkflow(
	reference: string,
	location: Location,
	permissions: Permissions | undefined,
	context: JobContext,
	exceptions: readonly WorkflowException[],
	used: Set<WorkflowException>,
	scan: Scan
): void {
	const name = jobLabel(location, context);
	const file = reference.slice(2);
	const text = /^\.\/\.github\/workflows\/[^/]+\.ya?ml$/u.test(reference)
		? readRegularFile(scan.workspace, file)
		: undefined;
	if (text === undefined) {
		scan.errors.push({ message: `${name} calls ${shown(file)}, which could not be read.` });
		return;
	}
	if (context.chain.includes(file)) return;
	if (context.chain.length >= MAX_CALL_DEPTH) {
		scan.errors.push({
			message: `${name} calls ${shown(file)} beyond ${MAX_CALL_DEPTH} nested workflow files.`
		});
		return;
	}
	const workflow = parseYaml(text);
	if (!isRecord(workflow) || !isRecord(workflow.jobs)) {
		scan.errors.push({ message: `${name} calls ${shown(file)}, which could not be parsed as a workflow.` });
		return;
	}
	const workflowPermissions =
		workflow.permissions === undefined ? undefined : parsePermissions(workflow.permissions);
	const called: JobContext = {
		triggers: context.triggers,
		ceiling: permissions,
		caller: `${shown(location.file)} job ${shown(location.job)}`,
		chain: [...context.chain, file],
		workflow,
		workflowPermissions
	};
	for (const [jobId, job] of Object.entries(workflow.jobs)) {
		if (!isRecord(job)) {
			scan.errors.push({ message: `${name} calls ${shown(file)}, whose job ${shown(jobId)} could not be parsed.` });
			continue;
		}
		checkJob({ file, job: jobId }, job, called, exceptions, used, scan);
	}
}

function checkJob(
	location: Location,
	job: Record<string, unknown>,
	context: JobContext,
	exceptions: readonly WorkflowException[],
	used: Set<WorkflowException>,
	scan: Scan
): void {
	const entry = context.caller === undefined;
	const name = jobLabel(location, context);
	const declared = job.permissions === undefined ? context.workflowPermissions : parsePermissions(job.permissions);
	const jobPermissions = narrow(declared, context.ceiling);
	if (entry && jobPermissions === undefined) {
		scan.errors.push({ message: `${name} has no explicit permissions.` });
	}
	const writes = jobPermissions?.writes ?? [];
	const { triggers } = context;
	const pullRequest = triggers.some((event) => PULL_REQUEST_EVENTS.has(event));
	const privileged = PRIVILEGED_EVENTS.filter((event) => triggers.includes(event));
	const matching = exceptions.filter(
		(exception) =>
			exception.path === location.file &&
			exception.job === location.job &&
			triggers.includes(exception.event)
	);
	for (const exception of matching) used.add(exception);

	if (typeof job.uses === 'string') {
		if (job.uses.startsWith('./')) {
			checkCalledWorkflow(job.uses, location, jobPermissions, context, exceptions, used, scan);
		} else if (entry) {
			checkRemoteRef(job.uses, name, scan);
		}
	} else if (pullRequest) {
		const labels = runnerLabels(job);
		if (labels === undefined || !labels.every((label) => HOSTED_RUNNER.test(label))) {
			scan.errors.push({ message: `${name} runs on a runner that is not a GitHub-hosted label.` });
		}
	}

	for (const event of triggers) {
		if (!PULL_REQUEST_EVENTS.has(event) || PRIVILEGED_EVENTS.some((p) => p === event)) continue;
		const exception = matching.find((candidate) => candidate.event === event);
		if (writes.some((scope) => !exception?.permissions.has(scope))) {
			scan.errors.push({ message: `${name} requests write permissions on a pull request event.` });
			break;
		}
	}
	for (const event of privileged) {
		const exception = matching.find((candidate) => candidate.event === event);
		if (event === 'workflow_run' && exception === undefined) {
			scan.errors.push({ message: `${name} runs on workflow_run without an exception.` });
		}
		if (writes.some((scope) => !exception?.permissions.has(scope))) {
			scan.errors.push({ message: `${name} requests write permissions on ${event} without an exception.` });
		}
	}
	if (privileged.length > 0) {
		const workflowPaths = Object.entries(context.workflow).flatMap(([key, value]) =>
			UNREAD_WORKFLOW_KEYS.has(key) ? [] : eventTextPaths(value, `workflow ${key}`)
		);
		for (const value of [...workflowPaths, ...eventTextPaths(job, '')]) {
			scan.errors.push({ message: `${name} holds event data in ${value}. ${PRIVILEGED_EVENT_RULE}` });
		}
	}

	const checkPrivileged = ({ label, step }: ActionStep): void => {
		if (privileged.length === 0) return;
		if (typeof step.uses === 'string' && /^actions\/checkout@/u.test(step.uses)) {
			const allowed = privileged.every((event) =>
				matching.some((candidate) => candidate.event === event && candidate.checkout)
			);
			if (!allowed) {
				scan.errors.push({ message: `${label} checks out code on a privileged event without an exception.` });
			} else if (!isTrustedCheckout(step)) {
				scan.errors.push({ message: `${label} checks out a ref that is not statically trusted.` });
			}
		}
		if (typeof step.run === 'string' && CANDIDATE_FETCH.test(step.run)) {
			scan.errors.push({ message: `${label} fetches pull request code on a privileged event.` });
		}
	};

	const steps = Array.isArray(job.steps) ? job.steps : [];
	steps.forEach((step, index) => {
		if (!isRecord(step)) return;
		const label = stepLabel(location, index, context);
		const nested =
			typeof step.uses === 'string' && (entry || LOCAL_ACTION.test(step.uses))
				? checkUses(step.uses, label, scan)
				: [];
		if (entry) checkRunText(step.run, label, scan);
		[{ label, step }, ...nested].forEach(checkPrivileged);
	});
}

function checkWorkflow(
	file: string,
	text: string,
	exceptions: readonly WorkflowException[],
	used: Set<WorkflowException>,
	scan: Scan
): void {
	const workflow = parseYaml(text);
	if (!isRecord(workflow)) {
		scan.errors.push({ message: `${shown(file)} could not be parsed as a workflow.` });
		return;
	}
	const triggers = events(workflow.on);
	if (triggers === undefined || !isRecord(workflow.jobs)) {
		scan.errors.push({ message: `${shown(file)} has no readable triggers or jobs.` });
		return;
	}
	const workflowPermissions =
		workflow.permissions === undefined ? undefined : parsePermissions(workflow.permissions);
	if (workflow.permissions !== undefined && workflowPermissions === undefined) {
		scan.errors.push({ message: `${shown(file)} has unreadable permissions.` });
	}
	const context: JobContext = {
		triggers,
		ceiling: undefined,
		caller: undefined,
		chain: [file],
		workflow,
		workflowPermissions
	};
	for (const [jobId, job] of Object.entries(workflow.jobs)) {
		if (!isRecord(job)) {
			scan.errors.push({ message: `${shown(file)}: job ${shown(jobId)} could not be parsed.` });
			continue;
		}
		checkJob({ file, job: jobId }, job, context, exceptions, used, scan);
	}
}

function workflowFiles(workspace: string): string[] {
	const directory = path.join(workspace, WORKFLOW_DIRECTORY);
	try {
		if (!lstatSync(workspace).isDirectory()) fail(INVALID_WORKSPACE);
	} catch {
		fail(INVALID_WORKSPACE);
	}
	try {
		const github = lstatSync(path.join(workspace, '.github'));
		const workflows = lstatSync(directory);
		if (!github.isDirectory() || !workflows.isDirectory()) fail(INVALID_WORKSPACE);
	} catch (error) {
		if (error instanceof GuardrailError) throw error;
		return [];
	}
	return readdirSync(directory)
		.filter((name) => /\.ya?ml$/u.test(name))
		.sort()
		.map((name) => `${WORKFLOW_DIRECTORY}/${name}`);
}

function isActionlintFinding(
	value: unknown
): value is { message: string; filepath: string; line: number; column: number; kind: string } {
	return (
		isRecord(value) &&
		typeof value.message === 'string' &&
		typeof value.filepath === 'string' &&
		typeof value.line === 'number' &&
		typeof value.column === 'number' &&
		typeof value.kind === 'string'
	);
}

function runActionlint(actionlint: string, workspace: string, files: readonly string[]): Annotation[] {
	if (files.length === 0) return [];
	const configDirectory = mkdtempSync(path.join(tmpdir(), 'pr-guardrails-actionlint-'));
	try {
		const config = path.join(configDirectory, 'actionlint.yaml');
		writeFileSync(config, '');
		const result = spawnSync(
			actionlint,
			['-config-file', config, '-ignore', QUEUE_IGNORE, '-ignore', CACHE_MODE_IGNORE, '-ignore', SELF_ACTION_IGNORE, '-format', '{{json .}}', ...files],
			{
				cwd: workspace,
				encoding: 'utf8',
				env: { PATH: process.env.PATH ?? '/usr/bin:/bin', HOME: configDirectory },
				timeout: 120_000,
				maxBuffer: 32 * 1024 * 1024
			}
		);
		if (result.status !== 0 && result.status !== 1) fail(ACTIONLINT_FAILED);
		let findings: unknown;
		try {
			findings = JSON.parse(result.stdout);
		} catch {
			fail(ACTIONLINT_FAILED);
		}
		if (!Array.isArray(findings) || !findings.every(isActionlintFinding)) fail(ACTIONLINT_FAILED);
		if (result.status === 1 && findings.length === 0) fail(ACTIONLINT_FAILED);
		return findings.map((finding) => ({
			message: `${finding.message} [${finding.kind}]`,
			file: finding.filepath,
			line: finding.line,
			column: finding.column
		}));
	} finally {
		rmSync(configDirectory, { recursive: true, force: true });
	}
}

export interface LintOptions {
	workspace: string;
	actionlint: string;
	exceptions: readonly WorkflowException[];
}

export function lintWorkflows(options: LintOptions): Annotation[] {
	const files = workflowFiles(options.workspace);
	const scan: Scan = { workspace: options.workspace, errors: [], actionSteps: new Map() };
	const used = new Set<WorkflowException>();
	const readable: string[] = [];
	for (const file of files) {
		const text = readRegularFile(options.workspace, file);
		if (text === undefined) {
			scan.errors.push({ message: `${shown(file)} is not a regular file.` });
			continue;
		}
		readable.push(file);
		checkWorkflow(file, text, options.exceptions, used, scan);
	}
	for (const exception of options.exceptions) {
		if (!used.has(exception)) {
			scan.errors.push({
				message: `The exception for ${shown(exception.path)} job ${exception.job} on ${exception.event} matches no job.`
			});
		}
	}
	return [...runActionlint(options.actionlint, options.workspace, readable), ...scan.errors];
}
