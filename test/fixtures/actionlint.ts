import { spawnSync } from 'node:child_process';

export const ACTIONLINT =
	process.env.ACTIONLINT ?? spawnSync('sh', ['-c', 'command -v actionlint'], { encoding: 'utf8' }).stdout.trim();
