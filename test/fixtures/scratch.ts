import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

export default function setup() {
	const directory = mkdtempSync(path.join(tmpdir(), 'pr-guardrails-'));
	process.env.TMPDIR = directory;
	return () => rmSync(directory, { recursive: true, force: true });
}
