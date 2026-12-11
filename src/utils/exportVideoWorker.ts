/**
 * The page's side of the export worker (exportVideo.worker.ts): starts it,
 * hands it the pictures it asks for, and reports how far it has got.
 */
import type {FromWorker, ToWorker, WorkerExportFrame} from './exportVideo.worker'

export interface WorkerExportOptions {
	fps: number
	width: number
	height: number
	bitrate?: number
	audio?: {sampleRate: number; channels: Float32Array[]}
	/** The bytes for a layer's key (an asset id). */
	resolve(key: string): Promise<Blob | null | undefined>
	onProgress?: (done: number, total: number) => void
	signal?: AbortSignal
}

export function exportFramesInWorker(
	frames: WorkerExportFrame[],
	opts: WorkerExportOptions
): Promise<{blob: Blob; codec: 'avc' | 'vp9' | 'av1' | null}> {
	return new Promise((resolve, reject) => {
		const worker = new Worker(new URL('./exportVideo.worker.ts', import.meta.url), {type: 'module'})
		const send = (m: ToWorker, transfer: Transferable[] = []) => worker.postMessage(m, transfer)
		let codec: 'avc' | 'vp9' | 'av1' | null = null
		const onAbort = () => send({type: 'abort'})
		const finish = () => {
			opts.signal?.removeEventListener('abort', onAbort)
			worker.terminate()
		}
		worker.onmessage = async (e: MessageEvent<FromWorker>) => {
			const m = e.data
			switch (m.type) {
				case 'need': {
					let blob: Blob | null = null
					try {
						blob = (await opts.resolve(m.key)) ?? null
					} catch {
						// a picture that cannot be read is left out, like a missing one
					}
					send({type: 'blob', id: m.id, blob})
					return
				}
				case 'progress':
					opts.onProgress?.(m.done, m.total)
					return
				case 'codec':
					codec = m.codec
					return
				case 'done':
					finish()
					resolve({blob: m.blob, codec})
					return
				case 'error':
					finish()
					reject(m.aborted ? new DOMException('Aborted', 'AbortError') : new Error(m.message))
					return
			}
		}
		worker.onerror = e => {
			finish()
			reject(new Error(e.message || 'The export worker failed to start'))
		}
		if (opts.signal?.aborted) {
			finish()
			reject(new DOMException('Aborted', 'AbortError'))
			return
		}
		opts.signal?.addEventListener('abort', onAbort, {once: true})
		send(
			{
				type: 'start',
				frames,
				fps: opts.fps,
				width: opts.width,
				height: opts.height,
				bitrate: opts.bitrate,
				audio: opts.audio,
			},
			opts.audio?.channels.map(c => c.buffer) ?? []
		)
	})
}
