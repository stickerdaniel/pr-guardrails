import { runGuardrails } from './main';

process.exitCode = await runGuardrails({ env: process.env, fetch, print: (line) => console.log(line) });
