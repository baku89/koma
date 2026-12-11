/**
 * How an input feels on a Detent Dial (dev_modules/detent-dial), from what the
 * input says its value may be (Tweeq's multiSelect: range, options, boolean).
 * A number kept within a range stops at both ends and clicks at its steps, one
 * without ends turns on, an angle turns a degree for a degree.
 *
 * Ported from Glisp Canvas (glisp `site/canvas/src/dial.ts`), which wraps the
 * same thing in Bndr streams; keep the two alike when either changes.
 */

import {type Binding, params, type Profile, sampleSpeedBezier, shapeEnergy} from 'detent-dial'
import type {MultiSelectRange} from 'tweeq/stores/multiSelect'

const TAU = Math.PI * 2

/** More clicks than this in a turn and it is turned smoothly instead. */
const MOST_DETENTS = 240

/** How far the knob turns from one end of a range to the other: a third of a turn. */
const SWEEP = TAU / 3

/** How hard the clicks hold, at most: lighter than the knob's own, to be turned through. */
const DETENT_STRENGTH = 0.2

/** How hard the tick of a click that is too fine to be held is, at most. */
const CLICK_STRENGTH = 0.1

/** Clicks closer than this (rad) are too fine to tell apart. */
const FINEST_DETENT = 0.05

/** Clicks in a turn of a number that goes on without end. */
const DETENTS_PER_TURN = 24

/** How far a turn of a number with no step goes: a unit for a degree. */
const SMOOTH_PER_TURN = 360

/**
 * Play (rad, 0.46 deg) in the angle a knob without clicks reports: the encoder's
 * noise at rest (0.24 deg peak to peak) stays inside it, so a value that nobody
 * turns does not move. With no landscape the play is not felt. The library does
 * this by itself after 0c764f8 (and its firmware for every profile), then this
 * is only said twice. Turned back, the value waits for the play to be taken up.
 */
const QUIET = {backlash: 0.008}

/** How far the knob may go (rad) from the one end of a number that has only one. */
const FAR = 10_000

const lightly = <T>(feel: Binding<T>): Binding<T> => ({
	...feel,
	profile: {
		...feel.profile,
		strength: Math.min(feel.profile.strength, DETENT_STRENGTH),
		clickAmp: Math.min(feel.profile.clickAmp, CLICK_STRENGTH),
	},
})

const round = (value: number, places: number): number => {
	const scale = 10 ** Math.max(0, Math.min(12, places))
	return Math.round(value * scale) / scale
}

interface Ends {
	readonly min?: number
	readonly max?: number
}

/**
 * `perTurn` in a turn, clicking at each `step` if there is one, stopping at the
 * ends there are. A value is where the knob is, not how far it has been
 * turned, so an end is a wall at its place and steps click at whole steps.
 */
function endless(perTurn: number, step: number, precision: number, ends: Ends = {}): Binding<number> {
	const steps = step > 0 ? Math.round(perTurn / step) : 0
	const detentsPerRev = steps <= MOST_DETENTS ? steps : 0
	const feel = params.endless({detentsPerRev, ...(detentsPerRev > 0 ? {} : {feel: QUIET})})
	const perRadian = perTurn / TAU
	const lo = ends.min === undefined ? undefined : ends.min / perRadian
	const hi = ends.max === undefined ? undefined : ends.max / perRadian
	const walls: Partial<Profile> =
		lo === undefined && hi === undefined
			? {}
			: {
					bounded: true,
					softEnds: false,
					endStiffness: 20,
					endDamping: 0.1,
					endImpact: 0.35,
					minAngle: lo ?? hi! - FAR,
					maxAngle: hi ?? lo! + FAR,
				}
	const within = (value: number) => Math.min(Math.max(value, ends.min ?? -Infinity), ends.max ?? Infinity)
	return {
		profile: {...feel.profile, ...walls},
		// Smooth: the angle as it is (the library keeps four places of a radian, too few for degrees).
		toValue: state => within(round((detentsPerRev > 0 ? feel.toValue(state) : state.angle) * perRadian, precision)),
		fromValue: value => within(value) / perRadian,
	}
}

/** An angle that goes round, as a hue does. */
function round360(min: number, step: number, precision: number): Binding<number> {
	const feel = endless(360, step, precision)
	const within = (value: number) => min + ((((value - min) % 360) + 360) % 360)
	return {...feel, toValue: state => within(feel.toValue(state))}
}

/** How a number feels on the knob. */
export function feelForNumber(range: MultiSelectRange): Binding<number> {
	return lightly(feelOf(range))
}

function feelOf(range: MultiSelectRange): Binding<number> {
	const {min, max, step, precision} = range
	const hasMin = range.clampMin && min > Number.MIN_SAFE_INTEGER
	const hasMax = range.clampMax && max < Number.MAX_SAFE_INTEGER
	const stepped = step !== undefined && step > 0
	if (range.angle && hasMin && hasMax && Math.abs(max - min - 360) < 1e-9) return round360(min, step ?? 0, precision)
	if (hasMin && hasMax && max > min) {
		const fine = stepped && SWEEP / ((max - min) / step) >= FINEST_DETENT
		return params.number({min, max, step: fine ? step : 0, sweep: SWEEP, ...(fine ? {} : {feel: QUIET})})
	}
	const ends: Ends = {...(hasMin ? {min} : {}), ...(hasMax ? {max} : {})}
	const shown = min > Number.MIN_SAFE_INTEGER && max < Number.MAX_SAFE_INTEGER && max > min
	if (range.angle) return endless(360, step ?? 0, precision, ends)
	if (shown) return endless(((max - min) * TAU) / SWEEP, step ?? 0, precision, ends)
	if (stepped) return endless(DETENTS_PER_TURN * step, step, precision, ends)
	return endless(SMOOTH_PER_TURN, 0, precision, ends)
}

const WIDEST_OPTION = 0.5
const NARROWEST_OPTION = 0.1

/** One of several (a dropdown, radio buttons): a click at each, walls at both ends. */
export function feelForOptions<T>(options: readonly T[]): Binding<T> {
	const between = SWEEP / Math.max(1, options.length - 1)
	const anglePerOption = Math.min(WIDEST_OPTION, Math.max(NARROWEST_OPTION, between))
	return lightly(params.enumeration({options, anglePerOption}))
}

/** On or off, as a switch. */
export const feelForBoolean = (): Binding<boolean> => lightly(params.boolean())

/** Frames in a turn of the jog wheel. */
export const JOG_FRAMES_PER_TURN = 72

/**
 * A jog wheel for a timeline, the knob's own "Timecode jog": turned slowly it
 * clicks frame by frame, spun hard it covers more per turn and keeps scrolling
 * by itself (press down to brake). The value is a count of frames that only
 * means something as a difference: after a fast turn the same knob angle is
 * not the same count.
 */
export function feelForJog(): Binding<number> {
	const feel = params.endless({
		detentsPerRev: JOG_FRAMES_PER_TURN,
		energy: shapeEnergy('hooke'),
		feel: {
			strength: 0.35,
			clickAmp: 0.2,
			clickMs: 3,
			jogGain: 12,
			jogSpeed: 5,
			viscous: 0.004,
			flyEngage: 8,
			flyCoupling: 0.04,
			flyDecay: 0.6,
			...sampleSpeedBezier([
				[1, 1],
				[2.2, 1],
				[3, 0.1],
				[4.5, 0],
			]),
		},
	})
	return {...feel, toValue: state => state.index}
}
