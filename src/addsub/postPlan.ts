/**
 * Feeds the plan's post roll / zoom (plan.ts `FramePlan.post`) to the
 * Preview, playback, cast and export (stores/postTransform.ts). A frame takes
 * it from the selected layer's plan, else the capture layer's, else the
 * film's — the first of them that plans a post transform there (interpolated
 * between planned frames like the rest of a plan).
 */
import {usePostTransformStore} from '@/stores/postTransform'
import {useProjectStore} from '@/stores/project'
import {useViewportStore} from '@/stores/viewport'

import {effectivePlanFor} from './plan'

export function setupAddsubPost() {
	const project = useProjectStore()
	const viewport = useViewportStore()
	return usePostTransformStore().register((frame: number) => {
		const layers = [...new Set([viewport.currentLayer, project.captureShot.layer, 0])]
		for (const layer of layers) {
			const post = effectivePlanFor(project, frame, layer)?.plan.post
			if (post) return post
		}
		return null
	})
}
