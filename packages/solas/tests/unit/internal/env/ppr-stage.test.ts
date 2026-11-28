import { describe, expect, it } from 'vitest'

import { stagePprPatch } from '../../../../src/internal/env/ppr-stage.js'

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

	it('falls back when shell and patch boundaries do not line up', () => {
		const mismatched = patch.replace('["$","$8",null,', '["$","div",null,')

		expect(stagePprPatch(mismatched, shell, 'page')).toBeNull()
	})
})
