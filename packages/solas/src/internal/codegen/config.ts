import type { Manifest, PluginConfig } from '../../types.js'
import * as Config from '../../config.js'
import { AUTOGEN_MSG, source, toSourceLiteral } from './utils.js'

const DEFAULT_ROUTE_MAP_MAX = 1000

/**
 * Collect the client-visible route modes from the build manifest.
 */
function getRouteModes(manifest: Manifest, filter?: (route: string) => boolean) {
	const routes: Record<string, 'full' | 'ppr' | 'dynamic'> = {}

	for (const [path, group] of Object.entries(manifest)) {
		const entries = Array.isArray(group) ? group : [group]
		const page = entries.find(entry => 'paths' in entry)

		if (!page) continue
		if (filter && !filter(path)) continue

		routes[path] = page.prerender === false ? 'dynamic' : page.prerender
	}

	return routes
}

/**
 * Generates the browser-safe config object.
 */
export function writeBrowserConfig(config: PluginConfig, manifest?: Manifest) {
	const browserConfig = Config.parseBrowserConfig(config)
	const cache = config.router?.cache
	const routeMap = cache?.routeMap
	const routeMapOptions = routeMap && typeof routeMap === 'object' ? routeMap : {}
	const routeMapEnabled = routeMap !== false && cache?.mode !== 'off'
	const routeMapMax = routeMapOptions.max ?? DEFAULT_ROUTE_MAP_MAX

	if (manifest && routeMapEnabled) {
		const routes = getRouteModes(manifest, routeMapOptions.filter)

		if (Object.keys(routes).length <= routeMapMax) browserConfig.routes = routes
	}

	return source`
		${AUTOGEN_MSG}

		import type { BrowserConfig } from '${Config.PKG_NAME}'

		export const config = ${toSourceLiteral(browserConfig)} as const satisfies BrowserConfig
	`
}

/**
 * Generates the code to create an exported config object.
 */
export function writeConfig(config: PluginConfig) {
	// the adapter is build-only (it holds Vite plugins) and must not be serialised
	const { adapter: _adapter, ...runtimeConfig } = config
	const loggerLevel = config.logger?.level
	const importLines = [
		`import type { RuntimeConfig } from '${Config.PKG_NAME}'`,
		loggerLevel ? `import { Logger } from '${Config.PKG_NAME}/utils/logger'` : '',
	]
		.filter(Boolean)
		.join('\n')
	const configStatement = `const config = ${toSourceLiteral(runtimeConfig)} as const satisfies RuntimeConfig`
	const loggerStatement = loggerLevel
		? `Logger.defaultLevel = ${toSourceLiteral(loggerLevel)}`
		: ''

	return source`
		${AUTOGEN_MSG}

		${importLines}

		${configStatement}
		${loggerStatement}

		export { config }
	`
}
