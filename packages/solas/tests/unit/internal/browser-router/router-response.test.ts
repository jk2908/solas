import { describe, expect, it, vi } from 'vitest'

vi.mock('@vitejs/plugin-rsc/browser', () => ({
	createFromReadableStream: vi.fn(async () => ({
		root: null,
		url: { pathname: '/missing' },
		type: 'dynamic',
	})),
}))

import * as Config from '../../../../src/config.js'
import { decodeRscResponse } from '../../../../src/internal/browser-router/router.js'

function makeResponse(
	status: number,
	contentType: string,
	headers: Record<string, string> = {},
) {
	return new Response('0:{}', {
		status,
		headers: { 'content-type': contentType, ...headers },
	})
}

describe('decodeRscResponse', () => {
	it('decodes a custom 404 RSC response', async () => {
		const response = makeResponse(404, 'text/x-component; charset=utf-8', {
			[`x-${Config.SLUG}-route-type`]: 'dynamic',
		})
		const decoded = decodeRscResponse(response)

		expect(decoded).not.toBeNull()
		if (!decoded) return

		const payload = await decoded.payload

		expect(payload.url.pathname).toBe('/missing')
		expect(decoded.type).toBe('dynamic')
	})

	it('rejects a non-RSC error response', () => {
		expect(decodeRscResponse(makeResponse(404, 'text/html'))).toBeNull()
	})

	it('rejects a bodyless response', () => {
		expect(
			decodeRscResponse(
				new Response(null, {
					status: 204,
					headers: { 'content-type': 'text/x-component' },
				}),
			),
		).toBeNull()
	})
})
