import fs from 'node:fs/promises'
import path from 'node:path'

import * as Compress from '../utils/compress.js'
import { createLogger } from '../utils/logger.js'
import { normalisePath } from '../utils/path.js'

import type { BuildManifest, CspConfig } from '../types.js'
import type { HttpException } from './navigation/http-exception.js'
import * as Config from '../config.js'
import * as Manifest from '../manifest.js'
import { loadClientAssetManifest, loadClientAssetsByRoute } from './client-css.js'
import { buildPolicy } from './csp.js'
import { hashInlineAssets } from './hash-inline-assets.js'
import * as Prerender from './prerender.js'

const logger = createLogger('build')
const CSP_HEADER_SIZE_LIMIT = 8 * 1024

type App = Parameters<typeof Prerender.run>[0]

/**
 * Imports the server bundle `postbuild` prerenders with.
 */
export type PrerenderImport = () => Promise<{ default: App }>

export type PostbuildOptions = {
	csp?: CspConfig
	load?: PrerenderImport
	/**
	 * Directory containing the built RSC bundle and its Vite asset manifest.
	 * Defaults to `<outDir>/rsc`.
	 */
	rscDir?: string
	/**
	 * Client reference keys for each route, collected from the RSC bundle.
	 */
	routeReferences?: Record<string, string[]>
}

/**
 * Prerender `full` and `ppr` routes, write their artifacts, collect inline CSP
 * hashes, and write the runtime manifest.
 *
 * @param cwd - Project root. Defaults to the current working directory.
 * @param options - Optional CSP config and RSC bundle loader.
 */
