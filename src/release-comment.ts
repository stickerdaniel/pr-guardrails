import { type Clock, type GitHub, GuardrailError, LOGIN, type MergedPull } from './github';
import { creditedPullRequests } from './release-notes';

export const INVALID_PROJECT = 'project must be a name of letters, digits, spaces, dots, hyphens and underscores.';
export const INVALID_SKIP_AUTHORS = 'skip-authors must be none or a list of GitHub logins, separated by commas.';
export const MAX_COMMENTS = 50;
export const MAX_AGE_DAYS = 7;

const PROJECT = /^[A-Za-z0-9](?:[A-Za-z0-9 ._-]{0,98}[A-Za-z0-9._-])?$/u;
const NOBODY = 'none';
const DAY_MS = 86_400_000;
const SPACING_MS = 1_000;

export type CommentApi = Pick<
	GitHub,
	'repository' | 'publishedRelease' | 'mergedPull' | 'compareStatus' | 'botComments' | 'addComment'
>;

export interface CommentRequest {
	tag: string;
	project: string;
	skipAuthors: ReadonlySet<string>;
	dryRun: boolean;
}

export interface CommentResult {
	decisions: string[];
	errors: string[];
}

export function parseProject(value: string): string {
	const project = value.trim();
	if (!PROJECT.test(project)) throw new GuardrailError(INVALID_PROJECT);
	return project;
}

export function parseSkipAuthors(value: string, owner: string): Set<string> {
	if (value.trim() === NOBODY) return new Set();
	const logins = value.split(',').map((login) => login.trim()).filter((login) => login !== '');
	if (!logins.every((login) => LOGIN.test(login))) throw new GuardrailError(INVALID_SKIP_AUTHORS);
	return new Set([owner, ...logins].map((login) => login.toLowerCase()));
}

const marker = (tag: string) => `<!-- pr-guardrails:release ${tag} -->`;

export async function freshReleaseUrl(api: CommentApi, tag: string, now: number): Promise<string> {
	const release = await api.publishedRelease(tag);
	if (release === undefined) throw new GuardrailError(`${tag} has no published release.`);
	const days = (now - release.publishedAt) / DAY_MS;
	if (days > MAX_AGE_DAYS) {
		throw new GuardrailError(`The ${tag} release is ${Math.floor(days)} days old; comments stop after ${MAX_AGE_DAYS} days.`);
	}
	return release.url;
}

function authorReason(pull: MergedPull, skipAuthors: ReadonlySet<string>): string | undefined {
	const { login, type } = pull.author;
	if (login === 'ghost') return 'the account is deleted';
	if (type === 'Bot' || login.endsWith('[bot]')) return 'the author is a bot';
	if (!LOGIN.test(login)) return 'the author has no valid login';
	if (skipAuthors.has(login.toLowerCase())) return `${login} is the repository owner or in skip-authors`;
	return undefined;
}

async function skipReason(api: CommentApi, pull: MergedPull, request: CommentRequest): Promise<string | undefined> {
	if (pull.mergeCommit === undefined) return 'it is not merged';
	const reason = authorReason(pull, request.skipAuthors) ?? (pull.locked ? 'it is locked' : undefined);
	if (reason !== undefined) return reason;
	const status = await api.compareStatus(request.tag, pull.mergeCommit);
	if (status !== 'behind' && status !== 'identical') return `its merge commit is not in ${request.tag}`;
	const posted = (await api.botComments(pull.number)).some((body) => body.split(/\r?\n/u).includes(marker(request.tag)));
	return posted ? 'it already has the comment' : undefined;
}

export async function commentOnRelease(
	api: CommentApi,
	clock: Clock,
	section: readonly string[],
	url: string,
	request: CommentRequest
): Promise<CommentResult> {
	const decisions: string[] = [];
	const errors: string[] = [];
	const planned: { number: number; login: string }[] = [];
	for (const linked of creditedPullRequests(section, api.repository)) {
		const pull = await api.mergedPull(Number(linked));
		const reason = await skipReason(api, pull, request);
		if (reason === undefined) planned.push({ number: pull.number, login: pull.author.login });
		else decisions.push(`#${pull.number}: skipped, ${reason}.`);
	}
	if (planned.length > MAX_COMMENTS) {
		decisions.push(...planned.map(({ number, login }) => `#${number}: nothing posted for ${login}.`));
		return { decisions, errors: [`${planned.length} comments are more than the limit of ${MAX_COMMENTS}; nothing was posted.`] };
	}
	for (const [index, { number, login }] of planned.entries()) {
		if (request.dryRun) {
			decisions.push(`#${number}: would comment for ${login}.`);
			continue;
		}
		if (index > 0) await clock.sleep(SPACING_MS);
		const text = `Hey @${login}, your change is live in [${request.tag}](${url}). Thanks for contributing to ${request.project}!`;
		try {
			await api.addComment(number, `${text}\n${marker(request.tag)}`);
			decisions.push(`#${number}: commented for ${login}.`);
		} catch (error) {
			if (!(error instanceof GuardrailError)) throw error;
			decisions.push(`#${number}: the comment for ${login} failed.`);
			errors.push(`The comment on #${number} failed. ${error.message} Rerun the job to post what is missing.`);
		}
	}
	return { decisions, errors };
}
