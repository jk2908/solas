import { ErrorCode, SolasError } from './utils/errors.js'
import { isRecord, isStringArray } from './utils/validation.js'

import type { BrowserConfig, PluginConfig } from './types.js'

export const NAME = 'Solas'
export const SLUG = NAME.toLowerCase()
export const PKG_NAME = `@jk2908/${SLUG}`
export const OUT_DIR = 'dist'
export const APP_DIR = 'app'
export const GENERATED_DIR = `.${SLUG}`
export const ENTRY_RSC = 'entry.rsc.tsx'
export const ENTRY_SSR = 'entry.ssr.tsx'
export const ENTRY_BROWSER = 'entry.browser.tsx'
export const ASSETS_DIR = `_${SLUG}`
export const PUBLIC_DIR = 'public'
export const $ = Symbol(SLUG)
export const REQUEST_META_KEY = '__SOLAS__' as const
export const LOG_LEVELS = ['debug', 'info', 'warn', 'error', 'fatal'] as const
export const PRERENDER_MODES = ['full', 'ppr'] as const
export const PRERENDER_OPTIONS = [...PRERENDER_MODES, false] as const
export const TRAILING_SLASH_MODES = ['always', 'never', 'ignore'] as const
export const ROUTER_CACHE_MODES = ['all', 'prerendered', 'full-only', 'off'] as const
export const RUNTIME_MANIFEST = 'runtime-manifest.json'

/**
 * File extensions accepted for route modules.
 *
 * Components need JSX, so pages, layouts and boundaries only accept `.tsx` and
 * `.jsx`. Endpoints and middleware are plain modules, so they also accept the
 * ESM TypeScript and JavaScript extensions `.mts` and `.mjs`.
 *
 * `.cts` and `.cjs` are deliberately excluded: Vite's dev module runner treats
 * them as ESM, so a CommonJS route module fails with `exports is not defined`.
 */
export const PAGE_EXTENSIONS = ['tsx', 'jsx'] as const
export const API_EXTENSIONS = ['ts', 'js', 'mts', 'mjs'] as const

export const ROUTE_EXTENSIONS = [...PAGE_EXTENSIONS, ...API_EXTENSIONS] as const

const PAGE_PATTERN = PAGE_EXTENSIONS.join('|')
const API_PATTERN = API_EXTENSIONS.join('|')
const ROUTE_PATTERN = ROUTE_EXTENSIONS.join('|')

/**
 * Matches any route file the watcher should rebuild the graph for.
 */
export const ROUTE_FILE_RE = new RegExp(
	`/\\+(layout|page|401|403|404|500|loading|middleware|endpoint)\\.(?:${ROUTE_PATTERN})$`,
)

/**
 * Matches an endpoint route file.
 */
export const ENDPOINT_FILE_RE = new RegExp(`/\\+endpoint\\.(?:${API_PATTERN})$`)

/**
 * Matches the extension on a route module so it can be stripped from an
 * import path.
 */
export const ROUTE_EXTENSION_RE = new RegExp(`\\.(?:${ROUTE_PATTERN})$`)

/**
 * Matches a page file suffix, including the separating slash.
 */
export const PAGE_SUFFIX_RE = new RegExp(`/\\+page\\.(?:${PAGE_PATTERN})$`)

/**
 * Matches an endpoint file suffix, including the separating slash.
 */
export const ENDPOINT_SUFFIX_RE = new RegExp(`/\\+endpoint\\.(?:${API_PATTERN})$`)

/**
 * A route group directory, for example `(marketing)`. Groups organise routes
 * without adding a URL segment.
 */
export const ROUTE_GROUP_RE = /^\([A-Za-z0-9][A-Za-z0-9._-]*\)$/

/**
 * Any directory that looks like a route group, used to reject invalid group
 * names instead of treating them as literal URL segments.
 */
export const ROUTE_GROUP_LIKE_RE = /^\([^()]*\)$/

/**
 * A required catch-all segment, for example `[...slug]`.
 */
export const CATCH_ALL_SEGMENT_RE = /^\[\.\.\.([^\]]+)\]$/

