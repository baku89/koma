/**
 * The read side of koma's tools (stores/tools.ts): what the open project
 * looks like, for Claude Code and scripts before they change it. The write
 * side is the inbox ops (stores/inbox.ts, projectInboxOps.ts).
 */
import {getAssetFilename} from '@/utils/assets'
import {readFileFromDirectory} from '@/utils/fileSystem'
import {nativeDirPath} from '@/utils/nativePath'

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
