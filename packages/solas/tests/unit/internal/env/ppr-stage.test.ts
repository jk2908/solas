import { describe, expect, it } from 'vitest'

import {
	extractPagePayload,
	stagePprPatch,
	stagePprPatchStream,
	stripPageFromShell,
} from '../../../../src/internal/env/ppr-stage.js'

const shell = [
	'0:{"root":["$","main",null,{"children":["$","$L1",null,{"id":"page","children":"$L2"}]}]}',
	'8:"$Sreact.suspense"',
	'2:["$","main",null,{"children":["$","$8",null,{"fallback":["$","p",null,{"children":"Loading"}],"children":"$L3"}]}]',
	'3:["$","p",null,{"children":"Loading"}]',
].join('\n')

const patch = [
	'0:{"root":[["$","$L1",null,{"id":"__ppr_patch","pageId":"page"}],["$","$L2",null,{"segment":{"id":"page"},"children":"$L3"}]]}',
	'1:I["module",[],"PprPatch",1]',
	'2:I["module",[],"PageMarker",1]',
	'3:["$","main",null,{"children":["$","$8",null,{"fallback":["$","p",null,{"children":"Loading"}],"children":"$L5"}]}]',
	'8:"$Sreact.suspense"',
	'5:["$","p",null,{"children":"Dynamic"}]',
].join('\n')

describe('extractPagePayload', () => {
	it('emits the page as the payload root', () => {
		const page = extractPagePayload(shell, 'page')

		expect(page).not.toBeNull()
		expect(page?.startsWith('0:["$","main"')).toBe(true)
		expect(page).toContain('data-ppr-boundary')
		expect(page).not.toContain('$L1')
	})
})

describe('stripPageFromShell', () => {
	it('removes page rows without changing row order', () => {
		const orderedShell = [
			'1:"HttpExceptionBoundary"',
			'9:I["module",[],"$1",1]',
			'0:{"root":["$","main",null,{"children":["$","$L2",null,{"id":"page","children":"$L3"}],"marker":"$L9"}]}',
			'2:I["module",[],"SegmentSlot",1]',
			'3:["$","p",null,{"children":"Page"}]',
		].join('\n')

		const stripped = stripPageFromShell(orderedShell, 'page')

		expect(stripped).not.toBeNull()
		expect(stripped?.split('\n')[0]).toBe('1:"HttpExceptionBoundary"')
		expect(stripped?.split('\n')[1]).toBe('9:I["module",[],"$1",1]')
		expect(stripped).toContain('"id":"page","children":null}')
		expect(stripped).not.toContain('3:["$","p"')
	})

	it('keeps the route loading fallback for the empty page slot', () => {
		const stripped = stripPageFromShell(
			[
				'0:{"root":["$","$1",null,{"fallback":"$L2","children":["$","$L3",null,{"id":"page","children":"$L4"}]}]}',
				'1:"$Sreact.suspense"',
				'2:["$","p",null,{"children":"Route loading..."}]',
				'3:I["module",[],"SegmentSlot",1]',
				'4:["$","main",null,{"children":"Page"}]',
			].join('\n'),
			'page',
		)

		expect(stripped).toContain('"id":"page","children":null,"fallback":"$L2"')
		expect(stripped).toContain('2:["$","p",null,{"children":"Route loading..."}]')
		expect(stripped).not.toContain('4:["$","main"')
	})

	it('keeps non-JSON rows referenced by other module rows', () => {
		const stripped = stripPageFromShell(
			[
				'1:"HttpExceptionBoundary"',
				'2:I["module",[],"$1",1]',
				'0:{"root":["$","$L2",null,{"children":["$","$L3",null,{"id":"page","children":null}]}]}',
			].join('\n'),
			'page',
		)

		expect(stripped).toContain('1:"HttpExceptionBoundary"')
		expect(stripped).toContain('2:I["module",[],"$1",1]')
	})
})

describe('stagePprPatch', () => {
	it('keeps layout/meta rows and replaces the page with dynamic boundaries', () => {
		const staged = stagePprPatch(patch, shell, 'page')

		expect(staged).not.toBeNull()
		expect(staged).toContain('__ppr_patch')
		expect(staged).toContain('"version":1')
		expect(staged).toContain('"boundaries":[{"path":"0","node":"$L5"}]')
		expect(staged).toContain('5:["$","p",null,{"children":"Dynamic"}]')
		expect(staged).toContain('1:I["module",[],"PprPatch",1]')
		expect(staged).not.toContain('3:["$","main"')
		expect(staged).not.toContain('Loading')
	})

	it('stages from a page artifact when the shell page is stripped', () => {
		const page = extractPagePayload(shell, 'page')
		const stripped = stripPageFromShell(shell, 'page')

		expect(page).not.toBeNull()
		if (!stripped) throw new Error('expected a stripped shell')
		expect(stagePprPatch(patch, stripped, 'page', page)).not.toBeNull()
	})

	it('streams the same staged rows as the buffered path', async () => {
		const encoder = new TextEncoder()
		const source = new ReadableStream<Uint8Array>({
			start(controller) {
				const split = patch.indexOf('5:')
				controller.enqueue(encoder.encode(patch.slice(0, split)))
				controller.enqueue(encoder.encode(patch.slice(split)))
				controller.close()
			},
		})
		const streamed = await new Response(stagePprPatchStream(source, shell, 'page')).text()

		expect(streamed).toBe(stagePprPatch(patch, shell, 'page'))
	})

	it('falls back when shell and patch boundaries do not line up', () => {
		const mismatched = patch.replace('["$","$8",null,', '["$","div",null,')

		expect(stagePprPatch(mismatched, shell, 'page')).toBeNull()
	})
})
