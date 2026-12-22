import type { ReactFormState } from 'react-dom/client'

import { renderToReadableStream } from '@vitejs/plugin-rsc/rsc'

import { applyBasePath, normaliseBasePath, stripBasePath } from '../../utils/base-path.js'
import { hash } from '../../utils/hash.js'
import { createLogger } from '../../utils/logger.js'
import { LruCache } from '../../utils/lru.js'
import { normalisePath, trimTrailingSlash } from '../../utils/path.js'
import { Scheduler } from '../../utils/scheduler.js'

import type { Solas } from '../../solas.js'
import type { ImportMap, Manifest, Route, RuntimeConfig } from '../../types.js'
import type { AssetRef, Assets } from '../assets.js'
import type { RscSegment } from '../route-segments.js'
import type { SSRModule } from './ssr.js'
import * as Config from '../../config.js'
import * as RuntimeManifest from '../../manifest.js'
import { nodeAssets } from '../assets.js'
import { layoutIdsFromTree, type RouterNode } from '../browser-router/router-state.js'
import { addHashesToPolicy, buildPolicy, resolveNonce } from '../csp.js'
import { createHttpRouter } from '../http-router/create-http-router.js'
import { HttpRouter } from '../http-router/router.js'
import {
	isRscRequest,
	normaliseTrailingSlash,
	resolveRequestPath,
} from '../http-router/utils.js'
import { Metadata } from '../metadata.js'
import {
	HttpException,
	isHttpException,
	isStatusCode,
	toHttpException,
	toHttpExceptionLike,
} from '../navigation/http-exception.js'
import { isRedirect, toRedirect, type Redirect } from '../navigation/redirect.js'
import * as Prerender from '../prerender.js'
import { Tree } from '../render/tree.js'
import { Resolver } from '../resolver.js'
import { processActionRequest } from '../server/actions.js'
import { takeFirst } from '../server/csrf.js'
import { createHeaderResolver } from '../server/headers.js'
import { fail } from '../server/response.js'
import { getRevalidatedPaths, withRevalidations } from '../server/revalidate.js'
import {
	applyRequestGuards,
	applySecurityHeaders,
	isPayloadTooLarge,
	withSecurityDefaults,
} from '../server/security.js'
import DefaultErr from '../ui/defaults/error.js'
import { stagePprPatchStream } from './ppr-stage.js'
import { RequestContext, type RequestContextValue } from './request-context.js'
import { getKnownDigest, isKnownError } from './utils.js'

export { loadManifest } from '../../manifest.js'
export type { Assets } from '../assets.js'

export type HandlerOptions = {
	/**
	 * Static asset store used to serve prerendered HTML, PPR artifacts, and
	 * client/public files. Defaults to the Node filesystem.
	 */
	assets?: Assets
	/**
	 * The build-time runtime manifest describing which routes were prerendered.
	 */
	runtimeManifest?: RuntimeManifest.Manifest | null
	/**
	 * Development-only route CSS plan. Production uses the runtime manifest.
	 */
	devClientCssByRoute?: Record<string, string[]>
}

export type { RscSegment } from '../route-segments.js'

export type RscPayload = {
	returnValue?: { ok: boolean; data: unknown }
	formState?: ReactFormState
	root: React.ReactNode
	clientCss?: string[]
	metadata?: Promise<Metadata.Item>
	type?: Route.PrerenderMode | 'dynamic'
	clientJs?: string[]
	segments?: RscSegment
	segmentable?: boolean
	ppr?: {
		pageId: string
		version?: number
		boundaries: { path: string; node: React.ReactNode }[]
	}
	params?: Record<string, string | string[]>
	cache?: {
		layouts?: number | null
		page?: number | null
		dynamicLayouts?: string[]
		invalidatedPaths?: { path: string; scope: 'page' | 'layout' }[]
	}
	url: {
		pathname: string
		search?: string
		hash?: string
	}
}

const logger = createLogger('rsc')
const BASE_PATH = normaliseBasePath(import.meta.env.BASE_URL)
const nullBodyStatuses = new Set([101, 204, 205, 304])
// page patches may change without a path revalidation, so keep them short-lived
const DEFAULT_PAGE_STALE_MS = 30_000

function normaliseParams(params: Record<string, unknown> | undefined) {
	return params === undefined
		? {}
		: Object.fromEntries(
				Object.keys(params)
					.sort()
					.map(key => [key, params[key]]),
			)
}

function sameParams(
	a: Record<string, unknown> | undefined,
	b: Record<string, unknown> | undefined,
) {
	return JSON.stringify(normaliseParams(a)) === JSON.stringify(normaliseParams(b))
}

function parseRouterNode(node: unknown): RouterNode | null {
	if (!node || typeof node !== 'object') return null

	const item = node as { id?: unknown; kind?: unknown; children?: unknown }
	if (typeof item.id !== 'string') return null
	if (item.kind !== 'shell' && item.kind !== 'layout' && item.kind !== 'page') {
		return null
	}

	const children =
		item.children === undefined ? undefined : parseRouterNode(item.children)
	if (item.children !== undefined && !children) return null

	return { id: item.id, kind: item.kind, children: children ?? undefined }
}

function parseRouterState(value: string | null) {
	if (!value) return null

	try {
		const parsed = JSON.parse(value) as {
			tree?: unknown
			params?: unknown
			cachedLayouts?: unknown
		}

		const tree = parseRouterNode(parsed.tree)
		if (!tree) return null

		let params: Record<string, string | string[]> | undefined
		if (parsed.params !== undefined) {
			if (!parsed.params || typeof parsed.params !== 'object') return null
			params = {}

			for (const [key, value] of Object.entries(parsed.params)) {
				if (typeof value === 'string') {
					params[key] = value
					continue
				}

				if (Array.isArray(value) && value.every(item => typeof item === 'string')) {
					params[key] = value
					continue
				}

				return null
			}
		}

		let cachedLayouts: string[] | undefined
		if (parsed.cachedLayouts !== undefined) {
			if (
				!Array.isArray(parsed.cachedLayouts) ||
				!parsed.cachedLayouts.every(id => typeof id === 'string')
			) {
				return null
			}

			cachedLayouts = parsed.cachedLayouts
		}

		return { tree, params, cachedLayouts }
	} catch {
		return null
	}
}

