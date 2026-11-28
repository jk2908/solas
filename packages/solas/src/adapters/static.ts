import fs from 'node:fs/promises'
import path from 'node:path'

import type { Plugin, PluginOption } from 'vite'

import { ErrorCode, SolasError } from '../utils/errors.js'
import { exists } from '../utils/fs.js'

import type { Solas } from '../solas.js'
import type { Adapter } from '../types.js'
import * as Config from '../config.js'
import { buildPolicy, injectMetaTag } from '../internal/csp.js'
import { Features, guards } from '../internal/guards.js'
import { staticRoutePath } from '../internal/prerender.js'
import { loadManifest } from '../manifest.js'

const ROOT_FILES = ['sitemap.xml', 'robots.txt'] as const

/**
 * Static site adapter for Solas.
 *
 * Sets `prerender: 'full'` so every route is rendered to HTML at build time,
 * then merges Solas's output into a single directory any static host can serve:
 * the client assets, the full prerenders (at their route paths) and the
 * generated `sitemap.xml` / `robots.txt`.
 *
 * It installs the guards with no server features supported, so the build warns
 * when the graph contains server actions or `+endpoint` routes, which a static
 * host cannot run. Routes that explicitly opt into `prerender: 'ppr'` also fail
 * the build because a static host cannot serve the request-time patch.
 */
function adapter(options: Solas.StaticAdapterOptions = {}) {
	const cwd = process.cwd()
	const outDir = options.outDir ?? 'build'

	const plugin: Plugin = {
		name: 'solas-static',
		enforce: 'post',
		buildApp: {
			order: 'post',
			async handler() {
				// runs after Solas's own `post` buildApp, so `dist/client`,
				// `dist/static`, the sitemap and robots.txt already exist
				const dist = path.join(cwd, Config.OUT_DIR)
				const target = path.resolve(cwd, outDir)

				await fs.rm(target, { recursive: true, force: true })

				for (const dir of ['client', 'static'] as const) {
					const source = path.join(dist, dir)

					if (await exists(source)) {
						await fs.cp(source, target, { recursive: true })
					}
				}

				for (const file of ROOT_FILES) {
					const source = path.join(dist, file)

					if (await exists(source)) {
						await fs.copyFile(source, path.join(target, file))
					}
				}

				const manifest = await loadManifest()
				if (!manifest) return

				const pprRoutes = Object.entries(manifest.artifacts)
					.filter(([, artifact]) => artifact.mode === 'ppr')
					.map(([route]) => route)

				if (pprRoutes.length > 0) {
					throw new SolasError(
						ErrorCode.BuildFailed,
						`Static adapter cannot serve PPR routes: ${pprRoutes.join(', ')}.`,
						{
							hint: "Remove `export const prerender = 'ppr'` from these routes or use a server adapter.",
						},
					)
				}

				const csp = manifest.csp

				if (!csp) return

				const mode = manifest.trailingSlash === 'always' ? 'always' : 'never'
				const styleHashes = [
					...new Set(
						Object.values(manifest.artifacts).flatMap(
							artifact => artifact.csp?.style ?? [],
						),
					),
				]

				await Promise.all(
					Object.entries(manifest.artifacts).map(async ([route, artifact]) => {
						if (artifact.mode !== 'full') return

						const file = path.join(target, staticRoutePath(route, mode))

						let html: string

						try {
							html = await fs.readFile(file, 'utf-8')
						} catch {
							return
						}

						const policy = buildPolicy(csp.directives, {
							hashes: {
								script: artifact.csp?.script ?? [],
								style: [...new Set([...(artifact.csp?.style ?? []), ...styleHashes])],
							},
						})

						if (!policy) return

						await fs.writeFile(file, injectMetaTag(html, policy))
					}),
				)
			},
		},
	}

	const plugins: PluginOption[] = [guards(Features.None), plugin]

	return { name: 'static', plugins, prerender: 'full' } satisfies Adapter
}

export { adapter as default }
