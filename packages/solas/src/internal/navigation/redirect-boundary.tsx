'use client'

import { Component } from 'react'

import type { BoundaryError } from '../boundary-error.js'
import * as Events from '../../events.js'
import { isRedirect, toRedirect, type Redirect } from './redirect.js'

export type Props = {
	fallback: ((error: BoundaryError) => React.ReactNode) | React.ReactNode
	children: React.ReactNode
	onRedirect?: (redirect: Redirect) => void
}

class Boundary extends Component<
	Props,
	{
		error: BoundaryError | null
	}
> {
	constructor(props: Props) {
		super(props)

		this.state = { error: null }
	}

	static getDerivedStateFromError(error: Error) {
		return { error }
	}

	render() {
		const { error } = this.state

		if (!error) return this.props.children

		return typeof this.props.fallback === 'function'
			? this.props.fallback(error)
			: this.props.fallback
	}
}

/**
 * A component that catches redirect errors in its child component tree and performs
 * a client-side redirect using a meta refresh tag.
 */
export function RedirectBoundary({
	children,
	onRedirect,
	browser = false,
}: {
	children: React.ReactNode
	onRedirect?: (redirect: Redirect) => void
	browser?: boolean
}) {
	return (
		<Boundary
			onRedirect={onRedirect}
			fallback={err => {
				if (!isRedirect(err)) throw err

				const redirect = toRedirect(err)

				onRedirect?.(redirect)

				if (browser) {
					window.dispatchEvent(
						new CustomEvent(Events.REDIRECT, {
							detail: { url: redirect.url, type: redirect.type },
						}),
					)

					return null
				}

				return <meta httpEquiv="refresh" content={`0;url=${redirect.url}`} />
			}}>
			{children}
		</Boundary>
	)
}
