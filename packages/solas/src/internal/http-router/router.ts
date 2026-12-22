import { match as createMatch, type MatchFunction } from 'path-to-regexp'

import { normaliseBasePath } from '../../utils/base-path.js'

import type { Solas } from '../../solas.js'
import type { HttpMethod, PluginConfig } from '../../types.js'
import type { AssetRef, Assets } from '../assets.js'
import * as Config from '../../config.js'
import { HttpException } from '../navigation/http-exception.js'
import { maybeAction } from '../server/actions.js'
import { CsrfConfig, enforce } from '../server/csrf.js'
import { MiddlewareNextCalledMultipleTimesError } from './errors.js'
import {
	getAlternatePathname,
	normaliseTrailingSlash,
	resolveRequestPath,
	toPathPattern,
} from './utils.js'

const BASE_PATH = normaliseBasePath(import.meta.env.BASE_URL)
const METHODS = ['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'] as const

/**
 * Copy Solas request metadata onto a request a middleware passes to `next()`.
 * The route match was resolved before middleware ran, so the metadata must
 * survive a request replacement.
 */
function withRequestMeta(request: Request, source: Solas.Request): Solas.Request {
	if (request === source) return source

	return Object.assign(request, {
		[Config.REQUEST_META_KEY]: source[Config.REQUEST_META_KEY],
	})
}

export namespace HttpRouter {
	export type Params = Record<string, string | string[]>

	export type Handler = (req: Solas.Request) => Response | Promise<Response>

	export type ErrorHandler = (
		err: Error,
		req: Solas.Request,
	) => Response | Promise<Response>

	export type Middleware = (
		req: Solas.Request,
		next: (request?: Request) => Promise<Response>,
	) => Response | Promise<Response>

	export type Token = {
		kind: 'static' | 'dynamic' | 'wildcard' | 'optional-wildcard'
		value: string
	}

	export type RouteKind = 'page' | 'endpoint' | 'page-endpoint'

	export type Route = {
		path: string
		method: string
		kind?: RouteKind
		handler?: Handler
		middleware: Middleware[]
		tokens: Token[]
		length: number
		score: number
		wildcard: boolean
	}

	export type Match = {
		route: Route
		params: Params
	}

	export type Options = {
		trailingSlash?: NonNullable<PluginConfig['trailingSlash']>
		csrf?: CsrfConfig
	}

	export type Registry = {
		static: Map<string, Route>
		dynamic: {
			byLength: Map<number, Route[]>
			byPrefix: Map<string, Route[]>
		}
		wildcard: {
			byPrefix: Map<string, Route[]>
			fallback: Route[]
		}
	}
}

/**
 * Handle routing and matching for server requests.
 */
export class HttpRouter {
	static #matchers = new WeakMap<HttpRouter.Route, MatchFunction<HttpRouter.Params>>()

