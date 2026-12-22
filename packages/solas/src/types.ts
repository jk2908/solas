import type { PluginOption, ResolvedConfig } from 'vite'

import { ExportReader } from './utils/export-reader.js'

import type * as BrowserRouter from './internal/browser-router/shared.js'
import type { HttpRouter } from './internal/http-router/router.js'
import type { Metadata } from './internal/metadata.js'
import type { HttpException } from './internal/navigation/http-exception.js'
import type { PrerenderImport } from './internal/postbuild.js'
import * as Config from './config.js'
import * as Build from './internal/build.js'

export type LogLevel = (typeof Config.LOG_LEVELS)[number]

export type Origin = `http://${string}` | `https://${string}`

/**
 * Response headers to add to every response Solas serves. A function form
 * receives the request, for headers that depend on it (for example a
 * per-request CSP nonce).
 */
export type HeaderEntries = Record<string, string>
export type HeadersInput =
	| HeaderEntries
	| ((req: Request) => HeaderEntries | Promise<HeaderEntries>)

/**
 * CSP directives. Keywords use CSP's single quotes inside the string, for
 * example `"'self'"`. Scheme sources such as `data:` stay unquoted. Bare
 * keywords such as `self` and `none` are also accepted.
 */
export type CspDirectives = Record<string, readonly string[]>

/**
 * Structured CSP configuration. Solas uses nonces for dynamic responses,
 * hashes for prerendered responses, and both for PPR.
 */
export type CspConfig = {
	directives: CspDirectives
}

/**
 * A platform deployment adapter. Solas registers `plugins` alongside its own,
 * so adapters are configured here instead of being spread into the Vite plugins
 * array.
 */
export type Adapter = {
	name: string
	plugins: PluginOption[]
	/**
	 * Prerender mode the platform requires, which overrides the `solas()`
	 * option. A static host has no server, so it needs `'full'`.
	 */
	prerender?: Route.PrerenderMode | false
	postbuild?: (
		config: ResolvedConfig,
	) => PrerenderImport | undefined | Promise<PrerenderImport | undefined>
}

/**
 * Framework security defaults and overrides.
 */
export type SecurityConfig = {
	/**
	 * Apply default security response headers. Defaults to true.
	 */
	headers?: boolean
	/**
	 * Maximum request body size in bytes. Defaults to 1 MiB; set to
	 * `Number.POSITIVE_INFINITY` to disable the limit.
	 */
	bodyLimitBytes?: number
	/**
	 * Request timeout in milliseconds. Defaults to 30 seconds; set to
	 * `Number.POSITIVE_INFINITY` to disable the timeout.
	 */
	requestTimeoutMs?: number
}

/**
 * Handles or observes an endpoint failure.
 */
export type EndpointErrorHandler = (
	error: unknown,
	request: Request,
) => Response | void | Promise<Response | void>

export type RouterCacheMode = 'all' | 'prerendered' | 'full-only' | 'off'

/**
 * Controls the generated client route-mode map.
 */
export type RouteMapConfig =
	| boolean
	| {
			/**
			 * Maximum number of routes included in the client route-mode map.
			 * Larger route graphs omit the map and fall back to request-time
			 * route detection. Defaults to 1000.
			 */
			max?: number
			/**
			 * Optional filter for routes included in the client route-mode map.
			 * Receives the route pattern, not a concrete path.
			 */
			filter?: (route: string) => boolean
	  }

export type RouterConfig = {
	cache?: {
		/**
		 * Selects which client payloads are kept in the client cache.
		 *
		 * - `all`: full payloads, PPR shells, PPR page artifacts, request-time
		 *   PPR patches, static layouts, and dynamic route payloads.
		 * - `prerendered`: full payloads, PPR shells, PPR page artifacts, and
		 *   static layouts.
		 * - `full-only`: fully prerendered payloads only.
		 * - `off`: no client payload caching or prefetching.
		 *
		 * Defaults to `prerendered` in production and `off` in development.
		 */
		mode?: RouterCacheMode
		/**
		 * Maximum bytes retained by the client route cache. Defaults to 8 MiB.
		 */
		maxBytes?: number
		/**
		 * How long non-prerendered route payloads stay cached. Defaults to 60 seconds.
		 */
		ttl?: number
		/**
		 * Maximum number of independently cached layout nodes. Defaults to 100.
		 */
		maxLayoutEntries?: number
		/**
		 * Control the generated client route-mode map.
		 *
		 * `true` includes the map, `false` omits it, and an object configures
		 * filtering and the maximum number of routes. The map is always omitted
		 * when the cache mode is `off`.
		 */
		routeMap?: RouteMapConfig
	}
}

type PluginConfigBase = {
	precompress?: boolean
	preloadClientChunks?: boolean
	prerender?: Route.PrerenderMode | false
	metadata?: Metadata.Item
	trailingSlash?: (typeof Config.TRAILING_SLASH_MODES)[number]
	trustedOrigins?: readonly string[]
	headers?: HeadersInput
	csp?: CspConfig
	security?: SecurityConfig
	onEndpointError?: EndpointErrorHandler
	adapter?: Adapter
	router?: RouterConfig
	readonly logger?: {
		level?: LogLevel
	}
}

