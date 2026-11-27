import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@vitejs/plugin-rsc/rsc', () => ({
	createTemporaryReferenceSet: vi.fn(),
	decodeAction: vi.fn(),
	decodeFormState: vi.fn(),
	decodeReply: vi.fn(),
	loadServerAction: vi.fn(),
}))

import * as Config from '../../../../src/config.js'
import {
	nodeAssets,
	type AssetRef,
	type Assets,
} from '../../../../src/internal/assets.js'
import { HttpRouter } from '../../../../src/internal/http-router/router.js'
import {
	getAlternatePathname,
	isRscRequest,
	normaliseTrailingSlash,
	resolveRequestPath,
	toPathPattern,
} from '../../../../src/internal/http-router/utils.js'

const ok = () => new Response('ok')
const handler = () => vi.fn().mockReturnValue(new Response('ok'))
const http = (path: string) => new Request(`http://localhost${path}`)

describe('toPathPattern', () => {
	it('returns root pattern for "/"', () => {
		expect(toPathPattern('/')).toEqual({
			path: '/',
			wildcardNames: new Set(),
			optionalWildcardNames: new Set(),
		})
	})

	it('converts a static route', () => {
		expect(toPathPattern('/about').path).toBe('/about')
	})

	it('converts dynamic :param segments', () => {
		expect(toPathPattern('/posts/:id').path).toBe('/posts/:id')
	})

	it('names wildcard params', () => {
		const r = toPathPattern('/docs/*', ['slug'])
		expect(r.path).toBe('/docs/*slug')
		expect(r.wildcardNames).toEqual(new Set(['slug']))
	})

	it('marks optional wildcard params', () => {
		const r = toPathPattern('/docs/**', ['slug'])
		expect(r.path).toBe('/docs{/*slug}')
		expect(r.wildcardNames).toEqual(new Set(['slug']))
		expect(r.optionalWildcardNames).toEqual(new Set(['slug']))
	})

	it('escapes regex chars in static segments', () => {
		expect(toPathPattern('/search.+').path).toBe('/search\\.\\+')
	})
})

describe('normaliseTrailingSlash', () => {
	it('preserves root', () => expect(normaliseTrailingSlash('/')).toBe('/'))
	it('collapses repeated trailing slashes', () => {
		expect(normaliseTrailingSlash('/about///', 'never')).toBe('/about')
		expect(normaliseTrailingSlash('/about///', 'always')).toBe('/about/')
	})
	it('strips trailing slash with "never"', () =>
		expect(normaliseTrailingSlash('/about/', 'never')).toBe('/about'))
	it('adds trailing slash with "always"', () =>
		expect(normaliseTrailingSlash('/about', 'always')).toBe('/about/'))
	it('passes through with "ignore"', () =>
		expect(normaliseTrailingSlash('/about/', 'ignore')).toBe('/about/'))
	it('defaults to "never"', () =>
		expect(normaliseTrailingSlash('/about/')).toBe('/about'))
})

describe('getAlternatePathname', () => {
	it('swaps trailing slash', () => {
		expect(getAlternatePathname('/about')).toBe('/about/')
		expect(getAlternatePathname('/about/')).toBe('/about')
	})
	it('returns root for root', () => expect(getAlternatePathname('/')).toBe('/'))
})