	#routes: HttpRouter.Registry = {
		// exact match by method + path
		static: new Map(),
		dynamic: {
			// candidate routes bucketed by segment length
			byLength: new Map(),
			// fast path for static prefixes
			byPrefix: new Map(),
		},
		// wildcard routes checked last, narrowed by first literal segment when possible
		wildcard: {
			byPrefix: new Map(),
			fallback: [],
		},
	}
	#middleware: { global: HttpRouter.Middleware[] } = { global: [] }
	#onError?: (err: Error, req: Solas.Request) => Response | Promise<Response>

	constructor(public opts: HttpRouter.Options = {}) {
		this.fetch = this.fetch.bind(this)
	}

	/**
	 * Register middleware for all routes.
	 */
	use(...middleware: HttpRouter.Middleware[]) {
		this.#middleware.global.push(...middleware)

		return this
	}

	/**
	 * Register the handler for unmatched routes and thrown handler or middleware errors.
	 */
	onError(handler: HttpRouter.ErrorHandler) {
		this.#onError = handler
		return this
	}

	/**
	 * Register a route handler.
	 */
	add(
		path: string,
		method: string,
		handler: HttpRouter.Handler,
		params?: string[],
		middleware: HttpRouter.Middleware[] = [],
		kind?: HttpRouter.RouteKind,
	) {
		// normalise static routes up front so trailingSlash matching
		// uses the same pathname shape
		const routePath =
			!path.includes(':') && !path.includes('*')
				? normaliseTrailingSlash(path, this.opts.trailingSlash ?? 'never')
				: path
		const segments = HttpRouter.#split(routePath)
		const tokens: HttpRouter.Token[] = []

		let score = 0
		let wildcard = false

		// turn the route path into tokens once so registration and matching can
		// share the same specificity rules
		for (const segment of segments) {
			if (segment === '*' || segment === '**') {
				wildcard = true
				tokens.push({
					kind: segment === '**' ? 'optional-wildcard' : 'wildcard',
					value: params?.[0] ?? '*',
				})
				continue
			}

			if (segment.startsWith(':')) {
				tokens.push({ kind: 'dynamic', value: segment.slice(1) })
				score += 1
				continue
			}

			tokens.push({ kind: 'static', value: segment })
			score += 2
		}

		const route: HttpRouter.Route = {
			path: routePath,
			method: method.toUpperCase(),
			kind,
			handler,
			middleware: [...middleware],
			tokens,
			length: segments.length,
			score,
			wildcard,
		}

		// static route, easy map set
		if (!path.includes(':') && !path.includes('*')) {
			this.#routes.static.set(`${route.method}:${route.path}`, route)
			return this
		}

		// wildcard route, push to end of list
		if (wildcard) {
			const prefix =
				route.tokens[0]?.kind === 'static' ? route.tokens[0].value : undefined

			if (prefix) {
				const prefixed = this.#routes.wildcard.byPrefix.get(prefix) ?? []
				prefixed.push(route)
				this.#routes.wildcard.byPrefix.set(prefix, prefixed)
			} else {
				this.#routes.wildcard.fallback.push(route)
			}

			return this
		}

		// dynamic routes are looked up through two indexes; one grouped
		// by segment count, and one grouped by the first static segment
		const bucket = this.#routes.dynamic.byLength.get(route.length) ?? []
		bucket.push(route)
		this.#routes.dynamic.byLength.set(route.length, bucket)

		// only routes that start with a literal segment go into the prefix index.
		// Routes that start dynamically still fall back to the length-based
		// lookup, so this shortcut doesn't accidentally skip a better match
		const prefix = route.tokens[0]?.kind === 'static' ? route.tokens[0].value : undefined

		if (prefix) {
			const prefixed = this.#routes.dynamic.byPrefix.get(prefix) ?? []
			prefixed.push(route)
			this.#routes.dynamic.byPrefix.set(prefix, prefixed)
		}

		return this
	}

	/**
	 * Match a path and method, returning params and route.
	 */
	#match(path: string, method: HttpMethod) {
		for (const candidate of HttpRouter.#candidates(path)) {
			const direct = this.#routes.static.get(`${method}:${candidate}`)

			if (direct) return { route: direct, params: {} }

			if (method === 'HEAD') {
				const directGet = this.#routes.static.get(`GET:${candidate}`)
				if (directGet) return { route: directGet, params: {} }
			}
		}

		// else dynamic/wildcard match
		const segments = HttpRouter.#split(path)

		// try the leading-static prefix bucket first
		const prefixed = this.#routes.dynamic.byPrefix.get(segments[0] ?? '')
		const prefixedMatch = prefixed ? HttpRouter.#pick(prefixed, segments, method) : null

		if (prefixedMatch) return prefixedMatch

		// if the prefix bucket has no winner, fall back to all dynamic
		// routes with the same segment count
		const dynamicMatch = HttpRouter.#pick(
			this.#routes.dynamic.byLength.get(segments.length) ?? [],
			segments,
			method,
		)

		if (dynamicMatch) return dynamicMatch

		// finally check wildcard routes, prefixed first, then fully generic ones
		const wildcardPrefixed = this.#routes.wildcard.byPrefix.get(segments[0] ?? '')
		const wildcardMatch = wildcardPrefixed
			? HttpRouter.#pick(wildcardPrefixed, segments, method)
			: null
		if (wildcardMatch) return wildcardMatch

		const wildcardFallbackMatch = HttpRouter.#pick(
			this.#routes.wildcard.fallback,
			segments,
			method,
		)
		if (wildcardFallbackMatch) return wildcardFallbackMatch

		// no match
		return null
	}

	/**
	 * Return the methods registered for a path.
	 */
	#allowedMethods(path: string) {
		const methods = new Set<string>()

		for (const candidate of HttpRouter.#candidates(path)) {
			for (const method of METHODS) {
				const route = this.#routes.static.get(`${method}:${candidate}`)
				if (route) methods.add(route.method)
			}
		}

		const segments = HttpRouter.#split(path)
		const routeLists = [
			this.#routes.dynamic.byLength.get(segments.length),
			this.#routes.wildcard.byPrefix.get(segments[0] ?? ''),
			this.#routes.wildcard.fallback,
		]

		for (const routes of routeLists) {
			if (!routes) continue

			for (const route of routes) {
				if (HttpRouter.#fit(route, segments)) methods.add(route.method)
			}
		}

		if (methods.has('GET')) methods.add('HEAD')
		if (methods.size > 0) methods.add('OPTIONS')

		return [...methods]
	}

	/**
	 * Handle an incoming request.
	 */
	async fetch(req: Request, resolvedPath?: string | null) {
		// callers that have already applied the base-path and trailing-slash
		// policy (the RSC dispatch layer) pass the resolved path in, so the
		// request does not pay for that normalisation twice
		let path = resolvedPath

		if (path === undefined) {
			const url = new URL(req.url)
			const trailingSlash = this.opts.trailingSlash ?? 'never'
			const resolved = resolveRequestPath(url.pathname, BASE_PATH, trailingSlash)

			path = resolved.path

			const method = req.method.toUpperCase() as HttpMethod
			const canonicalPathname = resolved.pathname

			if (
				canonicalPathname != null &&
				(method === 'GET' || method === 'HEAD') &&
				canonicalPathname !== url.pathname
			) {
				url.pathname = canonicalPathname
				return Response.redirect(url.toString(), 308)
			}

			if (canonicalPathname != null && canonicalPathname !== url.pathname) {
				// rebuild the request so the rest of the app sees the same path the router used
				url.pathname = canonicalPathname
				req = new Request(url.toString(), req)
			}
		}

		let match: HttpRouter.Match | null = null
		let action = false

		try {
			const method = req.method.toUpperCase() as HttpMethod
			const candidate = path == null ? null : this.#match(path, method)

			// endpoint routes never carry React actions, so do not buffer and
			// inspect multipart uploads before matching them
			const actionResult =
				candidate?.route.kind === 'endpoint'
					? { action: false, formData: null }
					: await maybeAction(req)
			action = actionResult.action
			const parsedFormData = actionResult.formData

			// action requests stay on the same path, but we match them like GET so
			// the normal page tree can rerender around the action result
			match = action ? (path == null ? null : this.#match(path, 'GET')) : candidate

			if (!match) {
				const allowed = path == null ? [] : this.#allowedMethods(path)

				if (method === 'OPTIONS' && allowed.length > 0) {
					return new Response(null, {
						status: 204,
						headers: { Allow: allowed.join(', ') },
					})
				}

				if (allowed.length > 0) {
					return new Response('Method not allowed', {
						status: 405,
						headers: { Allow: allowed.join(', ') },
					})
				}

				const error = new HttpException(404, 'Not found')

				// unmatched requests still go through the same error hook shape as matched ones
				return (
					this.#onError?.(
						error,
						Object.assign(req, {
							[Config.REQUEST_META_KEY]: { match: null, error, action },
						}),
					) ?? new Response(error.message, { status: error.status })
				)
			}

			const matched = match
			// attach route state once so middleware and handlers read the same request data
			const request: Solas.Request = Object.assign(req, {
				[Config.REQUEST_META_KEY]: { match: matched, action, parsedFormData },
			})

			// check csrf before any middleware or handler runs
			enforce(request, this.opts.csrf)

			// keep global middleware outside route middleware and preserve registration order
			const stack = [...this.#middleware.global, ...matched.route.middleware]

			const result = this.#run(
				stack,
				request,
				request =>
					matched.route.handler?.(request) ?? new Response('Not found', { status: 404 }),
			)

			return await result
		} catch (err) {
			// turn unknown throws into Error objects so the error hook sees one shape
			const error = err instanceof Error ? err : new Error(String(err), { cause: err })
			const request = Object.assign(req, {
				[Config.REQUEST_META_KEY]: { match, error, action },
			})

			if (this.#onError) return this.#onError(error, request)

			if (error instanceof HttpException) {
				return new Response(error.message, { status: error.status })
			}

			return new Response('Internal Server Error', { status: 500 })
		}
	}

	/**
	 * Run middleware stack.
	 */
	#run(
		stack: HttpRouter.Middleware[],
		req: Solas.Request,
		next: (request: Solas.Request) => Promise<Response> | Response,
	) {
		// build the middleware chain from the inside out
		let run = (request: Solas.Request) => Promise.resolve(next(request))

		// wrap each middleware around the current chain
		for (let i = stack.length - 1; i >= 0; i -= 1) {
			const handler = stack[i]
			const prev = run

			run = (request: Solas.Request) => {
				let called = false

				return Promise.resolve(
					handler(request, (replacement?: Request) => {
						// next() can only be used once per middleware call
						if (called) throw new MiddlewareNextCalledMultipleTimesError()
						called = true

						return prev(withRequestMeta(replacement ?? request, request))
					}),
				)
			}
		}

		// start the middleware chain
		return run(req)
	}

	/**
	 * Serve a file with optional compression content negotiation.
	 */
	static async serveStatic(
		assets: Assets,
		asset: AssetRef,
		req: Request,
		precompress: boolean = false,
		headers: Record<string, string> = {},
	) {
		const accept = req.headers.get('accept-encoding') ?? ''

		let resolved = asset
		let encoding: string | null = null

		if (precompress) {
			// prefer a precompressed variant when the client accepts it and one was emitted
			if (accept.includes('br')) {
				const brotli: AssetRef = { ...asset, path: `${asset.path}.br` }

				if (await assets.exists(brotli)) {
					resolved = brotli
					encoding = 'br'
				}
			}
		}

		// a precompressed variant is only emitted for an asset that existed, so a
		// brotli hit above already proves the file is there. skipping the second
		// lookup saves a round trip on stores where `exists` is a remote call
		if (encoding === null && !(await assets.exists(resolved))) {
			return new Response('Not found', { status: 404 })
		}

		// get mime type from original path, not compressed variant
		const mimeType = assets.mimeType(asset.path)
		const buffer = await assets.readBuffer(resolved)

		const res = new Response(buffer, {
			headers: {
				'Content-Type': headers['Content-Type'] ?? mimeType,
				// a static file has a known size; sending it lets the client finish
				// the response without waiting for a chunked terminator
				'Content-Length': String(buffer.byteLength),
			},
		})

		for (const [key, value] of Object.entries(headers)) {
			res.headers.set(key, value)
		}

		if (precompress) {
			const vary = res.headers.get('Vary')

			res.headers.set('Vary', vary ? `${vary}, Accept-Encoding` : 'Accept-Encoding')
		}

		if (encoding) res.headers.set('Content-Encoding', encoding)

		return res
	}

	/**
	 * Normalise a path based on router options.
	 */
	static #candidates(path: string) {
		if (path === '/') return ['/']
		return [path, getAlternatePathname(path)]
	}

	/**
	 * Split a path into segments.
	 */
	static #split(path: string) {
		if (path === '/') return []

		const parts: string[] = []
		let start = 0

		// walk the string once so we avoid empty segments from repeated or edge slashes
		for (let i = 0; i <= path.length; i += 1) {
			const char = path[i]
			if (char !== '/' && i !== path.length) continue

			if (i > start) {
				parts.push(path.slice(start, i))
			}

			start = i + 1
		}

		return parts
	}

	/**
	 * Get or create a path matcher for a route using path-to-regexp.
	 */
	static #getMatcher(route: HttpRouter.Route) {
		const cached = HttpRouter.#matchers.get(route)
		if (cached) return cached

		// convert route tokens back into a path pattern for path-to-regexp to compile
		const { path } = toPathPattern(
			route.path,
			route.tokens.filter(token => token.kind !== 'static').map(token => token.value),
		)

		// create a matcher function for this route and cache it
		const matcher = createMatch<HttpRouter.Params>(path, {
			decode: false,
		})

		HttpRouter.#matchers.set(route, matcher)
		return matcher
	}

	/**
	 * Rank token kinds so more specific segments win before broader ones.
	 */
	static #getTokenRank(token: HttpRouter.Token | undefined) {
		if (!token) return -1
		if (token.kind === 'static') return 2
		if (token.kind === 'dynamic') return 1
		if (token.kind === 'wildcard') return 0
		return -1
	}

	/**
	 * Compare two routes and prefer the one with the more specific segment pattern.
	 */
	static #compare(a: HttpRouter.Route, b: HttpRouter.Route) {
		const length = Math.max(a.tokens.length, b.tokens.length)

		for (let index = 0; index < length; index += 1) {
			// prefer static over dynamic and dynamic over wildcard at the
			// first segment position where the two routes differ
			const diff =
				HttpRouter.#getTokenRank(a.tokens[index]) -
				HttpRouter.#getTokenRank(b.tokens[index])
			if (diff !== 0) return diff
		}

		// if the token kinds line up, reuse the old coarse score
		if (a.score !== b.score) return a.score - b.score

		// final stable tie-break for routes with the same pattern shape
		// sort alphabetically by path string
		return a.path < b.path ? 1 : a.path > b.path ? -1 : 0
	}

	/**
	 * Find the best matching route from a candidate list using explicit specificity rules.
	 */
	static #pick(routes: HttpRouter.Route[], segments: string[], method: HttpMethod) {
		let best: HttpRouter.Route | null = null
		let bestParams: HttpRouter.Params | null = null

		for (const route of routes) {
			// HEAD can reuse GET routes when HEAD is not registered explicitly
			if (route.method !== method && !(method === 'HEAD' && route.method === 'GET')) {
				continue
			}

			// skip routes that do not fit this path. Only compare specificity
			// across matched routes
			const params = HttpRouter.#fit(route, segments)
			if (!params) continue

			// replace the winner only when this route is strictly more specific
			if (!best || HttpRouter.#compare(route, best) > 0) {
				best = route
				bestParams = params
			}
		}

		if (!best) return null

		return { route: best, params: bestParams ?? {} }
	}

	/**
	 * Fit a route against path segments.
	 */
	static #fit(route: HttpRouter.Route, segments: string[]) {
		if (route.wildcard) {
			// wildcard routes only require the fixed prefix before the catch-all segment
			if (segments.length < route.length - 1) return null
		} else if (route.length !== segments.length) {
			return null
		}

		// defer the actual param extraction to the cached path-to-regexp matcher so
		// dynamic and wildcard params stay consistent with registration
		const matched = HttpRouter.#getMatcher(route)(
			segments.length ? `/${segments.join('/')}` : '/',
		)
		if (!matched) return null

		return matched.params
	}
}
