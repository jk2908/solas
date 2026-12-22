import { describe, it, expect, vi } from 'vitest'

vi.mock('@vitejs/plugin-rsc/rsc', () => ({
	createTemporaryReferenceSet: vi.fn(),
	decodeAction: vi.fn(),
	decodeFormState: vi.fn(),
	decodeReply: vi.fn(),
	loadServerAction: vi.fn(),
}))

import { createHttpRouter } from '../../../../src/internal/http-router/create-http-router.js'
import { HttpRouter } from '../../../../src/internal/http-router/router.js'
import { HttpException } from '../../../../src/internal/navigation/http-exception.js'

const rsc = () => new Response('rsc')

function makeManifestEntry(
	id: string,
	path: string,
	kind: string,
	overrides: Record<string, unknown> = {},
) {
	return {
		__id: id,
		__path: path,
		__params: [],
		__kind: kind,
		method: 'get',
		...overrides,
	}
}

function pageEntry(path: string, id?: string) {
	return makeManifestEntry(id ?? path.replace(/[^a-z]/g, ''), path, '$P', {
		paths: {
			layouts: [],
			'401s': [],
			'403s': [],
			'404s': [],
			'500s': [],
			loaders: [],
			middlewares: [],
		},
	})
}

function endpointEntry(path: string, id?: string) {
	return makeManifestEntry(id ?? `${path.replace(/[^a-z]/g, '')}-endpoint`, path, '$E')
}

