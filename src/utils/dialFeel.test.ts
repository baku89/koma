import {expect, test} from 'vitest'

import {feelForNumber} from './dialFeel'
const r = (o: object) => ({min: -Infinity, max: Infinity, clampMin: false, clampMax: false, step: undefined, precision: 4, angle: false, ...o}) as any
test('a number without clicks reports its angle with play, one with clicks does not', () => {
	expect(feelForNumber(r({min: 1, max: 20000, clampMin: true, clampMax: true, step: 10})).profile.backlash).toBe(0.008)
	expect(feelForNumber(r({min: 0, max: 10, clampMin: true, clampMax: true, step: 1})).profile.backlash).toBe(0)
	expect(feelForNumber(r({min: Number.MIN_SAFE_INTEGER, max: Number.MAX_SAFE_INTEGER})).profile.backlash).toBe(0.008)
})
