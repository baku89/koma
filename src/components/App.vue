<script lang="ts" setup>
import {useEventListener, whenever} from '@vueuse/core'
import * as Bndr from 'bndr-js'
import {scalar, vec2, vec3} from 'linearly'
import sleep from 'p-sleep'
// eslint-disable-next-line @typescript-eslint/ban-ts-comment
// @ts-ignore
import saferEval from 'safer-eval'
import {initTweeq, useTweeq} from 'tweeq'
import {keyboardTarget} from 'tweeq'
import {markRaw, watch, watchEffect} from 'vue'

import AddsubVisualizer from '@/addsub/components/AddsubVisualizer.vue'
import CutPanel from '@/addsub/components/CutPanel.vue'
import HoudiniPanel from '@/addsub/components/HoudiniPanel.vue'
import LedPanel from '@/addsub/components/LedPanel.vue'
import LensPanel from '@/addsub/components/LensPanel.vue'
import PlanPanel from '@/addsub/components/PlanPanel.vue'
import RigDistortionPanel from '@/addsub/components/RigDistortionPanel.vue'
import SequencePanel from '@/addsub/components/SequencePanel.vue'
import {setupDistortionReticle} from '@/addsub/distortionReticle'
import {setupAddsubInbox} from '@/addsub/inboxOps'
import {linearRigPlan, setPlan} from '@/addsub/plan'
import {setupAddsubPost} from '@/addsub/postPlan'
import {setupAddsubRelay} from '@/addsub/relayPublish'
import {setupAddsubShootAlerts} from '@/addsub/shootConditions'
import {useHoudiniStore} from '@/addsub/stores/houdini'
import {useLedStore} from '@/addsub/stores/led'
import {useLensStore} from '@/addsub/stores/lens'
import {useMillStore, useRigStore} from '@/addsub/stores/machines'
import {usePrevizStore} from '@/addsub/stores/previz'
import {useRigWorkStore} from '@/addsub/stores/rigWork'
import {type CaptureRequest, useSequenceStore} from '@/addsub/stores/sequence'
import {setupAddsubTools} from '@/addsub/tools'
import {isElectron, native} from '@/electron'
import {useCameraStore} from '@/stores/camera'
import {useCncStore} from '@/stores/cnc'
import {useDmxStore} from '@/stores/dmx'
import {useInboxStore} from '@/stores/inbox'
import {useJobsStore} from '@/stores/jobs'
import type {MachineFrame} from '@/stores/machine'
import {useOscStore} from '@/stores/osc'
import {usePostTransformStore} from '@/stores/postTransform'
import {Shot, useProjectStore} from '@/stores/project'
import {setupProjectInbox} from '@/stores/projectInboxOps'
import {setupProjectTools} from '@/stores/projectTools'
import {useRelayStore} from '@/stores/relay'
import {useShootAlertsStore} from '@/stores/shootAlerts'
import {useTimelineStore} from '@/stores/timeline'
import {useTimerStore} from '@/stores/timer'
import {registerTool} from '@/stores/tools'
import {useToolsStore} from '@/stores/tools'
import {useTrackerStore} from '@/stores/tracker'
import {useViewportStore} from '@/stores/viewport'
import {preventConcurrentExecution} from '@/utils'
import {
	frameAssetPath,
	playSound,
	registerCapturedAsset,
	resizeBlobImage,
	resolveShotAt,
	speak,
} from '@/utils'
import {nativeAssetPath, resolveBlob} from '@/utils/assets'
import {resetExifOrientation} from '@/utils/exif'
import {cutAudio, exportVideoFilename, pickSaveTarget} from '@/utils/exportVideo'
import type {WorkerExportFrame} from '@/utils/exportVideo.worker'
import {exportFramesInWorker} from '@/utils/exportVideoWorker'
import {fitH264Size} from '@/utils/mp4'
import {ask, notify, notifyError} from '@/utils/notify'
import {
	discoverSerialPorts,
	requestSerialPort,
	resetRejections,
	serialRequestError,
} from '@/utils/serialDiscovery'
import {buzz} from '@/utils/sound'

import CameraControl from './CameraControl.vue'
import InAppProjectsPanel from './InAppProjectsPanel.vue'
import LayersPanel from './LayersPanel.vue'
import MachinePanel from './MachinePanel.vue'
import MarkerSettings from './MarkerSettings.vue'
import Preview from './Preview'
import Timeline from './Timeline'
import TitleBar from './TitleBar.vue'
import TrashPanel from './TrashPanel.vue'

initTweeq('com.baku89.koma', {
	colorMode: 'dark',
	accentColor: '#C85168',
})

const Tq = useTweeq()
const viewport = useViewportStore()
const timeline = useTimelineStore()
const project = useProjectStore()
const postTransform = usePostTransformStore()
const camera = useCameraStore()
const cnc = useCncStore()
const osc = useOscStore()
const dmx = useDmxStore()
const timer = useTimerStore()
const tracker = useTrackerStore()
const shootAlerts = useShootAlertsStore()
const relay = useRelayStore()
const mill = useMillStore()
const rig = useRigStore()
const rigWork = useRigWorkStore()

/**
 * The Box Rig panel's third frame (stores/rigWork.ts): work coordinates with
 * the measured distortion taken out — where the camera really is, and the
 * frame plans are in.
 */
const rigFrames: MachineFrame[] = [
	{
		id: 'calibrated',
		label: 'Cal',
		hint: 'Where the camera really is: work coordinates with the distortion correction (Distortion, below) taken out. Plans are in this frame; without recorded points it is the work frame.',
		fromMachine: m => rigWork.toCalibrated(m),
		toMachine: a => rigWork.fromCalibrated(a),
	},
]
const led = useLedStore()
const lens = useLensStore()
const previz = usePrevizStore()
const sequence = useSequenceStore()

// Exhibition screens: live state + display copy of the project (§15.2).
setupAddsubRelay()
setupAddsubShootAlerts()
setupDistortionReticle()
setupAddsubPost()
// The tools koma offers over the aux bridge (stores/tools.ts; Claude Code's
// MCP server): the inbox ops change an open project without fighting its
// autosave (stores/inbox.ts), the read tools describe it.
setupProjectInbox()
setupAddsubInbox()
setupProjectTools()
setupAddsubTools()
useInboxStore()
const jobs = useJobsStore()
useToolsStore()

// A file dropped anywhere but on a timeline cell would navigate the tab to
// it — and this tab holds the camera (WebUSB) and every serial port. Swallow
// stray drops; cells handle their own (TimelineShot).
window.addEventListener('dragover', e => e.preventDefault())
window.addEventListener('drop', e => e.preventDefault())
// Houdini → LED wall / rig / timeline over the relay's control channel (§13.2).
useHoudiniStore()

// Warn before unload if a save is in flight (e.g. re-sequencing files on disk
// after a frame edit) or there are still-unsaved changes — interrupting a
// re-sequence can leave the folder half-renamed.
useEventListener(window, 'beforeunload', (e: BeforeUnloadEvent) => {
	// A reload closes the serial ports: a G-code stream stops where it is,
	// with the spindle as the last line left it.
	if (project.isSaving || project.dirty || mill.busy || rig.busy) {
		e.preventDefault()
		e.returnValue = ''
	}
})