/**
 * Work out which layout nodes a patch still needs. The client supplies its
 * current tree and cached layout IDs; unchanged cached nodes are omitted.
 */
const segmentIds = new LruCache<string, string>(1024)

/**
 * Get the stable opaque ID for a source segment path.
 */
function getSegmentId(path: string) {
	const cached = segmentIds.get(path)
	if (cached !== undefined) return cached

	const id = hash(path)
	segmentIds.set(path, id)
	return id
}

function requiredLayoutIds(
	state: ReturnType<typeof parseRouterState>,
	layoutIds: (string | null)[],
	params: Record<string, string | string[]> | undefined,
	dynamicLayouts: string[] = [],
) {
	const target = layoutIds.filter((id): id is string => typeof id === 'string')

	if (!state) return target

	const current = layoutIdsFromTree(state.tree)
	const paramsChanged = !sameParams(state.params, params)
	const cached = new Set(state.cachedLayouts ?? [])
	const dynamic = new Set(dynamicLayouts)

	let firstChanged = target.length

	if (!paramsChanged) {
		for (let index = 0; index < target.length; index++) {
			if (current[index] !== target[index]) {
				firstChanged = index
				break
			}
		}
	}

	return target.filter(
		(id, index) =>
			paramsChanged || dynamic.has(id) || index >= firstChanged || !cached.has(id),
	)
}

/**
 * Resolve a client asset request path to a logical asset reference, rejecting
 * empty, absolute, or traversal paths.
 */
function toClientAsset(relativePath: string): AssetRef | Response {
	try {
		const decoded = normalisePath(decodeURIComponent(relativePath)).replace(/^\/+/, '')

		if (!decoded || decoded.split('/').includes('..')) {
			return new Response('Forbidden', { status: 403 })
		}

		return { namespace: 'client', path: decoded }
	} catch {
		return new Response('Bad Request', { status: 400 })
	}
}

type RedirectState = {
	current?: Redirect
}

type StatusState = {
	current: number
}

type GenericErrorState = {
	current?: HttpException
}

/**
 * Create the streamed RSC payload and response metadata for a single request.
 * Resolves the route match, collects metadata, and returns the stream,
 * status code, and prerender mode needed by the response layer.
 */
