/**
 * What is done to a frame's picture in post: a crop (digital zoom) and a roll
 * about the centre. The Preview, playback, the cast and the MP4 export all
 * show a frame through it, so what is on screen is the delivered framing
 * while the camera keeps shooting the wider, unrolled picture.
 *
 * The zoom is `project.viewport.zoom` (Preview Zoom) unless a provider gives
 * the frame its own; the roll is 0 unless a provider gives one. A provider
 * is whoever knows per-frame values (addsub: the frame's plan, `plan.post`).
 * `enabled` off shows every frame unrolled at the project's zoom — the
 * picture as the sensor has it, for lining the camera up.
 */
import {defineStore} from 'pinia'
import {useTweeq} from 'tweeq'

import {useProjectStore} from './project'

export interface PostTransform {
	/** Crop factor: 1.9 keeps the middle 1 / 1.9 of the picture. */
	zoom: number
	/** Roll of the delivered camera, degrees: the picture turns clockwise by it. */
	roll: number
}

export type PostTransformProvider = (frame: number) => Partial<PostTransform> | null | undefined

export const usePostTransformStore = defineStore('postTransform', () => {
	const Tq = useTweeq()
	const project = useProjectStore()
	const enabled = Tq.config.ref('preview.applyPost', true)
	const providers: PostTransformProvider[] = []

	function register(provider: PostTransformProvider) {
		providers.push(provider)
		return () => {
			const i = providers.indexOf(provider)
			if (i >= 0) providers.splice(i, 1)
		}
	}

	/** The frame's own values, whatever `enabled` says (null: none given). */
	function own(frame: number): Partial<PostTransform> | null {
		for (const provider of providers) {
			const post = provider(frame)
			if (post && (post.zoom !== undefined || post.roll !== undefined)) return post
		}
		return null
	}

	/** `always`: ignore the Preview's switch (the export). */
	function at(frame: number, opts: {always?: boolean} = {}): PostTransform {
		const base = {zoom: project.viewport.zoom, roll: 0}
		if (!enabled.value && !opts.always) return base
		const post = own(frame)
		return {
			zoom: post?.zoom !== undefined && post.zoom > 0 ? post.zoom : base.zoom,
			roll: post?.roll ?? 0,
		}
	}

	function css(frame: number): string {
		const {zoom, roll} = at(frame)
		return roll === 0 ? `scale(${zoom})` : `scale(${zoom}) rotate(${roll}deg)`
	}

	return {enabled, register, own, at, css}
})

/** Scale and roll a canvas about the centre of a w x h picture (wrap in save / restore). */
export function applyPostTransform(
	ctx: CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D,
	post: PostTransform | undefined,
	w: number,
	h: number
) {
	if (!post || (post.zoom === 1 && post.roll === 0)) return
	ctx.translate(w / 2, h / 2)
	if (post.roll !== 0) ctx.rotate((post.roll * Math.PI) / 180)
	ctx.scale(post.zoom, post.zoom)
	ctx.translate(-w / 2, -h / 2)
}