// Frames display from memory, so a failing save is invisible unless said aloud.
watch(
	() => project.saveError,
	(error, previous) => {
		if (!error || previous) return
		void playSound('sound/Onoma-Negative07-4(Low-Short).mp3')
		speak('Saving failed')
		notifyError(
			`Koma cannot save this project. Frames shot since the last save exist only in memory: do not reload or close this window.\n\n${error}`
		)
	}
)

// Desktop build: menu items run app commands by id.
native?.onCommand(id => Tq.actions.perform(id))

const gamepad = Bndr.gamepad()

watch(() => project.captureShot, timer.reset)

//------------------------------------------------------------------------------
Tq.actions.onBeforePerform(action => {
	if (action.id !== 'toggle_play') {
		viewport.isPlaying = false
	}
})

//------------------------------------------------------------------------------
// Shoot

type PreShootFn = (context: {
	cnc: ReturnType<typeof useCncStore>
	project: ReturnType<typeof useProjectStore>
	viewport: ReturnType<typeof useViewportStore>
	camera: ReturnType<typeof useCameraStore>
	tracker: ReturnType<typeof useTrackerStore>
	mill: ReturnType<typeof useMillStore>
	rig: ReturnType<typeof useRigStore>
	led: ReturnType<typeof useLedStore>
	previz: ReturnType<typeof usePrevizStore>
	sequence: ReturnType<typeof useSequenceStore>
	sleep: (ms: number) => Promise<void>
	readProjectFile: (filename: string) => Promise<string>
	queueMicrotask: typeof queueMicrotask
}) => unknown | Promise<unknown>

/**
 * Runs the user-defined pre-shoot script and awaits whatever Promise it
 * returns. Capture proceeds as soon as that resolves, regardless of whether any
 * CNC motion the script started has finished — so a long exposure can begin
 * while the rod is still travelling (e.g. drawing an LED light streak).
 *
 * If the script throws or the returned Promise rejects (e.g. the CNC is not
 * connected, or the per-frame G-code file is missing), the rejection
 * propagates and the shot is treated as a failure.
 */
function makeScriptContext() {
	return {
		cnc,
		project,
		viewport,
		camera,
		tracker,
		mill,
		rig,
		led,
		previz,
		sequence,
		sleep,
		readProjectFile: project.readProjectFile,
		queueMicrotask,
	}
}

/**
 * Compiles a script field into its (async) function. safer-eval evaluates the
 * code as `return <code>`, so a leading `;` (the IIFE-guard idiom kept in the
 * default templates) would turn into `return;` and yield `undefined` — strip it
 * and fail loudly if the result isn't a function.
 */
function compileScript(code: string): PreShootFn {
	const src = code.trim().replace(/^;+\s*/, '')
	const fn = saferEval(src, {vec3}) as unknown
	if (typeof fn !== 'function') {
		throw new Error('Script must evaluate to a function')
	}
	return fn as PreShootFn
}

async function runPreShoot() {
	if (!project.preShootScript?.trim()) return

	const fn = compileScript(project.preShootScript)

	await fn(makeScriptContext())
}

/** Project Settings, at a given tab or else the one last used. */
async function openProjectSettings(initialTab?: string) {
	await Tq.modal.promptTabs(
		[
			{
				id: 'general',
				title: 'General',
				scheme: {
					name: {type: 'string'},
					fps: {type: 'number', min: 1, max: 60, step: 1},
					duration: {type: 'number', min: 0, step: 1},
				},
				value: {
					name: project.name,
					fps: project.fps,
					duration: project.duration,
				},
				onInput(v) {
					project.setDuration(v.duration)
					project.$patch({name: v.name, fps: v.fps})
				},
			},
			{id: 'layers', title: 'Layers', component: markRaw(LayersPanel)},
			{
				id: 'shootCondition',
				title: 'Shoot Condition',
				scheme: {
					shootCondition: {
						type: 'string',
						ui: 'code',
						lang: 'javascript',
					},
				},
				value: {shootCondition: project.shootCondition},
				onInput(v) {
					project.$patch({shootCondition: v.shootCondition})
				},
			},
			{
				id: 'scripts',
				title: 'Scripts',
				scheme: {
					preShootScript: {
						type: 'string',
						ui: 'code',
						lang: 'javascript',
					},
					customScript: {
						type: 'string',
						ui: 'code',
						lang: 'javascript',
					},
				},
				value: {
					preShootScript: project.preShootScript ?? '',
					customScript: project.customScript ?? '',
				},
				onInput(v) {
					project.$patch(v)
				},
			},
		],
		{title: 'Project Settings', initialTab}
	)
}

/**
 * Runs the user-defined custom script (Project Settings → Custom Script) on
 * demand from the Command Palette. Same context as the pre-shoot script, but a
 * failure here just notifies — it doesn't affect any shot.
 */
async function runCustomScript() {
	if (!project.customScript?.trim()) {
		speak('No custom script is set')
		return
	}

	try {
		const fn = compileScript(project.customScript)
		await fn(makeScriptContext())
	} catch (e) {
		await playSound('sound/Onoma-Negative07-4(Low-Short).mp3')
		speak('Custom script failed')
		// eslint-disable-next-line no-console
		console.error('[customScript] failed', e)
	}
}

