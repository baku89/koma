/**
 * The MP4 export off the main thread: compositing a 61-megapixel picture per
 * frame on the page's own thread made the tab stutter, and that tab also
 * streams G-code and drives the camera. The pictures stay with the page (the
 * asset store lives there); the worker asks for each one by key.
 */
import {type ExportBlendMode, type ExportFrame, exportFramesToMp4} from './exportVideo'
import type {LayerTransform} from './layerTransform'

export interface WorkerExportLayer {
	/** What the page resolves to the layer's bytes (an asset id); null: no shot. */
	key: string | null
	opacity: number
	mixBlendMode: ExportBlendMode
	transform?: LayerTransform
}

export interface WorkerExportFrame {
	layers: WorkerExportLayer[]
	post?: {zoom: number; roll: number}
}

export type ToWorker =
	| {
			type: 'start'
			frames: WorkerExportFrame[]
			fps: number
			width: number
			height: number
			bitrate?: number
			audio?: {sampleRate: number; channels: Float32Array[]}
	  }
	| {type: 'blob'; id: number; blob: Blob | null}
	| {type: 'abort'}

export type FromWorker =
	| {type: 'need'; id: number; key: string}
	| {type: 'progress'; done: number; total: number}
	| {type: 'codec'; codec: 'avc' | 'vp9' | 'av1'}
	| {type: 'done'; blob: Blob}
	| {type: 'error'; message: string; aborted: boolean}

const post = (m: FromWorker) => (self as unknown as Worker).postMessage(m)
const waiting = new Map<number, (blob: Blob | null) => void>()
const abort = new AbortController()
let nextId = 1

function request(key: string | null): Promise<Blob | null> {
	if (!key) return Promise.resolve(null)
	return new Promise(resolve => {
		const id = nextId++
		waiting.set(id, resolve)
		post({type: 'need', id, key})
	})
}

self.onmessage = async (e: MessageEvent<ToWorker>) => {
	const m = e.data
	if (m.type === 'blob') {
		waiting.get(m.id)?.(m.blob)
		waiting.delete(m.id)
		return
	}
	if (m.type === 'abort') {
		abort.abort()
		for (const resolve of waiting.values()) resolve(null)
		waiting.clear()
		return
	}
	const frames: ExportFrame[] = m.frames.map(f => ({
		post: f.post,
		layers: f.layers.map(l => ({
			blob: () => request(l.key),
			opacity: l.opacity,
			mixBlendMode: l.mixBlendMode,
			transform: l.transform,
		})),
	}))
	try {
		const blob = await exportFramesToMp4(frames, {
			fps: m.fps,
			width: m.width,
			height: m.height,
			bitrate: m.bitrate,
			audio: m.audio,
			signal: abort.signal,
			onProgress: (done, total) => post({type: 'progress', done, total}),
			onCodec: codec => post({type: 'codec', codec}),
		})
		if (abort.signal.aborted) throw new DOMException('Aborted', 'AbortError')
		post({type: 'done', blob})
	} catch (err) {
		post({
			type: 'error',
			message: err instanceof Error ? err.message : String(err),
			aborted: abort.signal.aborted,
		})
	}
}
