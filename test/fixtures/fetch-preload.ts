import { readFileSync } from 'node:fs';

const document = readFileSync(process.env.GUARDRAILS_TEST_PULL_REQUEST ?? '', 'utf8');

globalThis.fetch = Object.assign(
	async (input: string | URL | Request) => {
		const url = new URL(input instanceof Request ? input.url : input);
		const found = url.origin === 'https://api.github.com' && /^\/repos\/[^/]+\/[^/]+\/pulls\/\d+$/u.test(url.pathname);
		return new Response(found ? document : '{"message":"Not Found"}', {
			status: found ? 200 : 404,
			headers: { 'content-type': 'application/json; charset=utf-8' }
		});
	},
	{ preconnect: fetch.preconnect }
);