const {fn: shoot} = preventConcurrentExecution(
	async (force = false): Promise<Shot> => {
		if (project.captureShot.frame !== viewport.currentFrame) {
			viewport.setCurrentFrame(project.captureShot.frame)
			viewport.setCurrentLayer(project.captureShot.layer)
			playSound('sound/Onoma-Inspiration04-4(Low).mp3')
			throw new Error('The capture frame is not current frame')
		}

		if (!force && !shootAlerts.canShoot) {
			// Re-reveal the alert pane (it may have been collapsed) so the reason
			// the shutter refused is shown.
			shootAlerts.requestReveal()

			await playSound('sound/Onoma-Negative07-4(Low-Short).mp3')

			for (const alert of shootAlerts.blocking) {
				speak(alert.message)
			}

			throw new Error('Cannot shoot')
		}

		if (!camera.tethr) {
			await playSound('sound/Onoma-Negative07-4(Low-Short).mp3')

			speak('No camera is connected')

			throw new Error('No camera is coonnected')
		}

		// The previous frames must be on disk before this one is taken.
		try {
			await project.ensureShotsOnDisk()
		} catch (e) {
			await playSound('sound/Onoma-Negative07-4(Low-Short).mp3')
			speak('Not saved. The shutter did not fire')
			const reason = e instanceof Error ? e.message : String(e)
			notifyError(
				`The shutter did not fire: earlier frames are not safely on disk. Do not reload or close this window.\n\n${reason}`
			)
			throw new Error(`Not saved: ${reason}`)
		}

		const {tethr} = camera

		const onProgress = ({progress}: {progress: number}) => {
			viewport.popup = {
				type: 'progress',
				progress: scalar.lerp(0.1, 1, progress),
			}
		}

		try {
			viewport.popup = {
				type: 'progress',
				progress: 0,
			}

			playSound('sound/Camera-Phone03-1.mp3')
			// The exhibit's screens play the same sound (exhibit/sound.ts).
			if (project.exhibitSync) relay.publish('shot', {t: Date.now()})
			const captureDate = new Date().getTime()

			const cameraConfigs = await tethr.exportConfigs()

			if (camera.focalLength.value) {
				cameraConfigs.focalLength = camera.focalLength.value
			}
			// The lens table knows the real (pinhole) focal length at this
			// focus; the lens itself only ever reports its nameplate.
			if (lens.focalLength !== null) {
				cameraConfigs.focalLength = lens.focalLength
			}

			const trackerData = tracker.enabled
				? {position: tracker.position, rotation: tracker.rotation}
				: undefined

			const dmxData = dmx.values.map(v => v.value)

			// addsub: the wall's pixels as they are at the exposure (copied now,
			// written to the project folder while the photo downloads).
			const ledRecord = led.recordForShot()

			viewport.popup = {
				type: 'progress',
				progress: 0.1,
			}

			tethr.on('progress', onProgress)

			// Run the pre-shoot script and wait for the Promise it returns, then
			// open the shutter immediately. Any CNC motion it left running keeps
			// drawing into the exposure. A rejection here fails the shot.
			try {
				await runPreShoot()
			} catch (e) {
				await playSound('sound/Onoma-Negative07-4(Low-Short).mp3')
				speak('Pre shoot script failed')
				throw e instanceof Error
					? e
					: new Error('Pre shoot script failed: ' + String(e))
			}

			const result = await tethr.takePhoto()

			if (result.status !== 'ok') {
				await playSound('sound/Onoma-Negative07-4(Low-Short).mp3')
				speak('The camera did not shoot')
				throw new Error(result.message ?? `The camera did not shoot: ${result.status}`)
			}

			let jpg: Blob | undefined
			let raw: Blob | undefined
			let jpgFilename: string | undefined
			let rawFilename: string | undefined

			for (const object of result.value) {
				const format = String(object.format)

				if (/jpe?g/.test(format)) {
					jpg = object.blob
					jpgFilename = object.filename
				} else {
					raw = object.blob
					rawFilename = object.filename
				}
			}

			if (!jpg) {
				await playSound('sound/Onoma-Negative07-4(Low-Short).mp3')
				speak('The camera sent no JPEG')
				throw new Error(
					'The camera sent no JPEG. Set the image quality to one that includes JPEG.'
				)
			}

			// A camera on its side tags the JPEG with an EXIF Orientation that
			// browsers (the Hi-Res view, exports) apply while the lv is made from
			// the stored pixels. Save it "as stored" so every view agrees.
			jpg = await resetExifOrientation(jpg)
			if (raw) raw = await resetExifOrientation(raw) // a DNG carries the same tag

			if (new Date().getTime() - captureDate > 500) {
				playSound('sound/Accent36-1.mp3')
			}

			// Resize jpg to fit the resolution of the project
			const lv = await resizeBlobImage(jpg, project.resolution, 'contain')

			// Register the captured bytes as session assets and store only their
			// ids on the shot. The initial filename is derived from the capture
			// slot; bytes are persisted on the next autosave.
			const {frame, layer} = project.captureShot

			return {
				lv: registerCapturedAsset(lv, frameAssetPath(project, layer, frame, 'lv')),
				jpg: registerCapturedAsset(jpg, frameAssetPath(project, layer, frame, 'jpg')),
				raw: raw
					? registerCapturedAsset(raw, frameAssetPath(project, layer, frame, 'raw'))
					: undefined,
				jpgFilename,
				rawFilename,
				cameraConfigs,
				shootTime: timer.current,
				captureDate,
				tracker: trackerData,
				dmx: dmxData,
				// addsub: what the machines and the wall were doing (§13).
				rig: rig.connected ? rigWork.toWork(rig.mpos) : undefined,
				mill: mill.connected ? {...mill.mpos} : undefined,
				led: await ledRecord,
				previzFrame: frame + project.addsub.previzFrameOffset,
				cut: cutRecordFor(frame, layer),
			}
		} finally {
			tethr.off('progress', onProgress)
			viewport.popup = null
		}
	},
	() => {
		playSound('sound/Onoma-Negative07-4(Low-Short).mp3')
		throw new Error('The Shooting is already executed')
	}
)

// addsub: the cut that preceded this shot (cuts.ts), for the shot's record.
function cutRecordFor(frame: number, layer: number) {
	const g = sequence.gcodeFor(frame, layer)
	const run = g?.cut?.run
	return g && run?.done && g.cut?.file === g.path
		? {file: g.path, durationMs: run.durationMs}
		: undefined
}

// Place a freshly shot frame at the capture slot, then move the capture cursor
// to the next empty frame. When the final frame of the duration was just filled,
// grow the timeline by one so the cursor lands on a real (visible) empty frame
// instead of hanging one past the end.
function placeShotAndAdvance(newShot: Shot) {
	project.$patch(state => {
		const {frame, layer} = state.captureShot
		project.setShot(frame, layer, newShot)

		// Next frame without a shot on the capture layer (a named test shot
		// advances along its own layer, the film along layer 0). A held shot
		// counts as occupying its whole span.
		let next = frame + 1
		while (next < state.komas.length && resolveShotAt(state.komas, next, layer)) {
			next++
		}
		// We filled the last frame — extend the duration by one.
		if (next >= state.komas.length) {
			state.komas.push({shots: []})
		}

		state.captureShot = {frame: next, layer}
		state.previewRange[1] = state.captureShot.frame
	})
	// Past the debounce and any (possibly leaked) autosave suspension.
	project.saveNow()

	viewport.setCurrentFrame(project.captureShot.frame)
	viewport.setCurrentLayer(project.captureShot.layer)
}

// The shot sequence (addsub) drives the shutter through this: the capture
// lands at the capture slot and advances like a manual shot.
// The shutter as a tool (2026-12-11: calibration runs driven from outside).
// Same as the shoot action, into the capture slot, which then advances; the
// automatic move / cut that follows a hand-pressed shutter is left out.
registerTool({
	name: 'shoot',
	description:
		'RELEASES THE SHUTTER: one shot into the capture slot (see get_project), which then advances, as the shoot key does. Stopped by the shoot alerts unless `force`. Returns the shot\'s frame, layer, file and what it recorded (rig axes, camera configs).',
	inputSchema: {
		type: 'object',
		properties: {force: {type: 'boolean', description: 'Shoot even with shoot alerts showing.'}},
		additionalProperties: false,
	},
	execute: async args => {
		// Never in the middle of a sequence or a cut, forced or not: the
		// sequence shoots by itself, and a cut is not to be disturbed.
		if (sequence.running) throw new Error('the shot sequence is running')
		if (sequence.cutting) throw new Error(`frame ${sequence.cutting.frame} is being cut`)
		const {frame, layer} = project.captureShot
		const shot = await shoot(args.force === true)
		placeShotAndAdvance(shot)
		await project.flushSave()
		return {
			frame,
			layer: project.layers[layer]?.id,
			jpg: frameAssetPath(project, layer, frame, 'jpg'),
			rig: (shot as any).rig,
			cameraConfigs: shot.cameraConfigs,
		}
	},
})

sequence.registerCapture(async (req: CaptureRequest) => {
	if (req.cameraConfigs && camera.tethr) {
		// Only the exposure-related subset (same rule as "apply exposure from").
		const configs = req.cameraConfigs as Record<string, unknown>
		const subset = Object.fromEntries(
			exposureConfigNames
				.filter(name => configs[name] !== undefined)
				.map(name => [name, configs[name]])
		)
		if (Object.keys(subset).length) await camera.tethr.importConfigs(subset as any)
	}
	if (project.captureShot.frame !== req.frame || project.captureShot.layer !== req.layer) {
		project.$patch({captureShot: {frame: req.frame, layer: req.layer}})
	}
	viewport.setCurrentFrame(req.frame)
	viewport.setCurrentLayer(req.layer)
	const shot = await shoot()
	placeShotAndAdvance(shot)
})