describe('createHttpRouter', () => {
	it('creates a router from page-only manifest', () => {
		const manifest: any = { '/about': [pageEntry('/about')] }
		const importMap: any = { about: { middlewares: [] } }

		const router = createHttpRouter({}, manifest, importMap, rsc)
		expect(router).toBeInstanceOf(HttpRouter)
	})

	it('throws for standalone endpoint with missing handler', () => {
		const manifest: any = { '/api/data': [endpointEntry('/api/data', 'api')] }
		const importMap: any = { api: {} }

		expect(() => createHttpRouter({}, manifest, importMap, rsc)).toThrow(
			'no handler was found for endpoint',
		)
	})

	it('creates a router from endpoint-only manifest with handler', () => {
		const endpointHandler = () => new Response('data')
		const manifest: any = { '/api/data': [endpointEntry('/api/data', 'api-data')] }
		const importMap: any = { 'api-data': { endpoint: endpointHandler } }

		const router = createHttpRouter({}, manifest, importMap, rsc)
		expect(router).toBeInstanceOf(HttpRouter)
	})

	it('passes the request to endpoint handlers with no declared parameters', async () => {
		let received: Request | undefined

		// a default parameter gives the function a `.length` of 0
		function endpointHandler(req = undefined as unknown as Request) {
			received = req
			return new Response('data')
		}

		const manifest: any = { '/api/data': [endpointEntry('/api/data', 'api-data')] }
		const importMap: any = { 'api-data': { endpoint: endpointHandler } }
		const router = createHttpRouter({}, manifest, importMap, rsc)

		await router.fetch(new Request('https://example.com/api/data'))

		expect(received).toBeInstanceOf(Request)
	})

	it('creates a unified page+endpoint route', () => {
		const endpointHandler = () => new Response('json-data')
		const manifest: any = {
			'/page': [pageEntry('/page', 'page'), endpointEntry('/page', 'page-endpoint')],
		}
		const importMap: any = {
			page: { middlewares: [] },
			'page-endpoint': { endpoint: endpointHandler },
		}

		const router = createHttpRouter({}, manifest, importMap, rsc)
		expect(router).toBeInstanceOf(HttpRouter)
	})

	it('throws for over-length route groups', () => {
		const manifest: any = { '/bad': [{}, {}, {}] }
		expect(() => createHttpRouter({}, manifest, {}, rsc)).toThrow(
			'unexpected route group length',
		)
	})

	it('throws for unified group without page entry', () => {
		const manifest: any = {
			'/bad': [endpointEntry('/bad', 'e'), endpointEntry('/bad', 'e2')],
		}
		expect(() => createHttpRouter({}, manifest, {}, rsc)).toThrow('missing a page entry')
	})

	it('runs middleware before serving a full prerender', async () => {
		const order: string[] = []

		const middleware: HttpRouter.Middleware = async (_req, next) => {
			order.push('middleware')

			const res = await next()
			res.headers.set('x-middleware', 'ran')

			return res
		}

		const servePrerender = vi.fn(async () => {
			order.push('prerender')
			return new Response('static')
		})

		const manifest: any = { '/about': [pageEntry('/about')] }
		const importMap: any = { about: { middlewares: [middleware] } }

		const router = createHttpRouter({}, manifest, importMap, rsc, servePrerender)
		const res = await router.fetch(
			new Request('https://example.com/about', { headers: { accept: 'text/html' } }),
		)

		expect(order).toEqual(['middleware', 'prerender'])
		expect(await res.text()).toBe('static')
		expect(res.headers.get('x-middleware')).toBe('ran')
	})

	it('lets a short-circuiting middleware win over a prerender', async () => {
		const middleware: HttpRouter.Middleware = () =>
			new Response('blocked', { status: 403 })
		const servePrerender = vi.fn(async () => new Response('static'))

		const manifest: any = { '/about': [pageEntry('/about')] }
		const importMap: any = { about: { middlewares: [middleware] } }

		const router = createHttpRouter({}, manifest, importMap, rsc, servePrerender)
		const res = await router.fetch(new Request('https://example.com/about'))

		expect(res.status).toBe(403)
		expect(servePrerender).not.toHaveBeenCalled()
	})

	it('renders rsc when there is no prerender to serve', async () => {
		const servePrerender = vi.fn(async () => null)

		const manifest: any = { '/about': [pageEntry('/about')] }
		const importMap: any = { about: { middlewares: [] } }

		const router = createHttpRouter({}, manifest, importMap, rsc, servePrerender)
		const res = await router.fetch(new Request('https://example.com/about'))

		expect(await res.text()).toBe('rsc')
		expect(servePrerender).toHaveBeenCalledOnce()
	})

	it('returns a JSON response for endpoint errors', async () => {
		const render = vi.fn(() => new Response('rsc'))
		const endpoint = async () => {
			throw new HttpException(404, 'Missing')
		}
		const manifest: any = { '/api/data': [endpointEntry('/api/data', 'api')] }
		const importMap: any = { api: { endpoint } }

		const router = createHttpRouter({}, manifest, importMap, render)
		const res = await router.fetch(new Request('https://example.com/api/data'))

		expect(res.status).toBe(404)
		expect(res.headers.get('content-type')).toContain('application/json')
		expect(await res.json()).toEqual({ error: { status: 404, message: 'Missing' } })
		expect(render).not.toHaveBeenCalled()
	})

	it('does not expose unexpected endpoint error details', async () => {
		const endpoint = async () => {
			throw new Error('database password leaked')
		}
		const manifest: any = { '/api/data': [endpointEntry('/api/data', 'api')] }
		const importMap: any = { api: { endpoint } }

		const router = createHttpRouter({}, manifest, importMap, rsc)
		const res = await router.fetch(new Request('https://example.com/api/data'))

		expect(res.status).toBe(500)
		expect(await res.json()).toEqual({
			error: { status: 500, message: 'Internal Server Error' },
		})
	})

	it('uses onEndpointError for custom endpoint error responses', async () => {
		const endpoint = () => {
			throw new Error('failed')
		}
		const manifest: any = { '/api/data': [endpointEntry('/api/data', 'api')] }
		const importMap: any = { api: { endpoint } }

		const router = createHttpRouter(
			{
				onEndpointError: (_error, req) =>
					new Response(`failed: ${new URL(req.url).pathname}`, { status: 418 }),
			},
			manifest,
			importMap,
			rsc,
		)
		const res = await router.fetch(new Request('https://example.com/api/data'))

		expect(res.status).toBe(418)
		expect(await res.text()).toBe('failed: /api/data')
	})

	it('awaits onEndpointError promises', async () => {
		const endpoint = () => {
			throw new Error('failed')
		}
		const manifest: any = { '/api/data': [endpointEntry('/api/data', 'api')] }
		const importMap: any = { api: { endpoint } }

		const router = createHttpRouter(
			{
				onEndpointError: async () => {
					await Promise.resolve()
					return new Response('async error', { status: 418 })
				},
			},
			manifest,
			importMap,
			rsc,
		)
		const res = await router.fetch(new Request('https://example.com/api/data'))

		expect(res.status).toBe(418)
		expect(await res.text()).toBe('async error')
	})

	it('handles endpoint middleware errors as JSON', async () => {
		const middleware: HttpRouter.Middleware = () => {
			throw new HttpException(403, 'Forbidden')
		}
		const manifest: any = { '/api/data': [endpointEntry('/api/data', 'api')] }
		const importMap: any = {
			api: { endpoint: () => new Response('ok'), middlewares: [middleware] },
		}

		const router = createHttpRouter({}, manifest, importMap, rsc)
		const res = await router.fetch(new Request('https://example.com/api/data'))

		expect(res.status).toBe(403)
		expect(await res.json()).toEqual({ error: { status: 403, message: 'Forbidden' } })
	})

	it('returns 405 with Allow for a wrong endpoint method', async () => {
		const manifest: any = { '/api/data': [endpointEntry('/api/data', 'api')] }
		const importMap: any = { api: { endpoint: () => new Response('ok') } }

		const router = createHttpRouter({}, manifest, importMap, rsc)
		const res = await router.fetch(
			new Request('https://example.com/api/data', { method: 'POST' }),
		)

		expect(res.status).toBe(405)
		expect(res.headers.get('allow')).toBe('GET, HEAD, OPTIONS')
	})

	it('answers OPTIONS with 204 and Allow', async () => {
		const manifest: any = { '/api/data': [endpointEntry('/api/data', 'api')] }
		const importMap: any = { api: { endpoint: () => new Response('ok') } }

		const router = createHttpRouter({}, manifest, importMap, rsc)
		const res = await router.fetch(
			new Request('https://example.com/api/data', { method: 'OPTIONS' }),
		)

		expect(res.status).toBe(204)
		expect(res.headers.get('allow')).toBe('GET, HEAD, OPTIONS')
	})

	it('does not parse multipart action bodies for endpoints', async () => {
		const form = new FormData()
		form.set('$ACTION_KEY', 'ignored')

		const manifest: any = {
			'/api/upload': [{ ...endpointEntry('/api/upload', 'upload'), method: 'post' }],
		}
		const importMap: any = { upload: { endpoint: () => new Response('uploaded') } }

		const router = createHttpRouter({}, manifest, importMap, rsc)
		const res = await router.fetch(
			new Request('https://example.com/api/upload', { method: 'POST', body: form }),
		)

		expect(res.status).toBe(200)
		expect(await res.text()).toBe('uploaded')
	})
})
