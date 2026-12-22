/**
 * Build a JSON error response.
 */
export function fail(status: number, message: string) {
	return new Response(JSON.stringify({ error: { status, message } }), {
		status,
		headers: {
			'cache-control': 'no-store',
			'content-type': 'application/json; charset=utf-8',
		},
	})
}
