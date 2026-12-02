import { describe, expect, it } from 'vitest'

import { getRoutePrefetchMode } from '../../../../src/internal/browser-router/shared.js'

describe('getRoutePrefetchMode', () => {
	it('matches static and dynamic route patterns', () => {
		const routes = {
			'/about': 'full' as const,
			'/writing/[slug]': 'ppr' as const,
			'/draft': 'dynamic' as const,
		}

		expect(getRoutePrefetchMode('/about', routes)).toBe('full')
		expect(getRoutePrefetchMode('/writing/hello?tab=summary', routes)).toBe('ppr')
		expect(getRoutePrefetchMode('/draft', routes)).toBe('dynamic')
	})

	it('prefers an exact route over a dynamic pattern', () => {
		const routes = {
			'/posts/[slug]': 'ppr' as const,
			'/posts/new': 'full' as const,
		}

		expect(getRoutePrefetchMode('/posts/new', routes)).toBe('full')
	})

	it('returns undefined for unknown routes', () => {
		expect(getRoutePrefetchMode('/missing', { '/about': 'full' })).toBeUndefined()
	})

	it('does not match when no routes are available', () => {
		expect(getRoutePrefetchMode('/about', undefined)).toBeUndefined()
	})
})
