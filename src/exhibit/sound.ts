import {onMounted, onUnmounted, ref, watch} from 'vue'

import {speak} from '@/utils/sound'

import {useExhibitRelay} from './relay'

/**
 * Ambient sound for screen A (ADDSUB.md §15): a loop made for the
 * exhibit from the Max Cooper track ("Recursions"), played from `public/sound/`. Plays whenever screen A
 * is visible (`?screen=a` or both). Kiosk Chrome is launched with
 * `--autoplay-policy=no-user-gesture-required`; elsewhere autoplay may be
 * blocked, so the first pointer/key gesture on the page starts it.
 * Volume and on/off live in localStorage (per exhibit machine, set from the
 * setup overlay). `?mute` in the URL keeps it silent regardless.
 *
 * `?displays=<n>` (the kiosk adds it: the number of displays the exhibit is
 * set up for) silences it while fewer displays than that are connected —
 * projectors switched off for the night, a cable pulled — and brings it back
 * with them. Needs the window-management permission (the kiosk grants it);
 * without it the displays are unknown and the sound stays on.
 *
 * What the shooting machine does is heard here too: a shutter when it takes a
 * picture (the `shot` state koma publishes as the shutter goes, the sample koma
 * plays itself), and everything koma says or sounds for its operator (the
 * `sound` state: speech, read aloud here by this machine's own voice; the
 * chime of a finished cut, three for a finished run; the buzzer of a pause
 * or an error). They follow the same switch, volume and silences as the loop.
 */
export const SOUND_SRC = 'sound/exhibit-loop.mp3'
/** What plays when the shooting machine publishes a state of this topic. */
export const EVENT_SOUNDS: Record<string, string> = {
	shot: 'sound/Camera-Phone03-1.mp3',
}
const CHIME_SRC = 'sound/cut-done.mp3'
const BUZZ_SRC = {done: 'sound/buzz-done.mp3', error: 'sound/buzz-error.mp3'}

const VOLUME_KEY = 'exhibit.sound.volume'
const ENABLED_KEY = 'exhibit.sound.enabled'

function readNumber(key: string, fallback: number) {
	try {
		const v = localStorage.getItem(key)
		const n = v === null ? NaN : Number(v)
		return Number.isFinite(n) ? n : fallback
	} catch {
		return fallback
	}
}

function readBool(key: string, fallback: boolean) {
	try {
		const v = localStorage.getItem(key)
		return v === null ? fallback : v === '1'
	} catch {
		return fallback
	}
}

function write(key: string, value: string) {
	try {
		localStorage.setItem(key, value)
	} catch {
		// private window / storage blocked: keep the in-memory value only
	}
}

interface ScreenDetails extends EventTarget {
	screens: unknown[]
}

