/**
 * The read side of koma's tools (stores/tools.ts): what the open project
 * looks like, for Claude Code and scripts before they change it. The write
 * side is the inbox ops (stores/inbox.ts, projectInboxOps.ts).
 */
import {vec3} from 'linearly'
// eslint-disable-next-line @typescript-eslint/ban-ts-comment
// @ts-ignore
import saferEval from 'safer-eval'

import {getAssetFilename, registerDiskAsset, walkPath} from '@/utils/assets'
import {readFileFromDirectory} from '@/utils/fileSystem'
import {nativeDirPath} from '@/utils/nativePath'

import {useCameraStore} from './camera'
import {inboxOpNames} from './inbox'
import {useProjectStore} from './project'
import {registerTool} from './tools'
import {useViewportStore} from './viewport'

const MAX_SHOTS = 500

export function setupProjectTools() {
	const project = useProjectStore()
	const viewport = useViewportStore()

	function layerAt(index: number) {
		const l = project.layers[index]
		return l ? {index, id: l.id, name: l.name} : null
	}

	function layerIndex(id: unknown): number {
		const index = project.layers.findIndex(l => l.id === id)
		if (index < 0) {
			throw new Error(`no layer with id "${String(id)}" (have: ${project.layers.map(l => l.id).join(', ')})`)
		}
		return index
	}

	registerTool({
		name: 'get_project',
		description:
			'The open project: name, folder, fps, frame count, layers (with their ids, which every other tool takes), the capture slot, the selection (current frame / layer / Shift-selected range), the preview range, and the ops `apply_patch` accepts.',
		inputSchema: {type: 'object', properties: {}, additionalProperties: false},
		execute: () => {
			const root = project.directoryHandle
			const layers = project.layers.map((l, i) => {
				let shots = 0
				let last = -1
				project.komas.forEach((k, frame) => {
					if (k?.shots?.[i]) {
						shots += 1
						last = frame
					}
				})
				return {index: i, id: l.id, name: l.name, dir: l.dir, deleted: !!l.deleted, shots, lastShotFrame: last < 0 ? null : last}
			})
			return {
				name: project.name,
				folder: nativeDirPath(root) ?? root?.name ?? null,
				hasFolder: !!root,
				fps: project.fps,
				frames: project.allKomas.length,
				previewRange: [...project.previewRange],
				captureShot: {frame: project.captureShot.frame, layer: layerAt(project.captureShot.layer)},
				selection: {
					frame: viewport.currentFrame,
					layer: layerAt(viewport.currentLayer),
					range: viewport.selectedRange ? [...viewport.selectedRange] : null,
				},
				activeLayerPreset: project.layerPresets.find(p => p.id === project.activeLayerPreset)?.name ?? null,
				layers,
				dirty: project.dirty,
				saving: project.isSaving,
				ops: inboxOpNames(),
			}
		},
	})

	registerTool({
		name: 'set_layer_visible',
		description:
			'Show or hide layers (the eye) in a layer preset: `preset` by name (default: the active one; the exhibition screens play what the preset named "Exhibit" shows). `layers` are layer ids. Returns the preset\'s shown layers after.',
		inputSchema: {
			type: 'object',
			properties: {
				layers: {type: 'array', items: {type: 'string'}, minItems: 1},
				visible: {type: 'boolean'},
				preset: {type: 'string'},
			},
			required: ['layers', 'visible'],
			additionalProperties: false,
		},
		execute: async args => {
			const ids = args.layers as string[]
			const indices = ids.map(id => {
				const i = project.layers.findIndex(l => l.id === id && !l.deleted)
				if (i < 0) throw new Error(`no layer with id "${id}"`)
				return i
			})
			const preset = typeof args.preset === 'string' ? args.preset : undefined
			for (const i of indices) project.setLayerVisible(i, args.visible === true, preset)
			const p = preset ? project.layerPresets.find(x => x.name === preset)! : project.layerPresets.find(x => x.id === project.activeLayerPreset)
			return {preset: p?.name, shown: (p?.layers ?? []).map(l => project.layers.find(x => x.id === l.layerId)?.name)}
		},
	})

	registerTool({
		name: 'shoot_condition',
		description:
			"The project's shoot condition: a JS arrow function `({project, viewport, camera, timer}) => alerts`, evaluated continuously; each alert is a string (keeps the shutter closed) or `{level: 'crucial' | 'warn' | 'info', message}` (only crucial stops the shot). Returns the script; with `code`, replaces it first (rejected unless it evaluates to a function).",
		inputSchema: {
			type: 'object',
			properties: {code: {type: 'string'}},
			additionalProperties: false,
		},
		execute: (args: Record<string, unknown>) => {
			if (typeof args.code === 'string') {
				const fn = saferEval(args.code, {vec3})
				if (typeof fn !== 'function') throw new Error('The code must evaluate to a function')
				project.shootCondition = args.code
			}
			return {code: project.shootCondition}
		},
	})

	registerTool({
		name: 'get_camera',
		description:
			'The connected camera as it is now: model and every config it reports (aperture, shutterSpeed, iso, focusDistance (normalized 0–1), focalLength, whiteBalance…). Read-only; `connected: false` without a camera.',
		inputSchema: {type: 'object', properties: {}, additionalProperties: false},
		execute: async () => {
			const tethr = useCameraStore().tethr as any
			if (!tethr) return {connected: false}
			return {
				connected: true,
				model: (await tethr.getModel?.().catch(() => null)) ?? null,
				type: tethr.identifier?.type ?? null,
				configs: await tethr.exportConfigs(),
			}
		},
	})

	registerTool({
		name: 'get_shots',
		description:
			'The shots of a layer in from…to (inclusive; at most 500): frame, capture time, file names (jpg / lv / raw), camera configs and whatever the shot recorded (rig axes, cut, LED record). Frames without a shot are left out.',
		inputSchema: {
			type: 'object',
			properties: {
				layer: {type: 'string', description: 'Layer id (see get_project).'},
				from: {type: 'integer', minimum: 0, description: 'First frame (default 0).'},
				to: {type: 'integer', minimum: 0, description: 'Last frame, inclusive (default: the end).'},
			},
			required: ['layer'],
			additionalProperties: false,
		},
		execute: args => {
			const layer = layerIndex(args.layer)
			const first = Number.isInteger(args.from) ? args.from : 0
			const last = Number.isInteger(args.to) ? args.to : Infinity
			const shots: Record<string, unknown>[] = []
			let truncated = false
			for (let frame = first; frame < project.komas.length && frame <= last; frame++) {
				const shot = project.komas[frame]?.shots?.[layer]
				if (!shot) continue
				if (shots.length >= MAX_SHOTS) {
					truncated = true
					break
				}
				const {lv, jpg, raw, ...rest} = shot
				shots.push({
					frame,
					...rest,
					captureDate: shot.captureDate ? new Date(shot.captureDate).toISOString() : undefined,
					jpg: getAssetFilename(jpg) ?? null,
					lv: getAssetFilename(lv) ?? null,
					raw: raw ? (getAssetFilename(raw) ?? null) : undefined,
				})
			}
			return {layer: layerAt(layer), count: shots.length, truncated, shots}
		},
	})

	registerTool({
		name: 'add_layer',
		description:
			'Add a named layer (same as the Layers tab). Returns its id and its folder `dir`: image files for `set_shots` go there. `exhibit: false` keeps it hidden in the "Exhibit" preset (for guides such as a previz render; a new layer is otherwise shown on the exhibition screens).',
		inputSchema: {
			type: 'object',
			properties: {
				name: {type: 'string', description: 'Layer name.'},
				exhibit: {type: 'boolean', description: 'Show it in the "Exhibit" preset (default true).'},
			},
			required: ['name'],
			additionalProperties: false,
		},
		execute: args => {
			const name = String(args.name ?? '').trim()
			if (!name) throw new Error('`name` is empty')
			const index = project.addLayer(name, {exhibit: args.exhibit !== false})
			const layer = project.layers[index]
			return {index, id: layer.id, name: layer.name, dir: layer.dir ?? null, assetLayout: project.assetLayout}
		},
	})

	registerTool({
		name: 'set_shots',
		description:
			'Put image files that are already in the project folder on the timeline as shots of a layer (guides, renders, imported sequences). Each shot: `frame` (0-based), `jpg` and `lv` (paths from the project folder; `lv` is the preview, at most the project resolution, a separate file). Name the files `<layer dir>/<project>_<layer dir>_0001.jpg` / `.lv.jpg` (frame number, 4 digits) or the next save renames them. A cell that already has a shot is an error unless `overwrite` (the old shot goes to the trash). All or nothing; one undo step.',
		inputSchema: {
			type: 'object',
			properties: {
				layer: {type: 'string', description: 'Layer id (see get_project / add_layer).'},
				shots: {
					type: 'array',
					items: {
						type: 'object',
						properties: {
							frame: {type: 'integer', minimum: 0},
							jpg: {type: 'string'},
							lv: {type: 'string'},
							source: {type: 'string', description: 'Where the image came from (shown in the tooltip).'},
							sourceFrame: {type: 'integer'},
						},
						required: ['frame', 'jpg', 'lv'],
						additionalProperties: false,
					},
				},
				overwrite: {type: 'boolean', description: 'Replace shots already on those cells (default false).'},
			},
			required: ['layer', 'shots'],
			additionalProperties: false,
		},
		execute: async args => {
			const layer = layerIndex(args.layer)
			if (project.layers[layer].deleted) throw new Error('`layer` is a deleted layer')
			const root = project.directoryHandle
			if (!root) throw new Error('the project has no folder yet')
			const shots = args.shots as {frame: number; jpg: string; lv: string; source?: string; sourceFrame?: number}[]
			if (!Array.isArray(shots) || shots.length === 0) throw new Error('`shots` is empty')
			if (shots.length > 5000) throw new Error('at most 5000 shots per call')

			const frames = new Set<number>()
			for (const s of shots) {
				if (!Number.isInteger(s.frame) || s.frame < 0) throw new Error(`shot \`frame\` must be an integer, 0 or more (got ${JSON.stringify(s.frame)})`)
				if (frames.has(s.frame)) throw new Error(`frame ${s.frame} is given twice`)
				frames.add(s.frame)
			}
			const taken = shots.filter(s => project.cellShot(s.frame, layer)).map(s => s.frame)
			if (taken.length > 0 && !args.overwrite) {
				throw new Error(`the layer already has shots at frame ${taken.slice(0, 10).join(', ')}${taken.length > 10 ? ', …' : ''} (pass overwrite)`)
			}
			// Every file has to be there before anything changes: a shot whose file is
			// missing shows nothing and its save would fail.
			const exists = async (path: unknown) => {
				if (typeof path !== 'string' || !path || path.startsWith('/') || path.split('/').includes('..')) {
					throw new Error(`not a path inside the project folder: ${JSON.stringify(path)}`)
				}
				try {
					const {dir, name} = await walkPath(root, path, false)
					await dir.getFileHandle(name)
				} catch {
					throw new Error(`no file "${path}" in the project folder`)
				}
			}
			for (const s of shots) {
				await exists(s.jpg)
				await exists(s.lv)
				if (s.lv === s.jpg) throw new Error(`frame ${s.frame}: \`lv\` and \`jpg\` are the same file`)
			}
			if (project.directoryHandle !== root) throw new Error('the project changed meanwhile')

			project.beginInteraction()
			try {
				for (const s of shots) {
					project.setShot(s.frame, layer, {
						jpg: registerDiskAsset(s.jpg, root),
						lv: registerDiskAsset(s.lv, root),
						...(s.source === undefined ? {} : {source: {file: s.source, frame: s.sourceFrame ?? s.frame}}),
					})
				}
			} finally {
				project.endInteraction()
			}
			return {layer: layerAt(layer), set: shots.length, replaced: taken}
		},
	})

	registerTool({
		name: 'set_audio',
		description:
			"Put an audio file on the timeline (same as Import Audio): `file` is a file directly in the project folder (put it there first; .wav). `startFrame` is the timeline frame the file's first sample plays at (default 0). The project keeps its own copy as audio.src.<ext> on the next save. Omit `file` to only move the audio already there.",
		inputSchema: {
			type: 'object',
			properties: {
				file: {type: 'string', description: 'File name in the project folder, e.g. "music.wav".'},
				startFrame: {type: 'integer', description: 'Timeline frame (0-based) the audio starts at.'},
			},
			additionalProperties: false,
		},
		execute: async args => {
			const startFrame = Number.isInteger(args.startFrame) ? (args.startFrame as number) : 0
			if (typeof args.file !== 'string') {
				if (!project.audio.src) throw new Error('the project has no audio yet: pass `file`')
				project.$patch({audio: {startFrame}})
				return {startFrame}
			}
			const root = project.directoryHandle
			if (!root) throw new Error('the project has no folder yet')
			if (args.file.includes('/')) throw new Error('`file` must be directly in the project folder')
			const file = await readFileFromDirectory(root, args.file)
			// Detached from the file on disk (see loadProject). A plain Blob, not a File:
			// the saved copy is then always "audio.src". With a File the first save wrote
			// "audio.src.wav" while a later project.json pointed at "audio.src", and the
			// project no longer opened.
			const src = new Blob([await file.arrayBuffer()], {type: file.type})
			project.$patch({audio: {src, startFrame}})
			return {file: file.name, bytes: src.size, startFrame}
		},
	})

	registerTool({
		name: 'set_duration',
		description:
			'Make the timeline at least `frames` long by adding empty frames at the end (plans and cuts on frames past the end are stored but not shown until the timeline reaches them). Never shortens.',
		inputSchema: {
			type: 'object',
			properties: {frames: {type: 'integer', minimum: 1, description: 'Number of frames the timeline should have.'}},
			required: ['frames'],
			additionalProperties: false,
		},
		execute: args => {
			const frames = args.frames as number
			if (!Number.isInteger(frames) || frames < 1 || frames > 100000) throw new Error('`frames` must be an integer, 1 to 100000')
			const before = project.komas.length
			project.setDuration(frames - 1)
			return {before, frames: project.komas.length}
		},
	})

	registerTool({
		name: 'set_markers',
		description:
			"Add markers to the timeline (the labelled bars drawn over the frames). Each marker: `frame` (0-based), `label`, `duration` (frames, default 1), `color` (CSS colour, default skyblue), `verticalPosition` (0 top to 1 bottom, default 0). `replace` removes the markers whose label starts with that text first, so a set can be sent again without piling up (\"\" removes every marker). Returns all markers.",
		inputSchema: {
			type: 'object',
			properties: {
				markers: {
					type: 'array',
					items: {
						type: 'object',
						properties: {
							frame: {type: 'integer', minimum: 0},
							label: {type: 'string'},
							duration: {type: 'integer', minimum: 1},
							color: {type: 'string'},
							verticalPosition: {type: 'number', minimum: 0, maximum: 1},
						},
						required: ['frame', 'label'],
						additionalProperties: false,
					},
				},
				replace: {type: 'string', description: 'Remove existing markers whose label starts with this first.'},
			},
			required: ['markers'],
			additionalProperties: false,
		},
		execute: args => {
			const added = (args.markers as Record<string, unknown>[]).map(m => {
				if (!Number.isInteger(m.frame) || (m.frame as number) < 0) throw new Error('marker `frame` must be an integer, 0 or more')
				return {
					label: String(m.label ?? ''),
					frame: m.frame as number,
					duration: Number.isInteger(m.duration) ? Math.max(1, m.duration as number) : 1,
					color: typeof m.color === 'string' ? m.color : 'skyblue',
					verticalPosition: typeof m.verticalPosition === 'number' ? Math.min(1, Math.max(0, m.verticalPosition)) : 0,
				}
			})
			const kept =
				typeof args.replace === 'string' ? project.markers.filter(m => !m.label.startsWith(args.replace as string)) : project.markers
			const removed = project.markers.length - kept.length
			project.markers = [...kept, ...added]
			return {removed, added: added.length, markers: project.markers}
		},
	})
}
