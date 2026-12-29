import { appendFileSync, readFileSync } from 'node:fs';
import { setTimeout } from 'node:timers/promises';

const file = process.env.GUARDRAILS_TEST_ROUTES ?? '';
const routes: Record<string, unknown> = JSON.parse(readFileSync(file, 'utf8'));

globalThis.fetch = async (input, init) => {
	const url = new URL(input instanceof Request ? input.url : input);
	const route = `${init?.method ?? 'GET'} ${url.pathname}`;
	const found =
		url.origin === 'https://api.github.com' &&
		new Headers(init?.headers).get('authorization') === 'Bearer ghs_job' &&
		route in routes;
	await setTimeout(20);
	appendFileSync(`${file}.answered`, `${route}\n`);
	return new Response(JSON.stringify(found ? routes[route] : { message: 'Not Found' }), {
		status: found ? 200 : 404,
		headers: { 'content-type': 'application/json; charset=utf-8' }
	});
};
