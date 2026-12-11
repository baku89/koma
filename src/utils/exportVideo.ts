/**
 * "Export MP4": a range of the timeline composited the way the Preview shows
 * it — the layers of the active preset up to the current one, each with its
 * opacity and blend mode, contain-fitted into the output — and encoded with
 * utils/mp4. Frames with nothing on them hold the previous picture, so the
 * timing of the film is kept.
 */

import {fitContain} from './fit'
import {applyLayerTransform, type LayerTransform} from './layerTransform'
import {type EncodeSource, encodeTakesToMp4} from './mp4'

export type ExportBlendMode = 'normal' | 'lighten' | 'darken' | 'difference'

export interface ExportLayer {
	/** Resolves to the layer's image bytes, or null when it has no shot here. */
	blob(): Promise<Blob | null | undefined>
	opacity: number
	mixBlendMode: ExportBlendMode
	transform?: LayerTransform
}

export interface ExportFrame {
	/** Bottom to top. */
	layers: ExportLayer[]
	/** Crop and roll of the whole frame (stores/postTransform.ts), about the centre. */
	post?: {zoom: number; roll: number}
}

export interface ExportVideoOptions {
	fps: number
	width: number
	height: number
	bitrate?: number
	onProgress?: (done: number, total: number) => void
	onCodec?: (codec: 'avc' | 'vp9' | 'av1') => void
	signal?: AbortSignal
	/** Sound cut to the film's length (utils/mp4.ts `EncodeOptions.audio`). */
	audio?: {sampleRate: number; channels: Float32Array[]}
}

const compositeOperation: Record<ExportBlendMode, GlobalCompositeOperation> = {
	normal: 'source-over',
	lighten: 'lighten',
	darken: 'darken',
	difference: 'difference',
}

/** `object-fit: contain`, like the Preview. */
function drawContain(
	c: OffscreenCanvasRenderingContext2D,
	src: ImageBitmap,
	w: number,
	h: number
) {
	const r = fitContain(src.width, src.height, w, h)
	c.drawImage(src, r.x, r.y, r.width, r.height)
}

export async function exportFramesToMp4(
	frames: ExportFrame[],
	opts: ExportVideoOptions
): Promise<Blob> {
	const width = Math.max(2, Math.round(opts.width / 2) * 2)
	const height = Math.max(2, Math.round(opts.height / 2) * 2)
	const canvas = new OffscreenCanvas(width, height)
	const ctx = canvas.getContext('2d')
	if (!ctx) throw new Error('2D context unavailable')

	// The last composited picture, held over empty frames.
	let held: OffscreenCanvas | null = null

	const sources: EncodeSource[] = frames.map(frame => ({
		async blob() {
			const bitmaps: {bmp: ImageBitmap; layer: ExportLayer}[] = []
			for (const layer of frame.layers) {
				const b = await layer.blob()
				if (!b) continue
				try {
					// Pixels as stored (no EXIF rotation), like the Preview.
					bitmaps.push({bmp: await createImageBitmap(b, {imageOrientation: 'none'}), layer})
				} catch {
					// undecodable file: leave the layer out
				}
			}
			if (bitmaps.length === 0) {
				// Nothing on this frame: hold the previous picture (black before
				// the first one).
				if (!held) {
					held = new OffscreenCanvas(width, height)
					const hc = held.getContext('2d')!
					hc.fillStyle = '#000'
					hc.fillRect(0, 0, width, height)
				}
				return held
			}
			ctx.globalAlpha = 1
			ctx.globalCompositeOperation = 'source-over'
			ctx.fillStyle = '#000'
			ctx.fillRect(0, 0, width, height)
			const post = frame.post
			for (const {bmp, layer} of bitmaps) {
				ctx.globalAlpha = layer.opacity
				ctx.globalCompositeOperation = compositeOperation[layer.mixBlendMode] ?? 'source-over'
				ctx.save()
				if (post && (post.zoom !== 1 || post.roll !== 0)) {
					ctx.translate(width / 2, height / 2)
					ctx.rotate((post.roll * Math.PI) / 180)
					ctx.scale(post.zoom, post.zoom)
					ctx.translate(-width / 2, -height / 2)
				}
				applyLayerTransform(ctx, layer.transform, width, height)
				drawContain(ctx, bmp, width, height)
				ctx.restore()
				bmp.close()
			}
			ctx.globalAlpha = 1
			ctx.globalCompositeOperation = 'source-over'
			// Snapshot for the hold (the encoder draws `canvas` right away, but
			// the hold must survive the next frame's redraw).
			held ??= new OffscreenCanvas(width, height)
			held.getContext('2d')!.drawImage(canvas, 0, 0)
			return canvas
		},
	}))

	return encodeTakesToMp4(sources, {
		fps: opts.fps,
		width,
		height,
		bitrate: opts.bitrate,
		onProgress: opts.onProgress,
		onCodec: opts.onCodec,
		signal: opts.signal,
		audio: opts.audio,
	})
}

