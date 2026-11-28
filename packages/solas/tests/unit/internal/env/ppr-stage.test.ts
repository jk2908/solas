import { describe, expect, it } from 'vitest'

import {
	extractPagePayload,
	stagePprPatch,
	stagePprPatchStream,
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
		expect(page?.startsWith('0:"$L2"')).toBe(true)
		expect(page).toContain('2:["$","main"')
		expect(page).toContain('3:["$","p"')
		expect(page).toContain('8:"$Sreact.suspense"')
		expect(page).not.toContain('$L1')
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
