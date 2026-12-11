/**
 * addsub's read tools (stores/tools.ts): plans, cuts, the machines and the
 * shot sequence as Claude Code sees them. The write side is inboxOps.ts.
 */
import {useCameraStore} from '@/stores/camera'
import {useProjectStore} from '@/stores/project'
import {useShootAlertsStore} from '@/stores/shootAlerts'
import {registerTool} from '@/stores/tools'

import {cutFor, isGcodeFilename, readProjectText} from './cuts'
import type {LensSample} from './lens'
import {effectivePlanFor, formatPlan, planFor, plannedFrames} from './plan'
import {useLensStore} from './stores/lens'
import {useMillStore, useRigStore} from './stores/machines'
import {useRigDistortionStore} from './stores/rigDistortion'
import {useRigWorkStore} from './stores/rigWork'
import {useSequenceStore} from './stores/sequence'

const LAYER = {type: 'string', description: 'Layer id (see get_project).'}
const FRAME = {type: 'integer', minimum: 0, description: 'Timeline frame (0-based).'}

export function setupAddsubTools() {
	const project = useProjectStore()
	const sequence = useSequenceStore()
	const mill = useMillStore()
	const rig = useRigStore()
	const rigWork = useRigWorkStore()
	const shootAlerts = useShootAlertsStore()
	const lens = useLensStore()

	function layerIndex(id: unknown): number {
		const index = project.layers.findIndex(l => l.id === id)
		if (index < 0) {
			throw new Error(`no layer with id "${String(id)}" (have: ${project.layers.map(l => l.id).join(', ')})`)
		}
		return index
	}

	function frameArg(value: unknown): number {
		if (typeof value !== 'number' || !Number.isInteger(value) || value < 0) {
			throw new Error(`"frame" must be a non-negative integer, got ${JSON.stringify(value)}`)
		}
		return value
	}

	registerTool({
		name: 'get_plan',
		description:
			'The plan in effect at a frame of a layer: its own ("explicit") or one interpolated between the planned frames around it ("interpolated", with `from` / `to`). Null when the frame has none. Rig axes are work coordinates (mm, degrees).',
		inputSchema: {type: 'object', properties: {layer: LAYER, frame: FRAME}, required: ['layer', 'frame'], additionalProperties: false},
		execute: args => {
			const layer = layerIndex(args.layer)
			const frame = frameArg(args.frame)
			const e = effectivePlanFor(project, frame, layer)
			if (!e) return null
			return {...e, summary: formatPlan(e.plan, 3)}
		},
	})

	registerTool({
		name: 'list_plans',
		description: 'Every planned frame of a layer (explicit plans only), with a one-line summary and the plan itself.',
		inputSchema: {type: 'object', properties: {layer: LAYER}, required: ['layer'], additionalProperties: false},
		execute: args => {
			const layer = layerIndex(args.layer)
			return plannedFrames(project, layer).map(frame => {
				const plan = planFor(project, frame, layer)!
				return {frame, summary: formatPlan(plan, 3), plan}
			})
		},
	})

	registerTool({
		name: 'get_cut',
		description:
			'The G-code a frame runs before it is shot (a file attached to the cell, else previz) with its record: line count, estimate, the last run (done / stopped / error). Null when the frame has none.',
		inputSchema: {type: 'object', properties: {layer: LAYER, frame: FRAME}, required: ['layer', 'frame'], additionalProperties: false},
		execute: args => {
			const layer = layerIndex(args.layer)
			const frame = frameArg(args.frame)
			const g = sequence.gcodeFor(frame, layer)
			if (!g) return null
			const c = sequence.cutting
			return {
				path: g.path,
				name: g.name,
				source: g.source,
				record: g.cut ?? cutFor(project, frame, layer) ?? null,
				cutting: !!c && c.frame === frame && c.layer === layer,
			}
		},
	})

	registerTool({
		name: 'get_machines',
		description:
			'The Box Rig and the mill right now: connected, FluidNC state, machine / work / calibrated coordinates (the rig\'s plans are in the calibrated frame = work with the distortion taken out; shots record work), alarms; plus the shot sequence (running, step, message, what is being cut) and the shoot alerts that would stop a shot at the capture frame.',
		inputSchema: {type: 'object', properties: {}, additionalProperties: false},
		execute: () => {
			const machine = (m: typeof mill) => ({
				connected: m.connected,
				state: m.state,
				mpos: m.mpos,
				wpos: m.wpos,
				alarm: m.alarm,
				lastError: m.lastError,
				busy: m.busy,
			})
			return {
				rig: {
					...machine(rig),
					work: rig.connected ? rigWork.toWork(rig.mpos) : null,
					// Where the camera really is (plans are in this frame).
					calibrated: rig.connected ? rigWork.toCalibrated(rig.mpos) : null,
					distortion: {
						enabled: project.addsub.rigDistortion.enabled,
						points: Object.keys(project.addsub.rigDistortion.samples),
						corrected: rigWork.corrected,
						correctionHere: rigWork.correctionNow,
					},
				},
				mill: machine(mill),
				sequence: {
					running: sequence.running,
					message: sequence.message,
					cutting: sequence.cutting,
					cutProgress: sequence.cutProgress,
					progress: sequence.progress,
				},
				captureShot: project.captureShot,
				shootAlerts: shootAlerts.alerts,
			}
		},
	})

	registerTool({
		name: 'get_calibration',
		description:
			'Everything calibrated about the camera and the rig: the pupil offset (the frustum apex from the head\'s rotation centre, camera coordinates mm, lens faces −Z), rotary signs, the work origin in machine coordinates; the lens measurements (`samples`: target distance from the measurement origin, normalised focus, half frame width, in focus or the farther unfocused reading) and the table fitted to them (per focus: in-focus distance, pinhole focal, pupil; mm from the rotation centre); the focus mode and what the camera reports now; the rig distortion samples.',
		inputSchema: {type: 'object', properties: {}, additionalProperties: false},
		execute: () => {
			const a = project.addsub
			const {samples, ...lensSettings} = a.lens
			return {
				calibration: a.calibration,
				lens: {
					...lensSettings,
					samples,
					table: lens.table,
					distanceRange: lens.range,
				},
				focus: {
					...a.focus,
					camera: {
						normalized: lens.focusNormalized,
						writable: lens.focusWritable,
						distance: lens.focusMm,
						focal: lens.current?.focal ?? null,
						pupil: lens.current?.pupil ?? null,
					},
					targetDistance: lens.targetDistance,
				},
				rigDistortion: a.rigDistortion,
			}
		},
	})

	const NUMBER = {type: 'number'}

	registerTool({
		name: 'set_lens_calibration',
		description:
			'Change the lens calibration: its settings (any of `sensorWidth` mm, `originIsPupil`, `originOffset` mm, `farStep` mm, `focusTrim` mm) and / or its measurements. `samples` rows are {focus, distance, halfWidth, farHalfWidth?, farDistance?}: the lens at normalised `focus`, sharp on a target `distance` mm from the measurement origin where the frame is `halfWidth` mm from its centre to its left edge; `farHalfWidth` is the same read again, focus untouched, with the target `farStep` mm farther (or at `farDistance`). `mode` "replace" (default) drops the rows there were, "append" adds to them (a row at a focus already there replaces it). Returns what was there before and the newly fitted table. Not on undo.',
		inputSchema: {
			type: 'object',
			properties: {
				sensorWidth: NUMBER,
				originIsPupil: {type: 'boolean'},
				originOffset: NUMBER,
				farStep: NUMBER,
				focusTrim: NUMBER,
				samples: {
					type: 'array',
					items: {
						type: 'object',
						properties: {
							focus: NUMBER,
							distance: NUMBER,
							halfWidth: NUMBER,
							farHalfWidth: NUMBER,
							farDistance: NUMBER,
						},
						required: ['focus', 'distance', 'halfWidth'],
						additionalProperties: false,
					},
				},
				mode: {type: 'string', enum: ['replace', 'append']},
			},
			additionalProperties: false,
		},
		execute: args => {
			const finite = (v: unknown, what: string): number => {
				if (typeof v !== 'number' || !Number.isFinite(v)) {
					throw new Error(`${what} must be a number, got ${JSON.stringify(v)}`)
				}
				return v
			}
			// Validate everything before anything changes.
			const settings: Partial<typeof project.addsub.lens> = {}
			for (const key of ['sensorWidth', 'originOffset', 'farStep', 'focusTrim'] as const) {
				if (args[key] !== undefined) settings[key] = finite(args[key], key)
			}
			if (settings.sensorWidth !== undefined && !(settings.sensorWidth > 0)) {
				throw new Error('sensorWidth must be positive')
			}
			if (args.originIsPupil !== undefined) settings.originIsPupil = !!args.originIsPupil
			const farStep = settings.farStep ?? project.addsub.lens.farStep

			let samples: LensSample[] | undefined
			if (args.samples !== undefined) {
				if (!Array.isArray(args.samples)) throw new Error('samples must be an array')
				const rows: LensSample[] = []
				args.samples.forEach((row: Record<string, unknown>, i: number) => {
					const at = `samples[${i}]`
					const focus = finite(row.focus, `${at}.focus`)
					const distance = finite(row.distance, `${at}.distance`)
					const halfWidth = finite(row.halfWidth, `${at}.halfWidth`)
					if (!(halfWidth > 0)) throw new Error(`${at}.halfWidth must be positive`)
					rows.push({focus, distance, halfWidth, inFocus: true})
					if (row.farHalfWidth !== undefined) {
						const far = finite(row.farHalfWidth, `${at}.farHalfWidth`)
						const farDistance =
							row.farDistance !== undefined ? finite(row.farDistance, `${at}.farDistance`) : distance + farStep
						if (!(far > halfWidth) || !(farDistance > distance)) {
							throw new Error(`${at}: the far reading must be farther and wider than the in-focus one`)
						}
						rows.push({focus, distance: farDistance, halfWidth: far, inFocus: false})
					}
				})
				if (args.mode === 'append') {
					const replaced = new Set(rows.map(r => r.focus))
					samples = [...project.addsub.lens.samples.filter(s => !replaced.has(s.focus)), ...rows]
				} else {
					samples = rows
				}
			}

			const before = JSON.parse(JSON.stringify(project.addsub.lens))
			Object.assign(project.addsub.lens, settings)
			if (samples) project.addsub.lens.samples = samples
			return {before, lens: project.addsub.lens, table: lens.table}
		},
	})
	registerTool({
		name: 'add_cut_preset',
		description:
			'Keep a G-code file as a preset of the Cut tab (same as dropping it on Presets): `file` is a path in the project folder (put it there first; it is copied to gcode/_presets/, so the original can be removed). `name` is the name the preset shows under (default: the file name); a preset of the same name is replaced. Also lists the presets when called without `file`.',
		inputSchema: {
			type: 'object',
			properties: {
				file: {type: 'string', description: 'G-code path in the project folder, e.g. "joint_male.nc".'},
				name: {type: 'string', description: 'Preset name with a G-code extension, e.g. "Joint male.nc".'},
			},
			additionalProperties: false,
		},
		execute: async args => {
			const list = () => (project.addsub.cutPresets ?? []).map(p => ({name: p.name, file: p.file, lines: p.lines, estimatedSec: p.estimatedSec}))
			if (typeof args.file !== 'string') return {presets: list()}
			const root = project.directoryHandle
			if (!root) throw new Error('the project has no folder yet')
			const name = typeof args.name === 'string' ? args.name : args.file.split('/').pop()!
			if (!isGcodeFilename(name)) throw new Error(`"${name}" is not a G-code file name`)
			let text: string
			try {
				text = await readProjectText(root, args.file)
			} catch {
				throw new Error(`file not found in the project: ${args.file}`)
			}
			const preset = await sequence.addCutPreset(new File([text], name))
			return {added: preset, presets: list()}
		},
	})

	// ---- Tools that move things (2026-12-11: the user handed the rig and the
	// camera over for calibration runs, with a hand on the physical stop).
	// The mill has none.

	const AXIS = (unit: string) => ({type: 'number', description: unit})
	registerTool({
		name: 'move_rig',
		description:
			'MOVES THE BOX RIG. One straight absolute move of the axes given (the others stay), at the rig feed, checked against the travel limits; returns when the rig is idle. `frame` "work" (default): work coordinates as the controller reports them, no distortion correction. "calibrated": the corrected frame plans are in. Refused while a sequence runs or the rig is busy. Nothing checks what is in the way: go between neighbouring poses, never across the workpiece.',
		inputSchema: {
			type: 'object',
			properties: {
				x: AXIS('mm'), y: AXIS('mm'), z: AXIS('mm'),
				a: AXIS('degrees (tilt)'), b: AXIS('degrees (pan)'), c: AXIS('degrees (roll)'),
				frame: {type: 'string', enum: ['work', 'calibrated']},
				feed: {type: 'number', minimum: 1, description: 'mm/min (default: the project\'s rig feed).'},
			},
			additionalProperties: false,
		},
		execute: async args => {
			const axes: Record<string, number> = {}
			for (const axis of ['x', 'y', 'z', 'a', 'b', 'c']) {
				const v = args[axis]
				if (v === undefined) continue
				if (typeof v !== 'number' || !Number.isFinite(v)) throw new Error(`"${axis}" must be a number`)
				axes[axis] = v
			}
			if (Object.keys(axes).length === 0) throw new Error('give at least one axis')
			await sequence.moveRigTo(axes, {
				frame: args.frame === 'calibrated' ? 'calibrated' : 'work',
				feed: typeof args.feed === 'number' ? args.feed : undefined,
			})
			return {state: rig.state, work: rig.connected ? rigWork.toWork(rig.mpos) : null}
		},
	})

	registerTool({
		name: 'camera_autofocus',
		description:
			'Runs the camera\'s autofocus once, on a frame centred at `center` ([x, y], 0–1 of the picture as the sensor has it, default the middle), and returns the focus position it landed on (normalised 0–1). The camera has to be in an AF mode.',
		inputSchema: {
			type: 'object',
			properties: {center: {type: 'array', items: {type: 'number', minimum: 0, maximum: 1}, minItems: 2, maxItems: 2}},
			additionalProperties: false,
		},
		execute: async args => {
			const tethr = useCameraStore().tethr as any
			if (!tethr) throw new Error('no camera connected')
			// Each step gets its own limit: on 2026-12-11 a call focused the
			// lens and then never answered.
			const within = async <T>(what: string, ms: number, p: Promise<T>): Promise<T | {status: string}> =>
				Promise.race([p, new Promise<{status: string}>(r => setTimeout(() => r({status: `${what} did not answer in ${ms / 1000} s`}), ms))])
			const steps: Record<string, unknown> = {}
			if (Array.isArray(args.center)) {
				steps.frame = ((await within('AF frame', 5000, tethr.setAutoFocusFrameCenter(args.center))) as any)?.status
			}
			steps.run = ((await within('autofocus', 20000, tethr.runAutoFocus())) as any)?.status ?? 'ok'
			const focus = (await within('focus read', 5000, tethr.get('focusDistance'))) as any
			return {focusDistance: typeof focus === 'number' ? focus : null, steps}
		},
	})

	registerTool({
		name: 'save_liveview_frame',
		description:
			'Saves the live view picture as it is now (what the camera sends: magnified if the live view is magnified) as a JPEG in the project folder, at `path` (default `_inbox/liveview.jpg`), for a look at focus or framing without a shot. Returns its pixel size.',
		inputSchema: {
			type: 'object',
			properties: {path: {type: 'string'}},
			additionalProperties: false,
		},
		execute: async args => {
			const stream = (useCameraStore() as any).liveview?.value as MediaStream | null | undefined
			if (!stream) throw new Error('no live view')
			const video = document.createElement('video')
			video.muted = true
			video.srcObject = stream
			try {
				await video.play()
				await new Promise<void>((resolve, reject) => {
					const t = setTimeout(() => reject(new Error('no live view frame in 5 s')), 5000)
					const check = () => {
						if (video.videoWidth > 0) {
							clearTimeout(t)
							resolve()
						} else setTimeout(check, 50)
					}
					check()
				})
				const canvas = new OffscreenCanvas(video.videoWidth, video.videoHeight)
				canvas.getContext('2d')!.drawImage(video, 0, 0)
				const blob = await canvas.convertToBlob({type: 'image/jpeg', quality: 0.95})
				const path = typeof args.path === 'string' ? args.path : '_inbox/liveview.jpg'
				await project.writeProjectFile(path, blob)
				return {path, width: canvas.width, height: canvas.height}
			} finally {
				video.pause()
				video.srcObject = null
			}
		},
	})

	// Reading a controller, and its settings: `$` lines only, never motion.
	// (2026-12-11: the mill lost steps on rapids; the user asked for the
	// config to be readable and adjustable from here.)
	const QUERY = /^\$(I|#|G|SS|CD|S|Config\/Filename|\/[\w/]+)$/
	const SETTING = /^\$\/axes\/[xyzabc]\/(max_rate_mm_per_min|acceleration_mm_per_sec2)=\d+(\.\d+)?$|^\$\/stepping\/(pulse_us|dir_delay_us|idle_ms)=\d+$/
	registerTool({
		name: 'machine_query',
		description:
			'Sends one `$` line to a controller (`machine` "mill" or "rig") and returns what it answered. Reads: `$I`, `$#`, `$G`, `$SS`, `$S`, `$CD` (the whole config), `$Config/Filename`, `$/path` (one setting, e.g. `$/axes/x/max_rate_mm_per_min`). Writes, only these: an axis\'s `max_rate_mm_per_min` / `acceleration_mm_per_sec2`, and `$/stepping/pulse_us` / `dir_delay_us` / `idle_ms` (`$/axes/x/max_rate_mm_per_min=600`); they last until a restart unless saved, and `save: true` then writes the running config to the controller\'s config file (`$CD=<its file name>`). Nothing that moves. Refused while the machine streams G-code, a sequence runs or a cut is on.',
		inputSchema: {
			type: 'object',
			properties: {
				machine: {type: 'string', enum: ['mill', 'rig']},
				line: {type: 'string'},
				save: {type: 'boolean', description: 'After the line: save the running config to the config file.'},
			},
			required: ['machine'],
			additionalProperties: false,
		},
		execute: async args => {
			const machine = args.machine === 'rig' ? rig : args.machine === 'mill' ? mill : null
			if (!machine) throw new Error('"machine" must be "mill" or "rig"')
			if (!machine.connected) throw new Error(`${args.machine} is not connected`)
			if (machine.busy || sequence.running || sequence.cutting) throw new Error('busy: a stream, a sequence or a cut is running')
			if (machine.state !== 'Idle' && machine.state !== 'Alarm') throw new Error(`${args.machine} is ${machine.state}`)
			const out: Record<string, unknown> = {}
			if (typeof args.line === 'string') {
				const line = args.line.trim()
				if (!QUERY.test(line) && !SETTING.test(line)) throw new Error(`not an allowed line: ${line}`)
				out.line = line
				out.reply = await machine.send(line, {timeout: 15000})
			}
			if (args.save === true) {
				const name = (await machine.send('$Config/Filename', {timeout: 5000})).join(' ').match(/Config\/Filename=(\S+)/i)?.[1]
				if (!name) throw new Error('the controller did not say its config file name')
				out.saved = name
				out.saveReply = await machine.send(`$CD=${name}`, {timeout: 15000})
			}
			return out
		},
	})

	registerTool({
		name: 'set_focus',
		description:
			'The focus mode and target (Camera Control › Lens): `mode` "normalized" (the camera\'s 0–1 as is), "distance" (mm through the lens table) or "target" (the camera is kept focused on a point: the capture frame\'s `plan.focusTarget` when it has one, else `target`); `target` = that fallback point, work mm [x, y, z]. In "target" mode the camera\'s focus moves at once. Returns the settings, the point in use and what the camera is asked for.',
		inputSchema: {
			type: 'object',
			properties: {
				mode: {type: 'string', enum: ['normalized', 'distance', 'target']},
				target: {type: 'array', items: NUMBER, minItems: 3, maxItems: 3},
			},
			additionalProperties: false,
		},
		execute: async args => {
			const focus = project.addsub.focus
			if (Array.isArray(args.target)) {
				if (!args.target.every(v => typeof v === 'number' && Number.isFinite(v))) throw new Error('"target" must be three numbers')
				focus.target = [...args.target] as [number, number, number]
			}
			if (typeof args.mode === 'string') {
				if (!['normalized', 'distance', 'target'].includes(args.mode)) throw new Error('unknown mode')
				focus.mode = args.mode as typeof focus.mode
			}
			return {
				mode: focus.mode,
				target: focus.target,
				inUse: [...lens.target],
				fromPlan: !!lens.plannedTarget,
				targetDistance: lens.targetDistance,
				wanted: lens.autoNormalized,
				camera: lens.focusNormalized,
				alerts: lens.alerts(),
			}
		},
	})

	registerTool({
		name: 'set_rig_distortion',
		description:
			'The Box Rig distortion correction\'s settings (see get_calibration): `enabled` = the Correct switch (plans and the calibrated frame go through the fitted correction); the point lists `radii`, `topRadii` (straight-down point only), `topPans`, `rolls` (numbers) and `directions` (ids). Recorded points are not touched. Returns the settings after.',
		inputSchema: {
			type: 'object',
			properties: {
				enabled: {type: 'boolean'},
				radii: {type: 'array', items: {type: 'number', exclusiveMinimum: 0}, minItems: 1},
				topRadii: {type: 'array', items: {type: 'number', exclusiveMinimum: 0}},
				topPans: {type: 'array', items: {type: 'number'}, minItems: 1},
				rolls: {type: 'array', items: {type: 'number'}, minItems: 1},
				directions: {type: 'array', items: {type: 'string'}, minItems: 1},
				shift: {
					type: 'array',
					items: NUMBER,
					minItems: 2,
					maxItems: 2,
					description: '[dx, dz] mm: move every recorded point\'s truth sideways by this much (the workpiece sits somewhere else).',
				},
			},
			additionalProperties: false,
		},
		execute: async args => {
			const d = project.addsub.rigDistortion
			if (typeof args.enabled === 'boolean') d.enabled = args.enabled
			for (const key of ['radii', 'topRadii', 'topPans', 'rolls', 'directions'] as const) {
				if (Array.isArray(args[key])) (d as any)[key] = [...(args[key] as unknown[])]
			}
			if (Array.isArray(args.shift)) {
				const [dx, dz] = args.shift as number[]
				if (![dx, dz].every(v => typeof v === 'number' && Number.isFinite(v))) throw new Error('"shift" must be [dx, dz]')
				useRigDistortionStore().shift(dx, dz)
			}
			const {samples, ...settings} = project.addsub.rigDistortion
			return {...settings, points: Object.keys(samples)}
		},
	})

	registerTool({
		name: 'set_camera_config',
		description:
			'Sets one config on the connected camera (aperture, shutterSpeed, iso, focusDistance (normalised 0–1; the Sigma fp takes it only in an AF mode), liveviewMagnifyRatio…). Returns what the camera reports afterwards.',
		inputSchema: {
			type: 'object',
			properties: {name: {type: 'string'}, value: {}},
			required: ['name', 'value'],
			additionalProperties: false,
		},
		execute: async args => {
			const tethr = useCameraStore().tethr as any
			if (!tethr) throw new Error('no camera connected')
			const result = await tethr.set(args.name, args.value)
			if (result?.status !== 'ok') throw new Error(`the camera did not take ${String(args.name)}: ${result?.status}`)
			return {name: args.name, value: await tethr.get(args.name)}
		},
	})
}