/** `<name>_0012-0345_18fps.mp4` */
export function exportVideoFilename(
	name: string,
	from: number,
	to: number,
	fps: number
) {
	const pad = (n: number) => String(n).padStart(4, '0')
	const safe = name.replace(/[\\/:*?"<>|]+/g, '_').trim() || 'koma'
	return `${safe}_${pad(from)}-${pad(to)}_${fps}fps.mp4`
}

/**
 * Ask where to save **before** the long work starts: the picker needs a user
 * gesture, and the click that confirmed the dialog has long expired by the
 * time a film is encoded ("Must be handling a user gesture"). Returns the
 * function that writes the finished file there; without a picker (or when it
 * refuses) that function downloads the file instead. Null: the user cancelled.
 */
export async function pickSaveTarget(
	suggestedName: string
): Promise<((blob: Blob) => Promise<void>) | null> {
	const download = async (blob: Blob) => {
		const url = URL.createObjectURL(blob)
		const a = document.createElement('a')
		a.href = url
		a.download = suggestedName
		a.click()
		setTimeout(() => URL.revokeObjectURL(url), 10_000)
	}
	if (typeof window.showSaveFilePicker !== 'function') return download
	try {
		const handle = await window.showSaveFilePicker({
			suggestedName,
			types: [{description: 'MP4 video', accept: {'video/mp4': ['.mp4']}}],
		})
		return async (blob: Blob) => {
			const w = await handle.createWritable()
			await w.write(blob)
			await w.close()
		}
	} catch (e) {
		if (e instanceof DOMException && e.name === 'AbortError') return null
		// No gesture left, or the picker is blocked: fall back to a download.
		return download
	}
}

/** Hand the file to the user: the save dialog when there is one, else a download. */
export async function saveBlobAs(blob: Blob, suggestedName: string) {
	const save = await pickSaveTarget(suggestedName)
	await save?.(blob)
}

/**
 * The part of a sound file that plays under `seconds` of film starting
 * `offset` seconds into the file (negative: the film starts before the
 * sound), as planar PCM; silence where the file does not reach. Decoded on
 * the page (a worker has no audio decoder).
 */
export async function cutAudio(
	file: Blob,
	offset: number,
	seconds: number
): Promise<{sampleRate: number; channels: Float32Array[]}> {
	const ctx = new AudioContext()
	try {
		const buffer = await ctx.decodeAudioData(await file.arrayBuffer())
		const rate = buffer.sampleRate
		const length = Math.max(1, Math.round(seconds * rate))
		const first = Math.round(offset * rate)
		const channels: Float32Array[] = []
		for (let c = 0; c < Math.min(2, buffer.numberOfChannels); c++) {
			const src = buffer.getChannelData(c)
			const out = new Float32Array(length)
			const from = Math.max(0, first)
			const to = Math.min(src.length, first + length)
			if (to > from) out.set(src.subarray(from, to), from - first)
			channels.push(out)
		}
		return {sampleRate: rate, channels}
	} finally {
		void ctx.close()
	}
}
