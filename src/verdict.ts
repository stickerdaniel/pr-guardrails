import { isRecord } from './github';

export const INVALID_EXPECTED_JOBS =
	'expected-jobs must be a nonempty JSON array of unique job IDs.';
export const INVALID_JOB_RESULTS = 'job-results must be the JSON object of toJSON(needs).';

const JOB_ID = /^[A-Za-z_][A-Za-z0-9_-]{0,99}$/u;
const RESULTS = new Set(['success', 'failure', 'cancelled', 'skipped']);

export type VerdictInput =
	| { valid: true; expected: string[]; results: ReadonlyMap<string, string> }
	| { valid: false; diagnostic: string };

function parseJson(text: string): unknown {
	try {
		return JSON.parse(text);
	} catch {
		return undefined;
	}
}

export function parseVerdictInput(expectedJobs: string, jobResults: string): VerdictInput {
	const expected = parseJson(expectedJobs);
	if (
		!Array.isArray(expected) ||
		expected.length === 0 ||
		!expected.every((id): id is string => typeof id === 'string' && JOB_ID.test(id)) ||
		new Set(expected).size !== expected.length
	) {
		return { valid: false, diagnostic: INVALID_EXPECTED_JOBS };
	}
	const needs = parseJson(jobResults);
	if (!isRecord(needs)) return { valid: false, diagnostic: INVALID_JOB_RESULTS };
	const results = new Map<string, string>();
	for (const [id, job] of Object.entries(needs)) {
		if (!JOB_ID.test(id) || !isRecord(job) || typeof job.result !== 'string' || !RESULTS.has(job.result)) {
			return { valid: false, diagnostic: INVALID_JOB_RESULTS };
		}
		results.set(id, job.result);
	}
	return { valid: true, expected, results };
}

export function verdictDiagnostics(expected: readonly string[], results: ReadonlyMap<string, string>): string[] {
	const wanted = new Set(expected);
	return [
		...expected.flatMap((id) => {
			const result = results.get(id);
			if (result === undefined) return [`Required job ${id} has no result in this run.`];
			return result === 'success' ? [] : [`Required job ${id} finished with ${result}.`];
		}),
		...[...results.keys()]
			.filter((id) => !wanted.has(id))
			.map((id) => `Job ${id} is a dependency of the verdict but not in expected-jobs.`)
	];
}
