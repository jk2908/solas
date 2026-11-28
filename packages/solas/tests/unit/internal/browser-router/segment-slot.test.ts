import { createElement, Fragment, Suspense, type ReactNode } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'

import { describe, expect, it } from 'vitest'

import {
	applyPprBoundaries,
	collectShellPage,
	mergePprPage,
	SegmentSlot,
} from '../../../../src/internal/browser-router/segment-slot.js'

function ShellLayout(props: { id: string; child?: ReactNode; children?: ReactNode }) {
	void props.id
	return props.children
}

describe('collectShellPage', () => {
	it('finds the page slot nested in a shell layout child', () => {
		const page = createElement('div', { 'data-testid': 'page' })
		const shell = createElement(
			ShellLayout,
			{
				id: 'layout',
				child: createElement(
					Suspense,
					{ fallback: null },
					createElement(SegmentSlot, { id: 'page' }, page),
				),
			},
			createElement('html', null, createElement('body')),
		)

		expect(collectShellPage(shell, 'page')).toBe(page)
	})

	it('resolves a lazy page slot from the RSC reader', () => {
		const page = createElement('div', { 'data-testid': 'page' })
		const lazyPage = {
			$$typeof: Symbol.for('react.lazy'),
			_payload: page,
			_init: (payload: unknown) => payload as ReactNode,
		}
		const shell = createElement(
			SegmentSlot,
			{ id: 'page' },
			lazyPage as unknown as ReactNode,
		)

		expect(collectShellPage(shell, 'page')).toBe(page)
	})

	it('returns null without a page id or a pending lazy page', () => {
		const page = createElement('div')
		const pending = {
			$$typeof: Symbol.for('react.lazy'),
			_payload: createElement('div'),
			_init: () => {
				throw new Error('pending')
			},
		}

		expect(collectShellPage(createElement(SegmentSlot, { id: 'page' }, page))).toBeNull()
		expect(
			collectShellPage(
				createElement(SegmentSlot, { id: 'page' }, pending as unknown as ReactNode),
				'page',
			),
		).toBeNull()
	})
})

describe('applyPprBoundaries', () => {
	it('keeps the shell fallback and replaces only the dynamic boundary', () => {
		const page = createElement(
			'main',
			null,
			createElement('h1', null, 'PPR page'),
			createElement(
				Suspense,
				{ fallback: createElement('p', null, 'Loading') },
				createElement('p', null, 'Loading'),
			),
			createElement('p', null, 'Static footer'),
		)
		const boundaries = [{ path: '1', node: createElement('p', null, 'Dynamic content') }]

		const markup = renderToStaticMarkup(
			createElement(Fragment, null, applyPprBoundaries(page, boundaries)),
		)

		expect(markup).toContain('PPR page')
		expect(markup).toContain('Dynamic content')
		expect(markup).not.toContain('Loading')
		expect(markup).toContain('Static footer')
	})
})

describe('mergePprPage', () => {
	it('keeps static shell content and takes resolved suspense content from the patch', () => {
		const shellPage = createElement(
			'main',
			null,
			createElement('h1', null, 'PPR page'),
			createElement('p', null, 'Build time: 123'),
			createElement(
				Suspense,
				{ fallback: createElement('p', null, 'Loading dynamic content...') },
				createElement('p', null, 'Loading dynamic content...'),
			),
			createElement('p', null, 'Static footer'),
		)
		const patchPage = createElement(
			'main',
			null,
			createElement('h1', null, 'PPR page'),
			createElement('p', null, 'Build time: 456'),
			createElement(
				Suspense,
				{ fallback: createElement('p', null, 'Loading dynamic content...') },
				createElement('p', { 'data-testid': 'dynamic' }, 'Dynamic content'),
			),
			createElement('p', null, 'Static footer'),
		)

		const merged = mergePprPage(shellPage, patchPage)
		const markup = renderToStaticMarkup(createElement(Fragment, null, merged))

		expect(markup).toContain('Build time: 123')
		expect(markup).not.toContain('Build time: 456')
		expect(markup).toContain('Dynamic content')
		expect(markup).not.toContain('Loading dynamic content...')
		expect(markup).toContain('Static footer')
	})

	it('uses the patch when the shell has no page content', () => {
		const patchPage = createElement('main', null, 'Patch only')

		expect(mergePprPage(null, patchPage)).toBe(patchPage)
	})
})
