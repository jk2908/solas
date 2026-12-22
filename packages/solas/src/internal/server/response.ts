import { ErrorCode, SolasError } from '../../utils/errors.js'

type OkInit = Omit<ResponseInit, 'status'>

const JSON_CONTENT_TYPE = 'application/json; charset=utf-8'
const TEXT_CONTENT_TYPE = 'text/plain; charset=utf-8'
const BINARY_CONTENT_TYPE = 'application/octet-stream'
const FORM_CONTENT_TYPE = 'application/x-www-form-urlencoded; charset=utf-8'

const JSON_HEADERS = new Headers({ 'content-type': JSON_CONTENT_TYPE })
const TEXT_HEADERS = new Headers({ 'content-type': TEXT_CONTENT_TYPE })
const BINARY_HEADERS = new Headers({ 'content-type': BINARY_CONTENT_TYPE })
const FORM_HEADERS = new Headers({ 'content-type': FORM_CONTENT_TYPE })
const ERROR_HEADERS = new Headers({
	'cache-control': 'no-store',
	'content-type': JSON_CONTENT_TYPE,
})

const STATUS_200: ResponseInit = { status: 200 }
const STATUS_204: ResponseInit = { status: 204 }
const JSON_200: ResponseInit = { status: 200, headers: JSON_HEADERS }
const TEXT_200: ResponseInit = { status: 200, headers: TEXT_HEADERS }
const BINARY_200: ResponseInit = { status: 200, headers: BINARY_HEADERS }
const FORM_200: ResponseInit = { status: 200, headers: FORM_HEADERS }

// reuse response init objects for repeated error statuses
const ERROR_RESPONSE_INITS = new Map<number, ResponseInit>()

function getErrorResponseInit(status: number) {
	let init = ERROR_RESPONSE_INITS.get(status)

	if (!init) {
		init = { status, headers: ERROR_HEADERS }
		ERROR_RESPONSE_INITS.set(status, init)
	}

	return init
}

function createSerialisationError(cause: unknown) {
	return new SolasError(
		ErrorCode.ResponseSerialisationFailed,
		'failed to serialise response body',
		{
			cause,
			hint: 'Return a serialisable value or provide a Response directly.',
		},
	)
}

function createResponseHeaders(contentType: string | undefined, headers?: HeadersInit) {
	const result = new Headers(headers)

	if (contentType && !result.has('content-type')) result.set('content-type', contentType)

	return result
}

function createResponseInit(status: number, headers: Headers, init: OkInit) {
	return init.statusText === undefined
		? { status, headers }
		: { status, statusText: init.statusText, headers }
}

function createOkResponse(
	body: BodyInit | null,
	contentType: string | undefined,
	prebuilt: ResponseInit,
	init?: OkInit,
) {
	if (!init?.headers) {
		return init?.statusText === undefined
			? new Response(body, prebuilt)
			: new Response(body, { ...prebuilt, statusText: init.statusText })
	}

	return new Response(
		body,
		createResponseInit(
			prebuilt.status ?? 200,
			createResponseHeaders(contentType, init.headers),
			init,
		),
	)
}

/**
 * Build a JSON error response.
 */
export function fail(status: number, message: string) {
	return new Response(
		JSON.stringify({ error: { status, message } }),
		getErrorResponseInit(status),
	)
}

/**
 * Build a response from a value, inferring the content type when it is not
 * supplied in `init.headers`.
 */
export function ok(value: unknown, init?: OkInit) {
	if (value === null || value === undefined) {
		return createOkResponse(null, undefined, STATUS_204, init)
	}

	if (value instanceof Response) return value

	if (typeof value === 'string') {
		return createOkResponse(value, TEXT_CONTENT_TYPE, TEXT_200, init)
	}

	if (value instanceof Blob) {
		const contentType = value.type || BINARY_CONTENT_TYPE

		if (!init?.headers) {
			return new Response(value, {
				status: 200,
				statusText: init?.statusText,
				headers: { 'content-type': contentType },
			})
		}

		return createOkResponse(value, contentType, STATUS_200, init)
	}

	if (value instanceof ArrayBuffer) {
		return createOkResponse(value, BINARY_CONTENT_TYPE, BINARY_200, init)
	}

	if (ArrayBuffer.isView(value)) {
		const bytes = new Uint8Array(value.byteLength)
		bytes.set(new Uint8Array(value.buffer, value.byteOffset, value.byteLength))

		return createOkResponse(bytes, BINARY_CONTENT_TYPE, BINARY_200, init)
	}

	if (value instanceof ReadableStream) {
		return createOkResponse(value, BINARY_CONTENT_TYPE, BINARY_200, init)
	}

	if (value instanceof FormData) {
		return createOkResponse(value, undefined, STATUS_200, init)
	}

	if (value instanceof URLSearchParams) {
		return createOkResponse(value, FORM_CONTENT_TYPE, FORM_200, init)
	}

	let body: string

	try {
		body = JSON.stringify(value)
	} catch (error) {
		throw createSerialisationError(error)
	}

	if (body === undefined) throw createSerialisationError(value)

	return createOkResponse(body, JSON_CONTENT_TYPE, JSON_200, init)
}
