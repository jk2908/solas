import { renderToReadableStream } from '@vitejs/plugin-rsc/rsc'
import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('@vitejs/plugin-rsc/rsc', () => ({
	renderToReadableStream: vi.fn(
		() =>
			new ReadableStream<Uint8Array>({
				start(controller) {
					controller.close()
				},
			}),
	),
}))

import type { HttpRouter } from '../../../../src/internal/http-router/router.js'
import type { RuntimeConfig } from '../../../../src/types.js'
import * as Config from '../../../../src/config.js'
import { createHandler } from '../../../../src/internal/env/rsc.js'
import { HttpException } from '../../../../src/internal/navigation/http-exception.js'
import { Redirect } from '../../../../src/internal/navigation/redirect.js'
import { UNSAFE_DEFAULTS } from '../../../../src/internal/server/security.js'
import { createEndpoint, createSegment } from '../../../utils.js'

const config = {
	precompress: false,
	trailingSlash: 'never',
	trustedOrigins: [],
} as RuntimeConfig

describe('createHandler', () => {
	afterEach(() => {
		vi.unstubAllEnvs()
	})

	it('prefetches dynamic routes in full', async () => {
		const handler = createHandler(
			config,
			{ '/dynamic': createSegment('/dynamic', { prerender: false }) },
			{ 'p_/dynamic': { middlewares: [] } },
		)

		const response = await handler.fetch(
			new Request('http://localhost/dynamic', {
				headers: {
					accept: 'text/x-component',
					[`x-${Config.SLUG}-prefetch`]: '1',
				},
			}),
		)

		expect(response.status).toBe(200)
		expect(response.headers.get(`x-${Config.SLUG}-route-type`)).toBe('dynamic')
		expect(response.body).not.toBeNull()
	})

	it('returns a segmentable shell for PPR prefetches', async () => {
		const handler = createHandler(
			config,
			{ '/writing': createSegment('/writing', { prerender: 'ppr' }) },
			{ 'p_/writing': { middlewares: [] } },
		)

		const response = await handler.fetch(
			new Request('http://localhost/writing', {
				headers: {
					accept: 'text/x-component',
					[`x-${Config.SLUG}-prefetch`]: '1',
				},
			}),
		)

		expect(response.status).toBe(200)
		expect(response.body).not.toBeNull()
		expect(response.headers.get(`x-${Config.SLUG}-route-type`)).toBe('ppr')
	})

	it('returns a page/layout patch for a patch request', async () => {
		const handler = createHandler(
			config,
			{ '/writing': createSegment('/writing', { prerender: 'ppr' }) },
			{ 'p_/writing': { middlewares: [] } },
		)

		const response = await handler.fetch(
			new Request('http://localhost/writing', {
				headers: {
					accept: 'text/x-component',
					[`x-${Config.SLUG}-segment`]: 'patch',
					[`x-${Config.SLUG}-router-state`]: JSON.stringify({
						segments: [],
					}),
				},
			}),
		)

		expect(response.status).toBe(200)
		expect(response.body).not.toBeNull()
		expect(response.headers.get(`x-${Config.SLUG}-route-type`)).toBe('ppr')
		expect(response.headers.get(`x-${Config.SLUG}-segment`)).toBe('patch')
	})

	it('does not serve the shell for a patch prefetch', async () => {
		const handler = createHandler(
			config,
			{ '/writing': createSegment('/writing', { prerender: 'ppr' }) },
			{ 'p_/writing': { middlewares: [] } },
			{
				assets: {
					exists: async () => true,
					readText: async () => '0:{}',
					readBuffer: async () => new ArrayBuffer(0),
					mimeType: () => 'application/octet-stream',
				},
			},
		)

		const response = await handler.fetch(
			new Request('http://localhost/writing', {
				headers: {
					accept: 'text/x-component',
					[`x-${Config.SLUG}-prefetch`]: '1',
					[`x-${Config.SLUG}-segment`]: 'patch',
					[`x-${Config.SLUG}-router-state`]: JSON.stringify({
						tree: { id: 'shell', kind: 'shell' },
					}),
				},
			}),
		)

		expect(response.status).toBe(200)
		expect(response.headers.get(`x-${Config.SLUG}-route-type`)).toBe('ppr')
		expect(response.headers.get(`x-${Config.SLUG}-segment`)).toBe('patch')
	})

	it('reuses the shell artifact for repeated patch prefetches', async () => {
		let reads = 0
		const handler = createHandler(
			config,
			{ '/writing': createSegment('/writing', { prerender: 'ppr' }) },
			{ 'p_/writing': { middlewares: [] } },
			{
				assets: {
					exists: async () => true,
					readText: async () => {
						reads += 1
						return '0:{}'
					},
					readBuffer: async () => new ArrayBuffer(0),
					mimeType: () => 'application/octet-stream',
				},
			},
		)

		const request = () =>
			new Request('http://localhost/writing', {
				headers: {
					accept: 'text/x-component',
					[`x-${Config.SLUG}-prefetch`]: '1',
					[`x-${Config.SLUG}-segment`]: 'patch',
					[`x-${Config.SLUG}-router-state`]: JSON.stringify({
						tree: { id: 'shell', kind: 'shell' },
					}),
				},
			})

		await handler.fetch(request())
		await handler.fetch(request())

		expect(reads).toBe(1)
	})

	it('serves the build-time RSC payload for a full route', async () => {
		vi.stubEnv('DEV', false)
		const payload = '0:{"root":"full"}'
		const html = '<html>full</html>'
		const assets = {
			exists: async () => true,
			readText: async () => payload,
			readBuffer: async (asset: { path: string }) =>
				new Response(asset.path === 'about.rsc.txt' ? payload : html).arrayBuffer(),
			mimeType: () => 'application/octet-stream',
		}
		const handler = createHandler(
			config,
			{ '/about': createSegment('/about', { prerender: 'full' }) },
			{ 'p_/about': { middlewares: [] } },
			{
				assets,
				runtimeManifest: {
					artifacts: { '/about': { mode: 'full', files: ['html'] } },
					publicFiles: new Set(),
				},
			},
		)

		const rsc = await handler.fetch(
			new Request('http://localhost/about', {
				headers: { accept: 'text/x-component' },
			}),
		)

		expect(await rsc.text()).toBe(payload)
		expect(rsc.headers.get('content-type')).toContain('text/x-component')
		expect(rsc.headers.get(`x-${Config.SLUG}-route-type`)).toBe('full')

		const document = await handler.fetch(
			new Request('http://localhost/about', { headers: { accept: 'text/html' } }),
		)

		expect(await document.text()).toBe(html)
		expect(document.headers.get('content-type')).toContain('text/html')
	})

	it('returns an HTTP redirect when a page redirects before streaming', async () => {
		vi.mocked(renderToReadableStream).mockImplementationOnce((_payload, options) => {
			options?.onError?.(new Redirect('/target'))
			return new ReadableStream<Uint8Array>({
				start(controller) {
					controller.close()
				},
			})
		})

		const handler = createHandler(
			config,
			{ '/redirect': createSegment('/redirect', { prerender: false }) },
			{ 'p_/redirect': { middlewares: [] } },
		)

		const response = await handler.fetch(
			new Request('http://internal/redirect', {
				headers: {
					'x-forwarded-proto': 'https',
					'x-forwarded-host': 'example.com',
				},
			}),
		)

		expect(response.status).toBe(307)
		expect(response.headers.get('location')).toBe('https://example.com/target')
	})

	it('uses a full artifact mode for a declared PPR route', async () => {
		const handler = createHandler(
			config,
			{ '/writing': createSegment('/writing', { prerender: 'ppr' }) },
			{ 'p_/writing': { middlewares: [] } },
			{
				runtimeManifest: {
					artifacts: { '/writing': { mode: 'full' } },
					publicFiles: new Set(),
				},
			},
		)

		const response = await handler.fetch(
			new Request('http://localhost/writing', {
				headers: {
					accept: 'text/x-component',
					[`x-${Config.SLUG}-prefetch`]: '1',
				},
			}),
		)

		expect(response.status).toBe(200)
		expect(response.headers.get(`x-${Config.SLUG}-route-type`)).toBe('full')
		expect(response.body).not.toBeNull()
	})

	it('renders a request-time error in dynamic mode on a PPR route', async () => {
		const handler = createHandler(
			config,
			{ '/writing': createSegment('/writing', { prerender: 'ppr' }) },
			{ 'p_/writing': { middlewares: [] } },
		)

		const response = await handler.fetch(
			new Request('http://localhost/writing', {
				headers: {
					accept: 'text/x-component',
					[`x-${Config.SLUG}-error`]: '404',
				},
			}),
		)

		expect(response.status).toBe(404)
		expect(response.headers.get(`x-${Config.SLUG}-route-type`)).toBe('dynamic')
	})

	it('does not serve a full artifact when middleware marks an error', async () => {
		vi.stubEnv('DEV', false)

		const middleware: HttpRouter.Middleware = (req, next) => {
			req[Config.REQUEST_META_KEY].error = new HttpException(404, 'Missing')
			return next()
		}

		const assets = {
			exists: async () => true,
			readText: async () => '0:{"root":"full"}',
			readBuffer: async () => new Response('static-full').arrayBuffer(),
			mimeType: () => 'application/octet-stream',
		}

		const handler = createHandler(
			config,
			{ '/about': createSegment('/about', { prerender: 'full' }) },
			{ 'p_/about': { middlewares: [middleware] } },
			{
				assets,
				runtimeManifest: {
					artifacts: { '/about': { mode: 'full', files: ['html'] } },
					publicFiles: new Set(),
				},
			},
		)

		const response = await handler.fetch(
			new Request('http://localhost/about', {
				headers: { accept: 'text/x-component' },
			}),
		)

		expect(response.status).toBe(404)
		expect(response.headers.get(`x-${Config.SLUG}-route-type`)).toBe('dynamic')
		expect(await response.text()).not.toBe('static-full')
	})

	it('adds default security headers to responses', async () => {
		const handler = createHandler(
			config,
			{ '/about': createSegment('/about') },
			{ 'p_/about': { middlewares: [] } },
		)

		const response = await handler.fetch(
			new Request('http://localhost/about', {
				headers: { accept: 'text/x-component' },
			}),
		)

		expect(response.headers.get('x-content-type-options')).toBe('nosniff')
		expect(response.headers.get('x-frame-options')).toBe('DENY')
		expect(response.headers.get('referrer-policy')).toBe(
			'strict-origin-when-cross-origin',
		)
		expect(response.headers.get('cross-origin-opener-policy')).toBe('same-origin')
		expect(response.headers.get('cross-origin-resource-policy')).toBe('same-origin')
	})

	it('lets configured headers override security defaults', async () => {
		const handler = createHandler(
			{
				...config,
				headers: { 'x-frame-options': 'SAMEORIGIN' },
			},
			{ '/about': createSegment('/about') },
			{ 'p_/about': { middlewares: [] } },
		)

		const response = await handler.fetch(
			new Request('http://localhost/about', {
				headers: { accept: 'text/x-component' },
			}),
		)

		expect(response.headers.get('x-frame-options')).toBe('SAMEORIGIN')
		expect(response.headers.get('x-content-type-options')).toBe('nosniff')
	})

	it('allows security defaults to be disabled', async () => {
		const handler = createHandler(
			{ ...config, security: UNSAFE_DEFAULTS },
			{ '/about': createSegment('/about') },
			{ 'p_/about': { middlewares: [] } },
		)

		const response = await handler.fetch(
			new Request('http://localhost/about', {
				headers: { accept: 'text/x-component' },
			}),
		)

		expect(response.headers.get('x-content-type-options')).toBeNull()
		expect(response.headers.get('x-frame-options')).toBeNull()
	})

	it('rejects request bodies above the configured limit', async () => {
		const handler = createHandler(
			{
				...config,
				security: { bodyLimitBytes: 5, requestTimeoutMs: Number.POSITIVE_INFINITY },
			},
			{ '/api/upload': createEndpoint('/api/upload', { method: 'post' }) },
			{
				'e_/api/upload': {
					endpoint: () => new Response('ok'),
				},
			},
		)

		const response = await handler.fetch(
			new Request('http://localhost/api/upload', {
				method: 'POST',
				headers: { 'content-length': '6' },
				body: '123456',
			}),
		)

		expect(response.status).toBe(413)
		expect(await response.json()).toEqual({
			error: { status: 413, message: 'Payload too large' },
		})
	})

	it('rejects streamed request bodies above the configured limit', async () => {
		const handler = createHandler(
			{
				...config,
				security: { bodyLimitBytes: 5, requestTimeoutMs: Number.POSITIVE_INFINITY },
			},
			{ '/api/upload': createEndpoint('/api/upload', { method: 'post' }) },
			{
				'e_/api/upload': {
					endpoint: async req => {
						await req.text()
						return new Response('ok')
					},
				},
			},
		)

		const response = await handler.fetch(
			new Request('http://localhost/api/upload', {
				method: 'POST',
				body: '123456',
			}),
		)

		expect(response.status).toBe(413)
	})

	it('times out slow endpoint requests', async () => {
		const handler = createHandler(
			{
				...config,
				security: { bodyLimitBytes: Number.POSITIVE_INFINITY, requestTimeoutMs: 10 },
			},
			{ '/api/slow': createEndpoint('/api/slow') },
			{
				'e_/api/slow': {
					endpoint: async () => {
						await new Promise(resolve => setTimeout(resolve, 50))
						return new Response('ok')
					},
				},
			},
		)

		const response = await handler.fetch(new Request('http://localhost/api/slow'))

		expect(response.status).toBe(504)
		expect(await response.json()).toEqual({
			error: { status: 504, message: 'Request timeout' },
		})
	})

	it('adds HSTS on HTTPS production responses', async () => {
		vi.stubEnv('DEV', false)
		const handler = createHandler(
			config,
			{ '/about': createSegment('/about') },
			{ 'p_/about': { middlewares: [] } },
		)

		const response = await handler.fetch(
			new Request('https://localhost/about', {
				headers: { accept: 'text/x-component' },
			}),
		)

		expect(response.headers.get('strict-transport-security')).toBe(
			'max-age=15552000; includeSubDomains',
		)
	})
})
