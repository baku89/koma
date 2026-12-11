/**
 * The Detent Dial (dev_modules/detent-dial): a haptic knob whose feel is set
 * from here. It turns the input selected last in the Tweeq UI (a number stops
 * at its ends and clicks at its steps, a dropdown clicks at each option, a
 * switch snaps), and while no input is selected it is a jog wheel for the
 * timeline: a click is a frame.
 *
 * It is one of the serial devices `utils/serialDiscovery` arbitrates, asked
 * last (`last`), so its probe never is the first thing to open a machine's
 * port. Discovery only looks for it once it has been connected by hand
 * (`wanted`): without a knob nothing is probed for it.
 */

import {type Binding, DetentDial, type Info, SimulatorTransport, type State, type Transport, WebSerialTransport} from 'detent-dial'
import {defineStore} from 'pinia'
import {useTweeq} from 'tweeq'
import {useMultiSelectStore} from 'tweeq/stores/multiSelect'
import {computed, ref, shallowRef, watch} from 'vue'

import {feelForBoolean, feelForJog, feelForNumber, feelForOptions} from '@/utils/dialFeel'
import {
	discoverSerialPorts,
	registerSerialFamily,
	releaseSerialPort,
	reofferSerialPort,
	requestSerialPort,
	type SerialFamily,
	serialPortLabel,
	serialRequestError,
} from '@/utils/serialDiscovery'

import {useViewportStore} from './viewport'

const FAMILY_ID = 'detent-dial'

/** How long a probe waits for the knob to answer (opening its port resets it; it boots in about 2.5 s). */
const BOOT_TIMEOUT = 4000

/** How often (ms) a knob that dropped off its port is looked for again. */
const RECONNECT_INTERVAL = 3000

/** After this long without a turn (ms), what an input was turned to is one change. */
const SETTLE = 500

/** A change of what is selected is followed once it has rested this long (ms). */
const FOLLOW_DELAY = 100

export type DialTurning =
	| {what: 'timeline'}
	| {what: 'input'; type: string}
	| null

