import {
	asyncComputed,
	createEventHook,
	pausableWatch,
	until,
	useRefHistory,
	whenever,
} from '@vueuse/core'
import {useIDBKeyval} from '@vueuse/integrations/useIDBKeyval'
import {mat2d, quat, vec2, vec3} from 'linearly'
import {clamp, cloneDeep, debounce} from 'lodash-es'
import sleep from 'p-sleep'
import {defineStore} from 'pinia'
import {ConfigType, TethrIdentifier} from 'tethr'
import {computed, nextTick, reactive, ref, toRaw, toRefs, watch} from 'vue'

import {
	type AddsubProjectData,
	DEFAULT_ADDSUB_DATA,
	migrateAddsubData,
	type ShotMachineData,
} from '@/addsub/projectData'
import {
	assetReachedDisk,
	assignReactive,
	basenameOf,
	clearAssets,
	debounceAsync,
	deepMergeExceptArray,
	deleteFramesOnLayer,
	frameAssetPath,
	getAssetFilename,
	hasLayerFolders,
	healAssetBlob,
	holdEnd,
	holdOf,
	insertFramesOnLayer,
	layerDirName,
	liveAssetPaths,
	namedAssetPath,
	openJson,
	preventConcurrentExecution,
	queryPermission,
	readFileFromDirectory,
	reconcileAssets,
	registerDiskAsset,
	registerTrashedAsset,
	relocateTrashedAssets,
	removeDirIfEmpty,
	resizeBlobImage,
	resolveBlob,
	resolveShotAt,
	rewriteAssetFromMemory,
	sameDirName,
	saveJson,
	showReadwriteDirectoryPicker,
	TRASH_DIR,
	walkPath,
	writeFileToDirectory,
} from '@/utils'
import {
	isIdentityTransform,
	type LayerTransform,
	layerTransformOf,
} from '@/utils/layerTransform'
import {
	adoptNativeDirPath,
	nativeDirPath,
	nativeRename,
	registerNativeChildDir,
} from '@/utils/nativePath'
import {notifyError} from '@/utils/notify'
import type {PreviewStroke} from '@/utils/previewDrawing'
import type {AssetLayout} from '@/utils/projectLayout'

import defaultCustomScript from './defaultCustomScript.js?raw'
import defaultPreShootScript from './defaultPreShootScript.js?raw'
import defaultShootCondition from './defaultShootCondition.js?raw'
import {useOpfsStore} from './opfs'

export const MixBlendModeValues: MixBlendMode[] = [
	'normal',
	'lighten',
	'darken',
	'difference',
]

type MixBlendMode = 'normal' | 'lighten' | 'darken' | 'difference'

/**
 * A layer is a named, independent timeline sharing the film's frame numbers
 * (the film itself, a test shot started from any frame, a replay pass, park
 * reference shots, imported references…). Layers are storage slots: a layer's
 * index in `project.layers` is the index into every `koma.shots[]`, so layers
 * are only ever appended, never reordered or removed here. Layer 0 is the film.
 * Deleting a layer therefore only marks its slot (`deleted`): it disappears
 * from every list, preset and screen, while its shots and files stay where
 * they are — nothing is renumbered, and it can be restored.
 *
 * How layers are *shown* — which ones, in what order, with which blend mode
 * and opacity — is a {@link LayerPreset}; several can be saved and switched
 * (Layers dialog).
 */
export interface Layer {
	/** Stable id (survives renames / reordering). */
	id: string
	name: string
	/**
	 * Folder (under the project) holding this layer's images and G-code,
	 * named after the layer — projects with layer folders (`assetLayout` 2 / 3, see
	 * utils/projectLayout.ts). Changed with the name by `renameLayer`.
	 */
	dir?: string
	/** Deleted in the Layers dialog: hidden everywhere, shots kept. */
	deleted?: boolean
}

export interface LayerView {
	layerId: string
	opacity: number
	mixBlendMode: MixBlendMode
	/** Scale / shift / rotation on the frame (utils/layerTransform); absent = as is. */
	transform?: LayerTransform
}

/** A layer's place in a preset's list, shown or not. */
export type LayerStackEntry = LayerView & {
	/** The eye: left out of what is composited (Preview, cast, playback, export). */
	hidden?: boolean
	/**
	 * Whether the layer has a row in the timeline, independent of the eye. Absent
	 * (files from before this, layers added hidden) = a row only if not hidden.
	 */
	timeline?: boolean
}

/** Whether a stack entry has a row in the timeline. */
export function isOnTimeline(entry: LayerStackEntry) {
	return entry.timeline ?? !entry.hidden
}

export interface LayerPreset {
	id: string
	name: string
	/**
	 * The shown layers, bottom → top: `stack` without its hidden entries, kept
	 * in step with it. What files and builds from before `stack` read.
	 */
	layers: LayerView[]
	/**
	 * Every layer in list order (bottom → top), hidden ones included — so a
	 * layer keeps its place, blend and opacity while it is switched off.
	 */
	stack?: LayerStackEntry[]
}

/**
 * A preset's full list: its `stack` (or, for a file from before `stack`, the
 * shown layers) without entries for unknown or deleted layers, and with the
 * layers it does not mention added on top, hidden.
 */
export function fullLayerStack(
	preset: Pick<LayerPreset, 'layers' | 'stack'>,
	layers: readonly Layer[]
): LayerStackEntry[] {
	const live = layers.filter(l => !l.deleted).map(l => l.id)
	const seen = new Set<string>()
	const stack: LayerStackEntry[] = []
	for (const v of preset.stack ?? preset.layers ?? []) {
		if (!live.includes(v.layerId) || seen.has(v.layerId)) continue
		seen.add(v.layerId)
		stack.push({...v})
	}
	for (const id of live) {
		if (!seen.has(id)) stack.push({layerId: id, opacity: 1, mixBlendMode: 'normal', hidden: true})
	}
	return stack
}

function shownLayers(stack: readonly LayerStackEntry[]): LayerView[] {
	return stack
		.filter(v => !v.hidden)
		.map(({layerId, opacity, mixBlendMode, transform}) =>
			transform ? {layerId, opacity, mixBlendMode, transform} : {layerId, opacity, mixBlendMode}
		)
}

export function newLayerId() {
	return 'L' + Math.random().toString(36).slice(2, 10)
}

export function newPresetId() {
	return 'P' + Math.random().toString(36).slice(2, 10)
}

/**
 * Identity of the camera last used to shoot this project, persisted so the app
 * can auto-reconnect to the same device on reopen. This is Tethr's own
 * descriptor (USB serial pins the exact body; webcams can't be told apart).
 */
export type CameraIdentity = TethrIdentifier

export interface Project {
	name: string
	/**
	 * Send this project to the exhibit machine (display copy and live view).
	 * Off unless turned on for this project, so opening something private on
	 * the shooting machine never reaches the screens.
	 */
	exhibitSync: boolean
	fps: number
	captureShot: {frame: number; layer: number}
	previewRange: [number, number]
	onionskin: number
	komas: Koma[]
	resolution: vec2
	timeline: {
		zoomFactor: number
		drawing?: PaperJSData
	}
	isLooping: boolean
	shootCondition: JSCode
	/**
	 * A script executed right before the shutter opens on every shot. The
	 * Promise it returns is awaited and then capture begins immediately, so it
	 * can kick off frame-dependent CNC motion (e.g. an LED light streak) and
	 * resolve as soon as the (long) exposure should start.
	 */
	preShootScript: JSCode
	/**
	 * A user-defined script runnable on demand from the Command Palette
	 * ("Run Custom Script"). Receives the same context as the pre-shoot script,
	 * so it can e.g. send the current frame's G-code to the CNC at any time.
	 */
	customScript: JSCode
	cameraConfigs: CameraConfigs
	visibleProperties: Record<string, {visible: boolean; color: string}>
	viewport: {
		transform: mat2d | 'fit'
		overlay: SVGString
		zoom: number
		/** Pencil strokes over the preview, on top of everything at every frame. */
		drawing?: PreviewStroke[]
	}
	layers: Layer[]
	/**
	 * How images are laid out in the project folder: 2 = a folder per layer
	 * (`Main/0001.jpg`), 1 = flat `name_layer=N_0001.jpg` (projects from
	 * before; kept until migrated). See utils/projectLayout.ts.
	 */
	assetLayout: AssetLayout
	/** Saved ways of showing the layers (see LayerPreset). */
	layerPresets: LayerPreset[]
	/** Id of the preset in use. */
	activeLayerPreset: string
	audio: {
		src?: Blob
		startFrame: number
	}
	markers: Marker[]
	camera?: CameraIdentity
	/**
	 * Every shot that has been displaced from the timeline (deleted, or replaced by
	 * a re-shoot) and not yet purged. Intentionally NOT part of UndoableData: it is
	 * a monotonic ledger maintained by syncTrash() as the derived set
	 * "ever-captured − currently-live", so undo/redo *swaps* a shot between live and
	 * trash rather than ever destroying it. The bytes stay in the project's `_trash`
	 * folder, restorable later (Dragonframe-style).
	 */
	trash: TrashedShot[]
	/** Work-specific settings and sequence progress (addsub branch). */
	addsub: AddsubProjectData
}

type UndoableData = Pick<Project, 'komas' | 'captureShot' | 'markers'> & {
	drawing?: PaperJSData
	previewDrawing?: PreviewStroke[]
}

type SVGString = string
type PaperJSData = ReturnType<typeof JSON.parse>
type JSCode = string

type CameraConfigs = Partial<ConfigType>

export interface Koma {
	shots: (Shot | null)[]
	backupShots?: Shot[]
	target?: {
		cameraConfigs?: CameraConfigs
		tracker?: {
			position: vec3
			rotation: quat
		}
		dmx?: number[]
	}
}

export interface Marker {
	label: string
	frame: number
	verticalPosition: number
	duration: number
	color: string
}

