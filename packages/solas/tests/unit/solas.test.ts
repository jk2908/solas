import { afterEach, describe, expect, it, vi } from 'vitest'

import { getVersion } from '../../src/utils/version.js'

import * as Config from '../../src/config.js'
import * as Events from '../../src/events.js'
import { getManifestPath } from '../../src/manifest.js'

describe('Solas', () => {
	describe('Config', () => {
		it('has expected constants', () => {
			expect(Config.NAME).toBe('Solas')
			expect(Config.SLUG).toBe('solas')
			expect(Config.PKG_NAME).toBe('@jk2908/solas')
			expect(Config.OUT_DIR).toBe('dist')
			expect(Config.APP_DIR).toBe('app')
			expect(Config.GENERATED_DIR).toBe('.solas')
			expect(Config.ENTRY_RSC).toBe('entry.rsc.tsx')
			expect(Config.ENTRY_SSR).toBe('entry.ssr.tsx')
			expect(Config.ENTRY_BROWSER).toBe('entry.browser.tsx')
			expect(Config.ASSETS_DIR).toBe('_solas')
			expect(Config.PUBLIC_DIR).toBe('public')
			expect(Config.RUNTIME_MANIFEST).toBe('runtime-manifest.json')
			expect(Config.REQUEST_META_KEY).toBe('__SOLAS__')
		})

		it('has expected log levels', () => {
			expect(Config.LOG_LEVELS).toEqual(['debug', 'info', 'warn', 'error', 'fatal'])
		})

		it('has expected prerender modes', () => {
			expect(Config.PRERENDER_MODES).toEqual(['full', 'ppr'])
			expect(Config.PRERENDER_OPTIONS).toEqual(['full', 'ppr', false])
		})

		it('has expected trailing slash modes', () => {
			expect(Config.TRAILING_SLASH_MODES).toEqual(['always', 'never', 'ignore'])
		})

		it('has expected route extensions', () => {
			expect(Config.PAGE_EXTENSIONS).toEqual(['tsx', 'jsx'])
			expect(Config.API_EXTENSIONS).toEqual(['ts', 'js', 'mts', 'mjs'])
			expect(Config.ROUTE_EXTENSIONS).toEqual(['tsx', 'jsx', 'ts', 'js', 'mts', 'mjs'])
		})

		describe('route files', () => {
			it('accepts every api extension for endpoints and middleware', () => {
				for (const ext of Config.API_EXTENSIONS) {
					expect(Config.ROUTE_FILE_RE.test(`/app/api/+endpoint.${ext}`)).toBe(true)
					expect(Config.ROUTE_FILE_RE.test(`/app/+middleware.${ext}`)).toBe(true)
					expect(Config.ENDPOINT_FILE_RE.test(`/app/api/+endpoint.${ext}`)).toBe(true)
					expect(Config.ROUTE_EXTENSION_RE.test(`/app/api/+endpoint.${ext}`)).toBe(true)
				}
			})

			it('accepts component extensions for pages and layouts', () => {
				expect(Config.ROUTE_FILE_RE.test('/app/+page.tsx')).toBe(true)
				expect(Config.ROUTE_FILE_RE.test('/app/+layout.jsx')).toBe(true)
			})

			it.each(['cts', 'cjs'])('rejects CommonJS %s routes', ext => {
				expect(Config.ROUTE_FILE_RE.test(`/app/api/+endpoint.${ext}`)).toBe(false)
				expect(Config.ENDPOINT_FILE_RE.test(`/app/api/+endpoint.${ext}`)).toBe(false)
				expect(Config.ROUTE_EXTENSION_RE.test(`/app/api/+endpoint.${ext}`)).toBe(false)
			})

			it('does not treat ordinary modules as route files', () => {
				expect(Config.ROUTE_FILE_RE.test('/app/api/helper.ts')).toBe(false)
				expect(Config.ENDPOINT_FILE_RE.test('/app/api/+page.tsx')).toBe(false)
			})
		})

		it('Config.$ is a symbol', () => {
			expect(typeof Config.$).toBe('symbol')
			expect(Config.$.toString()).toBe('Symbol(solas)')
		})

		describe('validate', () => {
			it('returns empty object for undefined input', () => {
				expect(Config.validate(undefined)).toEqual({})
			})

			it('throws for non-object input', () => {
				expect(() => Config.validate('string')).toThrow()
				expect(() => Config.validate(42)).toThrow()
			})

			it('throws for unknown keys', () => {
				expect(() => Config.validate({ unknownKey: true })).toThrow('Unknown config key')
			})

			it('rejects invalid URL', () => {
				expect(() => Config.validate({ url: 'not-a-url' })).toThrow(
					'url must be a valid URL',
				)
			})

			it('rejects URL with wrong protocol', () => {
				expect(() => Config.validate({ url: 'ftp://example.com' })).toThrow(
					'url must use http:// or https://',
				)
			})

			it('accepts valid http/https URLs', () => {
				expect(Config.validate({ url: 'https://example.com' })).toHaveProperty(
					'url',
					'https://example.com',
				)
			})

			it('rejects invalid prerender', () => {
				expect(() => Config.validate({ prerender: 'invalid' })).toThrow()
			})

			it('accepts valid prerender values', () => {
				expect(Config.validate({ prerender: 'full' })).toHaveProperty('prerender', 'full')
				expect(Config.validate({ prerender: 'ppr' })).toHaveProperty('prerender', 'ppr')
				expect(Config.validate({ prerender: false })).toHaveProperty('prerender', false)
			})

			it('rejects invalid precompress', () => {
				expect(() => Config.validate({ precompress: 'yes' })).toThrow()
			})

			it('accepts valid precompress', () => {
				expect(Config.validate({ precompress: true })).toHaveProperty('precompress', true)
			})

			it('accepts and validates preloadClientChunks', () => {
				expect(Config.validate({ preloadClientChunks: false })).toHaveProperty(
					'preloadClientChunks',
					false,
				)
				expect(() => Config.validate({ preloadClientChunks: 'yes' })).toThrow(
					'preloadClientChunks must be a boolean',
				)
			})

			it('accepts a positive router cache byte budget', () => {
				expect(Config.validate({ router: { cache: { maxBytes: 1024 } } })).toHaveProperty(
					'router.cache.maxBytes',
					1024,
				)
			})

			it('accepts a positive router cache ttl', () => {
				expect(Config.validate({ router: { cache: { ttl: 500 } } })).toHaveProperty(
					'router.cache.ttl',
					500,
				)
			})

			it('accepts a layout cache entry limit', () => {
				expect(
					Config.validate({ router: { cache: { maxLayoutEntries: 25 } } }),
				).toHaveProperty('router.cache.maxLayoutEntries', 25)
			})

			it('accepts a router cache mode', () => {
				expect(
					Config.validate({ router: { cache: { mode: 'prerendered' } } }),
				).toHaveProperty('router.cache.mode', 'prerendered')
			})

			it('rejects invalid router cache modes', () => {
				expect(() => Config.validate({ router: { cache: { mode: 'yes' } } })).toThrow(
					'router.cache.mode must be one of',
				)
			})

			it('rejects the removed router cache enabled flag', () => {
				expect(() => Config.validate({ router: { cache: { enabled: true } } })).toThrow(
					'Unknown router.cache key: enabled',
				)
			})

			it('rejects invalid router cache ttl', () => {
				expect(() => Config.validate({ router: { cache: { ttl: 0 } } })).toThrow(
					'router.cache.ttl must be a positive integer',
				)
			})

			it('rejects invalid router cache byte budgets', () => {
				expect(() => Config.validate({ router: { cache: { maxBytes: 0 } } })).toThrow(
					'router.cache.maxBytes must be a positive integer',
				)
				expect(() => Config.validate({ router: { cache: { maxBytes: 1.5 } } })).toThrow(
					'router.cache.maxBytes must be a positive integer',
				)
				expect(() => Config.validate({ router: { cache: { maxBytes: '1' } } })).toThrow(
					'router.cache.maxBytes must be a positive integer',
				)
			})

			it('rejects invalid layout cache entry limits', () => {
				expect(() =>
					Config.validate({ router: { cache: { maxLayoutEntries: 0 } } }),
				).toThrow('router.cache.maxLayoutEntries must be a positive integer')
			})

			it('accepts route map settings', () => {
				const filter = (route: string) => !route.startsWith('/admin')
				const routeMap = { max: 25, filter }
				const config = Config.validate({
					router: {
						cache: {
							routeMap,
						},
					},
				})

				expect(config).toHaveProperty('router.cache.routeMap', routeMap)
				expect(
					Config.validate({ router: { cache: { routeMap: false } } }),
				).toHaveProperty('router.cache.routeMap', false)
			})

			it('rejects invalid route map settings', () => {
				expect(() => Config.validate({ router: { cache: { routeMap: 'yes' } } })).toThrow(
					'router.cache.routeMap must be a boolean or an object',
				)
				expect(() =>
					Config.validate({ router: { cache: { routeMap: { max: 0 } } } }),
				).toThrow('router.cache.routeMap.max must be a positive integer')
				expect(() =>
					Config.validate({ router: { cache: { routeMap: { filter: 'yes' } } } }),
				).toThrow('router.cache.routeMap.filter must be a function')
				expect(() =>
					Config.validate({ router: { cache: { routeMap: { unknown: true } } } }),
				).toThrow('Unknown router.cache.routeMap key: unknown')
			})

			it('accepts security options and onEndpointError', () => {
				const onEndpointError = () => new Response('error')
				const config = Config.validate({
					security: {
						headers: false,
						bodyLimitBytes: 1024,
						requestTimeoutMs: Number.POSITIVE_INFINITY,
					},
					onEndpointError,
				})

				expect(config).toHaveProperty('security.bodyLimitBytes', 1024)
				expect(config).toHaveProperty('onEndpointError', onEndpointError)
			})

			it('rejects invalid security options', () => {
				expect(() => Config.validate({ security: { headers: 'yes' } })).toThrow(
					'security.headers must be a boolean',
				)
				expect(() => Config.validate({ security: { bodyLimitBytes: -1 } })).toThrow(
					'security.bodyLimitBytes must be a positive integer or Infinity',
				)
				expect(() => Config.validate({ security: { requestTimeoutMs: 1.5 } })).toThrow(
					'security.requestTimeoutMs must be a positive integer or Infinity',
				)
				expect(() => Config.validate({ security: { unknown: true } })).toThrow(
					'Unknown security key: unknown',
				)
				expect(() => Config.validate({ onEndpointError: 'yes' })).toThrow(
					'onEndpointError must be a function',
				)
			})

			it('accepts a structured CSP config', () => {
				const csp = {
					directives: {
						'default-src': ['self'],
						'script-src': ['self'],
					},
				}

				expect(Config.validate({ csp })).toHaveProperty('csp', csp)
			})

			it('rejects invalid CSP directives', () => {
				expect(() =>
					Config.validate({
						csp: { directives: { 'script-src': 'self' } },
					}),
				).toThrow('csp.directives.script-src must be an array of strings')
			})

			it('rejects a CSP config and a raw CSP header together', () => {
				expect(() =>
					Config.validate({
						csp: { directives: { 'default-src': ['self'] } },
						headers: { 'Content-Security-Policy': "default-src 'self'" },
					}),
				).toThrow('csp cannot be combined with a Content-Security-Policy header')
			})

			it('rejects invalid trailingSlash', () => {
				expect(() => Config.validate({ trailingSlash: 'sometimes' })).toThrow()
			})

			it('accepts valid trailingSlash', () => {
				expect(Config.validate({ trailingSlash: 'always' })).toHaveProperty(
					'trailingSlash',
					'always',
				)
			})

			it('accepts sitemap', () => {
				expect(Config.validate({ sitemap: true })).toHaveProperty('sitemap', true)
				expect(Config.validate({ sitemap: false })).toHaveProperty('sitemap', false)
			})

			it('rejects sitemap as object without routes function', () => {
				expect(() => Config.validate({ sitemap: {} })).toThrow(
					'sitemap.routes must be a function',
				)
			})

			it('accepts sitemap with routes function', () => {
				const config = Config.validate({
					sitemap: { routes: async (r: string[]) => r },
				})
				expect(config).toHaveProperty('sitemap')
			})

			it('validates trustedOrigins', () => {
				expect(() => Config.validate({ trustedOrigins: ['not-a-url'] })).toThrow()
			})

			it('validates trustedOrigins are origins without path', () => {
				expect(() =>
					Config.validate({ trustedOrigins: ['https://example.com/path'] }),
				).toThrow()
			})

			it('accepts valid trustedOrigins', () => {
				const config = Config.validate({
					trustedOrigins: ['https://example.com'],
				})
				expect(config).toHaveProperty('trustedOrigins', ['https://example.com'])
			})

			it('validates logger.level', () => {
				expect(() => Config.validate({ logger: { level: 'verbose' } })).toThrow()
			})

			it('accepts valid logger.level', () => {
				const config = Config.validate({ logger: { level: 'debug' } })
				expect(config).toHaveProperty('logger', { level: 'debug' })
			})
		})
	})

	describe('getVersion', () => {
		afterEach(() => {
			vi.unstubAllEnvs()
		})

		it('returns the version from env', () => {
			vi.stubEnv('SOLAS_VERSION', '1.0.0')
			expect(getVersion()).toBe('1.0.0')
		})

		it('throws when version is missing', () => {
			vi.stubEnv('SOLAS_VERSION', '')
			expect(() => getVersion()).toThrow()
		})
	})

	describe('Manifest', () => {
		describe('getManifestPath', () => {
			it('joins outDir segments correctly', () => {
				const result = getManifestPath('/app/dist')
				expect(result).toContain('solas')
				expect(result).toContain('runtime-manifest.json')
			})

			it('resolves relative to outDir', () => {
				const result = getManifestPath('dist')
				expect(result).toContain('dist')
				expect(result).toContain('.solas')
				expect(result).toContain('runtime-manifest.json')
			})
		})
	})

	describe('Events', () => {
		it('has expected event names', () => {
			expect(Events.NAVIGATION).toBe('solasnavigation')
			expect(Events.NAVIGATION_ERROR).toBe('solasnavigationerror')
		})
	})
})
