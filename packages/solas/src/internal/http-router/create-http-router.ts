import type { Solas } from '../../solas.js'
import type {
	Endpoint,
	ImportMap,
	Manifest,
	ManifestEntry,
	ManifestEntryGroup,
	PluginConfig,
	Segment,
} from '../../types.js'
import * as Config from '../../config.js'
import { handleEndpointError } from '../server/endpoint-error.js'
import { fail } from '../server/response.js'
import { isPayloadTooLarge } from '../server/security.js'
import {
	InvalidRouteGroupError,
	MissingEndpointHandlerError,
	MissingPageEntryError,
} from './errors.js'
import { HttpRouter } from './router.js'
import { isRscRequest } from './utils.js'

function callEndpoint(fn: (req?: Request) => Response | Promise<Response>, req: Request) {
	// always pass the request; handlers that do not need it simply ignore the
	// argument. relying on `fn.length` silently dropped the request for
	// default/rest parameters and compiled handlers
	return fn(req)
}

function createHandlerGroups(manifest: Manifest) {
	return Object.values(manifest)
		.flat()
		.reduce<Map<string, ManifestEntryGroup>>((acc, entry) => {
			// group by method + path so page and endpoint pairs can share one GET handler
			const key = `${entry.method}/${entry.__path}`
			const existing = acc.get(key)

			if (!existing) {
				acc.set(key, entry)
			} else if (Array.isArray(existing)) {
				existing.push(entry)
			} else {
				acc.set(key, [existing, entry])
			}

			return acc
		}, new Map())
}

function resolveMiddlewares(entry: ManifestEntry, importMap: ImportMap) {
	// the manifest keeps middleware paths for serialisable route data, whilst
	// the import map carries the actual runtime middleware functions
	const middlewares = importMap[entry.__id]?.middlewares ?? []

	return middlewares.filter(
		(value): value is NonNullable<(typeof middlewares)[number]> => value !== null,
	)
}

function mergeMiddlewares(
	left: readonly (HttpRouter.Middleware | null)[] | undefined,
	right: readonly (HttpRouter.Middleware | null)[] | undefined,
) {
	const merged: HttpRouter.Middleware[] = []

	// unified page plus endpoint routes need one middleware chain, preserving the
	// declared order but dropping duplicate functions shared by both sides
	for (const middleware of [...(left ?? []), ...(right ?? [])]) {
		if (!middleware) continue
		if (merged.includes(middleware)) continue

		merged.push(middleware)
	}

	return merged
}

function isEndpointRequest(req: Solas.Request) {
	const route = req[Config.REQUEST_META_KEY]?.match?.route

	if (!route) return false
	if (route.kind === 'endpoint') return true
	if (route.kind !== 'page-endpoint') return false

	const accept = req.headers.get('accept') ?? ''
	return !isRscRequest(req) && !accept.includes('text/html')
}

/**
 * Create the HTTP router from the generated manifest and import map.
 */
export function createHttpRouter(
	config: Pick<
		PluginConfig,
		'trailingSlash' | 'trustedOrigins' | 'url' | 'onEndpointError'
	>,
	manifest: Manifest,
	importMap: ImportMap,
	rsc: (req: Solas.Request) => Response | Promise<Response>,
	serveFullPrerender?: (req: Solas.Request) => Promise<Response | null>,
) {
	const router = new HttpRouter({
		trailingSlash: config.trailingSlash,
		csrf: {
			trustedOrigins: config.trustedOrigins,
			url: config.url,
		},
	})

	for (const [, group] of createHandlerGroups(manifest)) {
		if (!Array.isArray(group)) {
			if ('paths' in group) {
				// plain page routes always hand off to the RSC request pipeline
				router.add(
					group.__path,
					group.method.toUpperCase(),
					async req => (await serveFullPrerender?.(req)) ?? rsc(req),
					group.__params,
					resolveMiddlewares(group, importMap),
					'page',
				)

				continue
			}

			const endpoint = importMap[group.__id]?.endpoint

			if (!endpoint) {
				throw new MissingEndpointHandlerError(group.__id)
			}

			// standalone endpoints resolve directly from the import map and bypass RSC
			router.add(
				group.__path,
				group.method.toUpperCase(),
				req =>
					callEndpoint(endpoint as (req?: Request) => Response | Promise<Response>, req),
				group.__params,
				resolveMiddlewares(group, importMap),
				'endpoint',
			)

			continue
		}

		if (group.length > 2)
			throw new InvalidRouteGroupError('unexpected route group length')

		const page = group.find((entry): entry is Segment => 'paths' in entry)
		const endpointEntry = group.find((entry): entry is Endpoint => !('paths' in entry))

		if (!page) {
			throw new MissingPageEntryError()
		}

		const endpoint = endpointEntry ? importMap[endpointEntry.__id]?.endpoint : undefined
		// page plus endpoint pairs share one GET registration that chooses between
		// document or RSC rendering and the endpoint implementation at request time
		const middlewares = mergeMiddlewares(
			importMap[page.__id]?.middlewares,
			endpointEntry ? importMap[endpointEntry.__id]?.middlewares : undefined,
		)

		router.add(
			page.__path,
			'GET',
			async req => {
				const accept = req.headers.get('accept') ?? ''

				// a request that asks for a document or the RSC payload is rendered,
				// as is any request to a page with no endpoint; anything else is the
				// endpoint's own body
				if (isRscRequest(req) || accept.includes('text/html') || !endpoint) {
					return (await serveFullPrerender?.(req)) ?? rsc(req)
				}

				return callEndpoint(
					endpoint as (req?: Request) => Response | Promise<Response>,
					req,
				)
			},
			page.__params,
			middlewares,
			'page-endpoint',
		)
	}

	return router.onError((err, req) => {
		if (isPayloadTooLarge(err)) return fail(413, 'Payload too large')

		if (isEndpointRequest(req)) {
			return handleEndpointError(err, req, config.onEndpointError)
		}

		// the router stores the thrown error on the request metadata before
		// invoking the error hook, so the RSC pipeline can read it back from req
		return rsc(req)
	})
}
