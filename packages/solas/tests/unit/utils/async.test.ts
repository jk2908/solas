import { describe, expect, it } from 'vitest'

import { isPromiseLike } from '../../../src/utils/async.js'

describe('async utilities', () => {
	it('recognises promise-like values', () => {
		expect(isPromiseLike(Promise.resolve())).toBe(true)
		expect(isPromiseLike({ then: () => {} })).toBe(true)
		expect(isPromiseLike({})).toBe(false)
		expect(isPromiseLike(null)).toBe(false)
		expect(isPromiseLike(() => {})).toBe(false)
	})
})
