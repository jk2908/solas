import { describe, expect, it } from 'vitest'

import { ErrorCode, isSolasError } from '../../../../src/utils/errors.js'

import { fail, ok } from '../../../../src/internal/server/response.js'

describe('ok', () => {
	it('serialises objects as JSON', async () => {
		const response = ok({ id: '1' })

		expect(response.status).toBe(200)
		expect(response.headers.get('content-type')).toBe('application/json; charset=utf-8')
		expect(await response.json()).toEqual({ id: '1' })
	})

	it('sends strings as plain text', async () => {
		const response = ok('hello')

		expect(response.status).toBe(200)
		expect(response.headers.get('content-type')).toBe('text/plain; charset=utf-8')
		expect(await response.text()).toBe('hello')
	})

	it('returns no content for null and undefined', async () => {
		const nullResponse = ok(null)
		const undefinedResponse = ok(undefined)

		expect(nullResponse.status).toBe(204)
		expect(nullResponse.body).toBeNull()
		expect(nullResponse.headers.get('content-type')).toBeNull()
		expect(undefinedResponse.status).toBe(204)
		expect(undefinedResponse.body).toBeNull()
	})

	it('does not override an explicit content type', async () => {
		const response = ok(
			{ id: '1' },
			{ headers: { 'content-type': 'application/vnd.example+json' } },
		)

		expect(response.headers.get('content-type')).toBe('application/vnd.example+json')
	})

	it('does not share mutable response headers between calls', () => {
		const first = ok({ id: '1' })
		first.headers.set('content-type', 'text/custom')

		expect(ok({ id: '2' }).headers.get('content-type')).toBe(
			'application/json; charset=utf-8',
		)
	})

	it('passes responses through unchanged', () => {
		const response = new Response('existing', { status: 201 })
		expect(ok(response)).toBe(response)
	})

	it('throws a typed error when JSON serialisation fails', () => {
		const value: Record<string, unknown> = {}
		value.self = value

		let error: unknown
		try {
			ok(value)
		} catch (caught) {
			error = caught
		}

		expect(isSolasError(error)).toBe(true)
		if (!isSolasError(error)) throw new Error('expected a Solas error')
		expect(error.code).toBe(ErrorCode.ResponseSerialisationFailed)
		expect(error.message).toBe('failed to serialise response body')
	})
})

describe('fail', () => {
	it('builds a JSON error response', async () => {
		const response = fail(404, 'Missing')

		expect(response.status).toBe(404)
		expect(response.headers.get('cache-control')).toBe('no-store')
		expect(await response.json()).toEqual({ error: { status: 404, message: 'Missing' } })
	})
})