async function createPayload({
	request,
	resolver,
	loadShell,
	loadPage,
	loadDynamicLayouts,
	baseMetadata,
	returnValue,
	formState,
	temporaryReferences,
	nonce,
	clientCssByRoute,
	clientJsByRoute,
	effectivePrerenderMode,
	invalidatedPaths,
}: {
	request: Solas.Request
	resolver: Resolver
	loadShell: (pathname: string) => Promise<string | null>
	loadPage: (pathname: string) => Promise<string | null>
	loadDynamicLayouts: (pathname: string) => Promise<string[]>
	baseMetadata?: Metadata.Item
	returnValue?: { ok: boolean; data: unknown }
	formState?: ReactFormState
	temporaryReferences?: unknown
	nonce?: string
	clientCssByRoute?: Record<string, string[]>
	clientJsByRoute?: Record<string, string[]>
	effectivePrerenderMode?: Route.PrerenderMode
	invalidatedPaths?: { path: string; scope: 'page' | 'layout' }[]
}) {
	const redirectState: RedirectState = {}
	const statusState: StatusState = { current: 200 }
	const genericErrorState: GenericErrorState = {}
	const prerender = request.headers.get(`x-${Config.SLUG}-prerender`) === '1'
	const url = new URL(request.url)
	const routedPath = stripBasePath(url.pathname, BASE_PATH) ?? url.pathname

	const pathname = trimTrailingSlash(routedPath)

	const reconciled = resolver.reconcile(
		pathname,
		request[Config.REQUEST_META_KEY].match,
		request[Config.REQUEST_META_KEY].error,
	)
	const prefetch = request.headers.get(`x-${Config.SLUG}-prefetch`) === '1'

	const routerState = parseRouterState(
		request.headers.get(`x-${Config.SLUG}-router-state`),
	)

	const segmentType = request.headers.get(`x-${Config.SLUG}-segment`)
	const shellSegment = segmentType === 'shell'
	const patchSegment = segmentType === 'patch'
	const fullPatch = request.headers.get(`x-${Config.SLUG}-ppr-full`) === '1'
	const prerenderMode = effectivePrerenderMode ?? reconciled?.prerender
	// request-time errors are not covered by a prerendered artifact, even when
	// the matched route or its artifact is full/ppr
	const routeType: Route.PrerenderMode | 'dynamic' =
		!prerender && reconciled?.error
			? 'dynamic'
			: prerenderMode === 'full'
				? 'full'
				: prerenderMode === 'ppr'
					? 'ppr'
					: 'dynamic'

	// ppr prefetches render the static layout shell with a page slot; patch
	// prefetches must render the patch itself, and dynamic routes prefetch in full
	const shell =
		!patchSegment &&
		(prefetch || shellSegment) &&
		prerenderMode === 'ppr' &&
		!reconciled?.error

	const match = resolver.enhance(reconciled)

	// build-time prerender requests have no request nonce, and full routes are
	// served from static HTML. PPR responses are dynamic: the cached prelude uses
	// hashes, while the resumed holes need the request nonce.
	const effectiveNonce = prerender || routeType === 'full' ? undefined : nonce

	const matchedClientCss = match ? (clientCssByRoute?.[match.__path] ?? []) : []
	const matchedClientJs = match ? (clientJsByRoute?.[match.__path] ?? []) : []
	// route params can have a null prototype; normalise before sending them over
	// the RSC boundary
	const payloadParams = match ? { ...match.params } : undefined
	let dynamicLayouts: string[] = []
	let pageShell: string | null = null
	let pageArtifact: string | null = null

	if (patchSegment && match) dynamicLayouts = await loadDynamicLayouts(pathname)
	if (patchSegment && routeType === 'ppr' && match?.paths.page) {
		pageShell = await loadShell(pathname)
		pageArtifact = await loadPage(pathname)
	}
	const patchLayouts =
		patchSegment && match
			? pageShell
				? dynamicLayouts
				: requiredLayoutIds(
						routerState,
						match.paths.layouts,
						match.params,
						dynamicLayouts,
					)
			: undefined
	const segmentHeads =
		patchSegment && match?.metadataSegments
			? match
					.metadataSegments({ params: match.params, error: match.error })
					.map(({ id, tasks }) => ({
						id: getSegmentId(id),
						metadata: new Metadata.Collection(baseMetadata).add(...tasks).run(),
					}))
			: undefined

	// completed build shells already contain the static layouts, page content
	// and suspended fallbacks, so navigations can commit them immediately
	const shellArtifact = match && shell ? await loadShell(pathname) : null

	if (shellArtifact) {
		const encoder = new TextEncoder()

		return {
			stream: new ReadableStream<Uint8Array>({
				start(controller) {
					controller.enqueue(encoder.encode(shellArtifact))
					controller.close()
				},
			}),
			statusState,
			ppr: true,
			nonce: effectiveNonce,
			type: 'ppr' as const,
			segment: 'shell' as const,
			redirectState,
			genericErrorState,
		}
	}

	// if there's no match then no user supplied error boundary
	// has been found, and we should server render a default
	// error screen
	if (!match) {
		statusState.current = 404
		const error = toHttpExceptionLike(
			request[Config.REQUEST_META_KEY].error ?? new HttpException(404, 'Not found'),
		)

		const title = `${error.status ? `${error.status} -` : ''}${error.message}`

		const rscPayload: RscPayload = {
			root: (
				<html lang="en">
					<head>
						<meta charSet="UTF-8" />
						<meta name="viewport" content="width=device-width, initial-scale=1.0" />
						<meta name="robots" content="noindex,nofollow" />

						<title>{title}</title>
					</head>

					<body>
						<DefaultErr error={error} />
					</body>
				</html>
			),
			returnValue,
			formState,
			clientCss: matchedClientCss,
			url: {
				pathname: url.pathname,
				search: url.search,
				hash: url.hash,
			},
		}

		return {
			// this path is a safety fallback when a prerender request
			// hits an unmatched route. In build prerender we force
			// mode to `full` so the 404/error shell resolves
			// immediately. In normal request-time rendering
			// we keep mode as null
			stream: RequestContext.write(
				{
					request,
					prerender: prerender ? 'full' : null,
					cache: {},
					nonce: effectiveNonce,
				},
				() =>
					renderToReadableStream(rscPayload, {
						temporaryReferences,
						onError,
					}),
			),
			statusState,
			ppr: false,
			nonce: effectiveNonce,
			type: routeType,
			segment: false,
			redirectState,
			genericErrorState,
		}
	}

	// check if this route is a candidate for ppr
	const ppr = routeType === 'ppr'
	const collection = new Metadata.Collection(baseMetadata)
	const metadata = collection
		.add(
			...(match.metadata?.({
				params: match.params,
				error: match.error,
			}) ?? []),
		)
		.run()

	const error = match.error ? toHttpExceptionLike(match.error) : undefined
	const layoutSegmentIds = match.paths.layouts.map(layout =>
		layout ? getSegmentId(layout) : null,
	)
	const pageSegmentId = match.paths.page ? getSegmentId(match.paths.page) : null

	const root = (
		<Tree
			depth={match.__depth}
			params={match.params}
			error={error}
			ui={match.ui}
			layoutIds={layoutSegmentIds}
			shell={shell && !patchSegment}
			patch={patchSegment}
			layoutFilter={patchLayouts}
			pageId={pageSegmentId}
			segmentHeads={segmentHeads}
		/>
	)

	const rscPayload: RscPayload = {
		root,
		returnValue,
		formState,
		clientCss: matchedClientCss,
		clientJs: matchedClientJs,
		metadata,
		type: routeType,
		segments: {
			layouts: layoutSegmentIds,
			page: pageSegmentId,
		},
		segmentable: shell,
		params: payloadParams,
		cache: {
			...(patchSegment ? { layouts: null, page: DEFAULT_PAGE_STALE_MS } : {}),
			...(dynamicLayouts.length > 0 ? { dynamicLayouts } : {}),
			...(invalidatedPaths && invalidatedPaths.length > 0 ? { invalidatedPaths } : {}),
		},
		url: {
			pathname: url.pathname,
			search: url.search,
		},
	}

	statusState.current = isHttpException(match.error) ? match.error.status : 200
	const context: RequestContextValue = {
		request,
		prerender: prerender ? (ppr ? 'ppr' : 'full') : null,
		cache: {},
		nonce: effectiveNonce,
	}
	function onRenderError(err: unknown) {
		if (isRedirect(err)) redirectState.current = toRedirect(err)
		else if (isHttpException(err)) statusState.current = toHttpException(err).status
		else if (!isKnownError(err) && !Prerender.isPostponed(err)) {
			statusState.current = 500
			genericErrorState.current = toHttpException(err)
		}

		return onError(err)
	}

	try {
		let stream = await RequestContext.write(context, () =>
			renderToReadableStream(rscPayload, {
				temporaryReferences,
				onError: onRenderError,
			}),
		)

		// PPR page patches only need the request-time boundaries. The static
		// page rows already live in the shell payload, so strip them from the
		// patch before it reaches the browser.
		if (
			patchSegment &&
			ppr &&
			pageShell &&
			!fullPatch &&
			match.paths.page &&
			!redirectState.current
		) {
			stream = stagePprPatchStream(
				stream,
				pageShell,
				pageSegmentId ?? match.paths.page,
				pageArtifact,
			)
		}

		return {
			stream,
			statusState,
			ppr,
			nonce: effectiveNonce,
			type: routeType,
			segment: patchSegment ? ('patch' as const) : false,
			redirectState,
			genericErrorState,
		}
	} catch (err) {
		logger.error('Failed to render the RSC payload', err)
		statusState.current = 500

		const title =
			err instanceof Error
				? 'status' in err
					? `${err.status} - ${err.message}`
					: `500 - ${err.message}`
				: '500 - Unknown server error'
		const error = toHttpExceptionLike(
			new Error(err instanceof Error ? err.message : 'Unknown server error', {
				cause: err,
			}),
		)

		return {
			// this branch renders the minimal error shell after the
			// main tree throws. We keep the same mode as the
			// request so helpers see consistent state
			// prevents mode drift on error paths
			stream: RequestContext.write(context, () =>
				renderToReadableStream(
					{
						root: (
							<html lang="en">
								<head>
									<meta charSet="UTF-8" />
									<meta name="viewport" content="width=device-width, initial-scale=1.0" />
									<meta name="robots" content="noindex,nofollow" />

									<title>{title}</title>
								</head>

								<body>
									<DefaultErr error={error} />
								</body>
							</html>
						),
						returnValue,
						formState,
						clientCss: matchedClientCss,
						url: {
							pathname: url.pathname,
							search: url.search,
						},
					},
					{
						temporaryReferences,
					},
				),
			),
			statusState,
			ppr: false,
			nonce: effectiveNonce,
			type: routeType,
			segment: false,
			redirectState,
			genericErrorState,
		}
	}
}

