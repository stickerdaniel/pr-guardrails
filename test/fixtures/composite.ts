import { data, Evaluator, Lexer, Parser } from '@actions/expressions';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { parse } from 'yaml';
import { REPOSITORY, actionDefaults, eventFile } from './github';

const ROOT = path.resolve(import.meta.dirname, '../..');
const PRELOAD = path.join(import.meta.dirname, 'fetch-preload.ts');
export const JOB_TOKEN = 'ghs_job';

interface Step {
	uses?: string;
	with?: Record<string, string>;
}

interface Manifest {
	inputs: Record<string, { default?: string }>;
	runs: { using: string; main?: string; steps?: Step[] };
}

function manifest(directory: string): Manifest {
	return parse(readFileSync(path.join(directory, 'action.yml'), 'utf8'));
}

function dictionary(values: Record<string, string>): data.Dictionary {
	return new data.Dictionary(...Object.entries(values).map(([key, value]) => ({ key, value: new data.StringData(value) })));
}

function evaluate(text: string, inputs: Record<string, string>, temp: string): string {
	const expression = /^\$\{\{(.*)\}\}$/su.exec(text)?.[1];
	if (expression === undefined) return text;
	const contexts = new data.Dictionary(
		{ key: 'inputs', value: dictionary(inputs) },
		{ key: 'github', value: dictionary({ token: JOB_TOKEN }) },
		{ key: 'runner', value: dictionary({ temp }) }
	);
	const { tokens } = new Lexer(expression).lex();
	return new Evaluator(new Parser(tokens, ['inputs', 'github', 'runner'], []).parse(), contexts).evaluate().coerceString();
}

export interface CompositeRun {
	status: number | null;
	stdout: string;
	stderr: string;
	passed: Record<string, string>;
	answered: string[];
}

export function runComposite(options: {
	temp: string;
	inputs: Record<string, string>;
	routes?: Record<string, unknown>;
	env?: Record<string, string>;
}): CompositeRun {
	const inputs = { ...actionDefaults(), ...options.inputs };
	const steps = (manifest(ROOT).runs.steps ?? []).filter((step) => step.uses?.startsWith('$/'));
	const [step] = steps;
	if (step?.uses === undefined || steps.length !== 1) throw new TypeError('action.yml needs one step that calls a nested action');
	const extra = Object.keys(step).filter((key) => !['name', 'uses', 'with'].includes(key));
	if (extra.length > 0) throw new TypeError(`the check step must always run and must not set ${extra.join(', ')}`);
	const nested = path.join(ROOT, step.uses.slice(2));
	const { inputs: declared, runs } = manifest(nested);
	if (!/^node\d+$/u.test(runs.using) || runs.main === undefined) throw new TypeError('the nested action needs a Node entry');
	const given = step.with ?? {};
	const unknown = Object.keys(given).filter((name) => !(name in declared));
	if (unknown.length > 0) throw new TypeError(`the nested action does not declare ${unknown.join(', ')}`);
	const passed = Object.fromEntries(
		Object.entries(declared).map(([name, input]) => [name, evaluate(given[name] ?? input.default ?? '', inputs, options.temp)])
	);
	const directory = mkdtempSync(path.join(options.temp, 'run-'));
	const routes = path.join(directory, 'routes.json');
	writeFileSync(routes, JSON.stringify(options.routes ?? {}));
	const { status, stdout, stderr } = spawnSync(process.execPath, ['--import', PRELOAD, path.join(nested, runs.main)], {
		cwd: directory,
		encoding: 'utf8',
		timeout: 60_000,
		env: {
			PATH: process.env.PATH,
			GITHUB_EVENT_NAME: 'pull_request_target',
			GITHUB_EVENT_PATH: eventFile(),
			GITHUB_REPOSITORY: REPOSITORY,
			GITHUB_API_URL: 'https://api.github.com',
			GUARDRAILS_TEST_ROUTES: routes,
			...options.env,
			...Object.fromEntries(Object.entries(passed).map(([name, value]) => [`INPUT_${name.toUpperCase()}`, value]))
		}
	});
	const answered = existsSync(`${routes}.answered`) ? readFileSync(`${routes}.answered`, 'utf8').trim().split('\n') : [];
	return { status, stdout, stderr, passed, answered };
}