export interface Shot extends ShotMachineData {
	/** Asset ids (see utils/assets) — resolve to bytes via resolveBlob/resolveAssetUrl. */
	lv: string
	jpg: string
	raw?: string
	jpgFilename?: string
	rawFilename?: string
	cameraConfigs?: CameraConfigs
	tracker?: {
		position: vec3
		rotation: quat
	}
	dmx?: number[]
	shootTime?: number
	captureDate?: number
	/**
	 * How many frames the shot stays on screen for (Dragonframe's hold):
	 * absent / 1 = its own frame only. The continuation cells stay empty in
	 * `komas` (see utils/frames.ts resolveShotAt); a shot placed inside the
	 * span ends the hold there.
	 */
	hold?: number
	/** Where an imported guide image came from (a video dropped on the cell). */
	source?: {file: string; frame: number}
}

/** A shot kept in the project's trash, with where it used to live and when it was
 *  displaced. `shot` carries all its original metadata (shootTime, captureDate,
 *  cameraConfigs, tracker, dmx) plus the asset ids now pointing into `_trash`. */
export interface TrashedShot {
	shot: Shot
	/** Frame (koma index) it occupied when displaced. */
	frame: number
	/** Layer it occupied when displaced. */
	layer: number
	/** When it was last displaced from the timeline (ms epoch). */
	deletedAt: number
}

const emptyProject: Project = {
	name: 'Untitled',
	exhibitSync: false,
	fps: 15,
	previewRange: [0, 0],
	onionskin: 0,
	timeline: {
		zoomFactor: 1,
	},
	isLooping: false,
	// Drops the ';' at the beginning inserted by Eslint
	shootCondition: defaultShootCondition.slice(1),
	preShootScript: defaultPreShootScript.slice(1),
	customScript: defaultCustomScript.slice(1),
	cameraConfigs: {
		exposureMode: 'M',
		aperture: 4,
		shutterSpeed: '1/30',
		iso: 100,
		whiteBalance: 'fluorescent',
		colorTemperature: 5500,
		imageQuality: 'raw 14bit,fine',
	},
	visibleProperties: {
		shootTime: {visible: true, color: '#ffffff'},
		focalLength: {visible: true, color: '#ff0000'},
		focusDistance: {visible: true, color: '#00ff00'},
		aperture: {visible: true, color: '#0000ff'},
		shutterSpeed: {visible: true, color: '#ffff00'},
		iso: {visible: true, color: '#00ffff'},
		colorTemperature: {visible: true, color: '#ff00ff'},
	},
	captureShot: {frame: 0, layer: 0},
	komas: Array(15)
		.fill(null)
		.map(() => ({shots: []})),
	resolution: [1920, 1280],
	viewport: {
		transform: 'fit',
		overlay: `
			<!--<path class="letterbox" d="m0,0v1h1V0H0Zm.9.9H.1V.1h.8v.8Z"/>-->
			<line class="line" x1="0" y1=".5" x2="1" y2=".5" />
			<line class="line" x1=".5" y1="0" x2=".5" y2="1" />
		`,
		zoom: 1.3,
	},
	layers: [{id: 'main', name: 'Main', dir: 'Main'}],
	assetLayout: 3,
	layerPresets: [
		{
			id: 'default',
			name: 'Default',
			layers: [{layerId: 'main', opacity: 1, mixBlendMode: 'normal'}],
			stack: [{layerId: 'main', opacity: 1, mixBlendMode: 'normal'}],
		},
	],
	activeLayerPreset: 'default',
	audio: {
		startFrame: 0,
	},
	markers: [],
	camera: undefined,
	trash: [],
	addsub: DEFAULT_ADDSUB_DATA,
}

type BlobRef = {$type: 'blob'; filename: string}

/** Copy `from` to `to` in `dir`, unless `to` is already there. */
async function keepCopy(dir: FileSystemDirectoryHandle, from: string, to: string) {
	try {
		await dir.getFileHandle(to)
		return
	} catch {
		// Not there yet.
	}
	const file = await (await dir.getFileHandle(from)).getFile()
	const writable = await (await dir.getFileHandle(to, {create: true})).createWritable()
	try {
		await writable.write(await file.arrayBuffer())
	} finally {
		await writable.close()
	}
}

function refFilename(ref: unknown): string | undefined {
	if (typeof ref === 'string') return ref
	if (ref && typeof ref === 'object' && (ref as BlobRef).$type === 'blob') {
		return (ref as BlobRef).filename
	}
	return undefined
}

// Tracks the directory each audio Blob already exists in, so autosave doesn't
// rewrite a (potentially large) audio file on every tick — and, on load, so the
// first save doesn't overwrite the audio file with itself.
const audioSavedDir = new WeakMap<Blob, FileSystemDirectoryHandle>()

/**
 * Read project.json and turn every on-disk image reference into a session asset
 * id (registered lazily — no bytes are read here, which is what makes open
 * fast). Audio is kept as a real Blob, read directly from the folder.
 */
async function loadProject(dir: FileSystemDirectoryHandle): Promise<Project> {
	const json: any = await openJson(dir, 'project.json')

	// A shot whose json lacks an image reference (a save that could not resolve
	// an asset id drops the ref) must not register a nameless asset: the next
	// save's reconcile would throw on it and every save after would fail.
	const diskRef = (ref: unknown): string | undefined => {
		const filename = refFilename(ref)
		return filename === undefined ? undefined : registerDiskAsset(filename, dir)
	}
	const loadShot = (shot: any): Shot | null => {
		if (!shot) return null
		return {
			...shot,
			lv: diskRef(shot.lv) as string,
			jpg: diskRef(shot.jpg) as string,
			raw: diskRef(shot.raw),
		}
	}

	const komas: Koma[] = (json.komas ?? []).map((koma: any) =>
		!koma
			? koma
			: {
					...koma,
					shots: (koma.shots ?? []).map(loadShot),
					backupShots: koma.backupShots?.map(loadShot),
				}
	)

	let audio = json.audio
	const audioFile = refFilename(audio?.src)
	if (audioFile !== undefined) {
		// Detach audio into memory so its object URL can't break when the file is
		// touched, and record that this copy already exists on disk so the first
		// autosave doesn't rewrite it over itself.
		// A missing audio file must not keep the whole project from opening.
		try {
			const file = await readFileFromDirectory(dir, audioFile)
			const src = new Blob([await file.arrayBuffer()], {type: file.type})
			audioSavedDir.set(src, dir)
			audio = {...audio, src}
		} catch (err) {
			// eslint-disable-next-line no-console
			console.error(`Audio file "${audioFile}" could not be read; opening without audio`, err)
			audio = {...audio, src: undefined}
		}
	}

	// Trash: register each displaced shot's bytes against the `_trash` subfolder so
	// they resolve lazily, exactly like live frames. A missing folder (or empty
	// list) just yields an empty trash.
	let trash: TrashedShot[] = []
	if (Array.isArray(json.trash) && json.trash.length > 0) {
		let trashDir: FileSystemDirectoryHandle | undefined
		try {
			trashDir = await dir.getDirectoryHandle(TRASH_DIR)
			registerNativeChildDir(dir, trashDir, TRASH_DIR)
		} catch {
			trashDir = undefined
		}
		if (trashDir) {
			const trashRef = (ref: unknown): string | undefined => {
				const filename = refFilename(ref)
				return filename === undefined
					? undefined
					: registerTrashedAsset(filename, trashDir!)
			}
			const loadTrashedShot = (shot: any): Shot => ({
				...shot,
				lv: trashRef(shot.lv) as string,
				jpg: trashRef(shot.jpg) as string,
				raw: trashRef(shot.raw),
			})
			trash = json.trash
				.filter((t: any) => t && t.shot)
				.map((t: any) => ({
					shot: loadTrashedShot(t.shot),
					frame: t.frame ?? 0,
					layer: t.layer ?? 0,
					deletedAt: t.deletedAt ?? 0,
				}))
		}
	}

	// A file without the field is from before layer folders: flat layout, and it
	// stays flat (the merge with emptyProject below would otherwise say 2).
	const assetLayout: AssetLayout = json.assetLayout === 3 ? 3 : json.assetLayout === 2 ? 2 : 1

	return {...json, komas, audio, trash, assetLayout}
}

function audioFilename(src: Blob): string {
	let filename = 'audio.src'
	if (src instanceof File && src.name.includes('.')) {
		const ext = src.name.split('.').pop()
		if (ext) filename += `.${ext}`
	}
	return filename
}

/**
 * Bring the on-disk filenames in line with the current timeline: live frames get
 * their sequential names (byte-free rename via move()), files that are no longer
 * referenced are moved into _trash. Runs before project.json is written.
 */
async function reconcileProjectAssets(
	dir: FileSystemDirectoryHandle,
	project: Project
) {
	const desired: {id: string; name: string}[] = []
	const protectedIds = new Set<string>()

	const pushLive = (
		id: string | undefined,
		frame: number,
		layer: number,
		type: 'lv' | 'jpg' | 'raw'
	) => {
		if (!id) return
		protectedIds.add(id)
		desired.push({id, name: frameAssetPath(project, layer, frame, type)})
	}

	// Backup shots have no timeline slot, so keep their current name — but still
	// protect them from being trashed (and persist any unwritten bytes).
	const pushKeep = (id: string | undefined) => {
		if (!id) return
		protectedIds.add(id)
		const name = getAssetFilename(id)
		if (name) desired.push({id, name})
	}

	project.komas.forEach((koma, frame) => {
		if (!koma) return
		koma.shots.forEach((shot, layer) => {
			if (!shot) return
			pushLive(shot.lv, frame, layer, 'lv')
			pushLive(shot.jpg, frame, layer, 'jpg')
			pushLive(shot.raw, frame, layer, 'raw')
		})
		koma.backupShots?.forEach(shot => {
			pushKeep(shot.lv)
			pushKeep(shot.jpg)
			pushKeep(shot.raw)
		})
	})

	// Trashed shots are deliberately NOT protected (so step 1 moves freshly
	// displaced files into _trash), but their ids are handed over so any captured-
	// but-never-saved bytes still get written there.
	const trashedIds: string[] = []
	project.trash.forEach(({shot}) => {
		if (shot.lv) trashedIds.push(shot.lv)
		if (shot.jpg) trashedIds.push(shot.jpg)
		if (shot.raw) trashedIds.push(shot.raw)
	})

	await reconcileAssets(dir, desired, protectedIds, trashedIds)
}