export function useExhibitSound(active: boolean) {
	const params = new URLSearchParams(location.search)
	const muted = params.has('mute')
	const expectedDisplays = Math.max(0, Math.floor(Number(params.get('displays')) || 0))
	const enabled = ref(readBool(ENABLED_KEY, true))
	const volume = ref(Math.min(1, Math.max(0, readNumber(VOLUME_KEY, 1))))
	/** true while autoplay is blocked and we wait for a gesture */
	const blocked = ref(false)
	const playing = ref(false)
	/** true while a display the exhibit is set up for is not connected */
	const displaysOff = ref(false)

	let audio: HTMLAudioElement | null = null

	function shouldPlay() {
		return active && !muted && enabled.value && !displaysOff.value
	}

	async function tryPlay() {
		if (!audio || !shouldPlay()) return
		try {
			await audio.play()
			blocked.value = false
			playing.value = true
		} catch (e) {
			// NotAllowedError: autoplay policy. Wait for a gesture.
			blocked.value = (e as DOMException)?.name === 'NotAllowedError'
			playing.value = false
			if (blocked.value) armGesture()
		}
	}

	let armed = false
	function armGesture() {
		if (armed) return
		armed = true
		const onGesture = () => {
			disarm()
			void tryPlay()
		}
		const disarm = () => {
			armed = false
			window.removeEventListener('pointerdown', onGesture)
			window.removeEventListener('keydown', onGesture)
		}
		window.addEventListener('pointerdown', onGesture)
		window.addEventListener('keydown', onGesture)
	}

	function sync() {
		if (!audio) return
		audio.volume = volume.value
		if (shouldPlay()) {
			if (audio.paused) void tryPlay()
		} else if (!audio.paused) {
			audio.pause()
			playing.value = false
		}
	}

	watch(volume, v => {
		write(VOLUME_KEY, String(v))
		if (audio) audio.volume = v
	})
	watch(enabled, v => {
		write(ENABLED_KEY, v ? '1' : '0')
		sync()
	})
	watch(displaysOff, sync)

	const events = new Map<string, HTMLAudioElement>()
	function playOnce(src: string, times = 1) {
		for (let i = 0; i < times; i++) {
			setTimeout(() => {
				if (!shouldPlay()) return
				const a = new Audio(src)
				a.volume = volume.value
				void a.play().catch(() => {})
			}, i * 650)
		}
	}
	/** koma re-sends its latest states when it reconnects: each is heard once. */
	let lastSoundAt = 0
	const {off: stopEvents} = useExhibitRelay().onState(({topic, data}) => {
		if (topic === 'sound') {
			if (!shouldPlay() || !data || !(data.t > lastSoundAt)) return
			lastSoundAt = data.t
			if (data.kind === 'speak' && typeof data.text === 'string') {
				void speak(data.text, {volume: volume.value}).catch(() => {})
			} else if (data.kind === 'chime') {
				playOnce(CHIME_SRC, Math.min(5, Math.max(1, Number(data.times) || 1)))
			} else if (data.kind === 'buzz') {
				playOnce(data.buzz === 'error' ? BUZZ_SRC.error : BUZZ_SRC.done)
			}
			return
		}
		const sound = events.get(topic)
		if (!sound || !shouldPlay()) return
		sound.volume = volume.value
		sound.currentTime = 0
		// Blocked autoplay stays silent: these mark a moment, there is nothing to catch up on.
		void sound.play().catch(() => {})
	})

	// The level meter of the setup overlay: what the sounds send to the output,
	// after the volume. It listens on a copy of each element's stream
	// (captureStream), so the playback itself goes on as without it, and it
	// runs only while the overlay asks for it.
	const level = ref<{rms: number; peak: number} | null>(null)
	let meter: {ctx: AudioContext; gain: GainNode; timer: number} | null = null
	function stopMeter() {
		if (!meter) return
		cancelAnimationFrame(meter.timer)
		void meter.ctx.close().catch(() => {})
		meter = null
		level.value = null
	}
	function startMeter() {
		if (meter || !audio) return
		try {
			const ctx = new AudioContext()
			const gain = ctx.createGain()
			const analyser = ctx.createAnalyser()
			analyser.fftSize = 2048
			gain.connect(analyser) // not to the destination: nothing is played from here
			for (const el of [audio, ...events.values()]) {
				const stream = (el as any).captureStream?.() as MediaStream | undefined
				if (!stream) continue
				const connect = () => {
					if (stream.getAudioTracks().length) ctx.createMediaStreamSource(stream).connect(gain)
				}
				// A sound that has not loaded yet has no track until it does.
				if (stream.getAudioTracks().length) connect()
				else stream.addEventListener('addtrack', connect, {once: true})
			}
			const buf = new Float32Array(analyser.fftSize)
			let held = 0
			let heldAt = 0
			let resumedAt = 0
			const dB = (v: number) => (v > 1e-5 ? 20 * Math.log10(v) : -100)
			const tick = () => {
				if (!meter) return
				// Made before the first gesture, the context waits: try again until it runs.
				if (ctx.state === 'suspended' && performance.now() - resumedAt > 1000) {
					resumedAt = performance.now()
					void ctx.resume().catch(() => {})
				}
				gain.gain.value = volume.value
				analyser.getFloatTimeDomainData(buf)
				let sum = 0
				let peak = 0
				for (const v of buf) {
					sum += v * v
					peak = Math.max(peak, Math.abs(v))
				}
				const now = performance.now()
				if (peak >= held || now - heldAt > 1500) {
					held = peak
					heldAt = now
				}
				level.value = {rms: dB(Math.sqrt(sum / buf.length)), peak: dB(held)}
				meter.timer = requestAnimationFrame(tick)
			}
			meter = {ctx, gain, timer: 0}
			meter.timer = requestAnimationFrame(tick)
		} catch {
			meter = null // no meter on this browser
		}
	}
	function setMeter(on: boolean) {
		if (on) startMeter()
		else stopMeter()
	}

	let screenDetails: ScreenDetails | null = null
	let unmounted = false
	function updateDisplays() {
		if (screenDetails) displaysOff.value = screenDetails.screens.length < expectedDisplays
	}
	async function watchDisplays() {
		const getScreenDetails = (window as any).getScreenDetails as
			| (() => Promise<ScreenDetails>)
			| undefined
		if (!expectedDisplays || typeof getScreenDetails !== 'function') return
		try {
			const permission = await navigator.permissions.query({
				name: 'window-management' as PermissionName,
			})
			// Only once it is granted: asking would put a prompt on the screen.
			const start = async () => {
				if (permission.state !== 'granted' || screenDetails || unmounted) return
				const details = await getScreenDetails.call(window)
				if (screenDetails || unmounted) return
				screenDetails = details
				details.addEventListener('screenschange', updateDisplays)
				updateDisplays()
			}
			permission.addEventListener('change', () => void start().catch(() => {}))
			await start()
		} catch {
			// displays unknown: the sound stays on
		}
	}

	onMounted(() => {
		if (!active || muted) return
		audio = new Audio(SOUND_SRC)
		audio.loop = true
		audio.preload = 'auto'
		audio.volume = volume.value
		for (const [topic, src] of Object.entries(EVENT_SOUNDS)) {
			const sound = new Audio(src)
			sound.preload = 'auto'
			events.set(topic, sound)
		}
		// The displays first: no burst of sound on a load with one missing.
		void watchDisplays().finally(sync)
	})

	onUnmounted(() => {
		unmounted = true
		screenDetails?.removeEventListener('screenschange', updateDisplays)
		stopMeter()
		audio?.pause()
		audio = null
		stopEvents()
		events.clear()
	})

	return {enabled, volume, blocked, playing, displaysOff, muted, active, level, setMeter}
}
