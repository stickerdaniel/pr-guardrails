import { runGuardrails } from './main';

process.exit(await runGuardrails({ env: process.env, fetch, print: (line) => console.log(line) }));