const oscIn = osc.receivers({
	shoot: {address: '/shoot', type: 'b', default: 0},
})

whenever(oscIn.shoot, () => Tq.actions.perform('shoot'))

//------------------------------------------------------------------------------

// A single Joy-Con (R) paired on its own is held rotated 90° CW, and its raw
// stick axes come in turned a quarter-turn from how the operator perceives
// them. Rotate the raw direction a quarter-turn so the arrow-key-aligned
// bindings below land on the operator's directions:
//   physical up → next frame, right → next layer, down → prev frame,
//   left → prev layer.
const gamepadAxis = gamepad
	.axisDirection()
	.map((v): vec2 | null => (v ? [-v[1], v[0]] : null))

const gamepadAxisNeutral = gamepadAxis.filter(v => v === null)
const gamepadAxisLeft = gamepadAxis.map(v => v && v[0] === -1)
const gamepadAxisRight = gamepadAxis.map(v => v && v[0] === 1)
const gamepadAxisUp = gamepadAxis.map(v => v && v[1] === -1)
const gamepadAxisDown = gamepadAxis.map(v => v && v[1] === 1)

// Hold the advance direction (next frame, physical up) to play forward.
gamepadAxisRight.longPress(500).pressed.on(() => {
	viewport.isPlaying = true
})

gamepadAxisNeutral.on(() => {
	viewport.isPlaying = false
})

//------------------------------------------------------------------------------
// Peek the previous koma while held: temporarily force onionskin off and display
// the frame one before the current one, without moving currentFrame. Releasing
// restores both. Bound to the '0' key and the gamepad B button.

const keyboard = Bndr.keyboard(keyboardTarget())
let peeking = false
let peekRestoreOnionskin = true

function setPeek(active: boolean) {
	if (active === peeking) return
	peeking = active
	if (active) {
		peekRestoreOnionskin = viewport.enableOnionskin
		viewport.enableOnionskin = false
		viewport.temporalFrame = Math.max(0, viewport.currentFrame - 1)
	} else {
		viewport.enableOnionskin = peekRestoreOnionskin
		viewport.temporalFrame = null
	}
}

keyboard.pressed('0', {capture: true, preventDefault: true}).on(setPeek)
gamepad.button('b').on(setPeek)

// Apply only the exposure-related configs of a shot to the connected camera —
// not model / imageQuality / focus etc. importConfigs applies them in
// dependency order (exposureMode before aperture/iso/shutterSpeed, whiteBalance
// before colorTemperature), so passing a plain subset is safe.
const exposureConfigNames = [
	'exposureMode',
	'aperture',
	'shutterSpeed',
	'iso',
	'exposureComp',
	'whiteBalance',
	'colorTemperature',
] as const

// "Camera settings" = the exposure plus the focus position. Not focalLength
// (read-only, and koma overwrites it from the lens table), model, imageQuality…
const cameraSettingNames = [...exposureConfigNames, 'focusDistance'] as const

async function applyConfigsFromShot(
	shot: Shot | null,
	names: readonly string[],
	what: string
) {
	const {tethr} = camera
	if (!tethr) {
		notify('No camera is connected.')
		return
	}

	const configs = shot?.cameraConfigs as Record<string, unknown> | undefined
	if (!configs) {
		notify(`No ${what} to copy: the selected cell has no shot (or no camera record).`)
		return
	}

	const subset = Object.fromEntries(
		names.filter(name => configs[name] !== undefined).map(name => [name, configs[name]])
	)
	if (Object.keys(subset).length === 0) {
		notify(`The selected shot recorded no ${what}.`)
		return
	}

	await tethr.importConfigs(subset as any)
}

function applyExposureFromShot(shot: Shot | null) {
	return applyConfigsFromShot(shot, exposureConfigNames, 'exposure settings')
}

// Recall commands for the selected shot (timeline context menu / palette).
// A disconnected LED wall / Box Rig, a shot with nothing recorded, or a busy
// sequence is a plain warning, not an uncaught rejection.
/**
 * "Move Images into Layer Folders…": switch a flat project to a folder per
 * layer (utils/projectLayout.ts). The browser copies every file of a folder
 * project to do it, so say so and offer the script for big ones.
 */
async function migrateLayerFolders() {
	if (project.assetLayout === 3) {
		notify('This project already keeps its images in layer folders, named by project and layer')
		return
	}
	const renameOnly = project.assetLayout === 2
	let files = 0
	for (const koma of project.komas) {
		for (const shot of koma?.shots ?? []) if (shot) files += shot.raw ? 3 : 2
	}
	files += project.trash.length * 2
	const onDisk = project.isSavedToDisk
	const note = onDisk
		? `This project is in a folder on disk: the browser can't rename files there, so every image (${files} files) is copied once — for a large project, close koma and run scripts/migrate-layer-folders.mjs instead.`
		: `${files} files are moved (no copying).`
	const what = renameOnly
		? `Rename this project's images to <project>_<layer>_0001.jpg?`
		: `Move this project's images into one folder per layer, named <project>_<layer>_0001.jpg?`
	if (!(await ask(note, {title: what, confirmLabel: renameOnly ? 'Rename' : 'Move'}))) return
	await project.migrateToLayerFolders()
	project.save()
}

async function recallForSelectedShot(run: () => Promise<void>) {
	try {
		await run()
	} catch (e) {
		notifyError(e)
	}
}