/**
 * Write project.json, replacing each asset id with its `{$type:'blob', filename}`
 * reference (json format unchanged for backward compatibility). The bytes are
 * already on disk at the right names by the time this runs (reconcile above).
 *
 * TODO(known bug): the *first* save of a freshly created in-app project is
 * noticeably slow when another in-app project was created/edited earlier in the
 * same session (create A, edit, autosave → create B → B's first save drags).
 * Root cause not yet pinned. Suspects: createNew()'s `await save()` flush of the
 * previous project writing its RAM-held capture blobs to disk, and/or OPFS
 * write/enumeration cost. To diagnose, wrap reconcileProjectAssets / saveJson
 * here and the createNew() flush in `performance.now()` timing and repro.
 */
async function saveProject(dir: FileSystemDirectoryHandle, project: Project) {
	await reconcileProjectAssets(dir, project)

	const refOf = (id: string | undefined): BlobRef | undefined => {
		if (id === undefined) return undefined
		const filename = getAssetFilename(id)
		return filename === undefined ? undefined : {$type: 'blob', filename}
	}
	const saveShot = (shot: Shot | null) =>
		!shot
			? null
			: {
					...shot,
					lv: refOf(shot.lv),
					jpg: refOf(shot.jpg),
					raw: refOf(shot.raw),
				}

	const komas = project.komas.map(koma =>
		!koma
			? koma
			: {
					...koma,
					shots: (koma.shots ?? []).map(saveShot),
					backupShots: koma.backupShots?.map(saveShot),
				}
	)

	let audio: any = project.audio
	if (audio?.src instanceof Blob) {
		const filename = audioFilename(audio.src)
		if (audioSavedDir.get(audio.src) !== dir) {
			await writeFileToDirectory(dir, filename, audio.src)
			audioSavedDir.set(audio.src, dir)
		}
		audio = {...audio, src: {$type: 'blob', filename}}
	}

	// The trashed shots' bytes are already in _trash (reconcile above), so refOf
	// resolves each id to its current `_trash` filename.
	const trash = project.trash.map(t => ({...t, shot: saveShot(t.shot)}))

	const data = {...project, komas, audio, trash}
	await saveJson(dir, 'project.json', data)
	return data
}

/** Give every layer without a folder name one made from its name (layout 2). */
function assignLayerDirs(layers: Layer[]) {
	const taken = layers.flatMap(l => (l.dir ? [l.dir] : []))
	for (const l of layers) {
		if (l.dir) continue
		l.dir = layerDirName(l.name, taken)
		taken.push(l.dir)
	}
}

/**
 * Bring a loaded project's layers up to the current model: give every layer
 * an id and a name, make sure there is a layer for every shot slot in use
 * (older files created slots implicitly), and turn per-layer opacity/blend
 * from older files into a "Default" preset showing all layers in order.
 */
function normalizeLayers(p: Project) {
	const raw: any[] = p.layers ?? []
	const layers: Layer[] = raw.map((l, i) => ({
		id: l.id ?? (i === 0 ? 'main' : newLayerId()),
		name: l.name ?? l.label ?? (i === 0 ? 'Main' : l.kind ? `${l.kind} ${i}` : `Layer ${i}`),
		...(typeof l.dir === 'string' && l.dir ? {dir: l.dir} : {}),
		...(l.deleted && i > 0 ? {deleted: true} : {}),
	}))
	const used = Math.max(
		1,
		...p.komas.map(k => k?.shots?.length ?? 0),
		p.captureShot.layer + 1
	)
	while (layers.length < used) {
		layers.push({
			id: layers.length === 0 ? 'main' : newLayerId(),
			name: layers.length === 0 ? 'Main' : `Layer ${layers.length}`,
		})
	}
	if (hasLayerFolders(p.assetLayout)) assignLayerDirs(layers)
	p.layers = layers

	let presets: LayerPreset[] = (p.layerPresets ?? [])
		.filter(pr => pr && Array.isArray(pr.layers))
		.map(pr => {
			const stack = fullLayerStack(pr, layers)
			return {
				id: pr.id ?? newPresetId(),
				name: pr.name ?? 'Preset',
				layers: shownLayers(stack),
				stack,
			}
		})
	if (presets.length === 0) {
		// Legacy: opacity / blend lived on the layer itself.
		const stack: LayerStackEntry[] = layers.map((l, i) => ({
			layerId: l.id,
			opacity: raw[i]?.opacity ?? 1,
			mixBlendMode: raw[i]?.mixBlendMode ?? 'normal',
		}))
		presets = [{id: 'default', name: 'Default', layers: shownLayers(stack), stack}]
	}
	p.layerPresets = presets
	if (!presets.some(pr => pr.id === p.activeLayerPreset)) {
		p.activeLayerPreset = presets[0].id
	}
}