export const useDialStore = defineStore('dial', () => {
	const Tq = useTweeq()
	const config = Tq.config.group('dial')
	const viewport = useViewportStore()
	const multiSelect = useMultiSelectStore()

	/** Connected by hand before, and not disconnected by hand since: discovery looks for it. */
	const wanted = config.ref('wanted', false)

	const dial = new DetentDial({bootTimeoutMs: BOOT_TIMEOUT})

	const connected = ref(false)
	const connecting = ref(false)
	const info = shallowRef<Info | null>(null)
	const lastError = ref<string | null>(null)
	/** Where it is connected: a port's label, or "Simulator". */
	const portLabel = ref('')
	/** What the knob turns now. */
	const turning = ref<DialTurning>(null)

	let port: SerialPort | null = null
	let lastPort: SerialPort | null = null

	//--------------------------------------------------------------------------
	// Connection

	async function open(transport: Transport, label: string) {
		await dial.connect(transport)
		connected.value = true
		info.value = dial.info
		portLabel.value = label
		lastError.value = null
		follow()
	}

	async function probe(p: SerialPort): Promise<boolean> {
		if (connected.value) return false
		try {
			// connect() closes the port again when nothing answers.
			await open(new WebSerialTransport({port: p}), serialPortLabel(p))
		} catch {
			return false
		}
		port = lastPort = p
		return true
	}

	const family: SerialFamily = {
		id: FAMILY_ID,
		label: 'Detent Dial',
		last: true,
		wants: () => wanted.value && !connected.value,
		probe,
		holder: p => (connected.value && port === p ? 'Detent Dial' : null),
	}
	registerSerialFamily(family)

	dial.on('disconnect', ({reason, error}) => {
		if (port) releaseSerialPort(port)
		port = null
		connected.value = false
		info.value = null
		turning.value = null
		stopTurning?.()
		stopTurning = null
		if (reason === 'lost') lastError.value = error ? `Lost: ${error}` : 'Lost'
	})

	// Dropped off a port that is still plugged in (a reset, a brown-out): ask
	// there again. A replug comes through discovery's `connect` event.
	setInterval(() => {
		if (connected.value || connecting.value || !wanted.value || !lastPort) return
		void reofferSerialPort(family, lastPort)
	}, RECONNECT_INTERVAL)

	/** Ask for a port (needs a click). */
	async function connect() {
		if (connected.value || connecting.value) return
		connecting.value = true
		// So that the probe this click leads to is let through.
		wanted.value = true
		try {
			const result = await requestSerialPort(family)
			switch (result.status) {
				case 'rejected':
				case 'owned':
					lastError.value = serialRequestError(result)
					break
				case 'adopted':
					if (result.family.id !== FAMILY_ID) {
						lastError.value = `That port is a ${result.family.label} — connected it there`
					}
					break
			}
		} finally {
			connecting.value = false
		}
	}

	async function disconnect() {
		// Asked for: don't go looking for it again.
		wanted.value = false
		lastPort = null
		await dial.disconnect()
	}

	/** A knob that only exists in this page (the library's simulator), to try things without one. */
	async function connectSimulator(): Promise<SimulatorTransport> {
		await dial.disconnect()
		const simulator = new SimulatorTransport()
		await open(simulator, 'Simulator')
		return simulator
	}

	//--------------------------------------------------------------------------
	// What it turns

	// The knob echoes the id of the feel a state was made under, which tells
	// the states of an earlier feel apart from those of the one just set.
	let feelId = 0x80
	let stopTurning: (() => void) | null = null

	/**
	 * Play `feel` on the knob and call `onValue` each time what it is turned
	 * to changes (`previous` is undefined for where the knob is put first).
	 */
	function play<T>(
		feel: Binding<T>,
		initial: T | undefined,
		onValue: (value: T, previous: T | undefined, state: State) => void,
		onEnd?: () => void
	) {
		stopTurning?.()
		const id = (feelId = feelId >= 0xff ? 0x80 : feelId + 1)
		const initialAngle = initial === undefined ? feel.profile.initialAngle : feel.fromValue(initial)
		dial.setProfile({...feel.profile, initialAngle, profileId: id}).catch(e => {
			if (connected.value) lastError.value = e instanceof Error ? e.message : String(e)
		})
		let has = false
		let last: T | undefined
		const off = dial.on('state', s => {
			if (s.profileId !== id) return
			const value = feel.toValue(s)
			if (has && Object.is(value, last)) return
			const previous = last
			has = true
			last = value
			onValue(value, previous, s)
		})
		stopTurning = () => {
			off()
			onEnd?.()
		}
	}

	type Input = (typeof multiSelect.selectedInputs)[number]

	/** The input selected last, if the knob can turn it. */
	const target = computed<Input | null>(() => {
		const input = multiSelect.selectedInputs.at(-1)
		if (!input || input.whole) return null
		const turnable =
			(input.type === 'number' && input.range) || input.type === 'boolean' || (input.options?.length ?? 0) > 0
		return turnable ? input : null
	})

	function feelOfInput(input: Input, value: unknown): Binding<any> | null {
		if (input.options !== undefined && input.options.length > 0) return feelForOptions(input.options)
		if (input.range !== undefined && typeof value === 'number') return feelForNumber({...input.range})
		if (input.type === 'boolean' && typeof value === 'boolean') return feelForBoolean()
		return null
	}

	// What the knob writes is not news to it: while it turns an input, what
	// that input's value comes to is the knob's, even where it is not quite
	// what was written (a value the input rounds). Catching up with that would
	// set the knob back under the hand.
	let turned: symbol | null = null

	function turnInput(input: Input, feel: Binding<any>, value: unknown) {
		let pending = false
		let timer: ReturnType<typeof setTimeout> | undefined
		const done = () => {
			clearTimeout(timer)
			if (pending) input.confirm()
			pending = false
			if (turned === input.id) turned = null
		}
		play(
			feel,
			value,
			(next, previous) => {
				// What the knob says first is only where it was put.
				if (previous === undefined) return
				turned = input.id
				input.setValue(next)
				pending = true
				clearTimeout(timer)
				timer = setTimeout(done, SETTLE)
			},
			done
		)
		turning.value = {what: 'input', type: input.type}
	}

	function turnTimeline() {
		play(feelForJog(), undefined, (count, previous) => {
			if (previous === undefined) return
			if (viewport.isPlaying) viewport.isPlaying = false
			viewport.setCurrentFrame(viewport.currentFrame + (count - previous))
		})
		turning.value = {what: 'timeline'}
	}

	/** Have the knob turn what is selected now, or the timeline. */
	function follow() {
		if (!connected.value) return
		const input = target.value
		const value = input?.getValue()
		const feel = input ? feelOfInput(input, value) : null
		if (!input || !feel) {
			if (turning.value?.what !== 'timeline') turnTimeline()
			return
		}
		if (turned === input.id) return
		turnInput(input, feel, value)
	}

	// An input dragged or typed into goes on changing for a while: it is
	// caught up with once it rests.
	let followTimer: ReturnType<typeof setTimeout> | undefined
	watch(
		() => [target.value?.id, target.value?.getValue(), target.value?.options] as const,
		() => {
			clearTimeout(followTimer)
			followTimer = setTimeout(follow, FOLLOW_DELAY)
		}
	)

	void discoverSerialPorts()

	return {
		connected,
		connecting,
		info,
		lastError,
		portLabel,
		turning,
		wanted,
		connect,
		disconnect,
		connectSimulator,
		supported: WebSerialTransport.supported,
	}
})