Tq.actions.register([
	{
		id: 'file',
		order: 10,
		icon: 'mdi:folder',
		children: [
			{
				id: 'create_new',
				label: 'Create New Project',
				icon: 'mdi:file',
				bind: 'command+n',
				async perform() {
					await project.createNew()
					viewport.setCurrentFrame(project.captureShot.frame)
				},
			},
			{
				id: 'open_project',
				label: 'Open Project...',
				icon: 'material-symbols:folder-open-rounded',
				bind: 'command+o',
				async perform() {
					await project.open()
					viewport.setCurrentFrame(project.captureShot.frame)
				},
			},
			{
				id: 'save_project',
				label: 'Save Project',
				icon: 'mdi:content-save',
				bind: 'command+s',
				async perform() {
					if (!project.isSavedToDisk) {
						await project.saveAs()
					} else {
						await project.save()
					}
				},
			},
			{
				id: 'save_project_as',
				label: 'Save Project As...',
				icon: 'mdi:content-save',
				bind: 'command+shift+s',
				async perform() {
					await project.saveAs()
				},
			},
			// Desktop build only: the project folder in Finder.
			...(isElectron
				? [
						{
							id: 'open_project_folder',
							label: 'Open Project Folder in Finder',
							icon: 'mdi:folder-open-outline',
							perform() {
								const p = project.nativeProjectPath()
								if (!p) {
									notify(
										'This project is not in a folder on disk ' +
											'(in-app projects live in the browser storage). ' +
											'Use Save Project As… to put it in a folder.'
									)
									return
								}
								native!.openPath(p)
							},
						},
					]
				: []),
			{
				id: 'export_mp4',
				label: 'Export MP4 (Range)…',
				icon: 'mdi:movie-open-outline',
				async perform() {
					// The frames: a Shift-selected range on the timeline, else the
					// in → out range. Composited like the Preview (the active
					// preset's layers up to the current one).
					const last = Math.max(0, project.allKomas.length - 1)
					const sel = viewport.selectedRange
					const [from0, to0] = sel && sel[1] > sel[0] ? sel : project.previewRange
					const hasAudio = !!project.audio?.src
					const result = await Tq.modal.prompt(
						{from: from0, to: to0, fps: project.fps, hiRes: true, crop: true, audio: hasAudio},
						{
							from: {type: 'number', min: 0, max: last, step: 1},
							to: {type: 'number', min: 0, max: last, step: 1},
							fps: {type: 'number', min: 1, max: 120, step: 1},
							// (no `label`: InputComplex hands it to the switch too, so it'd show twice)
							hiRes: {type: 'boolean'},
							// The Preview Zoom crop and each frame's post roll / zoom
							// (stores/postTransform.ts); off = the whole captured picture.
							crop: {type: 'boolean'},
							// The project's sound under the range (nothing without one).
							audio: {type: 'boolean'},
						},
						{title: 'Export MP4'}
					)
					if (!result) return
					const from = Math.min(result.from, result.to)
					const to = Math.max(result.from, result.to)
					const fps = Math.max(1, Math.round(result.fps))
					// Where to save, asked now: after the encode the click that
					// confirmed this dialog is too old for a file picker.
					const save = await pickSaveTarget(exportVideoFilename(project.name, from, to, fps))
					if (!save) return
					const layers = project.compositeLayers(viewport.currentLayer)

					const frames: WorkerExportFrame[] = []
					for (let f = from; f <= to; f++) {
						frames.push({
							layers: layers.map(layer => {
								const shot = project.shot(f, layer)
								const {opacity, mixBlendMode, transform} = project.layerView(layer)
								return {
									key: (result.hiRes ? shot?.jpg : shot?.lv) ?? null,
									opacity,
									mixBlendMode,
									// A plain copy: this goes to a worker.
									transform: transform ? {...transform} : undefined,
								}
							}),
							post: result.crop ? {...postTransform.at(f, {always: true})} : undefined,
						})
					}

					// Output size: the project (lv) resolution, or the first hi-res
					// picture's own size — stepped down to what H.264 can take
					// (Chrome won't encode the camera's 6000×4000; and only H.264
					// plays in QuickTime).
					let [width, height] = project.resolution
					if (result.hiRes) {
						for (const fr of frames) {
							const key = fr.layers[fr.layers.length - 1]?.key
							const b = key ? await resolveBlob(key) : null
							if (!b) continue
							const bmp = await createImageBitmap(b)
							;[width, height] = [bmp.width, bmp.height]
							bmp.close()
							break
						}
						// Cropped: the output is the part of the picture that is kept,
						// at the camera's own pixels (the least zoom of the range, so
						// no frame is enlarged), not the whole frame's size.
						const zooms = frames.map(fr => fr.post?.zoom ?? 1).filter(z => z > 0)
						const zoom = Math.max(1, Math.min(...zooms))
						width = Math.round(width / zoom)
						height = Math.round(height / zoom)
					}
					const fit = await fitH264Size(width, height, fps)
					if (fit) [width, height] = fit

					// In a worker, listed in the title bar's Jobs: the tab goes on
					// shooting and cutting meanwhile.
					const filename = exportVideoFilename(project.name, from, to, fps)
					try {
						const {blob, codec} = await jobs.run(`Export ${from}F–${to}F`, async job => {
							// The sound under the range, in the film's own timing.
							let audio: {sampleRate: number; channels: Float32Array[]} | undefined
							const sound = project.audio?.src
							if (result.audio && sound) {
								job.detail('Reading the sound')
								audio = await cutAudio(
									sound,
									(from - project.audio.startFrame) / project.fps,
									frames.length / fps
								)
							}
							const out = await exportFramesInWorker(frames, {
								fps,
								width,
								height,
								audio,
								resolve: key => resolveBlob(key),
								onProgress: (done, total) =>
									job.progress(done, total, `${done} / ${total} frames · ${width}×${height}`),
								signal: job.signal,
							})
							job.detail('Saving')
							await save(out.blob)
							return out
						})
						void blob
						buzz('done')
						if (codec && codec !== 'avc') {
							notify(
								`H.264 isn't available in this browser, so ${filename} was written as ${codec.toUpperCase()}. Chrome plays it; QuickTime won't.`
							)
						}
					} catch (e) {
						if (e instanceof DOMException && e.name === 'AbortError') return
						buzz('error')
						notifyError(`Export failed: ${e instanceof Error ? e.message : String(e)}`)
					}
				},
			},
			{
				id: 'import_audio',
				icon: 'material-symbols:audio-file',
				async perform() {
					const files = await window.showOpenFilePicker({
						types: [
							{
								description: 'Audio Files',
								accept: {'audio/*': ['.wav']},
							},
						],
					})

					const src = await files[0].getFile()

					project.$patch({audio: {src, startFrame: 0}})
				},
			},
			{
				id: 'project_settings',
				icon: 'mdi:gear',
				bind: 'command+option+,',
				perform: () => openProjectSettings(),
			},
		],
	},
	{
		id: 'preferences',
		order: 1000,
		icon: 'mdi:settings',
		bind: 'command+,',
		async perform() {
			// Track the appearance so a light/dark toggle can snap the
			// background to that mode's default (the user can then tweak it).
			let prevDark = Tq.theme.colorMode === 'dark'

			await Tq.modal.promptTabs(
				[
					{
						id: 'appearances',
						title: 'Appearances',
						scheme: {
							accentColor: {type: 'string', ui: 'color'},
							grayColor: {type: 'string', ui: 'color'},
							backgroundColor: {type: 'string', ui: 'color'},
							darkMode: {type: 'boolean'},
						},
						value: {
							accentColor: Tq.theme.accentColor,
							grayColor: Tq.theme.grayColor,
							backgroundColor: Tq.theme.backgroundColor,
							darkMode: prevDark,
						},
						onInput(value) {
							// On a light/dark toggle, reset the background to the mode
							// default and keep the form's copy in sync so a later edit
							// doesn't push the stale value back.
							if (value.darkMode !== prevDark) {
								value.backgroundColor = value.darkMode
									? '#111111'
									: '#ffffff'
								prevDark = value.darkMode
							}
							Tq.theme.accentColor = value.accentColor
							Tq.theme.grayColor = value.grayColor
							Tq.theme.backgroundColor = value.backgroundColor
							Tq.theme.colorMode = value.darkMode ? 'dark' : 'light'
						},
					},
					{
						id: 'projects',
						title: 'In-App Projects',
						component: markRaw(InAppProjectsPanel),
					},
				],
				{title: 'Preferences'}
			)
		},
	},
	{
		id: 'camera',
		order: 60,
		icon: 'mdi:camera',
		children: [
			{
				id: 'nudge_focus_far',
				icon: 'material-symbols:landscape-outline',
				bind: ['2', 'gamepad:y'],
				perform() {
					if (camera.focusDistance.value === null) return
					camera.focusDistance.set(camera.focusDistance.value + 0.005)
				},
			},
			{
				id: 'nudge_focus_near',
				icon: 'tabler:macro',
				bind: ['1', 'gamepad:x'],
				perform() {
					if (camera.focusDistance.value === null) return
					camera.focusDistance.set(camera.focusDistance.value - 0.005)
				},
			},
			{
				id: 'apply_exposure_from_koma',
				label: 'Apply Exposure from Selected Koma',
				icon: 'mdi:exposure',
				perform() {
					return applyExposureFromShot(
						project.shot(viewport.currentFrame, viewport.currentLayer)
					)
				},
			},
			{
				id: 'apply_camera_from_koma',
				label: 'Apply Camera Settings from Selected Koma',
				icon: 'mdi:camera-retake',
				perform() {
					// Exposure + focus position, as recorded when the shot was taken.
					return applyConfigsFromShot(
						project.shot(viewport.currentFrame, viewport.currentLayer),
						cameraSettingNames,
						'camera settings'
					)
				},
			},
			{
				id: 'apply_exposure_from_prev_frame',
				label: 'Apply Exposure from Previous Frame',
				icon: 'mdi:content-copy',
				bind: 'p',
				perform() {
					// Same layer as the capture frame, one frame to the left.
					return applyExposureFromShot(
						project.shot(
							project.captureShot.frame - 1,
							project.captureShot.layer
						)
					)
				},
			},
		],
	},
	{
		id: 'capture',
		order: 70,
		icon: 'tabler:capture-filled',
		children: [
			{
				id: 'shoot',
				icon: 'mdi:circle',
				bind: ['enter', 'gamepad:a'],
				async perform() {
					const newShot = await shoot()
					placeShotAndAdvance(newShot)
					// addsub: set up the next frame (auto move / auto run). Not
					// awaited — it can run for minutes and reports by itself.
					void sequence.afterShot()
				},
			},
			{
				id: 'force-shoot',
				icon: 'mdi:circle',
				bind: ['command+enter'],
				async perform() {
					const newShot = await shoot(true)
					placeShotAndAdvance(newShot)
					void sequence.afterShot()
				},
			},
			{
				id: 'auto_focus',
				icon: 'mdi:camera-iris',
				bind: '1',
				perform() {
					camera.tethr?.runAutoFocus()
				},
			},
			{
				id: 'shoot_and_next_layer',
				icon: 'mdi:circle',
				bind: ['shift+enter', 'gamepad:+'],
				async perform() {
					const newShot = await shoot()

					project.$patch(state => {
						const {frame, layer} = state.captureShot
						project.setShot(frame, layer, newShot)

						project.captureShot.layer += 1
					})
					project.saveNow()

					viewport.setCurrentFrame(project.captureShot.frame)
					viewport.setCurrentLayer(project.captureShot.layer)
				},
			},
			{
				id: 'new_test_shot',
				label: 'New Test Shot…',
				icon: 'mdi:flask-outline',
				async perform() {
					// A named layer of its own, starting at the current frame and
					// sharing the film's frame numbers (ADDSUB.md §14.1).
					const result = await Tq.modal.prompt(
						{name: `test ${new Date().toISOString().slice(5, 16).replace('T', ' ')}`},
						{name: {type: 'string'}},
						{title: 'New Test Shot'}
					)
					if (!result || !result.name.trim()) return
					const layer = project.addLayer(result.name.trim())
					project.$patch({captureShot: {frame: viewport.currentFrame, layer}})
					viewport.setCurrentLayer(layer)
				},
			},
			{
				id: 'rename_layer',
				label: 'Rename Current Layer…',
				icon: 'mdi:rename',
				async perform() {
					const layer = project.layers[viewport.currentLayer]
					if (!layer) return
					const result = await Tq.modal.prompt(
						{name: layer.name},
						{name: {type: 'string'}},
						{title: 'Rename Layer'}
					)
					if (!result || !result.name.trim()) return
					layer.name = result.name.trim()
				},
			},
			{
				id: 'set_capture_frame',
				icon: 'mdi:camera',
				bind: ['a', 'gamepad:zr'],
				perform() {
					project.$patch({
						captureShot: {
							frame: viewport.currentFrame,
							layer: viewport.currentLayer,
						},
					})
				},
			},
		],
	},
	{
		id: 'script',
		order: 80,
		icon: 'mdi:script-text-play',
		children: [
			{
				id: 'run_custom_script',
				label: 'Run Custom Script',
				icon: 'mdi:script-text-play',
				async perform() {
					await runCustomScript()
				},
			},
		],
	},
	{
		id: 'addsub',
		label: 'Addsub',
		order: 75,
		icon: 'mdi:cube-outline',
		children: [
			{
				id: 'estop',
				label: 'EMERGENCY STOP (mill + rig)',
				icon: 'mdi:octagon',
				bind: 'shift+escape',
				perform: () => sequence.estop(),
			},
			{
				id: 'connect_serial_device',
				label: 'Connect Serial Device… (auto-detect mill / rig / LED)',
				icon: 'mdi:usb-port',
				async perform() {
					const result = await requestSerialPort()
					if (result.status === 'rejected' || result.status === 'owned') {
						notifyError(serialRequestError(result))
					}
				},
			},
			{
				id: 'rescan_serial_ports',
				label: 'Rescan Serial Ports (reconnect paired devices)',
				icon: 'mdi:usb-port',
				// An explicit rescan re-asks every port, including the ones that
				// did not answer before (a board whose power came up after its USB).
				perform: () => {
					resetRejections()
					return discoverSerialPorts()
				},
			},
			{
				id: 'sequence_run_frame',
				label: 'Sequence: Run One Frame',
				icon: 'mdi:play',
				perform: () => sequence.start({frame: project.captureShot.frame}),
			},
			{
				id: 'sequence_run_continuous',
				label: 'Sequence: Run Continuously',
				icon: 'mdi:play-circle',
				perform: () =>
					sequence.start({frame: project.captureShot.frame, continuous: true}),
			},
			{
				id: 'sequence_run_range',
				label: 'Sequence: Run to Out-Point',
				icon: 'mdi:ray-start-end',
				perform: () => sequence.startRange(),
			},
			{
				id: 'go_to_plan',
				label: 'Go to Plan (capture frame): Rig + Camera + LED',
				icon: 'mdi:map-marker-path',
				perform: () => recallForSelectedShot(() => sequence.goToPlan()),
			},
			// Plans on the *selected* cell (timeline right-click / palette). The
			// plan is what the sequence and the shoot condition hold the set to.
			{
				id: 'plan_set_from_current',
				label: 'Set Plan from Current (Rig + Camera)',
				icon: 'mdi:map-marker-plus',
				perform: () =>
					recallForSelectedShot(async () => {
						await sequence.setPlanFromCurrent(viewport.currentFrame, viewport.currentLayer)
					}),
			},
			{
				id: 'plan_set_rig_from_current',
				label: 'Set Plan from Current Rig Pose',
				icon: 'mdi:map-marker-plus',
				perform: () =>
					recallForSelectedShot(async () => {
						await sequence.setPlanFromCurrent(viewport.currentFrame, viewport.currentLayer, {rig: true})
					}),
			},
			{
				id: 'plan_set_camera_from_current',
				label: 'Set Plan from Current Camera Settings',
				icon: 'mdi:camera-plus-outline',
				perform: () =>
					recallForSelectedShot(async () => {
						await sequence.setPlanFromCurrent(viewport.currentFrame, viewport.currentLayer, {camera: true})
					}),
			},
			{
				id: 'go_to_plan_selected',
				label: 'Go to Plan (Rig + Camera + LED)',
				icon: 'mdi:map-marker-check-outline',
				perform: () =>
					recallForSelectedShot(() =>
						sequence.goToPlan(viewport.currentFrame, viewport.currentLayer)
					),
			},
			{
				id: 'plan_clear',
				label: 'Clear Plan',
				icon: 'mdi:map-marker-off-outline',
				perform: () => sequence.setPlan(viewport.currentFrame, null, viewport.currentLayer),
			},
			{
				id: 'migrate_layer_folders',
				label: 'Move Images into Layer Folders…',
				icon: 'mdi:folder-move-outline',
				perform: migrateLayerFolders,
			},
			{
				id: 'recall_shot_led',
				label: 'Recall Lighting (Shot / Plan)',
				icon: 'mdi:lightbulb-on-outline',
				perform: () =>
					recallForSelectedShot(() =>
						sequence.recallLed(viewport.currentFrame, viewport.currentLayer)
					),
			},
			{
				id: 'move_rig_to_shot',
				label: 'Move Rig to Shot / Plan Position',
				icon: 'mdi:camera-marker-outline',
				perform: () =>
					recallForSelectedShot(() =>
						sequence.recallRig(viewport.currentFrame, viewport.currentLayer)
					),
			},
			// Desktop build only: the selected shot's file in Finder (the camera
			// JPEG when there is one, else the preview).
			...(isElectron
				? [
						{
							id: 'reveal_shot_in_finder',
							label: 'Reveal Shot in Finder',
							icon: 'mdi:folder-eye-outline',
							perform() {
								const shot = project.shot(viewport.currentFrame, viewport.currentLayer)
								if (!shot) return
								const p = nativeAssetPath(shot.jpg) ?? nativeAssetPath(shot.lv)
								if (!p) {
									notify(
										'This shot has no file in a folder on disk yet ' +
											'(unsaved, or an in-app project).'
									)
									return
								}
								native!.revealInFinder(p)
							},
						},
					]
				: []),
			{
				id: 'aim_rig_at',
				label: 'Aim Camera at Work Point…',
				icon: 'mdi:crosshairs-gps',
				async perform() {
					// Tilt and pan turn to look at a point of the work (the rig's
					// work coordinates); X/Y/Z and roll stay as they are.
					const [x, y, z] = project.addsub.aimTarget
					const result = await Tq.modal.prompt(
						{x, y, z},
						{
							x: {type: 'number', step: 0.1, label: 'X (mm)'},
							y: {type: 'number', step: 0.1, label: 'Y (mm)'},
							z: {type: 'number', step: 0.1, label: 'Z (mm)'},
						},
						{title: 'Aim Camera at Work Point (A / B turn, roll stays)'}
					)
					if (!result) return
					project.addsub.aimTarget = [result.x, result.y, result.z]
					await recallForSelectedShot(() => sequence.aimRigAt(project.addsub.aimTarget))
				},
			},
			{
				id: 'new_rig_move_test',
				label: 'New Rig Move Test…',
				icon: 'mdi:vector-line',
				async perform() {
					// A test-shot layer whose frames carry a straight rig move as
					// their plan (plan.ts). Nothing moves until the sequence runs or
					// "Go to plan" is pressed.
					const result = await Tq.modal.prompt(
						{
							name: 'rig move test',
							frames: 10,
							from: vec2.of(0, -30),
							to: vec2.of(50, -30),
						},
						{
							name: {type: 'string', label: 'Layer name'},
							frames: {type: 'number', min: 1, max: 1000, step: 1, label: 'Frames'},
							from: {type: 'vec2', label: 'From (X, Y)'},
							to: {type: 'vec2', label: 'To (X, Y)'},
						},
						{title: 'New Rig Move Test'}
					)
					if (!result || !result.name.trim()) return
					const layer = project.addLayer(result.name.trim())
					const start = viewport.currentFrame
					const plans = linearRigPlan(
						{x: result.from[0], y: result.from[1]},
						{x: result.to[0], y: result.to[1]},
						result.frames
					)
					project.setDuration(start + plans.length)
					plans.forEach((plan, i) => setPlan(project, start + i, layer, plan))
					project.$patch({captureShot: {frame: start, layer}})
					viewport.setCurrentLayer(layer)
				},
			},
			{
				id: 'sequence_stop',
				label: 'Sequence: Stop',
				icon: 'mdi:stop',
				perform: () => sequence.stop(),
			},
			{
				id: 'sequence_resume',
				label: 'Sequence: Resume',
				icon: 'mdi:restart',
				perform: () => sequence.resume(),
			},
			{
				id: 'connect_mill',
				label: 'Connect Mill…',
				icon: 'mdi:usb-port',
				perform: () => mill.connect(),
			},
			{
				id: 'connect_rig',
				label: 'Connect Box Rig…',
				icon: 'mdi:usb-port',
				perform: () => rig.connect(),
			},
			{
				id: 'connect_led',
				label: 'Connect LED Wall…',
				icon: 'mdi:led-strip-variant',
				perform: () => led.connect(),
			},
			{
				id: 'led_blackout',
				label: 'LED: Blackout',
				icon: 'mdi:lightbulb-off-outline',
				perform: () => led.blackout(),
			},
			{
				id: 'previz_reload',
				label: 'Reload previz/',
				icon: 'mdi:refresh',
				perform: () => previz.reload(),
			},
		],
	},
	{
		id: 'edit',
		order: 20,
		icon: 'material-symbols:edit',
		children: [
			{
				id: 'undo',
				icon: 'mdi:undo',
				bind: 'command+z',
				perform() {
					if (!project.history.canUndo) return

					project.undo()
				},
			},
			{
				id: 'redo',
				icon: 'mdi:redo',
				bind: 'command+shift+z',
				perform() {
					if (!project.history.canRedo) return

					project.redo()
				},
			},
		],
	},
	{
		id: 'timeline',
		order: 30,
		children: [
			{
				id: 'go_forward_1_frame',
				icon: 'lucide:step-forward',
				bind: ['f', 'right?repeat', gamepadAxisRight.down()],
				perform() {
					viewport.setCurrentFrame(viewport.currentFrame + 1)
					viewport.selectShot()
				},
			},
			{
				id: 'go_backward_1_frame',
				icon: 'lucide:step-back',
				bind: ['d', 'left?repeat', gamepadAxisLeft.down()],
				perform() {
					viewport.setCurrentFrame(viewport.currentFrame - 1)
					viewport.selectShot()
				},
			},
			{
				id: 'increment_current_layer',
				icon: 'mdi:arrow-down',
				bind: ['down', gamepadAxisDown.down()],
				perform() {
					viewport.stepLayer(1)
					viewport.selectShot()
				},
			},
			{
				id: 'decrement_current_layer',
				icon: 'mdi:arrow-up',
				bind: ['up', gamepadAxisUp.down()],
				perform() {
					viewport.stepLayer(-1)
					viewport.selectShot()
				},
			},
			{
				id: 'hold_increase',
				label: 'Hold +1',
				icon: 'mdi:arrow-expand-right',
				bind: ']',
				perform: () => viewport.changeHold(1),
			},
			{
				id: 'hold_decrease',
				label: 'Hold −1',
				icon: 'mdi:arrow-collapse-left',
				bind: '[',
				perform: () => viewport.changeHold(-1),
			},
			{
				id: 'hold_set',
				label: 'Set Hold…',
				icon: 'mdi:arrow-expand-horizontal',
				perform: () => viewport.promptHold(),
			},
			{
				id: 'layers',
				label: 'Layers…',
				icon: 'mdi:layers-triple',
				bind: 'command+shift+l',
				perform: () => openProjectSettings('layers'),
			},
			{
				id: 'insert_camera',
				icon: 'mdi:camera-plus',
				perform() {
					project.captureShot.frame = viewport.currentFrame
				},
			},
			{
				id: 'set_in_point',
				icon: 'mdi:contain-start',
				bind: 'b',
				perform() {
					project.setInPoint(viewport.currentFrame)
				},
			},
			{
				id: 'set_out_point',
				icon: 'mdi:contain-end',
				bind: 'n',
				perform() {
					project.setOutPoint(viewport.currentFrame)
				},
			},
		],
	},
	{
		id: 'viewport',
		order: 40,
		icon: 'mdi:frame',
		children: [
			{
				id: 'onion_increase',
				icon: 'fluent-emoji-high-contrast:onion',
				bind: ['gamepad:rsr'],
				perform() {
					const onionskin = scalar.clamp(project.onionskin + 0.5, -3, 0)
					project.$patch({onionskin})
				},
			},
			{
				id: 'onion_decrease',
				icon: 'fluent-emoji-high-contrast:onion',
				bind: ['gamepad:rsl'],
				perform() {
					const onionskin = scalar.clamp(project.onionskin - 0.5, -3, 0)
					project.$patch({onionskin})
				},
			},
			{
				id: 'toggle_onionskin',
				icon: 'fluent-emoji-high-contrast:onion',
				bind: ['gamepad:r', 'o'],
				perform() {
					viewport.enableOnionskin = !viewport.enableOnionskin
				},
			},
			{
				id: 'toggle_colored_onionskin',
				icon: 'fluent-emoji-high-contrast:onion',
				bind: ['c'],
				perform: () => {
					viewport.coloredOnionskin = !viewport.coloredOnionskin
				},
			},
			{
				id: 'toggle_solo',
				label: 'Solo (Capture Layer Only)',
				icon: 'mdi:alpha-s-box-outline',
				bind: 's',
				perform() {
					project.solo = !project.solo
				},
			},
			{
				id: 'toggle_layer_visibility',
				label: 'Show / Hide Current Layer',
				icon: 'mdi:eye-off-outline',
				bind: 'shift+h',
				perform() {
					const layer = viewport.currentLayer
					project.setLayerVisible(layer, !project.isLayerVisible(layer))
				},
			},
		],
	},
	{
		id: 'playback',
		order: 50,
		icon: 'mdi:animation-play',
		children: [
			{
				id: 'toggle_play',
				icon: 'mdi:play',
				bind: ['space', 'gamepad:home'],
				perform() {
					viewport.isPlaying = !viewport.isPlaying
				},
			},
			{
				id: 'toggle_loop',
				icon: 'material-symbols:laps',
				bind: 'l',
				perform() {
					project.isLooping = !project.isLooping
				},
			},
		],
	},
])