export const useProjectStore = defineStore('project', () => {
	const opfs = useOpfsStore()

	// Open the auto-saved project on startup
	const {data: directoryHandle, isFinished: isDirectoryHandlePersisted} =
		useIDBKeyval(
			'com.baku89.koma.project.directoryHandle',
			null as FileSystemDirectoryHandle | null,
			{shallow: true}
		)

	// Saved to a real filesystem folder (true) vs an in-app OPFS project (false).
	const isSavedToDisk = asyncComputed(async () => {
		if (!directoryHandle.value) return false
		return !(await opfs.isWithinLocal(directoryHandle.value))
	})

	// Recently-opened projects (both FS folders and in-app), persisted by handle
	// so they survive reloads — same mechanism as directoryHandle above.
	type RecentProject = {
		handle: FileSystemDirectoryHandle
		name: string
		type: 'fs' | 'opfs'
		lastOpened: number
	}

	const {data: recentProjects} = useIDBKeyval<RecentProject[]>(
		'com.baku89.koma.recentProjects',
		[],
		{shallow: true}
	)

	const RECENT_LIMIT = 10

	async function rememberProject(
		handle: FileSystemDirectoryHandle,
		name: string
	) {
		const type = (await opfs.isWithinLocal(handle)) ? 'opfs' : 'fs'

		// Drop any existing entry pointing at the same directory, then prepend.
		const kept: RecentProject[] = []
		for (const e of recentProjects.value) {
			if (await e.handle.isSameEntry(handle)) continue
			kept.push(e)
		}
		kept.unshift({handle, name, type, lastOpened: Date.now()})
		recentProjects.value = kept.slice(0, RECENT_LIMIT)
	}

	async function openRecent(entry: RecentProject) {
		try {
			if (entry.type === 'fs') {
				await queryPermission(entry.handle)
			}
			await open(entry.handle)
		} catch {
			// Handle revoked / folder gone — forget it.
			recentProjects.value = recentProjects.value.filter(p => p !== entry)
			notifyError(`Could not open "${entry.name}".`)
		}
	}

	function todayName(): string {
		const d = new Date()
		return (
			`${d.getFullYear()}-` +
			`${String(d.getMonth() + 1).padStart(2, '0')}-` +
			`${String(d.getDate()).padStart(2, '0')}`
		)
	}

	// `base`, or `base_2`, `base_3`… if an in-app project of that name exists.
	async function uniqueProjectDirName(base: string): Promise<string> {
		const existing = new Set(
			(await opfs.listProjectDirs()).map(dir => dir.name)
		)
		if (!existing.has(base)) return base
		let i = 2
		while (existing.has(`${base}_${i}`)) i++
		return `${base}_${i}`
	}

	async function defaultProjectName(): Promise<string> {
		return uniqueProjectDirName(todayName())
	}

	const project = reactive<Project>(cloneDeep(emptyProject))

	// True only once a project has been successfully loaded into `project`, or an
	// explicit createNew()/saveAs() has set up a fresh one. Autosave is gated on
	// this so a failed or partial open() can never persist the empty default over
	// a real project.json. This is the fix for the data-loss bug where a
	// cold-start permission prompt (restored FS handle starts in the "prompt"
	// state, with no user gesture to grant it) or a single missing referenced
	// file made openBlobJson throw, left `project` as the empty default, and the
	// next autosave then wiped the real file on disk.
	let projectLoaded = false

	// An "ephemeral" project is a fresh in-memory one that has NOT been written to
	// disk yet — opening the app or hitting Create New starts here. We only
	// materialize it (create the OPFS dir, autosave, add to recents) once the user
	// makes a meaningful content change, so merely opening the app (or panning /
	// zooming) never litters "Saved to App" with empty projects.
	let ephemeral = false

	// The autosave and history watchers below deep-watch the whole project /
	// undoable state. @vueuse's pause() only gates their callback (save /
	// cloneDeep) — the underlying deep `watch` still re-traverses the source on
	// every change, and that O(komas) traversal is what makes continuous edits
	// (marker drag, timeline zoom, …) crawl on large projects. So instead of
	// pausing, we collapse each watcher's *source* to a constant during a burst,
	// which unsubscribes it from `project`/`komas` entirely until the burst ends.
	//
	// Two independent controls, because not every continuous change is undoable:
	//   - autosaveSuspendDepth: a counter (gestures can overlap, e.g. wheel-zoom
	//     while dragging) that collapses the autosave source while > 0.
	//   - historyBatching: collapses the history source; only set by the undoable
	//     begin/endInteraction pair, which also commits one entry on end.
	const autosaveSuspendDepth = ref(0)
	const historyBatching = ref(false)

	// True when there are edits not yet persisted to disk. Drives the unsaved
	// indicator and the beforeunload guard so a reload mid re-sequence warns.
	const dirty = ref(false)

	// The live shots (keyed by their lv asset id) as of the last settle. syncTrash
	// diffs this against the current timeline to discover what was displaced — the
	// step that lets it capture a shot an undo/redo swapped out *before* the
	// wholesale state replacement erases it. Rebuilt on open()/createNew().
	type LiveShot = {shot: Shot; frame: number; layer: number}
	let prevLiveShots = new Map<string, LiveShot>()

	function liveShotIndex(): Map<string, LiveShot> {
		const live = new Map<string, LiveShot>()
		project.komas.forEach((koma, frame) => {
			if (!koma) return
			koma.shots.forEach((shot, layer) => {
				if (shot) live.set(shot.lv, {shot, frame, layer})
			})
			// Backup shots aren't on the timeline but must never be trashed either.
			koma.backupShots?.forEach(shot => {
				if (shot) live.set(shot.lv, {shot, frame: -1, layer: -1})
			})
		})
		return live
	}

	/**
	 * Maintain `project.trash` as the derived set "ever-captured − currently-live":
	 * a shot that just left the timeline (delete, re-shoot overwrite, or an undo
	 * that swapped it out) is appended; a shot a redo/undo brought back live is
	 * reclaimed. Because nothing is ever destroyed here, a captured shot survives
	 * any history navigation until an explicit purge.
	 *
	 * Idempotent: only mutates project.trash when the live set actually changed, so
	 * the autosave watcher's re-fire (triggered by that very mutation) converges on
	 * the next pass instead of looping.
	 */
	function syncTrash() {
		const newLive = liveShotIndex()
		const trashed = new Set(project.trash.map(t => t.shot.lv))

		for (const [id, info] of prevLiveShots) {
			if (newLive.has(id) || trashed.has(id)) continue
			project.trash.push({
				shot: cloneDeep(toRaw(info.shot)),
				frame: info.frame,
				layer: info.layer,
				deletedAt: Date.now(),
			})
		}

		const kept = project.trash.filter(t => !newLive.has(t.shot.lv))
		if (kept.length !== project.trash.length) {
			project.trash = kept
		}

		prevLiveShots = newLive
	}

	const undoableData = computed<UndoableData>({
		get() {
			// Collapse to a constant mid-interaction so the history watcher doesn't
			// re-traverse komas on every drag tick. The single end-of-drag snapshot
			// is taken by endInteraction()'s history.resume(true).
			if (historyBatching.value) return null as unknown as UndoableData
			return {
				captureShot: project.captureShot,
				komas: project.komas,
				markers: project.markers,
				drawing: project.timeline.drawing,
				previewDrawing: project.viewport.drawing,
			}
		},
		set(data) {
			if (!data) return
			project.captureShot = data.captureShot
			project.komas = data.komas
			project.markers = data.markers
			project.timeline.drawing = data.drawing
			project.viewport.drawing = data.previewDrawing
		},
	})

	const history = useRefHistory(undoableData, {
		deep: true,
		capacity: 400,
		clone: cloneDeep,
	})

	const allKomas = computed<Koma[]>(() => {
		// Always one empty slot past the komas so there's a selectable "next" frame
		// to capture into; extend further only when the capture cursor was parked
		// beyond the last koma. (Don't add a second, redundant trailing slot — that
		// made the timeline show phantom numbered frames past the end.)
		const komaNumberToFill = Math.max(
			project.captureShot.frame - project.komas.length + 1,
			1
		)

		return [
			...project.komas,
			...Array(komaNumberToFill)
				.fill(null)
				.map(() => ({shots: []})),
		]
	})

	const previewKomas = computed<Koma[]>(() => {
		const [inPoint, outPoint] = project.previewRange
		return allKomas.value.slice(inPoint, outPoint + 1)
	})

	// Open and Save Projects
	async function createNew() {
		// Flush the current project first (if any — none on a cold start). Nothing
		// is lost on switch: in-app projects autosave to their own subdir and stay
		// in the recent list, so no destructive confirmation is needed.
		if (directoryHandle.value) await save()

		clearAssets()
		await startEphemeralProject()

		nextTick(() => history.clear())
	}

	// A fresh, not-yet-persisted in-app project held only in memory. No OPFS
	// directory is created until materializeEphemeral() runs on the first
	// meaningful edit, so opening the app (or just panning/zooming) never leaves
	// an empty project behind.
	async function startEphemeralProject() {
		assignReactive(project, cloneDeep(emptyProject))
		project.name = await defaultProjectName()
		directoryHandle.value = null
		prevLiveShots = liveShotIndex()
		projectLoaded = true
		ephemeral = true
	}

	// First meaningful edit on an ephemeral project: give it a real OPFS directory,
	// bind autosave to it, and remember it.
	async function materializeEphemeral() {
		ephemeral = false
		const name = await uniqueProjectDirName(project.name || todayName())
		const dir = await opfs.createProjectDir(name)
		directoryHandle.value = dir
		project.name = name
		await rememberProject(dir, name)
	}

	// Whether the project carries content worth persisting (captured/imported
	// frames, markers, a timeline drawing, or audio). View-state — zoom/pan, the
	// capture cursor — deliberately doesn't count.
	function hasContent(p: Project): boolean {
		if (
			p.komas.some(
				k => k && (k.shots.some(Boolean) || (k.backupShots?.length ?? 0) > 0)
			)
		) {
			return true
		}
		if (p.markers.length > 0) return true
		if (p.timeline.drawing) return true
		if (p.viewport.drawing?.length) return true
		if (p.audio?.src) return true
		// addsub: G-code attached to frames (its files live in the folder).
		if (Object.keys(p.addsub.cuts ?? {}).length > 0) return true
		return false
	}

	const {fn: open, isExecuting: isOpening} = preventConcurrentExecution(
		async (handler?: FileSystemDirectoryHandle) => {
			await sleep(0) // Wait for the next tick to show the dialog

			// Block autosave until this load fully succeeds, so a failure midway
			// (permission prompt, missing file) can't trigger an empty overwrite.
			projectLoaded = false

			directoryHandle.value = handler ?? (await showReadwriteDirectoryPicker())

			await queryPermission(directoryHandle.value)
			// Desktop build: learn where the folder really is (byte-free renames,
			// Reveal in Finder). No-op in a browser / for in-app (OPFS) projects.
			await adoptNativeDirPath(directoryHandle.value)

			if (!directoryHandle.value) {
				throw new Error('No directory is selected')
			}

			// Drop the previous project's asset ids/URLs before registering the
			// new ones during load.
			clearAssets()

			const unflatProject = await loadProject(directoryHandle.value)

			// In case the latest project format has more properties than the saved one,
			// merge the saved state with the default state
			// cloneDeep: defu copies only the top level, so a section missing from
			// the file would otherwise alias the shared default object and edits
			// would leak into every project created afterwards.
			const mergedProject = deepMergeExceptArray(
				unflatProject,
				cloneDeep(emptyProject)
			)
			normalizeLayers(mergedProject)
			// addsub: a file from before rig axes were stored in work coordinates
			// has every stored position rewritten — keep it as it was, once.
			const rawAddsub = (unflatProject as {addsub?: {rigStorage?: string}}).addsub
			const rigInMachine = rawAddsub?.rigStorage !== 'work'
			if (rawAddsub && rigInMachine) {
				await keepCopy(
					directoryHandle.value,
					'project.json',
					'project.machine-coords.json'
				).catch(e => {
					// eslint-disable-next-line no-console
					console.error('[project] could not keep a copy of project.json', e)
				})
			}
			migrateAddsubData(mergedProject, {rigInMachine})

			autoSave.pause()
			assignReactive(project, mergedProject)
			// Seed the live-shot baseline from the freshly loaded timeline so the
			// first edit diffs against it rather than against a stale set.
			prevLiveShots = liveShotIndex()
			autoSave.resume()

			// Load succeeded — autosave may now persist changes to this directory.
			projectLoaded = true
			ephemeral = false

			await rememberProject(directoryHandle.value, project.name)

			nextTick(() => history.clear())
		},
		() => undefined
	)

	async function saveAs() {
		await sleep(0) // Wait for the next tick to show the dialog

		const handle = await showReadwriteDirectoryPicker()
		await adoptNativeDirPath(handle)

		if (project.name === emptyProject.name && handle.name !== '') {
			project.name = handle.name
		}

		directoryHandle.value = handle
		projectLoaded = true
		ephemeral = false
		await rememberProject(handle, project.name)
		save()
	}

	/**
	 * Fires after each successful write of project.json, with the folder, the
	 * live project (asset ids) and the serialized data (asset filenames) that
	 * was written. Lets a mirror (e.g. the exhibition relay) push exactly what
	 * is on disk without re-deriving it.
	 */
	const savedHook = createEventHook<{
		dir: FileSystemDirectoryHandle
		project: Project
		data: unknown
	}>()

	/**
	 * Why the last save failed, or null. Captured frames display from memory, so
	 * without this a project that cannot write looks perfectly healthy until the
	 * page reloads and every frame since the last good save is gone.
	 */
	const saveError = ref<string | null>(null)
	let saveRetryTimer: ReturnType<typeof setTimeout> | undefined

	const {fn: save, isExecuting: isSaving} = debounceAsync(
		async () => {
			if (isOpening.value) return

			let data: Awaited<ReturnType<typeof saveProject>>
			let dir: FileSystemDirectoryHandle
			try {
				if (!directoryHandle.value) {
					throw new Error('No directory is specified')
				}
				dir = directoryHandle.value
				data = await saveProject(dir, toRaw(project))
				saveError.value = null
			} catch (e) {
				// eslint-disable-next-line no-console
				console.error('[project] save failed', e)
				saveError.value = e instanceof Error ? `${e.name}: ${e.message}` : String(e)
				// No further edit may come to trigger the next attempt.
				clearTimeout(saveRetryTimer)
				saveRetryTimer = setTimeout(() => requestAutoSave(), 5000)
				throw e
			}
			savedHook.trigger({dir, project: toRaw(project), data})
		},
		{
			// Fires only once the whole (possibly re-queued) save chain settles, so
			// dirty stays true if more edits land mid-save.
			onFinish: () => {
				dirty.value = false
			},
		}
	)

	// Enable autosave
	//
	// Gated on `projectLoaded`: until open()/createNew()/saveAs() has
	// successfully established a project, autosave does nothing. This prevents
	// the empty default from being written over a real project.json when a
	// cold-start open() fails (permission prompt, missing referenced file, etc.).
	//
	// Also gated on `autosaveSuspendDepth`: saveBlobJson() walks the whole project
	// and JSON.stringify()s it synchronously. If that lands in the middle of a
	// continuous interaction (drawing a stroke, zooming the timeline) it stalls
	// the main thread, drops events, and leaves artifacts. While a burst is in
	// progress we suppress autosave and persist once it ends instead.
	const requestAutoSave = debounce(async () => {
		if (!projectLoaded) return
		if (autosaveSuspendDepth.value > 0) return // re-armed when the burst ends
		if (ephemeral) {
			// Don't persist (or create a directory) until there's real content.
			if (!hasContent(project)) return
			await materializeEphemeral()
		}
		// A failure is recorded in saveError and retried by save itself.
		save().catch(() => undefined)
	}, 500)

	// A suspension that is never ended (a pointerup lost outside the window, an
	// input whose confirm never comes) stops every save, the unsaved badge and
	// the reload warning at once, silently, while new shots keep displaying from
	// memory: that is how a whole day of nn_mp was lost on 2026-11-05 (Dropbox
	// kept no version of project.json between the day before and the reload).
	// No gesture lasts this long, so past it the depth is forced back to zero
	// and the stack of the begin that opened it is logged.
	const SUSPEND_LIMIT_MS = 30_000
	let suspendOrigin: string | undefined
	let suspendTimer: ReturnType<typeof setTimeout> | undefined
	function suspendAutosave() {
		// Taken here, synchronously, so the stack names the begin's caller.
		if (autosaveSuspendDepth.value === 0) {
			suspendOrigin = new Error('autosave suspended here').stack
		}
		autosaveSuspendDepth.value++
	}
	watch(autosaveSuspendDepth, depth => {
		if (depth > 0 && !suspendTimer) {
			suspendTimer = setTimeout(() => {
				suspendTimer = undefined
				// eslint-disable-next-line no-console
				console.warn(
					`[project] autosave was left suspended (depth ${autosaveSuspendDepth.value}) for ${SUSPEND_LIMIT_MS / 1000} s; resuming`,
					suspendOrigin
				)
				autosaveSuspendDepth.value = 0
				requestAutoSave()
			}, SUSPEND_LIMIT_MS)
		} else if (depth <= 0 && suspendTimer) {
			clearTimeout(suspendTimer)
			suspendTimer = undefined
		}
	})

	/**
	 * Save past the autosave debounce and any suspension, now. A captured frame
	 * must never wait on a gesture's bookkeeping: the shutter calls this after
	 * placing each shot.
	 */
	function saveNow() {
		if (!projectLoaded) return
		dirty.value = true
		if (ephemeral) {
			requestAutoSave()
			return
		}
		save().catch(() => undefined)
	}

	/**
	 * Save now if anything is pending and wait for it: a bulk import (video
	 * frames) calls this between batches so the bytes reach the disk — and
	 * leave RAM (transient assets) — instead of piling up behind the debounce
	 * that its continuous edits keep postponing.
	 */
	async function flushSave() {
		await requestAutoSave.flush()
		await until(isSaving).toBe(false)
	}

	/**
	 * Save now, past the autosave debounce and suspension, and read back that
	 * every frame captured so far is on disk. Throws if not: the shutter must not
	 * fire while what it already took exists only in this tab's memory.
	 */
	async function ensureShotsOnDisk(timeoutMs = 120_000) {
		if (isOpening.value) throw new Error('The project is still opening')
		if (!projectLoaded) throw new Error('No project is open')
		if (ephemeral) {
			if (!hasContent(project)) return
			await materializeEphemeral()
		}
		if (directoryHandle.value) await queryPermission(directoryHandle.value)

		requestAutoSave.cancel()
		const settled = () =>
			until(isSaving).toBe(false, {timeout: timeoutMs, throwOnTimeout: true})
		await settled().catch(() => {
			throw new Error(`A save has not finished after ${timeoutMs / 1000} s`)
		})
		await save()
		await settled().catch(() => {
			throw new Error(`A save has not finished after ${timeoutMs / 1000} s`)
		})
		if (saveError.value) throw new Error(saveError.value)

		const ids: (string | undefined)[] = []
		const add = (shot: Shot | null | undefined) => {
			if (shot) ids.push(shot.lv, shot.jpg, shot.raw)
		}
		for (const koma of project.komas) {
			koma?.shots.forEach(add)
			koma?.backupShots?.forEach(add)
		}
		for (const {shot} of project.trash) add(shot)

		let missing = 0
		for (const id of ids) {
			if (!id || (await assetReachedDisk(id))) continue
			if (!(await rewriteAssetFromMemory(id))) missing++
		}
		if (missing > 0) {
			throw new Error(`${missing} captured file(s) did not reach the project folder`)
		}
	}

	// Same trick as undoableData: while a burst is in progress the source
	// collapses to a constant so this watcher stops deep-traversing the whole
	// project on every change. (pausableWatch's pause would only skip the save
	// callback, not the traversal.) The pausableWatch handle is still used by
	// open() below.
	const autoSave = pausableWatch(
		() => (autosaveSuspendDepth.value > 0 ? null : project),
		() => {
			// An ephemeral project with no real content yet isn't "dirty" — leaving
			// it that way would flag unsaved changes (and warn on unload) for a blank
			// just-opened app.
			if (projectLoaded && (!ephemeral || hasContent(project))) {
				dirty.value = true
				// Capture anything just displaced from the timeline into trash before
				// the next save persists it. Runs only outside bursts (the source is
				// collapsed during one), and bursts never change shots anyway.
				syncTrash()
			}
			requestAutoSave()
		},
		{deep: true}
	)

	/**
	 * Bracket a continuous, *undoable* pointer interaction (marker / drawing
	 * drag). Suspends both autosave and history deep-tracking; endInteraction
	 * records exactly one history entry for the whole gesture.
	 */
	function beginInteraction() {
		// Pause history commits *before* collapsing its source, so the collapse
		// can't record a bogus (null) snapshot.
		history.pause()
		historyBatching.value = true
		suspendAutosave()
		requestAutoSave.cancel() // drop a save queued by the previous interaction
	}

	function endInteraction() {
		// Flipping historyBatching back re-subscribes the history watcher to the
		// real (post-gesture) data, which schedules exactly one fire; resume()
		// un-gates it so that fire records a single entry for the whole gesture.
		// (resume(true) would *also* commit manually → a duplicate entry, because
		// unlike the usual pause/resume flow our source actually transitions here.)
		historyBatching.value = false
		history.resume()
		// Never below zero: the watchdog above may already have reset it.
		autosaveSuspendDepth.value = Math.max(0, autosaveSuspendDepth.value - 1)
		requestAutoSave()
	}

	/**
	 * Bracket a continuous *non-undoable* change (e.g. timeline zoom, which only
	 * writes project.timeline.zoomFactor). Suspends just the autosave traversal —
	 * history is untouched, so it neither records a no-op entry nor drops a real
	 * edit that happens to overlap. Safe to nest with begin/endInteraction.
	 */
	function beginAutosaveBatch() {
		suspendAutosave()
		requestAutoSave.cancel()
	}

	function endAutosaveBatch() {
		autosaveSuspendDepth.value = Math.max(0, autosaveSuspendDepth.value - 1)
		requestAutoSave()
	}

	whenever(isDirectoryHandlePersisted, async () => {
		let handle = directoryHandle.value

		// A persisted pointer at the `local/` container itself is the pre-migration
		// in-app project; redirect to the (migrated) subdirectory.
		if (handle && (await opfs.isLocalContainer(handle))) {
			const dirs = await opfs.listProjectDirs()
			handle = dirs[0] ?? null
			directoryHandle.value = handle
		}

		if (handle) {
			open(handle)
		} else {
			// No previous project — start a fresh, not-yet-persisted one (a project
			// directory is only created once the user makes a real edit).
			startEphemeralProject()
		}
	})

	//----------------------------------------------------------------------------
	// Mutations

	function setInPoint(value: number) {
		value = clamp(value, 0, allKomas.value.length - 1)

		if (project.previewRange[1] < value) {
			project.previewRange = [value, value]
		} else {
			project.previewRange = [value, project.previewRange[1]]
		}
	}

	function setOutPoint(value: number) {
		value = clamp(value, 0, allKomas.value.length - 1)

		if (value < project.previewRange[0]) {
			project.previewRange = [value, value]
		} else {
			project.previewRange = [project.previewRange[0], value]
		}
	}

	/**
	 * What is shown at `frame` on `layer`: the cell's own shot, or the earlier
	 * shot whose hold reaches it. Storage-level code (save, reconcile, the trash
	 * ledger) reads `komas[frame].shots[layer]` directly instead.
	 */
	function shot(frame: number, layer: number): Shot | null {
		return resolveShotAt<Shot>(project.komas, frame, layer)?.shot ?? null
	}

	/** Like shot(), with where the shot is stored and whether `frame` is a held continuation. */
	function shotOrigin(frame: number, layer: number) {
		return resolveShotAt<Shot>(project.komas, frame, layer)
	}

	/** The shot stored in the cell itself (no hold resolution). */
	function cellShot(frame: number, layer: number): Shot | null {
		return project.komas[frame]?.shots?.[layer] ?? null
	}

	// Self-heal a live-view preview whose on-disk file is gone (e.g. an older
	// project whose lv files were never migrated to the new naming, or were lost).
	// When a shot's lv won't resolve but its hi-res jpg does, regenerate the lv by
	// downscaling the jpg to the project resolution — the same thing capture/paste
	// do — and stash it on the *existing* lv id. So it shows immediately and the
	// next reconcile writes it to disk under the lv id's filename. The shot is not
	// mutated, so this adds no undo entry.
	const lvHealed = new Set<string>()
	const lvHealing = new Map<string, Promise<void>>()

	async function ensureLv(frame: number, layer: number): Promise<void> {
		const s = shot(frame, layer)
		if (!s || !s.lv || !s.jpg) return
		const {lv: lvId, jpg: jpgId} = s
		if (lvHealed.has(lvId)) return
		const inFlight = lvHealing.get(lvId)
		if (inFlight) return inFlight

		const p = (async () => {
			// Already resolvable → nothing to do (remember so we skip next time).
			if (await resolveBlob(lvId)) {
				lvHealed.add(lvId)
				return
			}
			const jpgBlob = await resolveBlob(jpgId)
			if (!jpgBlob) return // can't heal yet; leave unmarked to retry later
			const lvBlob = await resizeBlobImage(jpgBlob, project.resolution, 'contain')
			healAssetBlob(lvId, lvBlob)
			lvHealed.add(lvId)
		})().finally(() => lvHealing.delete(lvId))

		lvHealing.set(lvId, p)
		return p
	}

	function setShot(frame: number, layer: number, shot: Shot) {
		while (frame >= project.komas.length) {
			project.komas.push({shots: []})
		}

		let koma = project.komas[frame] ?? {}

		if (!koma.shots) {
			// If there is no frame, create a new frame
			project.komas[frame] = koma = {...koma, shots: []}
		}

		while (layer >= koma.shots.length) {
			// If there is not enough layer, push layers
			koma.shots.push(null)
		}

		// A shot inside an earlier shot's hold ends that hold here, explicitly,
		// so the span doesn't spring back when this cell is cleared again.
		if (!koma.shots[layer]) {
			const prev = resolveShotAt<Shot>(project.komas, frame, layer)
			if (prev?.held) prev.shot.hold = frame - prev.frame
		}

		koma.shots[layer] = shot
	}

	/**
	 * Hold the shot shown at `frame` (its origin if `frame` is a continuation)
	 * for `hold` frames. Growing the hold opens frames after its current span
	 * on that layer (later shots move, like Insert); shrinking it closes them
	 * (like Delete). Returns how many shots moved, or null when there is no
	 * shot there.
	 */
	function setHold(frame: number, layer: number, hold: number): number | null {
		const origin = resolveShotAt<Shot>(project.komas, frame, layer)
		if (!origin) return null
		hold = Math.max(1, Math.floor(hold))
		const current = holdEnd(project.komas, origin.frame, layer) - origin.frame + 1
		if (hold === current) {
			if (holdOf(origin.shot) !== hold) origin.shot.hold = hold > 1 ? hold : undefined
			return 0
		}
		beginInteraction()
		try {
			let moved = 0
			if (hold > current) {
				moved = insertFramesOnLayer<Shot, Koma>(
					project.komas,
					origin.frame + current,
					layer,
					() => ({shots: []}),
					hold - current
				)
				const c = project.captureShot
				if (c.layer === layer && c.frame >= origin.frame + current) c.frame += hold - current
			} else {
				deleteFramesOnLayer<Shot, Koma>(project.komas, origin.frame + hold, layer, current - hold)
				const c = project.captureShot
				if (c.layer === layer && c.frame >= origin.frame + hold) {
					c.frame = Math.max(origin.frame + hold, c.frame - (current - hold))
				}
			}
			origin.shot.hold = hold > 1 ? hold : undefined
			// Keep a selectable frame after the span.
			while (project.komas.length < origin.frame + hold) project.komas.push({shots: []})
			if (project.previewRange[1] > project.komas.length) {
				project.previewRange[1] = project.komas.length
			}
			return moved
		} finally {
			endInteraction()
		}
	}

	/**
	 * Open `count` empty frames at `frame` on one layer: that layer's shots from
	 * there on move later, nothing else does — not other layers, not plans or
	 * G-code keyed by frame (utils/frames.ts). The capture cursor follows when
	 * it sits on that layer at or after `frame`. Undoable like any koma edit.
	 * Returns how many shots moved.
	 */
	// Both edits touch one koma after another; bracket them so autosave and
	// history traverse the timeline once at the end instead of per koma (on a
	// 200-frame project that loop took seconds).
	function insertFrames(frame: number, layer: number, count = 1): number {
		beginInteraction()
		try {
			// Opening frames inside a held span keeps the span whole: the hold
			// grows by as many frames.
			const held = resolveShotAt<Shot>(project.komas, frame, layer)
			if (held?.held) held.shot.hold = holdOf(held.shot) + count
			const moved = insertFramesOnLayer<Shot, Koma>(
				project.komas,
				frame,
				layer,
				() => ({shots: []}),
				count
			)
			const c = project.captureShot
			if (c.layer === layer && c.frame >= frame) c.frame += count
			return moved
		} finally {
			endInteraction()
		}
	}

	/**
	 * Remove `count` frames at `frame` on one layer, closing the gap on that
	 * layer only (the removed shots go to the trash ledger via syncTrash).
	 * Returns the removed shots.
	 */
	function deleteFrames(frame: number, layer: number, count = 1): (Shot | null)[] {
		beginInteraction()
		try {
			// Continuation frames of a hold that start before `frame` shorten
			// that hold; a removed origin takes its whole hold with it.
			for (let f = frame; f < frame + count; f++) {
				const r = resolveShotAt<Shot>(project.komas, f, layer)
				if (r?.held && r.frame < frame) {
					const h = holdOf(r.shot) - 1
					r.shot.hold = h > 1 ? h : undefined
				}
			}
			const removed = deleteFramesOnLayer<Shot, Koma>(project.komas, frame, layer, count)
			const c = project.captureShot
			if (c.layer === layer && c.frame > frame) c.frame = Math.max(frame, c.frame - count)
			if (project.previewRange[1] > project.komas.length) {
				project.previewRange[1] = project.komas.length
			}
			return removed
		} finally {
			endInteraction()
		}
	}

	/** Layer by storage index. Never creates: unknown → a placeholder. */
	function layer(index: number): Layer {
		return project.layers[index] ?? {id: `missing-${index}`, name: `Layer ${index}`}
	}

	/** Storage index of a layer by id; -1 when unknown or deleted. */
	function layerIndexOf(id: string): number {
		return project.layers.findIndex(l => l.id === id && !l.deleted)
	}

	/** The preset's full list, made on first use for a preset without one. */
	function stackOf(preset: LayerPreset): LayerStackEntry[] {
		if (!preset.stack) preset.stack = fullLayerStack(toRaw(preset), toRaw(project.layers))
		return preset.stack
	}

	/** After any change to a preset's stack: bring its shown list in step. */
	function syncShown(preset: LayerPreset) {
		preset.layers = shownLayers(toRaw(stackOf(preset)))
	}

	/** Append a new named layer (shown on top in the active preset). */
	/** The preset the exhibition screens follow, by name (see src/exhibit/store.ts). */
	function isExhibitPreset(preset: LayerPreset) {
		return /^exhibit$/i.test(preset.name.trim())
	}

	function addLayer(name: string, opts: {exhibit?: boolean} = {}): number {
		const id = newLayerId()
		const layer: Layer = {id, name}
		if (hasLayerFolders(project.assetLayout)) {
			layer.dir = layerDirName(name, project.layers.flatMap(l => (l.dir ? [l.dir] : [])))
		}
		project.layers.push(layer)
		for (const preset of project.layerPresets) {
			const entry: LayerStackEntry = {layerId: id, opacity: 1, mixBlendMode: 'normal'}
			// Shown where it was made, and on the exhibition: the exhibit screens
			// play the layers of a preset named "Exhibit" (src/exhibit/store.ts),
			// so a new take hidden there would never reach the gallery.
			// (`exhibit: false` — a guide such as a previz render — keeps it off there.)
			const exhibited = opts.exhibit !== false && isExhibitPreset(preset)
			if (opts.exhibit === false && isExhibitPreset(preset)) entry.hidden = true
			else if (preset !== activePreset.value && !exhibited) entry.hidden = true
			stackOf(preset).push(entry)
			syncShown(preset)
		}
		return project.layers.length - 1
	}

	/**
	 * Delete a layer: its slot stays (shots, files, plans untouched — see
	 * `Layer`), it just leaves every preset, list and screen. The film
	 * (layer 0) can't be deleted. A capture slot on it moves to the film.
	 */
	function deleteLayer(index: number) {
		const layer = project.layers[index]
		if (index <= 0 || !layer || layer.deleted) return
		layer.deleted = true
		for (const preset of project.layerPresets) {
			preset.stack = toRaw(stackOf(preset)).filter(v => v.layerId !== layer.id)
			syncShown(preset)
		}
		if (project.captureShot.layer === index) {
			project.captureShot = {frame: project.captureShot.frame, layer: 0}
		}
	}

	/** Bring a deleted layer back: on top of every preset's list, hidden. */
	function restoreLayer(index: number) {
		const layer = project.layers[index]
		if (!layer?.deleted) return
		delete layer.deleted
		for (const preset of project.layerPresets) {
			stackOf(preset).push({layerId: layer.id, opacity: 1, mixBlendMode: 'normal', hidden: true})
			syncShown(preset)
		}
	}

	//---- Layer folders (assetLayout 2 / 3, utils/projectLayout.ts)

	/**
	 * Fires when a layer's files get a new folder: `from` → `to` on a rename,
	 * `from: null` when a flat project is migrated (its images were loose in
	 * the project folder, its G-code under `gcode/<layer id>/`). Whoever owns
	 * other files of the layer (addsub: the attached G-code) moves them and
	 * rewrites its records here; the images follow on the next save.
	 */
	const layerFolderHook = createEventHook<{layerId: string; from: string | null; to: string}>()

	/**
	 * Move a file inside the project folder (`/`-separated paths), creating the
	 * target folders and removing the source folder if that empties it.
	 * Byte-free where the browser allows (OPFS); copy + delete otherwise.
	 */
	async function moveProjectFile(from: string, to: string): Promise<void> {
		const root = directoryHandle.value
		if (!root || from === to) return
		const src = await walkPath(root, from, false)
		const handle = await src.dir.getFileHandle(src.name)
		const dst = await walkPath(root, to, true)
		if (await nativeRename(root, from, root, to).catch(() => false)) {
			// desktop build: renamed through the main process
		} else try {
			await (handle as any).move(dst.dir, dst.name)
		} catch {
			const blob = await handle.getFile()
			const target = await dst.dir.getFileHandle(dst.name, {create: true})
			const w = await target.createWritable()
			try {
				await w.write(blob)
			} finally {
				await w.close()
			}
			await src.dir.removeEntry(src.name)
		}
		const fromDir = from.split('/').slice(0, -1)
		for (let n = fromDir.length; n > 0; n--) {
			if (!(await removeDirIfEmpty(root, fromDir.slice(0, n).join('/')))) break
		}
	}

	/** Names of the files (not folders) directly under `rel` in the project folder; [] if absent. */
	async function listProjectFiles(rel: string): Promise<string[]> {
		const root = directoryHandle.value
		if (!root) return []
		try {
			let dir = root
			for (const p of rel.split('/').filter(Boolean)) dir = await dir.getDirectoryHandle(p)
			const out: string[] = []
			for await (const [name, h] of dir as any) if (h.kind === 'file') out.push(name)
			return out.sort()
		} catch {
			return []
		}
	}

	/** Every file path under `rel`, recursively (relative to the project folder). */
	async function listProjectTree(rel: string): Promise<string[]> {
		const root = directoryHandle.value
		if (!root) return []
		const out: string[] = []
		const visit = async (dir: FileSystemDirectoryHandle, prefix: string) => {
			for await (const [name, h] of dir as any) {
				if (h.kind === 'file') out.push(`${prefix}${name}`)
				else await visit(h, `${prefix}${name}/`)
			}
		}
		try {
			let dir = root
			for (const p of rel.split('/').filter(Boolean)) dir = await dir.getDirectoryHandle(p)
			await visit(dir, rel.replace(/\/?$/, '/'))
		} catch {
			return []
		}
		return out
	}

	/**
	 * Rename a layer. With layer folders, the folder follows the name: the
	 * layer's images move on the next save (reconcile), its displaced shots
	 * move inside `_trash`, and whatever else is in the folder (attached
	 * G-code, through `onLayerFolderChanged`; then any stray file) is moved
	 * too. On a folder project that is a copy of every file — which is why
	 * the Layers dialog calls this when the name is confirmed, not per key.
	 */
	async function renameLayer(index: number, rawName: string): Promise<void> {
		const layer = project.layers[index]
		const name = rawName.trim()
		if (!layer || !name || name === layer.name) return
		layer.name = name
		if (!hasLayerFolders(project.assetLayout)) return

		const taken = project.layers.flatMap(l => (l !== layer && l.dir ? [l.dir] : []))
		const to = layerDirName(name, taken)
		const from = layer.dir
		if (from === undefined) {
			layer.dir = to
			return
		}
		// Only the case changed: same folder on the file systems we run on.
		if (sameDirName(from, to)) return
		layer.dir = to
		if (!directoryHandle.value) return

		// 1. Displaced shots: `_trash/<from>/…` → `_trash/<to>/…`.
		await relocateTrashedAssets((_id, path) =>
			path.startsWith(`${from}/`) ? `${to}${path.slice(from.length)}` : undefined
		)
		// 2. Files other owners keep in the folder (G-code records).
		await layerFolderHook.trigger({layerId: layer.id, from, to})
		// 3. Whatever is still there that isn't an image reconcile will move.
		const owned = liveAssetPaths()
		for (const path of await listProjectTree(from)) {
			if (owned.has(path)) continue
			try {
				await moveProjectFile(path, `${to}${path.slice(from.length)}`)
			} catch (e) {
				// eslint-disable-next-line no-console
				console.error(`[project] could not move ${path}`, e)
			}
		}
		await removeDirIfEmpty(directoryHandle.value, from)
	}

	/**
	 * Bring a project to the current layout (3: a folder per layer, images
	 * named `<project>_<layer>_0001`). From the flat layout 1 that also moves
	 * displaced shots to `_trash/<dir>/` and lets other owners move their files
	 * (G-code: `gcode/<id>/` → `<dir>/gcode/`); from layout 2 only the image
	 * names change. The images themselves are left to the next save. On a
	 * folder project the browser can't rename without copying, so every file
	 * is copied once — for a big project use scripts/migrate-layer-folders.mjs
	 * (plain renames) instead.
	 */
	async function migrateToLayerFolders(): Promise<void> {
		if (project.assetLayout === 3) return
		const from = project.assetLayout
		project.assetLayout = 3
		assignLayerDirs(project.layers)

		const where = new Map<string, {layer: number; frame: number}>()
		for (const t of project.trash) {
			for (const id of [t.shot.lv, t.shot.jpg, t.shot.raw]) if (id) where.set(id, t)
		}
		await relocateTrashedAssets((id, path) => {
			const at = where.get(id)
			const dir = at && project.layers[at.layer]?.dir
			if (!dir) return undefined
			const type = path.endsWith('.lv.jpg') ? 'lv' : path.endsWith('.dng') ? 'raw' : 'jpg'
			return `${dir}/${id}__${basenameOf(namedAssetPath(project.name, dir, at.frame, type))}`
		})
		if (from === 1) {
			for (const layer of project.layers) {
				if (layer.dir) await layerFolderHook.trigger({layerId: layer.id, from: null, to: layer.dir})
			}
		}
		dirty.value = true
	}

	//---- Presets

	const activePreset = computed<LayerPreset>(() => {
		const found = project.layerPresets.find(p => p.id === project.activeLayerPreset)
		return found ?? project.layerPresets[0]
	})

	/** The active preset's full list (bottom → top), hidden layers included. */
	const layerStack = computed<LayerStackEntry[]>(
		() => activePreset.value.stack ?? activePreset.value.layers
	)

	function setActivePreset(id: string) {
		if (project.layerPresets.some(p => p.id === id)) project.activeLayerPreset = id
	}

	/** New preset, copied from the active one (or showing every layer). */
	function addPreset(name: string, fromActive = true): string {
		const id = newPresetId()
		const stack: LayerStackEntry[] = fromActive
			? cloneDeep(toRaw(stackOf(activePreset.value)))
			: fullLayerStack({layers: []}, toRaw(project.layers)).map(
					({layerId, opacity, mixBlendMode}) => ({layerId, opacity, mixBlendMode})
				)
		project.layerPresets.push({id, name, layers: shownLayers(stack), stack})
		project.activeLayerPreset = id
		return id
	}

	function removePreset(id: string) {
		if (project.layerPresets.length <= 1) return
		project.layerPresets = project.layerPresets.filter(p => p.id !== id)
		if (project.activeLayerPreset === id) {
			project.activeLayerPreset = project.layerPresets[0].id
		}
	}

	/** Storage indices of every layer in the active preset's list (hidden ones included), in display order. */
	const stackLayerIndices = computed<number[]>(() =>
		layerStack.value.map(v => layerIndexOf(v.layerId)).filter(i => i !== -1)
	)

	/**
	 * The timeline's rows, in display order: the layers on the timeline in the
	 * active preset (separate from the eye, so hiding a layer keeps its row), plus
	 * the capture layer whatever its setting, so the slot being shot into can't be
	 * lost. A row is removed from its balloon, and comes back from the button
	 * under the layer names.
	 */
	const timelineLayerIndices = computed<number[]>(() => {
		const capture = project.captureShot.layer
		return layerStack.value.flatMap(v => {
			const i = layerIndexOf(v.layerId)
			return i !== -1 && (isOnTimeline(v) || i === capture) ? [i] : []
		})
	})

	/** Storage indices of the visible layers, in display order. */
	const visibleLayerIndices = computed<number[]>(() =>
		layerStack.value
			.filter(v => !v.hidden)
			.map(v => layerIndexOf(v.layerId))
			.filter(i => i !== -1)
	)

	const DEFAULT_VIEW = {opacity: 1, mixBlendMode: 'normal' as MixBlendMode}

	/** How a layer (by storage index) is shown in the active preset. */
	function layerView(index: number): {
		opacity: number
		mixBlendMode: MixBlendMode
		transform?: LayerTransform
	} {
		const id = project.layers[index]?.id
		return layerStack.value.find(v => v.layerId === id) ?? DEFAULT_VIEW
	}

	function setLayerView(index: number, patch: Partial<Omit<LayerView, 'layerId'>>) {
		const id = project.layers[index]?.id
		const view = stackOf(activePreset.value).find(v => v.layerId === id)
		if (!view) return
		Object.assign(view, patch)
		// An identity transform is the same as none: keep the file as it was.
		if ('transform' in patch && isIdentityTransform(view.transform)) delete view.transform
		syncShown(activePreset.value)
	}

	/** Change part of a layer's transform in the active preset. */
	function setLayerTransform(index: number, patch: Partial<LayerTransform>) {
		setLayerView(index, {transform: {...layerTransformOf(layerView(index).transform), ...patch}})
	}

	function isLayerVisible(index: number) {
		const id = project.layers[index]?.id
		return id !== undefined && layerStack.value.some(v => v.layerId === id && !v.hidden)
	}

	/**
	 * Show / hide a layer in the active preset; its place in the list stays, and
	 * so does whether it has a row in the timeline.
	 */
	function setLayerVisible(index: number, visible: boolean, presetName?: string) {
		const layer = project.layers[index]
		if (!layer || layer.deleted) return
		const preset = presetName === undefined ? activePreset.value : project.layerPresets.find(p => p.name === presetName)
		if (!preset) throw new Error(`No layer preset named "${presetName}"`)
		const stack = stackOf(preset)
		const entry = stack.find(v => v.layerId === layer.id)
		if (!entry) {
			stack.push({layerId: layer.id, opacity: 1, mixBlendMode: 'normal', hidden: !visible})
		} else {
			// Pin the row before `hidden` changes: an absent `timeline` follows it.
			entry.timeline = isOnTimeline(entry)
			if (visible) delete entry.hidden
			else entry.hidden = true
		}
		syncShown(preset)
	}

	function isLayerOnTimeline(index: number) {
		const id = project.layers[index]?.id
		const entry = layerStack.value.find(v => v.layerId === id)
		return entry !== undefined && isOnTimeline(entry)
	}

	/** Give a layer a row in the timeline or take it away; the eye stays as it is. */
	function setLayerOnTimeline(index: number, onTimeline: boolean) {
		const id = project.layers[index]?.id
		const entry = stackOf(activePreset.value).find(v => v.layerId === id)
		if (entry) entry.timeline = onTimeline
	}

	/** Put the active preset's list in this order (layer ids, bottom → top). */
	function setLayerOrder(ids: readonly string[]) {
		const rank = new Map(ids.map((id, i) => [id, i]))
		const stack = stackOf(activePreset.value)
		const last = stack.length
		stack.sort((a, b) => (rank.get(a.layerId) ?? last) - (rank.get(b.layerId) ?? last))
		syncShown(activePreset.value)
	}

	/**
	 * Which layers to composite: every shown layer of the active preset in
	 * display order — what is shown is the eye in the timeline / the Layers
	 * dialog, nothing else. A hidden layer stays out even when it is the
	 * current or the capture layer (so hiding Main leaves just the guide, with
	 * no live view). Until 2026-10-27 the layers above the current one were
	 * left out, and a hidden current layer was shown alone.
	 */
	// eslint-disable-next-line @typescript-eslint/no-unused-vars
	function compositeLayers(_current: number): number[] {
		const solo = soloLayerIndex.value
		if (solo !== null) return [solo]
		return visibleLayerIndices.value
	}

	/**
	 * Solo: show the capture layer alone (Preview, cast, playback, export),
	 * whatever the preset says — like a mixer's solo button overriding mutes.
	 * A view toggle for the session, not saved with the project; it follows
	 * the capture slot when that moves to another layer.
	 */
	const solo = ref(false)

	/** Storage index of the layer shown alone while solo is on, else null. */
	const soloLayerIndex = computed<number | null>(() => {
		if (!solo.value) return null
		const index = project.captureShot.layer
		const layer = project.layers[index]
		if (!layer || layer.deleted) return null
		return index
	})

	/**
	 * Whether a layer (by storage index) takes part in what is shown right
	 * now: the preset's eye, or — while solo is on — being the capture layer.
	 */
	function isLayerShown(index: number) {
		const s = soloLayerIndex.value
		return s !== null ? index === s : isLayerVisible(index)
	}

	/**
	 * Put a trashed shot (a deleted or re-shot take) back on the timeline at
	 * `frame`/`layer` (default: where it was displaced from). If that cell is
	 * occupied, the current shot is displaced into the trash by syncTrash — a
	 * swap, never a loss. Undoable like any setShot.
	 */
	function restoreTrashed(
		t: TrashedShot,
		frame: number = t.frame,
		layer: number = t.layer
	) {
		setShot(frame, layer, cloneDeep(toRaw(t.shot)))
	}

	function layerCount(frame: number) {
		return allKomas.value[frame]?.shots?.length ?? 0
	}

	const duration = computed(() => {
		return project.komas.length
	})
	function setDuration(value: number) {
		const missing = value + 1 - project.komas.length
		if (missing <= 0) return
		// One write for all of them, with autosave and history looking away
		// meanwhile: pushing frame by frame re-ran the watchers on the whole
		// timeline at every push (2 s for 800 frames).
		beginInteraction()
		try {
			project.komas.push(...Array.from({length: missing}, () => ({shots: []})))
		} finally {
			endInteraction()
		}
	}

	/**
	 * Reads a text file (e.g. per-frame G-code) from the current project folder.
	 * Rejects if the project has not been saved to a folder yet, or the file is
	 * missing. Exposed to the pre-shoot script.
	 */
	async function readProjectFile(filename: string): Promise<string> {
		if (!directoryHandle.value) {
			throw new Error('The project has not been saved to a folder yet')
		}
		const file = await readFileFromDirectory(directoryHandle.value, filename)
		return await file.text()
	}

	/**
	 * The project folder, creating it first for a fresh in-app project that
	 * hasn't been written yet — for files the app puts next to project.json
	 * (e.g. G-code attached to frames) before any frame is shot.
	 */
	async function ensureDirectory(): Promise<FileSystemDirectoryHandle> {
		if (!projectLoaded) throw new Error('No project is open')
		if (ephemeral) await materializeEphemeral()
		if (!directoryHandle.value) throw new Error('The project has no folder')
		return directoryHandle.value
	}

	/** Write a file under the project folder (`rel` is `/`-separated, folders created). */
	async function writeProjectFile(rel: string, data: Blob): Promise<void> {
		const root = await ensureDirectory()
		const {dir, name} = await walkProjectPath(root, rel, true)
		const handle = await dir.getFileHandle(name, {create: true})
		const w = await handle.createWritable()
		try {
			await w.write(data)
		} finally {
			await w.close()
		}
	}

	async function removeProjectFile(rel: string): Promise<void> {
		if (!directoryHandle.value) return
		const {dir, name} = await walkProjectPath(directoryHandle.value, rel, false)
		await dir.removeEntry(name)
	}

	async function walkProjectPath(root: FileSystemDirectoryHandle, rel: string, create: boolean) {
		const parts = rel.split('/').filter(Boolean)
		let dir = root
		for (const p of parts.slice(0, -1)) dir = await dir.getDirectoryHandle(p, {create})
		return {dir, name: parts[parts.length - 1]}
	}

	// ---- In-App Projects management (Preferences → In-App Projects) -----------

	type InAppProject = {
		handle: FileSystemDirectoryHandle
		dirName: string
		name: string
		size: number
		current: boolean
	}

	async function listInAppProjects(): Promise<InAppProject[]> {
		const dirs = await opfs.listProjectDirs()
		const current = directoryHandle.value
		const out: InAppProject[] = []
		for (const dir of dirs) {
			let name = dir.name
			try {
				const text = await (
					await readFileFromDirectory(dir, 'project.json')
				).text()
				const json = JSON.parse(text)
				if (typeof json.name === 'string') name = json.name
			} catch {
				// No project.json yet — fall back to the directory name.
			}
			out.push({
				handle: dir,
				dirName: dir.name,
				name,
				size: await opfs.dirSize(dir),
				current: current ? await dir.isSameEntry(current) : false,
			})
		}
		return out
	}

	async function forgetRecent(handle: FileSystemDirectoryHandle) {
		const kept: RecentProject[] = []
		for (const e of recentProjects.value) {
			if (await e.handle.isSameEntry(handle)) continue
			kept.push(e)
		}
		recentProjects.value = kept
	}

	async function patchProjectName(
		dir: FileSystemDirectoryHandle,
		name: string
	) {
		try {
			const text = await (
				await readFileFromDirectory(dir, 'project.json')
			).text()
			const json = JSON.parse(text)
			json.name = name
			await writeFileToDirectory(
				dir,
				'project.json',
				new Blob([JSON.stringify(json)])
			)
		} catch {
			// No project.json to patch.
		}
	}

	async function deleteInAppProject(entry: InAppProject) {
		// Move off the current project first so autosave can't recreate it.
		if (entry.current) {
			const others = (await opfs.listProjectDirs()).filter(
				d => d.name !== entry.dirName
			)
			if (others.length > 0) {
				await open(others[0])
			} else {
				clearAssets()
				await startEphemeralProject()
			}
		}
		await opfs.deleteProjectDir(entry.dirName)
		await forgetRecent(entry.handle)
	}

	async function renameInAppProject(entry: InAppProject, rawName: string) {
		const newName = rawName.trim()
		if (!newName || newName === entry.dirName) return
		const unique = await uniqueProjectDirName(newName)

		await forgetRecent(entry.handle)
		const newDir = await opfs.renameProjectDir(entry.dirName, unique)
		await patchProjectName(newDir, unique)

		if (entry.current) {
			// Rebind + reload from the renamed directory (fresh asset store).
			await open(newDir)
		} else {
			await rememberProject(newDir, unique)
		}
	}

	async function exportInAppProjectToFolder(entry: InAppProject) {
		const target = await showReadwriteDirectoryPicker()
		await opfs.copyDirContents(entry.handle, target)

		const wasCurrent = entry.current
		await forgetRecent(entry.handle)
		await opfs.deleteProjectDir(entry.dirName)

		if (wasCurrent) {
			// Reload from the filesystem copy; autosave now targets the real folder.
			await open(target)
		} else {
			await rememberProject(target, entry.name)
		}
	}

	return {
		...toRefs(project),
		/**
		 * The folder this project is saved in (null for an unsaved / ephemeral
		 * project). Read-only: other stores use it to read sibling folders the
		 * app doesn't own (e.g. files written next to project.json by external
		 * tools). Writing project files stays inside this store.
		 */
		directoryHandle: computed(() => directoryHandle.value),
		/**
		 * The project folder's absolute path on disk — desktop build only, and
		 * only for a folder picked from disk (not in-app / OPFS). Undefined
		 * otherwise.
		 */
		nativeProjectPath: () => nativeDirPath(directoryHandle.value),
		readProjectFile,
		writeProjectFile,
		removeProjectFile,
		history,
		undo: history.undo,
		redo: history.redo,
		createNew,
		open,
		save,
		saveAs,
		recentProjects,
		openRecent,
		listInAppProjects,
		deleteInAppProject,
		renameInAppProject,
		exportInAppProjectToFolder,
		allKomas,
		previewKomas,
		setInPoint,
		setOutPoint,
		isOpening,
		isSaving,
		dirty,
		saveError,
		saveNow,
		flushSave,
		ensureShotsOnDisk,
		onSaved: savedHook.on,
		isSavedToDisk,
		beginInteraction,
		endInteraction,
		beginAutosaveBatch,
		endAutosaveBatch,
		shot,
		ensureLv,
		setShot,
		shotOrigin,
		cellShot,
		setHold,
		insertFrames,
		deleteFrames,
		layer,
		layerIndexOf,
		addLayer,
		deleteLayer,
		restoreLayer,
		renameLayer,
		migrateToLayerFolders,
		onLayerFolderChanged: layerFolderHook.on,
		moveProjectFile,
		listProjectFiles,
		activePreset,
		layerStack,
		setActivePreset,
		addPreset,
		removePreset,
		stackLayerIndices,
		timelineLayerIndices,
		visibleLayerIndices,
		layerView,
		setLayerView,
		setLayerTransform,
		isLayerVisible,
		setLayerVisible,
		isLayerOnTimeline,
		setLayerOnTimeline,
		setLayerOrder,
		compositeLayers,
		solo,
		soloLayerIndex,
		isLayerShown,
		restoreTrashed,
		layerCount,
		duration,
		setDuration,
	}
})
