import fsSync from 'node:fs'
import fs from 'node:fs/promises'
import path from 'node:path'

import {
	createRunnableDevEnvironment,
	resolveConfig,
	type PluginOption,
	type ResolvedConfig,
	type RunnableDevEnvironment,
	type UserConfig,
	type ViteDevServer,
} from 'vite'

import rsc, { getPluginApi } from '@vitejs/plugin-rsc'

import { ErrorCode, SolasError } from './utils/errors.js'
import { ExportReader } from './utils/export-reader.js'
import { Logger, createLogger } from './utils/logger.js'
import { normalisePath } from './utils/path.js'
import { debounce } from './utils/time.js'

import type {
	BuildContext,
	ConfiguredPluginConfig,
	Endpoint,
	Origin,
	PluginConfig,
} from './types.js'
import * as Config from './config.js'
import * as Build from './internal/build.js'
import {
	collectDevClientCss,
	collectRouteClientReferences,
} from './internal/client-css.js'
import { writeBrowserConfig, writeConfig } from './internal/codegen/config.js'
import {
	writeBrowserEntry,
	writeRSCEntry,
	writeSSREntry,
} from './internal/codegen/environments.js'
import { format as formatSource } from './internal/codegen/format.js'
import { writeManifest } from './internal/codegen/manifest.js'
import { writeMaps } from './internal/codegen/maps.js'
import { writeTypes } from './internal/codegen/types.js'
import { postbuild } from './internal/postbuild.js'
import { collect as collectPublicFiles } from './internal/public-files.js'
import { createScanCssStubPlugin } from './internal/scan-css.js'

const DEFAULT_CONFIG = {
	preloadClientChunks: true,
	precompress: false,
	prerender: false,
	trustedOrigins: [],
	trailingSlash: 'never',
} as const satisfies Partial<PluginConfig>

/**
 * Parse a validated url into its canonical origin (scheme and host, without a
 * trailing slash or path).
 */
function normaliseOrigin(value: string | undefined): Origin | undefined {
	if (!value) return

	return new URL(value).origin as Origin
}