// Recent Projects: appended (below a splitter) to the File menu group, and kept
// in sync with the persisted list. 💾 = in-app, 📁 = filesystem folder.
watchEffect(() => {
	Tq.actions.setMenuExtras(
		'file',
		project.recentProjects.map(p => ({
			label: p.name,
			icon: p.type === 'opfs' ? 'octicon:cache-16' : 'mdi:folder',
			perform: () => project.openRecent(p),
		}))
	)
})
</script>

<template>
	<Tq.App>
		<template #title>
			<TitleBar />
		</template>
		<template #default>
			<Tq.PaneSplit
				name="vertical"
				direction="vertical"
				fixed="second"
				:size="300"
			>
				<template #first>
					<Tq.PaneSplit
						name="preview"
						direction="horizontal"
						fixed="second"
						:size="300"
						:scroll="[false, false]"
					>
						<template #first>
							<Preview class="preview" />
						</template>
						<template #second>
							<AddsubVisualizer />
						</template>
					</Tq.PaneSplit>
				</template>
				<template #second>
					<Tq.PaneSplit
						name="bottom"
						direction="horizontal"
						fixed="first"
						:size="310"
						:scroll="[false, true]"
					>
						<template #first>
							<Tq.PaneTabs name="control">
								<Tq.PaneTab id="tool" label="Tool" icon="mdi:tools">
									<Tq.ParameterGrid>
										<Tq.Parameter label="Tool">
											<Tq.InputRadio
												v-model="timeline.currentTool"
												:options="['select', 'marker', 'pencil', 'eraser']"
												:icons="[
													'ph:cursor-fill',
													'subway:mark',
													'mdi:pencil',
													'mdi:eraser',
												]"
											/>
										</Tq.Parameter>
										<MarkerSettings />
									</Tq.ParameterGrid>
								</Tq.PaneTab>
								<Tq.PaneTab
									id="sequence"
									label="Shot Sequence"
									icon="mdi:play-box-multiple"
								>
									<Tq.ParameterGrid><SequencePanel /></Tq.ParameterGrid>
								</Tq.PaneTab>
								<Tq.PaneTab id="plan" label="Plan" icon="mdi:map-marker-path">
									<Tq.ParameterGrid><PlanPanel /></Tq.ParameterGrid>
								</Tq.PaneTab>
								<Tq.PaneTab
									id="rig"
									:label="rig.def.label"
									:icon="rig.def.icon"
								>
									<Tq.ParameterGrid>
										<MachinePanel
											:machine="rig"
											:limits="project.addsub.rigLimits"
											:frames="rigFrames"
										/>
										<RigDistortionPanel />
									</Tq.ParameterGrid>
								</Tq.PaneTab>
								<Tq.PaneTab
									id="mill"
									:label="mill.def.label"
									:icon="mill.def.icon"
								>
									<Tq.ParameterGrid>
										<MachinePanel :machine="mill" />
										<CutPanel />
									</Tq.ParameterGrid>
								</Tq.PaneTab>
								<Tq.PaneTab id="led" label="LED Wall" icon="mdi:led-strip-variant">
									<Tq.ParameterGrid><LedPanel /></Tq.ParameterGrid>
								</Tq.PaneTab>
								<Tq.PaneTab id="houdini" label="Houdini Live" icon="mdi:video-3d">
									<Tq.ParameterGrid><HoudiniPanel /></Tq.ParameterGrid>
								</Tq.PaneTab>
								<Tq.PaneTab id="camera" label="Camera Control" icon="mdi:camera">
									<Tq.ParameterGrid>
										<CameraControl
											:readonly="lens.mode === 'normalized' ? [] : ['focusDistance']"
											:overrides="lens.focalLength !== null ? {focalLength: lens.focalLength} : {}"
										/>
										<LensPanel />
									</Tq.ParameterGrid>
								</Tq.PaneTab>
								<!-- DMX control hidden on the addsub branch (no DMX rig on this set). -->
								<Tq.PaneTab id="retakes" label="Retakes" icon="mdi:history">
									<Tq.ParameterGrid><TrashPanel /></Tq.ParameterGrid>
								</Tq.PaneTab>
							</Tq.PaneTabs>
						</template>
						<template #second>
							<Timeline class="timeline" />
						</template>
					</Tq.PaneSplit>
				</template>
			</Tq.PaneSplit>
		</template>
	</Tq.App>
</template>

<style lang="stylus" scoped>
.preview
	width 100%
	height 100%

.timeline
	padding-top var(--tq-pane-padding)
	padding-left var(--tq-pane-padding)
	width 100%
	height 100%
</style>