export async function postbuild(
	cwd: string = process.cwd(),
	options: PostbuildOptions = {},
) {
	const { csp, load: customLoad, rscDir: configuredRscDir, routeReferences } = options
	const manifestPath = path.join(cwd, Config.GENERATED_DIR, 'build.json')

	let manifest: BuildManifest

	try {
		const raw = await fs.readFile(manifestPath, 'utf-8')
		manifest = JSON.parse(raw)
	} catch (err) {
		logger.error('Failed to read the build manifest', err)
		throw err
	}

	const outDir = path.resolve(cwd, Config.OUT_DIR)
	const rscDir = path.resolve(cwd, configuredRscDir ?? path.join(Config.OUT_DIR, 'rsc'))
	const clientAssetManifest = await loadClientAssetManifest(outDir, rscDir)
	const clientAssetsByRoute = loadClientAssetsByRoute(
		routeReferences ?? {},
		clientAssetManifest,
	)
	const clientCssByRoute: Record<string, string[]> = {}
	const clientJsByRoute: Record<string, string[]> = {}

	for (const [route, assets] of Object.entries(clientAssetsByRoute ?? {})) {
		clientCssByRoute[route] = assets.css
		clientJsByRoute[route] = assets.js
	}

	const preloadClientJs =
		manifest.preloadClientChunks === false ? undefined : clientJsByRoute
	const artifactRoot = Prerender.getArtifactRootPath(outDir)
	const staticRoot = path.join(outDir, 'static')
	const staticMode = manifest.trailingSlash === 'always' ? 'always' : 'never'

	// clear old prerender artifacts and static output so routes that have
	// switched modes do not keep stale files from a previous build
	await Promise.all([
		fs.rm(artifactRoot, { recursive: true, force: true }),
		fs.rm(staticRoot, { recursive: true, force: true }),
	])

	const artifactManifest: Prerender.ArtifactManifest = {}
	const errorManifest: Prerender.ErrorArtifactManifest = {}

	if (manifest.prerenderRoutes.length > 0) {
		const concurrency = Prerender.getConcurrency()
		const pendingWrites = new Set<Promise<void>>()

		logger.info(
			`Prerendering ${manifest.prerenderRoutes.length} routes (concurrency: ${concurrency})`,
		)

		// the generated RSC entry loads the runtime manifest when it is imported.
		// Publish the route CSS plan first so prerendering uses the same lookup
		// as a normal request. The final manifest replaces this partial
		// one below.
		const preliminaryManifestPath = Manifest.getManifestPath(outDir)

		await fs.mkdir(path.dirname(preliminaryManifestPath), { recursive: true })
		await fs.writeFile(
			preliminaryManifestPath,
			JSON.stringify({
				artifacts: {},
				clientCssByRoute,
				...(preloadClientJs === undefined ? {} : { clientJsByRoute: preloadClientJs }),
			}),
		)

		const entry = path.join(rscDir, 'index.js')
		const load = customLoad ?? (() => import(/* @vite-ignore */ entry))

		const { default: app } = await load()

		async function enqueueWrite(task: () => Promise<void>) {
			const write = task().finally(() => {
				pendingWrites.delete(write)
			})

			pendingWrites.add(write)

			if (pendingWrites.size >= concurrency) {
				await Promise.race(pendingWrites)
			}
		}

		for await (const result of Prerender.run(app, manifest.prerenderRoutes, {
			base: manifest.base,
			concurrency,
			origin: manifest.url,
		})) {
			const route = result.route

			if ('error' in result) {
				logger.error(
					`Failed to prerender ${route}: ${result.error} ` +
						'(usually unresolved async work, such as an external fetch or dynamic rendering in full mode)',
				)
				continue
			}

			if ('status' in result) {
				logger.warn(`Skipped ${route}: status ${result.status}`)
				continue
			}

			const artifact = result.artifact
			const artifactDir = Prerender.getArtifactPath(outDir, route)
			const html = artifact.html

			const csp = hashInlineAssets(html)
			const hashes = csp.script.length > 0 || csp.style.length > 0 ? { csp } : {}

			await enqueueWrite(async () => {
				try {
					if (artifact.mode === 'ppr') {
						await fs.mkdir(artifactDir, { recursive: true })

						const writes: Promise<void>[] = [
							fs.writeFile(path.join(artifactDir, 'prelude.html'), html),
							fs.writeFile(
								path.join(artifactDir, 'metadata.json'),
								JSON.stringify({
									schema: artifact.schema,
									route: artifact.route,
									createdAt: artifact.createdAt,
									mode: artifact.mode,
								}),
							),
						]

						if (artifact.shell !== undefined) {
							writes.push(
								fs.writeFile(path.join(artifactDir, 'shell.rsc'), artifact.shell),
							)
						}

						if (artifact.page !== undefined) {
							writes.push(fs.writeFile(path.join(artifactDir, 'page.rsc'), artifact.page))
						}

						if (artifact.postponed !== undefined) {
							writes.push(
								fs.writeFile(
									path.join(artifactDir, 'postponed.json'),
									JSON.stringify(artifact.postponed),
								),
							)
						}

						await Promise.all(writes)

						const files: Prerender.File[] = ['metadata', 'prelude']

						if (artifact.shell !== undefined) files.push('shell')
						if (artifact.page !== undefined) files.push('page')
						if (artifact.postponed !== undefined) files.push('postponed')

						artifactManifest[route] = {
							mode: artifact.mode,
							files,
							...hashes,
						}

						logger.success(`${route} (ppr)`)
						return
					}

					// full prerenders are emitted at their real route path so a static
					// asset host can serve them directly, without invoking the server
					const staticPath = path.join(
						staticRoot,
						Prerender.staticRoutePath(route, staticMode),
					)

					await fs.mkdir(path.dirname(staticPath), { recursive: true })
					await fs.writeFile(staticPath, html)

					// emit the RSC payload next to the HTML so every runtime can answer
					// a client navigation with the same build-time content, not a fresh
					// render. static hosts read it directly; server runtimes serve it
					// from their asset store.
					await fs.writeFile(
						path.join(staticRoot, Prerender.staticRscPath(route, staticMode)),
						await Prerender.getRscPayload(app, route, {
							origin: manifest.url,
							base: manifest.base,
						}),
					)

					artifactManifest[route] = {
						mode: artifact.mode,
						files: ['html'],
						...hashes,
					}

					logger.success(`${route} (full)`)
				} catch (err) {
					logger.error(
						`Failed to write prerender artifacts for ${route}: ${err} ` +
							'(usually unresolved async work, such as an external fetch or dynamic rendering in full mode)',
					)
				}
			})
		}

		await Promise.all(pendingWrites)

		const errorRoute = manifest.prerenderRoutes.includes('/')
			? '/'
			: manifest.prerenderRoutes[0]

		// global error documents are only useful to a static host
		if (manifest.adapter === 'static' && errorRoute) {
			const errorStatuses: HttpException.StatusCode[] = [401, 403, 404, 500]

			for (const status of errorStatuses) {
				const result = await Prerender.get(app, errorRoute, {
					base: manifest.base,
					origin: manifest.url,
					errorStatus: status,
				})

				if ('error' in result || 'status' in result) {
					logger.warn(`Skipped ${status} error document: ${result.route}`)
					continue
				}

				const artifact = result.artifact

				if (artifact.mode !== 'full') {
					logger.warn(`Skipped ${status} error document: not fully prerenderable`)
					continue
				}

				const hashes = hashInlineAssets(artifact.html)
				const csp =
					hashes.script.length > 0 || hashes.style.length > 0 ? { csp: hashes } : {}

				const htmlPath = Prerender.errorStaticPath(status, staticMode)
				const rscPath = Prerender.errorRscPath(status, staticMode)

				await fs.mkdir(path.dirname(path.join(staticRoot, htmlPath)), {
					recursive: true,
				})

				await fs.writeFile(path.join(staticRoot, htmlPath), artifact.html)

				const rsc = await Prerender.getRscPayload(app, errorRoute, {
					base: manifest.base,
					origin: manifest.url,
					errorStatus: status,
				})

				await fs.writeFile(path.join(staticRoot, rscPath), rsc)

				if (status === 404 && htmlPath !== '404.html') {
					await fs.writeFile(path.join(staticRoot, '404.html'), artifact.html)
				}

				errorManifest[status] = {
					mode: 'full',
					files: ['html'],
					...csp,
				}

				logger.success(`${status} (full error)`)
			}
		}
	}

	if (csp) {
		const scriptSources = ['script-src-elem', 'script-src', 'default-src']
			.map(
				name =>
					Object.entries(csp.directives).find(([key]) => key.toLowerCase() === name)?.[1],
			)
			.find(Boolean)
		const hasStrictDynamic = scriptSources?.some(
			value => value.trim().toLowerCase().replace(/^'|'$/g, '') === 'strict-dynamic',
		)
		const hasFullPrerender = Object.values(artifactManifest).some(
			artifact => artifact.mode === 'full',
		)

		if (hasFullPrerender && hasStrictDynamic) {
			logger.warn(
				`CSP: 'strict-dynamic' is set, but this build has full prerendered routes. Full pages use hashed bootstrap scripts, which cannot load their dynamic imports under 'strict-dynamic'. Use 'self' for those routes, or make them dynamic or PPR`,
			)
		}

		const styleHashes = [
			...new Set(
				Object.values(artifactManifest).flatMap(artifact => artifact.csp?.style ?? []),
			),
		]

		let largestRoute = ''
		let largestSize = 0

		for (const [route, artifact] of Object.entries(artifactManifest)) {
			const policy = buildPolicy(csp.directives, {
				nonce: artifact.mode === 'ppr' ? 'x'.repeat(36) : undefined,
				hashes: {
					script: artifact.csp?.script ?? [],
					style: styleHashes,
				},
			})

			if (policy.length > largestSize) {
				largestRoute = route
				largestSize = policy.length
			}
		}

		if (largestSize > CSP_HEADER_SIZE_LIMIT) {
			logger.warn(
				`CSP: the header for ${largestRoute} is about ${largestSize} bytes. ${CSP_HEADER_SIZE_LIMIT} bytes is a conservative warning threshold. Check the response-header limit of your server or proxy, and reduce prerendered style hashes or raise that limit if needed`,
			)
		}
	}

	await fs.mkdir(artifactRoot, { recursive: true })

	// generated files served at the root: written to the output root (for the
	// asset layer) and into the client output (for the Node server), then listed
	// as public files so every runtime serves them
	const generatedPublicFiles: string[] = []

	if (manifest.sitemapRoutes.length > 0 && manifest.url) {
		const origin = manifest.url.replace(/\/$/, '')
		const urls = manifest.sitemapRoutes
			.map(route => `  <url><loc>${origin}${route}</loc></url>`)
			.join('\n')

		const sitemap = [
			'<?xml version="1.0" encoding="UTF-8"?>',
			'<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">',
			urls,
			'</urlset>',
		].join('\n')

		// point robots.txt at the sitemap, unless the app ships its own
		const robots = manifest.publicFiles.some(
			file => file.replace(/^\//, '') === 'robots.txt',
		)
			? null
			: ['User-agent: *', 'Allow: /', '', `Sitemap: ${origin}/sitemap.xml`, ''].join('\n')

		const clientDir = path.join(outDir, 'client')
		await fs.mkdir(clientDir, { recursive: true })

		const writes = [
			fs.writeFile(path.join(outDir, 'sitemap.xml'), sitemap),
			fs.writeFile(path.join(clientDir, 'sitemap.xml'), sitemap),
		]

		generatedPublicFiles.push('/sitemap.xml')
		logger.success(`Generated sitemap with ${manifest.sitemapRoutes.length} URLs`)

		if (robots) {
			writes.push(
				fs.writeFile(path.join(outDir, 'robots.txt'), robots),
				fs.writeFile(path.join(clientDir, 'robots.txt'), robots),
			)

			generatedPublicFiles.push('/robots.txt')
			logger.success('Generated robots.txt')
		}

		await Promise.all(writes)
	}

	const runtimeManifest = {
		artifacts: artifactManifest,
		errors: errorManifest,
		publicFiles: [...manifest.publicFiles, ...generatedPublicFiles],
		csp,
		clientCssByRoute,
		...(preloadClientJs === undefined ? {} : { clientJsByRoute: preloadClientJs }),
		trailingSlash: manifest.trailingSlash,
	}

	await fs.writeFile(Manifest.getManifestPath(outDir), JSON.stringify(runtimeManifest))

	if (manifest.precompress) {
		logger.info('Compressing assets')

		let compressedCount = 0

		for await (const { input, compressed } of Compress.run(outDir, {
			filter: filePath => {
				const relativePath = path.relative(outDir, filePath)

				if (
					relativePath.length === 0 ||
					relativePath.startsWith('..') ||
					path.isAbsolute(relativePath)
				) {
					return false
				}

				const normalisedPath = normalisePath(relativePath)

				// browser-served client assets and static prerendered routes benefit
				// from generic precompression; internal ppr support files are read by
				// the server rather than served raw to browsers
				if (
					normalisedPath.startsWith('client/') ||
					normalisedPath.startsWith('static/')
				) {
					return /\.(js|css|html|svg|json|txt)$/.test(normalisedPath)
				}

				return false
			},
		})) {
			await fs.writeFile(`${input}.br`, compressed)
			logger.debug(`${path.basename(input)}.br`)
			compressedCount += 1
		}

		logger.success(
			compressedCount === 0
				? 'No assets needed compression'
				: `Compressed ${compressedCount} assets`,
		)
	}

	await fs.unlink(manifestPath).catch(() => {})

	logger.success('Build complete')
}