/**
 * An optional catch-all segment, for example `[[...slug]]`.
 */
export const OPTIONAL_CATCH_ALL_SEGMENT_RE = /^\[\[\.\.\.([^\]]+)\]\]$/

/**
 * A dynamic segment, for example `[slug]`.
 */
export const DYNAMIC_SEGMENT_RE = /^\[([^\]]+)\]$/

const CONFIG_KEYS = new Set([
	'adapter',
	'csp',
	'headers',
	'logger',
	'metadata',
	'onEndpointError',
	'preloadClientChunks',
	'precompress',
	'prerender',
	'router',
	'security',
	'sitemap',
	'trustedOrigins',
	'trailingSlash',
	'url',
])
const LOGGER_KEYS = new Set(['level'])

/**
 * Select the configuration fields that are safe and useful in the browser.
 */
export function parseBrowserConfig(config: PluginConfig): BrowserConfig {
	const mode = config.router?.cache?.mode
	const maxBytes = config.router?.cache?.maxBytes
	const ttl = config.router?.cache?.ttl
	const maxLayoutEntries = config.router?.cache?.maxLayoutEntries
	const cache = {
		...(mode === undefined ? {} : { mode }),
		...(maxBytes === undefined ? {} : { maxBytes }),
		...(ttl === undefined ? {} : { ttl }),
		...(maxLayoutEntries === undefined ? {} : { maxLayoutEntries }),
	}

	return Object.keys(cache).length === 0 ? {} : { router: { cache } }
}

/**
 * Validate a configured origin.
 */
function validateOrigin(value: unknown, label: string, errors: string[]) {
	if (typeof value !== 'string') {
		errors.push(`${label} must be a string`)
		return
	}

	try {
		const url = new URL(value)

		if (url.protocol !== 'http:' && url.protocol !== 'https:') {
			errors.push(`${label} must use http:// or https://`)
		}
	} catch {
		errors.push(`${label} must be a valid URL`)
	}
}

/**
 * Validate the client route map options.
 */
function validateRouteMap(value: unknown, errors: string[]) {
	if (value === undefined || typeof value === 'boolean') return

	if (!isRecord(value)) {
		errors.push('router.cache.routeMap must be a boolean or an object')
		return
	}

	for (const key of Object.keys(value)) {
		if (key !== 'max' && key !== 'filter') {
			errors.push(`Unknown router.cache.routeMap key: ${key}`)
		}
	}

	const max = value.max
	if (
		max !== undefined &&
		(typeof max !== 'number' || !Number.isInteger(max) || max <= 0)
	) {
		errors.push('router.cache.routeMap.max must be a positive integer')
	}

	const filter = value.filter
	if (filter !== undefined && typeof filter !== 'function') {
		errors.push('router.cache.routeMap.filter must be a function')
	}
}

/**
 * Validate the security configuration.
 */
function validateSecurity(value: unknown, errors: string[]) {
	if (!isRecord(value)) {
		errors.push('security must be an object')
		return
	}

	for (const key of Object.keys(value)) {
		if (key !== 'headers' && key !== 'bodyLimitBytes' && key !== 'requestTimeoutMs') {
			errors.push(`Unknown security key: ${key}`)
		}
	}

	const headers = value.headers
	if (headers !== undefined && typeof headers !== 'boolean') {
		errors.push('security.headers must be a boolean')
	}

	for (const key of ['bodyLimitBytes', 'requestTimeoutMs'] as const) {
		const number = value[key]
		if (
			number !== undefined &&
			number !== Number.POSITIVE_INFINITY &&
			(typeof number !== 'number' || !Number.isInteger(number) || number <= 0)
		) {
			errors.push(`security.${key} must be a positive integer or Infinity`)
		}
	}
}

/**
 * Validate the plugin configuration object, throwing an error if invalid.
 * @param input - The unvalidated configuration object.
 * @returns The typed and validated configuration object.
 */
