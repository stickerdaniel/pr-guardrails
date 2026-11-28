import { parseTitle } from './title';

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

export function derivedLabel(title: string): DerivedLabel | undefined {
	const parsed = parseTitle(title);
	if (!parsed.valid) return undefined;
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

export function planLabels(title: string, attached: readonly string[]): LabelPlan {
	const desired = derivedLabel(title);
	const present = new Set(attached);
	return {
		desired,
		add: desired !== undefined && !present.has(desired) ? [desired] : [],
		remove: DERIVED_LABELS.filter((label) => label !== desired && present.has(label))
	};
}
