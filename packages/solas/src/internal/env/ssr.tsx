import { Suspense, use } from 'react'
import type { ReactFormState } from 'react-dom/client'
import { resume as reactResume, renderToReadableStream } from 'react-dom/server.edge'
import { prerender as reactPrerender } from 'react-dom/static.edge'

import { createFromReadableStream } from '@vitejs/plugin-rsc/ssr'

import { createLogger } from '../../utils/logger.js'
import { getVersion } from '../../utils/version.js'

import type { RscPayload } from './rsc.js'
import { BrowserRouterProvider } from '../browser-router/router.js'
import { addNonceToInlineTagsStream } from '../csp.js'
import {
	isHttpException,
	toHttpException,
	toHttpExceptionLike,
} from '../navigation/http-exception.js'
import { RedirectBoundary } from '../navigation/redirect-boundary.js'
import { isRedirect, toRedirect, type Redirect } from '../navigation/redirect.js'
import * as Prerender from '../prerender.js'
import DefaultErr from '../ui/defaults/error.js'
import { ErrorBoundary } from '../ui/error-boundary.js'
import { captureBuffered, completeShellPayload, injectPayload } from './flight.js'
import { extractPagePayload, stripPageFromShell } from './ppr-stage.js'
import { getKnownDigest, isKnownError } from './utils.js'

type Opts = {
	formState?: ReactFormState
	nonce?: string
	ppr?: boolean
	route?: string
	onRedirect?: (redirect: Redirect) => void
	onStatus?: (status: number) => void
}

const logger = createLogger('ssr')

function handleRenderError(
	err: unknown,
	onRedirect: ((redirect: Redirect) => void) | undefined,
	onStatus: ((status: number) => void) | undefined,
	message: string,
) {
	if (isRedirect(err)) onRedirect?.(toRedirect(err))
	else if (isHttpException(err)) onStatus?.(toHttpException(err).status)
	else if (!isKnownError(err)) onStatus?.(500)

	const digest = getKnownDigest(err)
	if (digest) return digest
	if (isKnownError(err)) return

	logger.error(message, err)
}

function A({ payloadPromise }: { payloadPromise: Promise<RscPayload> }) {
	const payload = use(payloadPromise)

	return (
		<RedirectBoundary>
			<BrowserRouterProvider
				url={payload.url}
				metadata={payload.metadata}
				clientCss={payload.clientCss}
				clientJs={payload.clientJs}
				segments={payload.segments}
				params={payload.params}>
				<ErrorBoundary
					fallback={err => (
						<DefaultErr error={toHttpExceptionLike(toHttpException(err))} />
					)}>
					<Suspense fallback={null}>{payload.root}</Suspense>
				</ErrorBoundary>
			</BrowserRouterProvider>
		</RedirectBoundary>
	)
}

/**
 * SSR handler - returns a ReadableStream response for HTML requests.
 */
async function ssr(rscStream: ReadableStream<Uint8Array>, opts: Opts = {}) {
	const { formState, nonce, ppr = false } = opts
	const [s1, s2] = rscStream.tee()
	const payloadPromise: Promise<RscPayload> = createFromReadableStream<RscPayload>(s1)

	const bootstrapScriptContent = await import.meta.viteRsc.loadBootstrapScriptContent(
		'index',
	)

	// ppr uses react prerender where prelude is the static shell
	// dynamic content is streamed via suspense
	// rsc payload is injected after
	if (ppr) {
		const { prelude } = await reactPrerender(<A payloadPromise={payloadPromise} />, {
			bootstrapScriptContent,
			// @ts-expect-error React 19 accepts the object form; @types/react-dom declares only string
			nonce: nonce ? { script: nonce, style: nonce } : undefined,
			onError(err) {
				return handleRenderError(
					err,
					opts.onRedirect,
					opts.onStatus,
					'Failed to render the PPR prelude',
				)
			},
		})

		const html = addNonceToInlineTagsStream(prelude, nonce)

		return html.pipeThrough(injectPayload(s2, { nonce }))
	}

	const htmlStream = await renderToReadableStream(<A payloadPromise={payloadPromise} />, {
		bootstrapScriptContent,
		// @ts-expect-error React 19 accepts the object form; @types/react-dom declares only string
		nonce: { script: nonce, style: nonce },
		formState,
		onError(err) {
			return handleRenderError(
				err,
				opts.onRedirect,
				opts.onStatus,
				'Failed to render the page',
			)
		},
	})

	const html = addNonceToInlineTagsStream(htmlStream, nonce)

	return html.pipeThrough(injectPayload(s2, { nonce }))
}