describe('resolveRequestPath', () => {
	const base = '/docs/'

	it('resolves routes under a base path', () => {
		expect(resolveRequestPath('/docs/about', base, 'never')).toEqual({
			routedPath: '/about',
			path: '/about',
			pathname: '/docs/about',
		})
	})

	it('keeps both route shapes in ignore mode', () => {
		expect(resolveRequestPath('/docs/about', base, 'ignore')).toEqual({
			routedPath: '/about',
			path: '/about',
			pathname: '/docs/about',
		})
		expect(resolveRequestPath('/docs/about/', base, 'ignore')).toEqual({
			routedPath: '/about/',
			path: '/about/',
			pathname: '/docs/about/',
		})
	})

	it('canonicalises the base root even in ignore mode', () => {
		// this is the only shape `ignore` does not leave alone, and the case
		// that used to disagree between the dispatch layer and the router
		expect(resolveRequestPath('/docs', base, 'ignore')).toEqual({
			routedPath: '/',
			path: '/',
			pathname: '/docs/',
		})
		expect(resolveRequestPath('/docs/', base, 'ignore')).toEqual({
			routedPath: '/',
			path: '/',
			pathname: '/docs/',
		})
	})

	it('applies the trailing-slash policy', () => {
		expect(resolveRequestPath('/docs/about/', base, 'never')).toEqual({
			routedPath: '/about/',
			path: '/about',
			pathname: '/docs/about',
		})
		expect(resolveRequestPath('/docs/about', base, 'always')).toEqual({
			routedPath: '/about',
			path: '/about/',
			pathname: '/docs/about/',
		})
	})

	it('returns nulls for paths outside the base', () => {
		expect(resolveRequestPath('/other', base, 'never')).toEqual({
			routedPath: null,
			path: null,
			pathname: null,
		})
	})

	it('leaves root-base paths unchanged', () => {
		expect(resolveRequestPath('/about/', '/', 'ignore')).toEqual({
			routedPath: '/about/',
			path: '/about/',
			pathname: '/about/',
		})
		expect(resolveRequestPath('/', '/', 'never')).toEqual({
			routedPath: '/',
			path: '/',
			pathname: '/',
		})
	})
})

