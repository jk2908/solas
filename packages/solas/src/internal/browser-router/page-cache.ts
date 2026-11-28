import type { ReactNode } from 'react'

type Entry = {
	value: Promise<ReactNode | null>
}

/**
 * Client-side cache for standalone PPR page artifacts. The artifact is
 * immutable for a build, so entries only need an LRU bound.
 */
export class PageCache {
	#entries = new Map<string, Entry>()
	maxEntries: number

	constructor({ maxEntries = 100 }: { maxEntries?: number } = {}) {
		this.maxEntries = maxEntries
	}

	get(key: string) {
		const entry = this.#entries.get(key)
		if (!entry) return undefined

		this.#entries.delete(key)
		this.#entries.set(key, entry)
		return entry.value
	}

	set(key: string, value: Promise<ReactNode | null>) {
		this.#entries.delete(key)
		this.#entries.set(key, { value })
		this.#trim()
	}

	delete(key: string) {
		this.#entries.delete(key)
	}

	clear() {
		this.#entries.clear()
	}

	#trim() {
		while (this.#entries.size > this.maxEntries) {
			const oldest = this.#entries.keys().next().value
			if (oldest === undefined) return
			this.#entries.delete(oldest)
		}
	}
}
