import {fileURLToPath} from 'url'
import {defineConfig} from 'vitest/config'

// Unit tests for the DOM-free parts (FluidNC parsing, kinematics, LED layout).
// Kept separate from vite.config.ts so the PWA / Monaco plugins stay out of
// the test run.
export default defineConfig({
	resolve: {
		alias: [
			{
				find: '@',
				replacement: fileURLToPath(new URL('./src', import.meta.url)),
			},
			{
				find: 'detent-dial',
				replacement: fileURLToPath(
					new URL(
						'./dev_modules/detent-dial/web/src/lib/index.ts',
						import.meta.url
					)
				),
			},
			{
				find: 'ws-fanout',
				replacement: fileURLToPath(
					new URL('./dev_modules/ws-fanout/sender/src', import.meta.url)
				),
			},
		],
	},
	test: {
		include: ['src/**/*.test.ts'],
		// linearly 0.39's ES build imports its files without extensions, which
		// Node refuses; vite resolves them when it bundles the package itself.
		server: {deps: {inline: ['linearly']}},
	},
})
