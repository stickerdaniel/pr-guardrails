import { defineConfig } from 'vitest/config';

export default defineConfig({ test: { include: ['test/**/*.test.ts'], globalSetup: 'test/fixtures/scratch.ts', testTimeout: 30_000 } });
