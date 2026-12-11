import {vec2} from 'linearly'

let canvas: HTMLCanvasElement | null = null
let ctx: CanvasRenderingContext2D | null = null

async function removeExifOrientation(blob: Blob): Promise<Blob> {
	const dv = new DataView(await blob.arrayBuffer())
	let offset = 0,
		recess = 0

	const pieces: {recess: number; offset: number}[] = []
	let i = 0

	if (dv.getUint16(offset) === 0xffd8) {
		offset += 2
		let app1 = dv.getUint16(offset)
		offset += 2
		while (offset < dv.byteLength) {
			if (app1 === 0xffe1) {
				pieces[i] = {recess: recess, offset: offset - 2}
				recess = offset + dv.getUint16(offset)
				i++
			} else if (app1 === 0xffda) {
				break
			}
			offset += dv.getUint16(offset)
			app1 = dv.getUint16(offset)
			offset += 2
		}

		if (pieces.length > 0) {
			const newPieces: Blob[] = []
			pieces.forEach(v => {
				newPieces.push(blob.slice(v.recess, v.offset))
			}, blob)
			newPieces.push(blob.slice(recess))
			return new Blob(newPieces, {type: 'image/jpeg'})
		}
	}

	return blob
}

/**
 * `cover` crops the picture to fill `size`; `contain` keeps the whole picture
 * and makes the output as large as fits inside `size` (so its aspect is the
 * picture's, not the project's — nothing is padded); `stretch` distorts.
 */
export async function resizeBlobImage(
	blob: Blob,
	size: vec2,
	mode: 'cover' | 'contain' | 'stretch' = 'cover'
) {
	if (!canvas) {
		canvas = document.createElement('canvas')
	}

	let [width, height] = size
	let x = 0
	let y = 0

	const blobDeorient = await removeExifOrientation(blob)
	const bitmap = await createImageBitmap(blobDeorient)

	if (mode === 'contain') {
		const s = Math.min(width / bitmap.width, height / bitmap.height)
		width = Math.max(1, Math.round(bitmap.width * s))
		height = Math.max(1, Math.round(bitmap.height * s))
	}

	canvas.width = width
	canvas.height = height

	ctx = canvas.getContext('2d')!

	if (mode === 'cover') {
		if (width / height > bitmap.width / bitmap.height) {
			height = (width * bitmap.height) / bitmap.width
			y = (canvas.height - height) / 2
		} else {
			width = (height * bitmap.width) / bitmap.height
			x = (canvas.width - width) / 2
		}
	}

	ctx.drawImage(bitmap, x, y, width, height)
	bitmap.close()

	return await new Promise<Blob>((resolve, reject) => {
		canvas!.toBlob(b => (b ? resolve(b) : reject()), 'image/jpeg', 0.9)
	})
}

/**
 * A small, re-encode-stable content signature of an image (16×16 grayscale,
 * quantized). Lets us tell whether two blobs depict the same picture even after
 * the system clipboard re-encodes it (JPEG↔PNG), which defeats byte/hash
 * comparison. Same picture → equal strings; different pictures → different.
 */
export async function imageSignature(blob: Blob): Promise<string> {
	const N = 16
	const bitmap = await createImageBitmap(blob, {imageOrientation: 'from-image'})
	const c = document.createElement('canvas')
	c.width = N
	c.height = N
	const ctx = c.getContext('2d')!
	ctx.drawImage(bitmap, 0, 0, N, N)
	bitmap.close()
	const {data} = ctx.getImageData(0, 0, N, N)
	let sig = ''
	for (let i = 0; i < data.length; i += 4) {
		const gray = (data[i] + data[i + 1] + data[i + 2]) / 3
		// 4-bit buckets absorb minor re-encode differences.
		sig += (gray >> 4).toString(16)
	}
	return sig
}

/**
 * Re-encode an image blob to the given type at its natural resolution (with EXIF
 * orientation baked in). Used to put a full-quality PNG on the system clipboard
 * and to normalize pasted external images to JPEG.
 */
export async function reencodeImage(
	blob: Blob,
	type: 'image/png' | 'image/jpeg' = 'image/png',
	quality = 0.92
): Promise<Blob> {
	const bitmap = await createImageBitmap(blob, {imageOrientation: 'from-image'})
	const c = document.createElement('canvas')
	c.width = bitmap.width
	c.height = bitmap.height
	c.getContext('2d')!.drawImage(bitmap, 0, 0)
	bitmap.close()
	return await new Promise<Blob>((resolve, reject) => {
		c.toBlob(
			b => (b ? resolve(b) : reject(new Error('toBlob failed'))),
			type,
			quality
		)
	})
}

/**
 * Pixel size of a JPEG / PNG from its header (no decode: a 61 MP frame costs
 * a 1 MB read). null when the header can't be read.
 */
export async function imagePixelSize(blob: Blob): Promise<[number, number] | null> {
	const view = new DataView(await blob.slice(0, 1 << 20).arrayBuffer())
	if (view.byteLength < 24) return null
	// PNG: signature, then IHDR with width / height.
	if (view.getUint32(0) === 0x89504e47) return [view.getUint32(16), view.getUint32(20)]
	if (view.getUint16(0) !== 0xffd8) return null
	// JPEG: walk the segments to the frame header (SOF0…SOF15, not DHT / JPG / DAC).
	let offset = 2
	while (offset + 9 < view.byteLength) {
		if (view.getUint8(offset) !== 0xff) return null
		const marker = view.getUint8(offset + 1)
		if (marker === 0xff) {
			offset += 1
			continue
		}
		if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
			return [view.getUint16(offset + 7), view.getUint16(offset + 5)]
		}
		offset += 2 + view.getUint16(offset + 2)
	}
	return null
}