export function validate(input: unknown, envUrl?: string) {
	if (input === undefined) return {} satisfies PluginConfig

	const errors: string[] = []

	if (!isRecord(input)) {
		throw new SolasError(
			ErrorCode.ConfigInvalid,
			'invalid Solas configuration: expected an object',
			{
				hint: 'Pass a configuration object to solas(), for example solas({}).',
			},
		)
	}

	for (const key of Object.keys(input)) {
		if (!CONFIG_KEYS.has(key)) {
			errors.push(`Unknown config key: ${key}`)
		}
	}

	if ('url' in input && input.url !== undefined) {
		validateOrigin(input.url, 'url', errors)
	}

	if (envUrl !== undefined && envUrl.length > 0) {
		validateOrigin(envUrl, 'VITE_APP_URL', errors)
	}

	if ('adapter' in input && input.adapter !== undefined) {
		const adapter = input.adapter

		if (
			!isRecord(adapter) ||
			typeof adapter.name !== 'string' ||
			!Array.isArray(adapter.plugins)
		) {
			errors.push('adapter must be an object with a string `name` and a `plugins` array')
		}
	}

	if ('preloadClientChunks' in input && input.preloadClientChunks !== undefined) {
		if (typeof input.preloadClientChunks !== 'boolean') {
			errors.push('preloadClientChunks must be a boolean')
		}
	}

	if ('precompress' in input && input.precompress !== undefined) {
		if (typeof input.precompress !== 'boolean') {
			errors.push('precompress must be a boolean')
		}
	}

	if ('router' in input && input.router !== undefined) {
		if (!isRecord(input.router)) {
			errors.push('router must be an object')
		} else {
			for (const key of Object.keys(input.router)) {
				if (key !== 'cache') errors.push(`Unknown router key: ${key}`)
			}

			if (input.router.cache !== undefined) {
				if (!isRecord(input.router.cache)) {
					errors.push('router.cache must be an object')
				} else {
					for (const key of Object.keys(input.router.cache)) {
						if (
							key !== 'mode' &&
							key !== 'maxBytes' &&
							key !== 'ttl' &&
							key !== 'maxLayoutEntries' &&
							key !== 'routeMap'
						) {
							errors.push(`Unknown router.cache key: ${key}`)
						}
					}

					const mode = input.router.cache.mode
					if (
						mode !== undefined &&
						!(
							typeof mode === 'string' &&
							(ROUTER_CACHE_MODES as readonly string[]).includes(mode)
						)
					) {
						errors.push(
							`router.cache.mode must be one of ${ROUTER_CACHE_MODES.map(value => `"${value}"`).join(', ')}`,
						)
					}

					const maxBytes = input.router.cache.maxBytes
					if (
						maxBytes !== undefined &&
						(typeof maxBytes !== 'number' || !Number.isInteger(maxBytes) || maxBytes <= 0)
					) {
						errors.push('router.cache.maxBytes must be a positive integer')
					}

					const ttl = input.router.cache.ttl
					if (
						ttl !== undefined &&
						(typeof ttl !== 'number' || !Number.isInteger(ttl) || ttl <= 0)
					) {
						errors.push('router.cache.ttl must be a positive integer')
					}

					const maxLayoutEntries = input.router.cache.maxLayoutEntries
					if (
						maxLayoutEntries !== undefined &&
						(typeof maxLayoutEntries !== 'number' ||
							!Number.isInteger(maxLayoutEntries) ||
							maxLayoutEntries <= 0)
					) {
						errors.push('router.cache.maxLayoutEntries must be a positive integer')
					}

					validateRouteMap(input.router.cache.routeMap, errors)
				}
			}
		}
	}

	if ('headers' in input && input.headers !== undefined) {
		if (typeof input.headers !== 'function' && !isRecord(input.headers)) {
			errors.push('headers must be an object or a function that returns one')
		}
	}

	if ('security' in input && input.security !== undefined) {
		validateSecurity(input.security, errors)
	}

	if (
		'onEndpointError' in input &&
		input.onEndpointError !== undefined &&
		typeof input.onEndpointError !== 'function'
	) {
		errors.push('onEndpointError must be a function')
	}

	if ('csp' in input && input.csp !== undefined) {
		const csp = input.csp

		if (!isRecord(csp)) {
			errors.push('csp must be an object')
		} else {
			for (const key of Object.keys(csp)) {
				if (key !== 'directives') {
					errors.push(`Unknown csp key: ${key}`)
				}
			}

			if (!isRecord(csp.directives)) {
				errors.push('csp.directives must be an object of string arrays')
			} else {
				for (const [name, values] of Object.entries(csp.directives)) {
					if (!isStringArray(values)) {
						errors.push(`csp.directives.${name} must be an array of strings`)
					}
				}
			}
		}

		if (isRecord(input.headers)) {
			for (const key of Object.keys(input.headers)) {
				if (key.toLowerCase() === 'content-security-policy') {
					errors.push('csp cannot be combined with a Content-Security-Policy header')
				}
			}
		}
	}

	if ('trustedOrigins' in input && input.trustedOrigins !== undefined) {
		if (!Array.isArray(input.trustedOrigins)) {
			errors.push('trustedOrigins must be an array of origins')
		} else {
			for (const [index, value] of input.trustedOrigins.entries()) {
				if (typeof value !== 'string') {
					errors.push(`trustedOrigins[${index}] must be a string`)
					continue
				}

				try {
					const url = new URL(value)
					const canonical = value.replace(/\/$/, '')

					if (url.protocol !== 'http:' && url.protocol !== 'https:') {
						errors.push(`trustedOrigins[${index}] must use http:// or https://`)
						continue
					}

					if (canonical !== url.origin) {
						errors.push(
							`trustedOrigins[${index}] must be an origin without a path, query, or hash`,
						)
					}
				} catch {
					errors.push(`trustedOrigins[${index}] must be a valid URL origin`)
				}
			}
		}
	}

	if ('sitemap' in input && input.sitemap !== undefined && input.sitemap !== false) {
		if (typeof input.sitemap !== 'boolean' && typeof input.sitemap !== 'object') {
			errors.push('sitemap must be a boolean or an object with a routes function')
		}

		if (
			typeof input.sitemap === 'object' &&
			input.sitemap !== null &&
			typeof (input.sitemap as Record<string, unknown>).routes !== 'function'
		) {
			errors.push('sitemap.routes must be a function')
		}
	}

	if ('prerender' in input && input.prerender !== undefined) {
		if (
			!new Set(PRERENDER_OPTIONS).has(
				input.prerender as (typeof PRERENDER_OPTIONS)[number],
			)
		) {
			errors.push("prerender must be 'full', 'ppr', or false")
		}
	}

	if ('trailingSlash' in input && input.trailingSlash !== undefined) {
		if (
			typeof input.trailingSlash !== 'string' ||
			!new Set(TRAILING_SLASH_MODES).has(
				input.trailingSlash as (typeof TRAILING_SLASH_MODES)[number],
			)
		) {
			errors.push("trailingSlash must be 'always', 'never', or 'ignore'")
		}
	}

	if ('metadata' in input && input.metadata !== undefined && !isRecord(input.metadata)) {
		errors.push('metadata must be an object when provided')
	}

	if ('logger' in input && input.logger !== undefined) {
		if (!isRecord(input.logger)) {
			errors.push('logger must be an object when provided')
		} else {
			for (const key of Object.keys(input.logger)) {
				if (!LOGGER_KEYS.has(key)) {
					errors.push(`Unknown logger key: ${key}`)
				}
			}

			if ('level' in input.logger && input.logger.level !== undefined) {
				if (
					typeof input.logger.level !== 'string' ||
					!new Set(LOG_LEVELS).has(input.logger.level as (typeof LOG_LEVELS)[number])
				) {
					errors.push('logger.level must be one of: debug, info, warn, error, fatal')
				}
			}
		}
	}

	if (errors.length > 0) {
		throw new SolasError(
			ErrorCode.ConfigInvalid,
			`invalid Solas configuration:\n  • ${errors.join('\n  • ')}`,
		)
	}

	return input as PluginConfig
}