describe('HttpRouter', () => {
	function createRouter() {
		return new HttpRouter()
	}
	function addRoute(router: HttpRouter, path: string, h = handler()) {
		return router.add(path, 'GET', h)
	}

	describe('static routes', () => {
		it('matches a registered GET route', async () => {
			const h = handler()
			const router = addRoute(createRouter(), '/', h)

			const res = await router.fetch(http('/'))
			expect(res.status).toBe(200)
			expect(await res.text()).toBe('ok')
		})

		it('returns 404 for unmatched routes', async () => {
			const res = await createRouter().fetch(http('/nope'))
			expect(res.status).toBe(404)
		})

		it('matches HEAD against GET when HEAD not registered', async () => {
			const h = handler()
			const router = addRoute(createRouter(), '/page', h)

			const res = await router.fetch(
				new Request('http://localhost/page', { method: 'HEAD' }),
			)
			expect(res.status).toBe(200)
		})

		it('uses method-specific HEAD handler when registered', async () => {
			const h = vi.fn().mockReturnValue(new Response('head-ok'))
			const router = createRouter().add('/page', 'GET', ok).add('/page', 'HEAD', h)

			const res = await router.fetch(
				new Request('http://localhost/page', { method: 'HEAD' }),
			)
			expect(await res.text()).toBe('head-ok')
		})
	})

	describe('dynamic routes', () => {
		it('extracts :param values', async () => {
			const router = createRouter().add('/posts/:id', 'GET', async req => {
				const meta = req.__SOLAS__
				return new Response(JSON.stringify(meta.match!.params))
			})
			const res = await router.fetch(http('/posts/42'))
			expect(await res.json()).toEqual({ id: '42' })
		})

		it('prefers static over dynamic for same-length paths', async () => {
			const router = createRouter()
				.add('/:slug', 'GET', () => new Response('dynamic'))
				.add('/about', 'GET', () => new Response('static'))

			const res = await router.fetch(http('/about'))
			expect(await res.text()).toBe('static')
		})
	})

	describe('wildcard routes', () => {
		it('matches wildcard paths', async () => {
			const h = handler()
			const router = createRouter().add('/docs/*', 'GET', h)

			const res = await router.fetch(http('/docs/guide/intro'))
			expect(res.status).toBe(200)
		})

		it('does not match when path is shorter than prefix', async () => {
			const h = vi.fn()
			const router = createRouter().add('/docs/*', 'GET', h)
			await router.fetch(http('/other'))
			expect(h).not.toHaveBeenCalled()
		})

		it('matches optional wildcard routes at the prefix and below', async () => {
			const router = createRouter().add('/docs/**', 'GET', () => new Response('optional'))

			expect(await (await router.fetch(http('/docs'))).text()).toBe('optional')
			expect(await (await router.fetch(http('/docs/a'))).text()).toBe('optional')
			expect(await (await router.fetch(http('/docs/a/b'))).text()).toBe('optional')
		})

		it('prefers exact and required wildcard routes over optional wildcards', async () => {
			const router = createRouter()
				.add('/docs/**', 'GET', () => new Response('optional'))
				.add('/docs/*', 'GET', () => new Response('required'))
				.add('/docs', 'GET', () => new Response('exact'))

			expect(await (await router.fetch(http('/docs'))).text()).toBe('exact')
			expect(await (await router.fetch(http('/docs/a'))).text()).toBe('required')
		})

		it('applies trailing slash policy to optional wildcard routes', async () => {
			const never = createRouter().add('/docs/**', 'GET', ok)
			expect((await never.fetch(http('/docs/'))).status).toBe(308)
			expect((await never.fetch(http('/docs/a/'))).status).toBe(308)

			const ignore = new HttpRouter({ trailingSlash: 'ignore' }).add(
				'/docs/**',
				'GET',
				ok,
			)
			expect((await ignore.fetch(http('/docs'))).status).toBe(200)
			expect((await ignore.fetch(http('/docs/'))).status).toBe(200)
		})

		it('runs middleware for optional wildcard routes', async () => {
			const calls: string[] = []
			const router = createRouter()
				.use(async (_, next) => {
					calls.push('middleware')
					return next()
				})
				.add('/docs/**', 'GET', () => new Response('ok'))

			await router.fetch(http('/docs'))
			await router.fetch(http('/docs/a'))
			expect(calls).toEqual(['middleware', 'middleware'])
		})
	})

	describe('route specificity', () => {
		it('static > dynamic > wildcard', async () => {
			const router = createRouter()
				.add('/*', 'GET', () => new Response('wildcard'))
				.add('/:slug', 'GET', () => new Response('dynamic'))
				.add('/static', 'GET', () => new Response('static'))

			const fetchText = async (p: string) => (await router.fetch(http(p))).text()
			expect(await fetchText('/static')).toBe('static')
			expect(await fetchText('/dynamic-slug')).toBe('dynamic')
		})

		it('prefers longer prefix match in wildcards', async () => {
			const router = createRouter()
				.add('/a/*', 'GET', () => new Response('short'))
				.add('/a/b/*', 'GET', () => new Response('long'))

			const res = await router.fetch(http('/a/b/c'))
			expect(await res.text()).toBe('long')
		})
	})

	describe('trailing slash', () => {
		it('"always" redirects non-trailing to trailing', async () => {
			const router = new HttpRouter({ trailingSlash: 'always' }).add('/about/', 'GET', ok)

			const res = await router.fetch(http('/about'))
			expect(res.status).toBe(308)
			expect(res.headers.get('location')).toMatch(/\/about\/$/)
		})

		it('"never" redirects trailing to non-trailing', async () => {
			const router = new HttpRouter({ trailingSlash: 'never' }).add('/about', 'GET', ok)

			const res = await router.fetch(http('/about/'))
			expect(res.status).toBe(308)
		})

		it('"ignore" accepts both forms on a static route', async () => {
			const h = handler()
			const router = new HttpRouter({ trailingSlash: 'ignore' }).add('/about', 'GET', h)

			expect((await router.fetch(http('/about'))).status).toBe(200)
			expect((await router.fetch(http('/about/'))).status).toBe(200)
		})
	})

	describe('middleware', () => {
		function mw(name: string): HttpRouter.Middleware {
			return async (_, next) => {
				order.push(name)
				return next()
			}
		}
		let order: string[]

		beforeEach(() => {
			order = []
		})

		it('runs global middleware before handler', async () => {
			const router = createRouter()
				.use(mw('global'))
				.add('/test', 'GET', async () => {
					order.push('handler')
					return new Response('ok')
				})

			await router.fetch(http('/test'))
			expect(order).toEqual(['global', 'handler'])
		})

		it('runs route middleware before handler', async () => {
			const router = createRouter().add(
				'/test',
				'GET',
				async () => {
					order.push('handler')
					return new Response('ok')
				},
				[],
				[mw('mw')],
			)

			await router.fetch(http('/test'))
			expect(order).toEqual(['mw', 'handler'])
		})

		it('global runs before route middleware', async () => {
			const router = createRouter()
				.use(mw('global'))
				.add(
					'/test',
					'GET',
					async () => {
						order.push('handler')
						return new Response('ok')
					},
					[],
					[mw('route-mw')],
				)

			await router.fetch(http('/test'))
			expect(order).toEqual(['global', 'route-mw', 'handler'])
		})

		it('middleware can short-circuit the handler', async () => {
			const router = createRouter()
				.use(async () => new Response('blocked', { status: 403 }))
				.add('/test', 'GET', ok)

			const res = await router.fetch(http('/test'))
			expect(res.status).toBe(403)
			expect(await res.text()).toBe('blocked')
		})

		it('passes a replacement request through next()', async () => {
			let seen: string | null = null

			const router = createRouter()
				.use(async (req, next) => {
					const headers = new Headers(req.headers)
					headers.set('x-test', 'replaced')
					return next(new Request(req, { headers }))
				})
				.use(async (req, next) => {
					seen = req.headers.get('x-test')
					return next()
				})
				.add('/test', 'GET', async req => {
					return new Response(req.headers.get('x-test') ?? 'missing')
				})

			const res = await router.fetch(http('/test'))

			expect(seen).toBe('replaced')
			expect(await res.text()).toBe('replaced')
		})

		it('preserves request metadata when a middleware replaces the request', async () => {
			const router = createRouter()
				.use(async (req, next) => {
					const headers = new Headers(req.headers)
					headers.set('x-test', 'replaced')
					return next(new Request(req, { headers }))
				})
				.add('/test', 'GET', async req => {
					const meta = req[Config.REQUEST_META_KEY]
					return new Response(meta?.match ? 'meta' : 'missing')
				})

			const res = await router.fetch(http('/test'))

			expect(await res.text()).toBe('meta')
		})

		it('preserves the request body when a middleware replaces the request', async () => {
			const router = createRouter()
				.use(async (req, next) => {
					const headers = new Headers(req.headers)
					headers.set('x-test', 'replaced')
					return next(new Request(req, { headers }))
				})
				.add('/test', 'POST', async req => new Response(await req.text()))

			const res = await router.fetch(
				new Request('http://localhost/test', { method: 'POST', body: 'hello' }),
			)

			expect(await res.text()).toBe('hello')
		})

		it('throws on double next() call', async () => {
			const router = createRouter().add(
				'/test',
				'GET',
				ok,
				[],
				[
					async (_, next) => {
						await next()
						return next()
					},
				],
			)

			await expect(router.fetch(http('/test'))).rejects.toThrow(
				'next() was called more than once',
			)
		})
	})

	describe('error handling', () => {
		it('custom error handler catches routing failures', async () => {
			const router = createRouter().error(() => new Response('caught', { status: 418 }))

			const res = await router.fetch(http('/nonexistent'))
			expect(res.status).toBe(418)
		})

		it('custom error handler catches handler throws', async () => {
			const router = createRouter()
				.add('/boom', 'GET', () => {
					throw new Error('kaboom')
				})
				.error(err => new Response(err.message, { status: 500 }))

			const res = await router.fetch(http('/boom'))
			expect(res.status).toBe(500)
			expect(await res.text()).toBe('kaboom')
		})

		it('default 500 for handler throws without error handler', async () => {
			const router = createRouter().add('/boom', 'GET', () => {
				throw new Error('kaboom')
			})

			const res = await router.fetch(http('/boom'))
			expect(res.status).toBe(500)
		})
	})

	describe('route metadata on request', () => {
		it('attaches match metadata for matched routes', async () => {
			const router = createRouter().add('/meta', 'GET', async req => {
				const meta = req.__SOLAS__
				expect(meta.match).toBeTruthy()
				expect(meta.match?.route.path).toBe('/meta')
				expect(meta.action).toBe(false)
				return new Response('ok')
			})

			const res = await router.fetch(http('/meta'))
			expect(res.status).toBe(200)
		})

		it('attaches error metadata for unmatched routes', async () => {
			const router = createRouter().error((_err, req) => {
				const meta = req.__SOLAS__
				expect(meta.match).toBeNull()
				expect(meta.error).toBeTruthy()
				return new Response('error', { status: 404 })
			})

			await router.fetch(http('/absent'))
		})
	})

	describe('serveStatic', () => {
		function fakeAssets(files: Record<string, string>) {
			const exists = vi.fn(async (asset: AssetRef) => asset.path in files)
			const readBuffer = vi.fn(
				async (asset: AssetRef) =>
					new TextEncoder().encode(files[asset.path]).buffer as ArrayBuffer,
			)

			const assets: Assets = {
				exists,
				readText: async () => '',
				readBuffer,
				mimeType: () => 'text/html',
			}

			return { assets, exists, readBuffer }
		}

		it('returns 404 for missing files', async () => {
			const res = await HttpRouter.serveStatic(
				nodeAssets,
				{ namespace: 'client', path: 'nonexistent/file.txt' },
				http('/'),
			)
			expect(res.status).toBe(404)
		})

		it('skips the second existence check when a brotli variant exists', async () => {
			const { assets, exists } = fakeAssets({
				'about.html': 'plain',
				'about.html.br': 'compressed',
			})
			const req = new Request('http://localhost/about', {
				headers: { 'accept-encoding': 'br' },
			})

			const res = await HttpRouter.serveStatic(
				assets,
				{ namespace: 'static', path: 'about.html' },
				req,
				true,
			)

			expect(res.status).toBe(200)
			expect(res.headers.get('Content-Encoding')).toBe('br')
			expect(res.headers.get('Vary')).toBe('Accept-Encoding')
			expect(res.headers.get('Content-Length')).toBe('10')
			expect(await res.text()).toBe('compressed')
			expect(exists).toHaveBeenCalledTimes(1)
		})

		it('keeps an existing Vary header when precompression is enabled', async () => {
			const { assets } = fakeAssets({ 'about.html': 'plain' })

			const res = await HttpRouter.serveStatic(
				assets,
				{ namespace: 'static', path: 'about.html' },
				http('/about'),
				true,
				{ Vary: 'Accept' },
			)

			expect(res.headers.get('Vary')).toBe('Accept, Accept-Encoding')
		})

		it('checks the original when no brotli variant exists', async () => {
			const { assets, exists } = fakeAssets({ 'about.html': 'plain' })
			const req = new Request('http://localhost/about', {
				headers: { 'accept-encoding': 'br' },
			})

			const res = await HttpRouter.serveStatic(
				assets,
				{ namespace: 'static', path: 'about.html' },
				req,
				true,
			)

			expect(res.status).toBe(200)
			expect(res.headers.get('Content-Encoding')).toBeNull()
			expect(res.headers.get('Content-Length')).toBe('5')
			expect(await res.text()).toBe('plain')
			expect(exists).toHaveBeenCalledTimes(2)
		})
	})

	describe('resolved path', () => {
		it('uses a caller-resolved path instead of recomputing it', async () => {
			const router = addRoute(createRouter(), '/about')

			// a document request to /about/ would normally redirect to /about
			const redirect = await router.fetch(http('/about/'))
			expect(redirect.status).toBe(308)

			// the dispatch layer has already normalised the path and owns the
			// redirect, so the router can match directly
			const res = await router.fetch(http('/about/'), '/about')
			expect(res.status).toBe(200)
		})
	})
})

describe('isRscRequest', () => {
	const withAccept = (accept?: string) =>
		new Request('http://localhost/', accept ? { headers: { accept } } : undefined)

	it('is true only when the client asks for the RSC payload', () => {
		expect(isRscRequest(withAccept('text/x-component'))).toBe(true)
	})

	it('is false for documents and unqualified requests', () => {
		expect(isRscRequest(withAccept('text/html'))).toBe(false)
		expect(isRscRequest(withAccept('text/html,text/x-component'))).toBe(false)
		expect(isRscRequest(withAccept('*/*'))).toBe(false)
		expect(isRscRequest(withAccept())).toBe(false)
	})
})
