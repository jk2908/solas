import type { ReactNode } from 'react'

import { LruCache } from '../../utils/lru.js'

/**
 * Client-side cache for standalone PPR page artifacts. The artifact is
 * immutable for a build, so entries only need an LRU bound.
 */
export class PageCache extends LruCache<string, Promise<ReactNode | null>> {
	constructor({ maxEntries = 100 }: { maxEntries?: number } = {}) {
		super(maxEntries)
	}
}
