import { describe, expect, it } from 'vitest'

import { PageCache } from '../../../../src/internal/browser-router/page-cache.js'

describe('PageCache', () => {
	it('stores and reuses page artifacts by path', () => {
		const cache = new PageCache()
		const page = Promise.resolve(null)

		cache.set('/ppr', page)

		expect(cache.get('/ppr')).toBe(page)
		expect(cache.get('/missing')).toBeUndefined()
	})

	it('deletes and clears entries', () => {
		const cache = new PageCache()
		cache.set('/a', Promise.resolve(null))
		cache.set('/b', Promise.resolve(null))

		cache.delete('/a')
		expect(cache.get('/a')).toBeUndefined()

		cache.clear()
		expect(cache.get('/b')).toBeUndefined()
	})

	it('evicts the oldest entry when over capacity', () => {
		const cache = new PageCache({ maxEntries: 2 })
		cache.set('/a', Promise.resolve(null))
		cache.set('/b', Promise.resolve(null))
		cache.set('/c', Promise.resolve(null))

		expect(cache.get('/a')).toBeUndefined()
		expect(cache.get('/b')).toBeDefined()
		expect(cache.get('/c')).toBeDefined()
	})
})
