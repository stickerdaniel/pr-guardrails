import type { Author } from './github';
import { parseTitle, titleDiagnostic } from './title';

export const DERIVED_LABELS = [
	'breaking-change',
	'enhancement',
	'bug',
	'documentation',
	'refactoring',
	'chore',
	'dependencies'
] as const;

export type DerivedLabel = (typeof DERIVED_LABELS)[number];

export interface LabelPlan {
	desired: DerivedLabel | undefined;
	add: DerivedLabel[];
	remove: DerivedLabel[];
}

export function derivedLabel(title: string, author: Author): DerivedLabel | undefined {
	const parsed = parseTitle(title);
	if (!parsed.valid || titleDiagnostic(title, author) !== undefined) return undefined;
	const { type, scope, breaking } = parsed.title;
	if (breaking) return 'breaking-change';
	if (scope === 'deps' && (type === 'fix' || type === 'chore')) return 'dependencies';
	switch (type) {
		case 'feat':
			return 'enhancement';
		case 'fix':
			return 'bug';
		case 'docs':
			return 'documentation';
		case 'refactor':
			return 'refactoring';
		case 'chore':
		case 'ci':
		case 'style':
		case 'test':
		case 'perf':
			return 'chore';
	}
}

export function planLabels(title: string, author: Author, attached: readonly string[]): LabelPlan {
	const desired = derivedLabel(title, author);
	const present = new Set(attached);
	return {
		desired,
		add: desired !== undefined && !present.has(desired) ? [desired] : [],
		remove: DERIVED_LABELS.filter((label) => label !== desired && present.has(label))
	};
}