/**
 * Build-time prerender artifact generation.
 * @description For PPR routes this returns static prelude HTML + opaque postponed state.
 */
async function prerender(rscStream: ReadableStream<Uint8Array>, opts: Opts = {}) {
	const { ppr = false, nonce, route } = opts

	if (!route) {
		const err = new Error('Missing route in ssr.prerender() options.')
		logger.error('Failed to prerender: no route was provided', err)

		throw err
	}

	const [s1, s2] = rscStream.tee()
	const payloadPromise: Promise<RscPayload> = createFromReadableStream<RscPayload>(s1)

	const bootstrapScriptContent = await import.meta.viteRsc.loadBootstrapScriptContent(
		'index',
	)
	const schema = getVersion()

	if (ppr) {
		const controller = new AbortController()

		// abort on a macrotask so sync and microtask work still lands in prelude
		// unresolved work is captured as postponed state for resume
		setTimeout(() => {
			controller.abort(new Prerender.Postponed())
		}, 0)

		const { prelude, postponed } = await reactPrerender(
			<A payloadPromise={payloadPromise} />,
			{
				bootstrapScriptContent,
				signal: controller.signal,
				onError(err) {
					if (Prerender.isPostponed(err)) return

					const digest = getKnownDigest(err)

					if (digest) return digest
					if (isKnownError(err)) return

					logger.error('Failed to prerender the PPR shell', err)
				},
			},
		)

		// if prerender produced no postponed state, this route is effectively
		// fully prerenderable. Emit full HTML with embedded RSC payload
		if (postponed == null) {
			return {
				schema,
				route,
				createdAt: Date.now(),
				mode: 'full',
				html: await new Response(
					prelude.pipeThrough(injectPayload(s2, { nonce })),
				).text(),
			}
		}

		// save the static payload rows in the cached prelude and leave the
		// postponed work for the later resume response
		const partialPayload = await captureBuffered(s2)
		const [htmlPayload, shellPayload] = partialPayload.tee()
		const shellSource = await new Response(shellPayload).text()
		const shell = completeShellPayload(shellSource)
		const page = extractPagePayload(shell)

		if (!page) {
			throw new Error(`Failed to extract the PPR page artifact for ${route}`)
		}

		return {
			schema,
			route,
			createdAt: Date.now(),
			mode: 'ppr',
			html: await new Response(
				prelude.pipeThrough(injectPayload(htmlPayload, { nonce })),
			).text(),
			shell: stripPageFromShell(shell) ?? shell,
			page,
			postponed,
		}
	}

	const stream = await renderToReadableStream(<A payloadPromise={payloadPromise} />, {
		bootstrapScriptContent,
		// @ts-expect-error React 19 accepts the object form; @types/react-dom declares only string
		nonce: { script: nonce, style: nonce },
		onError(err) {
			const digest = getKnownDigest(err)

			if (digest) return digest
			if (isKnownError(err)) return

			logger.error('Failed to prerender the page', err)
		},
	})

	await stream.allReady

	return {
		schema,
		route,
		createdAt: Date.now(),
		mode: 'full',
		html: await new Response(stream.pipeThrough(injectPayload(s2, { nonce }))).text(),
	}
}

/**
 * Request-time resume for PPR routes.
 */
async function resume(
	rscStream: ReadableStream<Uint8Array>,
	postponedState: unknown,
	opts: Pick<Opts, 'nonce' | 'onRedirect' | 'onStatus'> & {
		injectPayload?: boolean
	} = {},
) {
	const [s1, s2] = rscStream.tee()
	const payloadPromise: Promise<RscPayload> = createFromReadableStream<RscPayload>(s1)

	const htmlStream = await reactResume(
		<A payloadPromise={payloadPromise} />,
		postponedState as never,
		{
			// @ts-expect-error React 19 accepts the object form; @types/react-dom declares only string
			nonce: opts.nonce ? { script: opts.nonce, style: opts.nonce } : undefined,
			onError(err) {
				return handleRenderError(
					err,
					opts.onRedirect,
					opts.onStatus,
					'Failed to resume the PPR shell',
				)
			},
		},
	)

	const html = addNonceToInlineTagsStream(htmlStream, opts.nonce)

	// cached ppr preludes already embed the static payload, so resume usually
	// only needs to send the html completion scripts
	if (opts.injectPayload === false) return html

	return html.pipeThrough(injectPayload(s2, { nonce: opts.nonce }))
}

export type SSRModule = {
	prerender: typeof prerender
	resume: typeof resume
	ssr: typeof ssr
}

export { prerender, resume, ssr }