type ShellCacheEntry = {
	shell: Promise<string | null>
	dynamicLayouts?: Promise<string[]>
}

/**
 * Create the object exported by the generated RSC entry. Uses the generated config,
 * route manifest, and import map to build the router once, then returns an object
 * with a fetch method that handles requests.
 */
export function createHandler(
	config: RuntimeConfig,
	manifest: Manifest,
	importMap: ImportMap,
	options: HandlerOptions = {},
) {
	const assets = options.assets ?? nodeAssets
	const runtimeManifest = options.runtimeManifest ?? null
	const clientCssByRoute =
		runtimeManifest?.clientCssByRoute ?? options.devClientCssByRoute ?? {}
	const clientJsByRoute = runtimeManifest?.clientJsByRoute ?? {}
	// requests for /_solas and /_solas/* are reserved
	const SOLAS_ASSETS_URL_ROOT = `/${Config.ASSETS_DIR}`

	const prerenderPathMode = config.trailingSlash === 'always' ? 'always' : 'never'
	const security = withSecurityDefaults(config.security)
	const scheduler = new Scheduler()

	const resolveHeaders = createHeaderResolver(config.headers)
	const responseNonce = new WeakMap<Request, string>()
	const clientStyleHashes = [
		...new Set(
			Object.values(runtimeManifest?.artifacts ?? {}).flatMap(
				artifact => artifact.csp?.style ?? [],
			),
		),
	]
	const resolver = new Resolver(manifest, importMap)
	const shellCache = new Map<string, ShellCacheEntry>()
	const SHELL_CACHE_LIMIT = 64

	/**
	 * Load and cache one immutable PPR shell artifact. The cache is bounded so
	 * large apps do not retain every shell in memory.
	 */
	function getShell(pathname: string) {
		const cached = shellCache.get(pathname)

		if (cached) {
			// refresh the LRU position
			shellCache.delete(pathname)
			shellCache.set(pathname, cached)
			return cached
		}

		const entry: ShellCacheEntry = {
			shell: Prerender.loadShell(pathname, assets),
		}
		shellCache.set(pathname, entry)

		if (shellCache.size > SHELL_CACHE_LIMIT) {
			const oldest = shellCache.keys().next().value
			if (oldest !== undefined) shellCache.delete(oldest)
		}

		return entry
	}

	function loadShell(pathname: string) {
		return getShell(pathname).shell
	}

	/**
	 * Dynamic layout IDs come from the shell payload. Cache the parse alongside
	 * the shell so navigation patches do not repeat it.
	 */
	function loadDynamicLayouts(pathname: string) {
		const entry = getShell(pathname)
		entry.dynamicLayouts ??= entry.shell
			.then(shell => (shell ? Prerender.getDynamicLayouts(shell) : []))
			.catch(() => [])

		return entry.dynamicLayouts
	}

	/**
	 * Resolve the public origin of a request, including proxies.
	 */
	function requestOrigin(request: Request) {
		if (config.url) return new URL(config.url).origin

		const url = new URL(request.url)
		const protocol =
			takeFirst(request.headers.get('x-forwarded-proto')) ??
			url.protocol.replace(/:$/, '')
		const host =
			takeFirst(request.headers.get('x-forwarded-host')) ??
			takeFirst(request.headers.get('host')) ??
			url.host

		return `${protocol}://${host}`
	}

	/**
	 * Turn a redirect thrown during rendering into an HTTP response.
	 */
	function redirectResponse(
		redirect: Redirect,
		request: Request,
		status: number = redirect.status,
	) {
		const location = redirect.url.startsWith('/')
			? new URL(applyBasePath(redirect.url, BASE_PATH), requestOrigin(request)).toString()
			: redirect.url

		return Response.redirect(location, status)
	}

	/**
	 * Force the first RSC chunk to start the render, then check the request
	 * marker. This avoids a timeout or parsing the payload. Without a first
	 * pull, React can resolve the render promise before the page component has
	 * run and marked the request.
	 */
	async function primeRedirect(
		stream: ReadableStream<Uint8Array>,
		redirectState: RedirectState,
	) {
		const redirect = redirectState.current
		if (redirect) return { stream, redirect }

		const reader = stream.getReader()

		const first = await reader.read().catch(err => {
			reader.releaseLock()
			throw err
		})

		if (first.done) {
			reader.releaseLock()
			return {
				stream: new ReadableStream<Uint8Array>({
					start(controller) {
						controller.close()
					},
				}),
				redirect: redirectState.current,
			}
		}

		// let React finish the synchronous render work that produced the first
		// chunk before checking whether the page marked a redirect
		await new Promise(resolve => setTimeout(resolve, 0))

		const marked = redirectState.current
		if (marked) {
			await reader.cancel()
			return {
				stream: new ReadableStream<Uint8Array>({
					start(controller) {
						controller.close()
					},
				}),
				redirect: marked,
			}
		}

		return {
			stream: new ReadableStream<Uint8Array>({
				start(controller) {
					controller.enqueue(first.value)

					void (async () => {
						try {
							while (true) {
								const { done, value } = await reader.read()

								if (done) {
									controller.close()
									return
								}

								if (value) controller.enqueue(value)
							}
						} catch (err) {
							controller.error(err)
						}
					})()
				},
				cancel(reason) {
					return reader.cancel(reason)
				},
			}),
			redirect: undefined,
		}
	}

	/**
	 * Create the HTTP response for a single incoming request. Runs actions when needed,
	 * converts the payload into component, HTML, or prerender artifact responses, and
	 * applies the final status and headers.
	 */
	function getErrorMessage(status: HttpException.StatusCode) {
		switch (status) {
			case 401:
				return 'Unauthorised'
			case 403:
				return 'Forbidden'
			case 404:
				return 'Not found'
			case 500:
				return 'Internal Server Error'
		}
	}

	async function createResponse(request: Solas.Request) {
		const requestedError = Number(request.headers.get(`x-${Config.SLUG}-error`))

		if (
			request[Config.REQUEST_META_KEY].error === undefined &&
			isStatusCode(requestedError)
		) {
			request[Config.REQUEST_META_KEY].error = new HttpException(
				requestedError,
				getErrorMessage(requestedError),
			)
		}

		if (request[Config.REQUEST_META_KEY].action) {
			return withRevalidations(() => renderResponse(request))
		}

		return renderResponse(request)
	}

	async function renderResponse(request: Solas.Request) {
		let opts: {
			formState?: ReactFormState
			temporaryReferences?: unknown
			returnValue?: { ok: boolean; data: unknown }
		} = {
			formState: undefined,
			temporaryReferences: undefined,
			returnValue: undefined,
		}

		if (request[Config.REQUEST_META_KEY].action) {
			try {
				opts = await processActionRequest(request, {
					trustedOrigins: config.trustedOrigins,
					url: config.url,
				})
			} catch (err) {
				// progressive-enhancement form submissions cannot navigate with
				// JavaScript, so send a real redirect the browser can follow
				if (isRedirect(err)) {
					return redirectResponse(toRedirect(err), request, 303)
				}

				throw err
			}
		}

		const invalidatedPaths = request[Config.REQUEST_META_KEY].action
			? getRevalidatedPaths()
			: undefined

		const requestCsp = request.headers.get('content-security-policy')
		const configuredHeaders = await resolveHeaders(request)

		const clientNonce =
			isRscRequest(request) || request[Config.REQUEST_META_KEY].action
				? request.headers.get('x-solas-nonce')
				: null

		const generatedNonce =
			config.csp && !requestCsp ? clientNonce || crypto.randomUUID() : undefined

		if (config.csp && generatedNonce) {
			responseNonce.set(request, generatedNonce)
		}

		const nonce = requestCsp
			? resolveNonce(requestCsp, configuredHeaders, clientNonce)
			: (generatedNonce ?? resolveNonce(null, configuredHeaders, clientNonce))

		const requestPathname = new URL(request.url).pathname
		const requestLookupPath = normaliseTrailingSlash(requestPathname, prerenderPathMode)
		const effectivePrerenderMode = runtimeManifest?.artifacts[requestLookupPath]?.mode

		const loadPayload = () =>
			createPayload({
				request,
				resolver,
				loadShell,
				loadPage: pathname => Prerender.loadPage(pathname, assets),
				loadDynamicLayouts,
				baseMetadata: config.metadata,
				returnValue: opts.returnValue,
				formState: opts.formState,
				temporaryReferences: opts.temporaryReferences,
				nonce,
				clientCssByRoute,
				clientJsByRoute,
				effectivePrerenderMode,
				invalidatedPaths,
			})

		let payload = await loadPayload()
		let primed = await primeRedirect(await payload.stream, payload.redirectState)

		// a generic render failure has no HTTP boundary by default. Retry once
		// with a 500 attached so the tree can select the nearest five-hundred
		// boundary, or the default error screen when none exists.
		if (payload.genericErrorState.current) {
			void primed.stream.cancel().catch(() => {})
			request[Config.REQUEST_META_KEY].error = payload.genericErrorState.current
			payload = await loadPayload()
			primed = await primeRedirect(await payload.stream, payload.redirectState)
		}

		const {
			statusState,
			ppr,
			nonce: effectiveNonce,
			type,
			segment,
			redirectState,
		} = payload
		const stream = primed.stream

		if (primed.redirect) {
			void stream.cancel().catch(() => {})
			return redirectResponse(primed.redirect, request)
		}

		let status = statusState.current

		if (nullBodyStatuses.has(status)) {
			return new Response(null, {
				headers: {
					[`x-${Config.SLUG}-route-type`]: type,
					'Cache-Control': 'private, no-store',
					Vary: 'accept',
				},
				status,
			})
		}

		if (isRscRequest(request)) {
			return new Response(stream, {
				headers: {
					[`x-${Config.SLUG}-route-type`]: type,
					...(segment ? { [`x-${Config.SLUG}-segment`]: segment } : {}),
					'Cache-Control': 'private, no-store',
					'Content-Type': 'text/x-component; charset=utf-8',
					Vary: 'accept',
				},
				status,
			})
		}

		const mod = await import.meta.viteRsc.loadModule<SSRModule>('ssr', 'index')
		const pathname = requestPathname
		const lookupPath = requestLookupPath
		const runtimePpr = !import.meta.env.DEV && ppr

		async function tryErrorRecovery(err: unknown) {
			if (isRedirect(err)) return redirectResponse(toRedirect(err), request)

			if (request[Config.REQUEST_META_KEY].error) return null

			// retry once with the surfaced error attached so createPayload can
			// rebuild the route through the nearest matching status boundary
			request[Config.REQUEST_META_KEY].error = toHttpException(err)

			try {
				const { stream: retriedRscStream, statusState: retriedStatusState } =
					await createPayload({
						request,
						resolver,
						loadShell,
						loadPage: pathname => Prerender.loadPage(pathname, assets),
						loadDynamicLayouts,
						baseMetadata: config.metadata,
						returnValue: opts.returnValue,
						formState: opts.formState,
						temporaryReferences: opts.temporaryReferences,
						nonce,
						clientCssByRoute,
						clientJsByRoute,
						effectivePrerenderMode,
						invalidatedPaths,
					})

				const retriedStream = await retriedRscStream

				return {
					retriedStatus: retriedStatusState.current,
					retriedStream,
				}
			} finally {
				request[Config.REQUEST_META_KEY].error = undefined
			}
		}

		// prerender artifact requests bypass the normal document path so the
		// prerenderer gets structured JSON instead of a rendered html response
		if (
			request.headers.get(`x-${Config.SLUG}-prerender`) === '1' &&
			request.headers.get(`x-${Config.SLUG}-prerender-artifact`) === '1'
		) {
			try {
				const artifact = await mod.prerender(stream, {
					formState: opts.formState,
					ppr: runtimePpr,
					route: pathname,
				})

				return new Response(JSON.stringify(artifact), {
					headers: {
						'Cache-Control': 'private, no-store',
						'Content-Type': 'application/json; charset=utf-8',
						Vary: 'accept',
					},
					status: request.headers.has(`x-${Config.SLUG}-error`) ? 200 : status,
				})
			} catch (err) {
				const recovered = await tryErrorRecovery(err)
				if (recovered instanceof Response) return recovered

				if (recovered) {
					const artifact = await mod.prerender(recovered.retriedStream, {
						formState: opts.formState,
						ppr: false,
						route: pathname,
					})

					return new Response(JSON.stringify(artifact), {
						headers: {
							'Cache-Control': 'private, no-store',
							'Content-Type': 'application/json; charset=utf-8',
							Vary: 'accept',
						},
						status: request.headers.has(`x-${Config.SLUG}-error`) ? 200 : status,
					})
				}

				throw err
			}
		}

		async function settleRenderedRedirect(stream: ReadableStream<Uint8Array>) {
			await new Promise(resolve => setTimeout(resolve, 0))

			const redirect = redirectState.current
			if (!redirect) return null

			void stream.cancel().catch(() => {})
			return redirectResponse(redirect, request)
		}

		try {
			const artifactEntry = runtimePpr
				? (runtimeManifest?.artifacts[lookupPath] ?? null)
				: null

			const tryPrelude = artifactEntry?.mode === 'ppr'

			if (tryPrelude) {
				const postponedState = await Prerender.loadPostponedState(lookupPath, assets)
				const prelude = await Prerender.loadPrelude(lookupPath, assets)

				// resumable ppr responses splice fresh streamed content into the cached
				// prelude when postponed state is available for this route
				if (postponedState) {
					// the cached prelude already carries the static payload, only needs to
					// stream the html completions for postponed boundaries
					const resumeStream = await mod.resume(stream, postponedState, {
						nonce: effectiveNonce,
						injectPayload: false,
						onRedirect: redirect => {
							redirectState.current = redirect
						},
						onStatus: next => {
							statusState.current = next
						},
					})

					const redirect = await settleRenderedRedirect(resumeStream)
					if (redirect) return redirect

					status = statusState.current
					const body = prelude
						? Prerender.composePreludeAndResume(prelude, resumeStream, effectiveNonce)
						: resumeStream

					return new Response(body, {
						headers: {
							'Cache-Control': 'private, no-store',
							'Content-Type': 'text/html',
							Vary: 'accept',
						},
						status,
					})
				}
			}

			const htmlStream = await mod.ssr(stream, {
				formState: opts.formState,
				nonce: effectiveNonce,
				ppr: runtimePpr,
				onRedirect: redirect => {
					redirectState.current = redirect
				},
				onStatus: next => {
					statusState.current = next
				},
			})

			const redirect = await settleRenderedRedirect(htmlStream)
			if (redirect) return redirect

			status = statusState.current
			return new Response(htmlStream, {
				headers: {
					'Cache-Control': 'private, no-store',
					'Content-Type': 'text/html',
					Vary: 'accept',
				},
				status,
			})
		} catch (err) {
			const recovered = await tryErrorRecovery(err)
			if (recovered instanceof Response) return recovered

			if (recovered) {
				const retriedHtmlStream = await mod.ssr(recovered.retriedStream, {
					formState: opts.formState,
					nonce: effectiveNonce,
					ppr: false,
					onRedirect: redirect => {
						redirectState.current = redirect
					},
					onStatus: next => {
						statusState.current = next
					},
				})

				const redirect = await settleRenderedRedirect(retriedHtmlStream)
				if (redirect) return redirect

				status = statusState.current
				return new Response(retriedHtmlStream, {
					headers: {
						'Cache-Control': 'private, no-store',
						'Content-Type': 'text/html',
						Vary: 'accept',
					},
					status,
				})
			}

			throw err
		}
	}

	/**
	 * Serve the saved HTML for a fully prerendered route. Runs as the route
	 * handler, after middleware, so middleware applies to static routes too. It
	 * returns null for anything else (a route without a saved prerender or an RSC
	 * navigation), so the caller falls back to rendering.
	 */
	/**
	 * Serve the standalone static page payload used by PPR client navigation.
	 * This is a build artifact, so it bypasses route rendering entirely.
	 */
	async function servePprPage(req: Request) {
		if (import.meta.env.DEV) return null
		if (req.method !== 'GET' && req.method !== 'HEAD') return null

		const url = new URL(req.url)
		const pageRequest =
			url.searchParams.get('__solas-ppr-page') === '1' ||
			req.headers.get(`x-${Config.SLUG}-ppr-page`) === '1'

		if (!pageRequest) return null

		const routedPath = stripBasePath(new URL(req.url).pathname, BASE_PATH)
		if (routedPath == null) return null

		const lookupPath = normaliseTrailingSlash(routedPath, prerenderPathMode)
		const page = await Prerender.loadPage(lookupPath, assets)
		if (!page) return null

		return new Response(req.method === 'HEAD' ? null : page, {
			headers: {
				'Cache-Control': 'public, max-age=0, must-revalidate',
				'Content-Type': 'text/x-component; charset=utf-8',
				[`x-${Config.SLUG}-ppr-page`]: '1',
				[`x-${Config.SLUG}-ppr-page-version`]: '1',
				Vary: 'accept',
			},
			status: 200,
		})
	}

	async function serveFullPrerender(req: Solas.Request) {
		if (import.meta.env.DEV) return null
		if (req[Config.REQUEST_META_KEY].error) return null
		if (req.headers.get(`x-${Config.SLUG}-prerender-artifact`) === '1') return null
		if (!runtimeManifest) return null

		const routedPath = stripBasePath(new URL(req.url).pathname, BASE_PATH)
		if (routedPath == null) return null

		const lookupPath = normaliseTrailingSlash(routedPath, prerenderPathMode)
		if (runtimeManifest.artifacts[lookupPath]?.mode !== 'full') return null

		const rsc = isRscRequest(req)
		const res = await HttpRouter.serveStatic(
			assets,
			{
				namespace: 'static',
				path: rsc
					? Prerender.staticRscPath(lookupPath, prerenderPathMode)
					: Prerender.staticRoutePath(lookupPath, prerenderPathMode),
			},
			req,
			config.precompress,
			rsc
				? {
						// fully prerendered routes are immutable per build, so allow them
						// to be cached and revalidated instead of forcing no-store
						'Cache-Control': 'public, max-age=0, must-revalidate',
						'Content-Type': 'text/x-component; charset=utf-8',
						Vary: 'accept',
						[`x-${Config.SLUG}-route-type`]: 'full',
					}
				: {
						'Cache-Control': 'public, max-age=0, must-revalidate',
						'Content-Type': 'text/html; charset=utf-8',
						Vary: 'accept',
					},
		)

		return res.status === 404 ? null : res
	}

	const httpRouter = createHttpRouter(
		config,
		manifest,
		importMap,
		createResponse,
		serveFullPrerender,
	)

	/**
	 * Hash sources for a prerendered document. The route's own scripts are
	 * immutable, while the union of prerendered styles also covers style tags a
	 * client navigation can insert from another route.
	 */
	function getCspHashes(req: Request, res: Response) {
		if (!runtimeManifest) return

		const contentType = res.headers.get('content-type')

		if (!contentType?.toLowerCase().startsWith('text/html')) return

		const routedPath = stripBasePath(new URL(req.url).pathname, BASE_PATH)

		if (routedPath == null) return

		const lookupPath = normaliseTrailingSlash(routedPath, prerenderPathMode)
		const artifact = runtimeManifest.artifacts[lookupPath]

		if (!artifact?.csp) return

		return {
			script: artifact.csp.script,
			style: [...new Set([...artifact.csp.style, ...clientStyleHashes])],
		}
	}

	/**
	 * Add the configured `headers` and any prerender CSP hashes to a response.
	 * Clones the response so immutable ones (redirects, cached assets) can still
	 * be augmented.
	 */
	async function withHeaders(res: Response, req: Request) {
		const headers = new Headers(res.headers)
		let changed = security.headers ? applySecurityHeaders(headers, req) : false

		if (config.headers) {
			const entries = await resolveHeaders(req)
			const requestCsp = req.headers.get('content-security-policy')

			for (const [key, value] of Object.entries(entries)) {
				if (requestCsp && key.toLowerCase() === 'content-security-policy') continue

				headers.set(key, value)
				changed = true
			}
		}

		const hashes = getCspHashes(req, res)
		const isHtml = res.headers.get('content-type')?.toLowerCase().startsWith('text/html')
		const nonce = responseNonce.get(req)

		if (config.csp && !req.headers.has('content-security-policy') && isHtml) {
			const built = buildPolicy(config.csp.directives, { nonce, hashes })

			if (built) {
				headers.set('content-security-policy', built)
				changed = true
			}
		}

		const csp = headers.get('content-security-policy')

		if (hashes && csp) {
			const updated = addHashesToPolicy(csp, hashes)

			if (updated !== csp) {
				headers.set('content-security-policy', updated)
				changed = true
			}
		}

		if (!changed) return res

		return new Response(res.body, {
			status: res.status,
			statusText: res.statusText,
			headers,
		})
	}

	async function dispatch(req: Request) {
		const url = new URL(req.url)
		const method = req.method.toUpperCase()

		// fast path
		if (method !== 'GET' && method !== 'HEAD') return httpRouter.fetch(req)

		const {
			routedPath,
			path: canonicalPath,
			pathname: canonicalPathname,
		} = resolveRequestPath(url.pathname, BASE_PATH, config.trailingSlash)

		if (
			canonicalPathname != null &&
			(method === 'GET' || method === 'HEAD') &&
			canonicalPathname !== url.pathname
		) {
			url.pathname = canonicalPathname
			return Response.redirect(url.toString(), 308)
		}

		// block the bare /_solas namespace; only concrete solas asset files
		// under /_solas/* are valid
		if (routedPath === SOLAS_ASSETS_URL_ROOT) {
			return new Response('Forbidden', { status: 403 })
		}

		if (routedPath?.startsWith(`${SOLAS_ASSETS_URL_ROOT}/`)) {
			const asset = toClientAsset(
				`${Config.ASSETS_DIR}/${routedPath.slice(`${SOLAS_ASSETS_URL_ROOT}/`.length)}`,
			)

			// pass through bad-request or forbidden responses from path resolution
			if (asset instanceof Response) return asset

			return HttpRouter.serveStatic(assets, asset, req, config.precompress, {
				'Cache-Control': 'public, immutable, max-age=31536000',
			})
		}

		if (routedPath && runtimeManifest?.publicFiles.has(routedPath)) {
			const asset = toClientAsset(routedPath.slice(1))

			// pass through bad-request or forbidden responses from path resolution
			if (asset instanceof Response) return asset

			return HttpRouter.serveStatic(assets, asset, req, config.precompress)
		}

		const pprPage = await servePprPage(req)
		if (pprPage) return pprPage

		// the path is already canonical here: a mismatched shape redirected above,
		// so hand the resolved path to the router rather than letting it recompute
		// the base path and trailing slash a second time
		return httpRouter.fetch(req, canonicalPath)
	}

	// vite-plugin-rsc entrypoint
	return {
		async fetch(req: Request) {
			// build-time prerenders should not be cut off by the request timeout
			const isPrerender = req.headers.get(`x-${Config.SLUG}-prerender`) === '1'
			const configuredTimeout = security.requestTimeoutMs

			// the timeout only applies to normal requests with a finite positive
			// configured value
			const timeoutEnabled =
				!isPrerender && Number.isFinite(configuredTimeout) && configuredTimeout > 0
			const timeoutMs = timeoutEnabled ? configuredTimeout : 0

			// the controller carries the timeout signal into the dispatched request
			const controller = timeoutMs > 0 ? new AbortController() : undefined

			// the scheduler returns a cancel function, keep it so cleanup can stop
			// the pending timeout once the request settles
			let cancelTimeout: (() => void) | undefined

			// forward a client disconnect into the same signal so handler work stops
			// for either reason
			const onAbort = controller ? () => controller.abort(req.signal.reason) : undefined

			if (controller && onAbort) {
				if (req.signal.aborted) {
					controller.abort(req.signal.reason)
				} else {
					req.signal.addEventListener('abort', onAbort, { once: true })
				}
			}

			function cleanup() {
				cancelTimeout?.()

				if (onAbort) {
					req.signal.removeEventListener('abort', onAbort)
				}
			}

			// apply the body limit and timeout signal before dispatch
			let request: Request

			try {
				request = applyRequestGuards(req, {
					bodyLimitBytes: security.bodyLimitBytes,
					signal: controller?.signal,
				})
			} catch (err) {
				cleanup()

				if (isPayloadTooLarge(err)) {
					return withHeaders(fail(413, 'Payload too large'), req)
				}

				throw err
			}

			// dispatch starts the request work and returns its promise
			const work = dispatch(request)

			try {
				if (!controller) return withHeaders(await work, req)

				// create the fallback response only if a timeout or abort actually
				// needs it
				let timeoutResponse: Response | undefined

				const getTimeoutResponse = () => {
					timeoutResponse ??= fail(504, 'Request timeout')
					return timeoutResponse
				}

				// resolve this promise from the scheduler when the deadline passes
				const timeout = new Promise<Response>(resolve => {
					cancelTimeout = scheduler.schedule(timeoutMs, () => {
						// abort first so cooperative handler work sees the cancellation
						controller.abort()

						// then settle the race with the timeout response
						resolve(getTimeoutResponse())
					})
				})

				// aborting the signal can make the handler reject; map an aborted
				// signal to the timeout response and let real errors propagate
				const guardedWork = work.catch(err => {
					if (controller.signal.aborted) return getTimeoutResponse()
					throw err
				})

				// race the guarded handler against the deadline so a stalled handler
				// cannot hold the request open past the timeout
				const response = await Promise.race([guardedWork, timeout])

				// apply configured and security headers to whichever side won
				return withHeaders(response, req)
			} finally {
				cleanup()
			}
		},
	}
}

/**
 * Build a Solas request handler over an {@link Assets} store.
 *
 * Loads the runtime manifest and constructs the RSC handler, defaulting to the
 * Node standard library for assets. Platform adapters pass their own store (for
 * example the Cloudflare `ASSETS` binding), so the same generated entry runs
 * unchanged across runtimes.
 */
export type RuntimeHandlerOptions = HandlerOptions & {
	config: RuntimeConfig
	manifest: Manifest
	importMap: ImportMap
}

export async function createRuntimeHandler(options: RuntimeHandlerOptions) {
	const { config, manifest, importMap, assets = nodeAssets, ...handlerOptions } = options

	// development renders from source; do not pick up stale build artifacts
	// left in dist/.solas by a previous production build
	const runtimeManifest = import.meta.env.DEV
		? null
		: await RuntimeManifest.loadManifest(assets)

	return createHandler(config, manifest, importMap, {
		...handlerOptions,
		assets,
		runtimeManifest,
	})
}

function onError(err: unknown) {
	if (err == null) return

	const digest = getKnownDigest(err)

	if (digest) return digest
	if (isKnownError(err)) return

	logger.error('RSC rendering failed', err)
}
