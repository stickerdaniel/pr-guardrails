import { classifyEnglish, splitTextWindows } from './classifier';
import { withoutCodeBlocks } from './markdown';

export interface MetadataText {
	title: string;
	body: string;
}

export interface MetadataFinding {
	field: 'title' | 'body';
	paragraph: number | null;
	language: string;
	topScore: number;
	englishScore: number | null;
}

export interface MetadataResult {
	findings: MetadataFinding[];
	insufficientEvidence: number;
}

export const ENGLISH_FAILED =
	'English policy failed: write the pull request title and body prose in English.';

const MAX_DIAGNOSTICS = 8;

function paragraphTexts(text: string): string[] {
	return withoutCodeBlocks(text)
		.split(/\n\s*\n/)
		.map((paragraph) => paragraph.trim())
		.filter(Boolean);
}

function inspect(
	text: string,
	field: MetadataFinding['field'],
	paragraph: number | null,
	result: MetadataResult
): void {
	for (const window of splitTextWindows(text)) {
		const classification = classifyEnglish(window.text);
		if (classification.outcome === 'insufficient-evidence') {
			result.insufficientEvidence++;
			continue;
		}
		if (classification.outcome !== 'violation') continue;
		result.findings.push({
			field,
			paragraph,
			language: classification.language,
			topScore: classification.topScore,
			englishScore: classification.englishScore
		});
		return;
	}
}

export function evaluateMetadata(text: MetadataText): MetadataResult {
	const result: MetadataResult = { findings: [], insufficientEvidence: 0 };
	inspect(text.title, 'title', null, result);
	for (const [index, paragraph] of paragraphTexts(text.body).entries()) {
		inspect(paragraph, 'body', index + 1, result);
	}
	return result;
}

function describeFinding(finding: MetadataFinding): string {
	const location =
		finding.field === 'title' ? 'PR title' : `PR body paragraph ${finding.paragraph ?? '?'}`;
	const english = finding.englishScore === null ? 'unavailable' : finding.englishScore.toFixed(3);
	return `${location}: clear non-English prose (${finding.language}; top score ${finding.topScore.toFixed(3)}; English score ${english}).`;
}

export function englishDiagnostics(result: MetadataResult): string[] {
	if (result.findings.length === 0) return [];
	const shown = result.findings.slice(0, MAX_DIAGNOSTICS).map(describeFinding);
	const omitted = result.findings.length - MAX_DIAGNOSTICS;
	return [
		...shown,
		...(omitted > 0 ? [`${omitted} additional finding(s) were omitted.`] : []),
		ENGLISH_FAILED
	];
}

export function englishPassNote(result: MetadataResult): string {
	return `English policy passed (${result.insufficientEvidence} segment(s) had insufficient evidence).`;
}