function solas(c?: PluginConfig): PluginOption[] {
	const envUrl = process.env.VITE_APP_URL?.toString()
	const validatedConfig = Config.validate(c, envUrl)
	const config: ConfiguredPluginConfig = {
		...DEFAULT_CONFIG,
		...validatedConfig,
		// a platform's required prerender mode wins: a static host, for example,
		// has no server to render PPR or SSR routes
		...(c?.adapter?.prerender !== undefined ? { prerender: c.adapter.prerender } : {}),
	}

	let resolvedUrl = normaliseOrigin(c?.url) ?? normaliseOrigin(envUrl)

	if (config.logger?.level) Logger.defaultLevel = config.logger.level

	const buildLog = createLogger('build')
	const devLog = createLogger('dev')
	const exportReader = new ExportReader()

	const buildContext: BuildContext = {
		prerenderRoutes: new Set<string>(),
		prerenderMode: c?.adapter?.prerender,
		knownRoutes: new Set<string>(),
		exportReader,
	}

	let devClientCssCache: Record<string, string[]> | undefined
	let devServer: ViteDevServer | undefined

	// cache for file contents to avoid unnecessary readFile invocations
	const fileCache = new Map<string, string>()

	async function maybeWrite(filePath: string, content: string) {
		try {
			const cached = fileCache.get(filePath)

			if (cached === content) {
				// if content is unchanged and file exists, skip write
				if (
					await fs
						.access(filePath)
						.then(() => true)
						.catch(() => false)
				)
					return null

				// else, file is missing but cached content is the same as
				// last time we saw it, write it
				await fs.writeFile(filePath, content)
				fileCache.set(filePath, content)

				return path.relative(process.cwd(), filePath)
			}

			const curr = cached ?? (await fs.readFile(filePath, 'utf-8'))
			fileCache.set(filePath, curr)

			// no change, bail
			if (curr === content) return null

			try {
				await fs.writeFile(filePath, content)
				fileCache.set(filePath, content)

				return path.relative(process.cwd(), filePath)
			} catch (err) {
				buildLog.error(`Failed to write ${filePath}`, err)
				return null
			}
		} catch (err) {
			// file doesn't exist, write it
			if (err instanceof Error && 'code' in err && err.code === 'ENOENT') {
				try {
					await fs.writeFile(filePath, content)
					fileCache.set(filePath, content)

					return path.relative(process.cwd(), filePath)
				} catch (err) {
					buildLog.error(`Failed to write ${filePath}`, err)
					return null
				}
			}

			buildLog.error(`Failed to read ${filePath}`, err)

			return null
		}
	}

	async function build() {
		const cwd = process.cwd()
		const routesDir = path.join(cwd, Config.APP_DIR)
		const generatedDir = path.join(cwd, Config.GENERATED_DIR)

		await Promise.all([
			fs.mkdir(routesDir, { recursive: true }),
			fs.mkdir(generatedDir, { recursive: true }),
		])

		const processor = new Build.Finder(buildContext, config)
		const { manifest, prerenderRoutes, knownRoutes, imports, modules } =
			await processor.run()

		buildContext.prerenderRoutes = prerenderRoutes
		buildContext.knownRoutes = knownRoutes
		buildContext.routeModulePaths = Object.fromEntries(
			Object.entries(manifest).flatMap(([route, value]) =>
				(Array.isArray(value) ? value : [value])
					.filter((entry): entry is Exclude<typeof entry, Endpoint> => 'paths' in entry)
					.map(entry => [route, entry.paths]),
			),
		)
		devClientCssCache = undefined

		const files: [string, string][] = [
			['config.ts', writeConfig(config)],
			['browser-config.ts', writeBrowserConfig(config, manifest)],
			['manifest.ts', writeManifest(manifest)],
			['maps.ts', writeMaps(imports, modules)],
			[`${Config.SLUG}.d.ts`, writeTypes(manifest)],
			[Config.ENTRY_RSC, writeRSCEntry(config)],
			[Config.ENTRY_SSR, writeSSREntry()],
			[Config.ENTRY_BROWSER, writeBrowserEntry()],
		]

		// remove generated files no longer emitted by the current codegen, so
		// old artifacts don't linger and break module resolution. keep
		// closeBundle's build.json, which lives in the same directory
		const currentFiles = new Set(files.map(([file]) => file))
		const existing = await fs
			.readdir(generatedDir, { withFileTypes: true })
			.catch(() => [])
		await Promise.all(
			existing
				.filter(
					entry =>
						entry.isFile() &&
						entry.name !== 'build.json' &&
						!currentFiles.has(entry.name),
				)
				.map(entry => fs.rm(path.join(generatedDir, entry.name), { force: true })),
		)

		const writes = await Promise.all(
			files.map(async ([file, content]) => {
				const formatted = await formatSource(file, content)

				return maybeWrite(path.join(generatedDir, file), formatted)
			}),
		)

		const changed = writes.filter(n => n !== null)
		// early return if nothing has changed
		if (!changed.length) return

		return changed
	}

	let rebuildRunning = false
	let rebuildQueued = false
	let rebuildReason = 'change'

	// normalise all watcher paths to forward slashes so path checks behave the
	// same on Windows and POSIX
	const WATCH_CWD = normalisePath(process.cwd())
	const WATCH_APP_ROOT = `${WATCH_CWD}/${Config.APP_DIR}/`

	// convert watcher paths to a consistent slash format before comparing them
	const normaliseWatchPath = normalisePath

	// resolve relative watcher paths against the project root so prefix checks are reliable
	const toAbsoluteWatchPath = (p: string) =>
		normaliseWatchPath(path.isAbsolute(p) ? p : path.join(WATCH_CWD, p))

	// only route changes inside the app directory should trigger a rebuild
	const inAppDir = (p: string) => toAbsoluteWatchPath(p).startsWith(WATCH_APP_ROOT)

	const rebuild = debounce((event: string, p: string) => {
		const queue = () => {
			void (async () => {
				// collapse bursts of file events into one active rebuild plus a single
				// queued rerun when changes land mid-build
				if (rebuildRunning) {
					rebuildQueued = true
					return
				}

				rebuildRunning = true

				do {
					rebuildQueued = false

					try {
						const changed = await build()

						if (changed) devLog.success(`Route graph rebuilt (${rebuildReason})`)
					} catch (err) {
						devLog.error('Route rebuild failed', err)
					}
				} while (rebuildQueued)
				rebuildRunning = false
			})()
		}

		// ignore anything outside the app dir
		if (!inAppDir(p)) return

		const file = toAbsoluteWatchPath(p)

		// directory adds/removals can change route structure immediately
		if (event === 'addDir' || event === 'unlinkDir') {
			rebuildReason = `${event}: ${path.relative(WATCH_CWD, file)}`
			queue()
			return
		}

		// non-route files do not affect generated route artifacts
		if (!Config.ROUTE_FILE_RE.test(file)) return

		// content changes only matter for route graph when endpoint verbs change
		if (event === 'change' && !Config.ENDPOINT_FILE_RE.test(file)) return

		rebuildReason = `${event}: ${path.relative(WATCH_CWD, file)}`
		queue()
	}, 75)

	let resolvedViteConfig: ResolvedConfig | null = null
	let scanEnvironment: RunnableDevEnvironment | null = null

	// route modules are executed at build time to read `prerender` flags and call
	// `params()`
	async function getScanEnvironment() {
		if (scanEnvironment) return scanEnvironment
		if (!resolvedViteConfig) {
			throw new SolasError(
				ErrorCode.ViteConfigUnresolved,
				'the Vite config has not been resolved yet',
			)
		}

		const scanConfig = await resolveConfig(
			{
				configFile: resolvedViteConfig.configFile ?? undefined,
				root: resolvedViteConfig.root,
				mode: resolvedViteConfig.mode,
				plugins: [createScanCssStubPlugin()],
			},
			'serve',
		)

		const environment = createRunnableDevEnvironment('ssr', scanConfig, {
			hot: false,
			// Vite 8 enables full bundle mode (Rolldown) by default, which is only
			// supported for the client environment. The scan environment is a
			// plain per-module dev environment used to execute route files,
			// so opt out
			options: { isBundled: false },
		})

		await environment.init()
		scanEnvironment = environment

		return environment
	}

	const plugin = {
		name: Config.NAME,
		async config(
			viteConfig: UserConfig,
			env?: { command: 'build' | 'serve'; mode: string },
		) {
			const pkg = JSON.parse(
				fsSync.readFileSync(new URL('../package.json', import.meta.url), 'utf-8'),
			)

			if (typeof pkg.name !== 'string' || pkg.name.length === 0) {
				throw new SolasError(
					ErrorCode.PackageNameMissing,
					`the ${Config.NAME} package is missing its name`,
				)
			}

			if (typeof pkg.version !== 'string' || pkg.version.length === 0) {
				throw new SolasError(
					ErrorCode.PackageVersionMissing,
					`the ${Config.NAME} package is missing its version`,
				)
			}

			viteConfig.build ??= {}
			viteConfig.build.outDir = Config.OUT_DIR
			// keep framework files under one reserved url prefix
			viteConfig.build.assetsDir = Config.ASSETS_DIR
			viteConfig.build.emptyOutDir = true
			// let users move the source public folder if they want
			viteConfig.publicDir ??= Config.PUBLIC_DIR

			viteConfig.server ??= {}
			viteConfig.server.port ??= 8787

			// build output can be large and is rewritten during a session; keep it
			// out of the watcher so route-change filtering does not process it.
			// `.solas` stays watched on purpose: Vite needs those generated-file
			// events to reload the route graph during dev
			viteConfig.server.watch ??= {}

			const watchIgnored = viteConfig.server.watch.ignored

			viteConfig.server.watch.ignored = [
				...(Array.isArray(watchIgnored)
					? watchIgnored
					: watchIgnored
						? [watchIgnored]
						: []),
				`**/${Config.OUT_DIR}/**`,
			]

			// derive the public url from vite's dev server settings when no
			// origin was set explicitly via the url option or VITE_APP_URL
			if (resolvedUrl === undefined) {
				const { host, port } = viteConfig.server
				const hostname =
					typeof host === 'string' && host.length > 0 && host !== '0.0.0.0'
						? host
						: 'localhost'

				resolvedUrl = `http://${hostname}:${port}` as Origin
			}

			viteConfig.define ??= {}
			viteConfig.define['import.meta.env.VITE_APP_URL'] = JSON.stringify(resolvedUrl)
			viteConfig.define['import.meta.env.SOLAS_VERSION'] = JSON.stringify(pkg.version)
			viteConfig.define['import.meta.env.SOLAS_ADAPTER'] = JSON.stringify(
				config.adapter?.name ?? '',
			)

			// production builds can drop the development React branches and ship
			// minified server bundles; dev keeps readable output and HMR
			if (env?.command === 'build') {
				viteConfig.define['process.env.NODE_ENV'] = JSON.stringify(env.mode)
				viteConfig.build.minify ??= true
			}

			viteConfig.optimizeDeps ??= {}
			viteConfig.optimizeDeps.exclude = [
				...new Set([
					...(viteConfig.optimizeDeps.exclude ?? []),
					pkg.name,
					`${pkg.name}/env/browser`,
					`${pkg.name}/router`,
				]),
			]

			viteConfig.resolve ??= {}
			viteConfig.resolve.alias = Array.isArray(viteConfig.resolve.alias)
				? [
						...viteConfig.resolve.alias,
						{
							find: '.solas',
							replacement: path.resolve(process.cwd(), Config.GENERATED_DIR),
						},
					]
				: {
						...viteConfig.resolve.alias,
						'.solas': path.resolve(process.cwd(), Config.GENERATED_DIR),
					}
		},
		configResolved(resolvedConfig: ResolvedConfig) {
			resolvedViteConfig = resolvedConfig
			buildContext.command = resolvedConfig.command
		},
		configureServer(server: ViteDevServer) {
			devServer = server
			devLog.info(`Watching for changes in ./${Config.APP_DIR}`)

			server.watcher
				.on('add', (p: string) => rebuild('add', p))
				.on('change', (p: string) => rebuild('change', p))
				.on('unlink', (p: string) => rebuild('unlink', p))
				.on('addDir', (p: string) => rebuild('addDir', p))
				.on('unlinkDir', (p: string) => rebuild('unlinkDir', p))
		},
		resolveId(source: string) {
			if (source === 'virtual:solas-dev-client-css') return `\0${source}`
		},
		async load(id: string) {
			if (id !== '\0virtual:solas-dev-client-css') return

			if (!resolvedViteConfig || resolvedViteConfig.command !== 'serve' || !devServer) {
				return 'export const clientCssByRoute = {}'
			}

			devClientCssCache ??= await collectDevClientCss(
				devServer,
				buildContext.routeModulePaths,
				path.join(resolvedViteConfig.root, Config.GENERATED_DIR),
			)

			return `export const clientCssByRoute = ${JSON.stringify(devClientCssCache)}`
		},
		async buildStart() {
			buildLog.info('Building the route graph')

			// attach a module loader for ExportReader.value to execute route modules
			if (buildContext.command === 'build') {
				const environment = await getScanEnvironment()

				buildContext.exportReader.loadModule = (filePath: string) =>
					environment.runner.import(filePath)
			}

			await build()
		},
		async closeBundle() {
			if (scanEnvironment) {
				const environment = scanEnvironment

				scanEnvironment = null
				await environment.close()
			}

			// resolve sitemap routes
			let sitemapRoutes: string[] = []

			if (config.sitemap && resolvedUrl) {
				const auto = [
					...new Set([...buildContext.knownRoutes, ...buildContext.prerenderRoutes]),
				]

				if (typeof config.sitemap === 'object' && config.sitemap.routes) {
					sitemapRoutes = await config.sitemap.routes(auto)
				} else {
					sitemapRoutes = auto
				}
			}

			// write build manifest
			const generatedDir = path.join(process.cwd(), Config.GENERATED_DIR)

			await fs.writeFile(
				path.join(generatedDir, 'build.json'),
				JSON.stringify({
					base: resolvedViteConfig?.base ?? '/',
					publicFiles: await collectPublicFiles(resolvedViteConfig?.publicDir),
					prerenderRoutes: Array.from(buildContext.prerenderRoutes),
					sitemapRoutes,
					preloadClientChunks: config.preloadClientChunks,
					precompress: config.precompress,
					trailingSlash: config.trailingSlash,
					url: resolvedUrl,
					adapter: config.adapter?.name ?? '',
				}),
			)
		},
		buildApp: {
			order: 'post' as const,
			async handler() {
				if (!resolvedViteConfig) {
					throw new SolasError(
						ErrorCode.ViteConfigUnresolved,
						'the Vite config has not been resolved yet',
					)
				}

				const load = await config.adapter?.postbuild?.(resolvedViteConfig)
				const pluginApi = getPluginApi(resolvedViteConfig)
				const routeReferences = collectRouteClientReferences(
					buildContext.routeModulePaths,
					pluginApi?.manager.bundles.rsc,
					pluginApi?.manager.clientReferenceMetaMap,
					path.join(resolvedViteConfig.root, Config.GENERATED_DIR),
				)

				await postbuild(resolvedViteConfig.root, {
					csp: config.csp,
					load,
					rscDir: resolvedViteConfig.environments.rsc?.build.outDir,
					routeReferences,
				})
			},
		},
	}

	return [
		plugin,
		rsc({
			entries: {
				rsc: `./${Config.GENERATED_DIR}/${Config.ENTRY_RSC}`,
				ssr: `./${Config.GENERATED_DIR}/${Config.ENTRY_SSR}`,
				client: `./${Config.GENERATED_DIR}/${Config.ENTRY_BROWSER}`,
			},
		}),
		...(config.adapter?.plugins ?? []),
	]
}

export default solas
export { getVersion } from './utils/version.js'
export type { Solas } from './solas.js'
export type * from './types.js'
export { ErrorCode, isSolasError } from './utils/errors.js'