export type PluginConfig = PluginConfigBase & {
	url?: string
	sitemap?:
		| boolean
		| {
				routes: (existing: string[]) => string[] | Promise<string[]>
		  }
}

export type ConfiguredPluginConfig = PluginConfig

/**
 * The client-safe subset of plugin configuration bundled into the browser.
 */
export type BrowserConfig = {
	router?: RouterConfig
	/**
	 * Build-time route modes used to skip prefetches that a cache mode cannot retain.
	 */
	routes?: Record<string, Route.PrerenderMode | 'dynamic'>
}

export type RuntimeConfig = PluginConfig & {
	precompress: NonNullable<PluginConfig['precompress']>
	trailingSlash: NonNullable<PluginConfig['trailingSlash']>
	trustedOrigins: NonNullable<PluginConfig['trustedOrigins']>
}

export type BuildContext = {
	prerenderRoutes: Set<string>
	/**
	 * A platform-required mode that route exports cannot override.
	 */
	prerenderMode?: Route.PrerenderMode | false
	knownRoutes: Set<string>
	routeModulePaths?: Record<string, RoutePaths>
	exportReader: ExportReader
	command?: 'build' | 'serve'
}

export type Segment = {
	__id: string
	__path: string
	__params: string[]
	__kind: typeof Build.EntryKind.PAGE
	__depth: number
	method: 'get'
	paths: {
		layouts: (string | null)[]
		'401s': (string | null)[]
		'403s': (string | null)[]
		'404s': (string | null)[]
		'500s': (string | null)[]
		loaders: (string | null)[]
		middlewares: (string | null)[]
		page?: string | null
	}
	error?: HttpException | Error
	prerender: Route.PrerenderMode | false
	dynamic: boolean
	wildcard: boolean
}

export type RoutePaths = Segment['paths']

export type Endpoint = {
	__id: string
	__path: string
	__params: string[]
	__kind: typeof Build.EntryKind.ENDPOINT
	method: Lowercase<HttpMethod>
	middlewares: (string | null)[]
}

export type ManifestEntry = Segment | Endpoint
export type ManifestEntryGroup = ManifestEntry | [ManifestEntry, ...ManifestEntry[]]

export type Manifest = Awaited<
	ReturnType<typeof Build.Finder.prototype.process>
>['manifest']

export type View<TProps> =
	| React.ComponentType<TProps>
	| React.LazyExoticComponent<React.ComponentType<TProps>>

export type StaticImport = Record<string, unknown>
export type DynamicImport<T = Record<string, unknown>> = () => Promise<T>

export type MapEntry = {
	shell?: StaticImport
	page?: DynamicImport
	layouts?: readonly (DynamicImport | null)[]
	'401s'?: readonly (DynamicImport | null)[]
	'403s'?: readonly (DynamicImport | null)[]
	'404s'?: readonly (DynamicImport | null)[]
	'500s'?: readonly (DynamicImport | null)[]
	loaders?: readonly (DynamicImport | null)[]
	middlewares?: readonly (HttpRouter.Middleware | null)[]
	endpoint?: (req?: Request) => unknown
}

export type ImportMap = Record<string, MapEntry>

export type HttpMethod = 'GET' | 'HEAD' | 'POST' | 'PUT' | 'DELETE' | 'PATCH' | 'OPTIONS'

export type Primitive = string | number | boolean | bigint | symbol | null | undefined

export type LooseNumber<T extends number> = T | (number & {})

export type BuildManifest = {
	base: string
	publicFiles: string[]
	prerenderRoutes: string[]
	sitemapRoutes: string[]
	precompress: boolean
	preloadClientChunks: boolean
	trailingSlash: (typeof Config.TRAILING_SLASH_MODES)[number]
	url?: string
	adapter?: string
}

export namespace Route {
	type ParamsOf<TRoute> = TRoute extends {
		params?: infer TParams extends BrowserRouter.Params
	}
		? TParams
		: never

	type ErrorPropsOf<TError> = [TError] extends [never] ? {} : { error?: TError }

	export type Params<TRoute> = ParamsOf<TRoute>

	export type Metadata<TRoute = { params?: BrowserRouter.Params }, TError = never> =
		| Metadata.Item
		| ((
				input: Metadata.Input<ParamsOf<TRoute>, TError>,
		  ) => Promise<Metadata.Item> | Metadata.Item)

	export type StaticParams<TRoute> = [ParamsOf<TRoute>] extends [never]
		? never
		: () => readonly ParamsOf<TRoute>[] | Promise<readonly ParamsOf<TRoute>[]>

	export type Props<TRoute, TError = never> = ([ParamsOf<TRoute>] extends [never]
		? { params?: never }
		: { params: ParamsOf<TRoute> }) &
		ErrorPropsOf<TError>

	export type PrerenderMode = (typeof Config.PRERENDER_MODES)[number]
}
