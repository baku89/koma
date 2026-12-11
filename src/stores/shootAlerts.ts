import {vec3} from 'linearly'
import {defineStore} from 'pinia'
// eslint-disable-next-line @typescript-eslint/ban-ts-comment
// @ts-ignore
import saferEval from 'safer-eval'
import {computed, ref, shallowRef} from 'vue'

import {useCameraStore} from './camera'
import {useProjectStore} from './project'
import {useTimerStore} from './timer'
import {useTrackerStore} from './tracker'
import {useViewportStore} from './viewport'

interface Stores {
	project: ReturnType<typeof useProjectStore>
	viewport: ReturnType<typeof useViewportStore>
	camera: ReturnType<typeof useCameraStore>
	timer: ReturnType<typeof useTimerStore>
	tracker: ReturnType<typeof useTrackerStore>
}

/**
 * How much an alert matters: `crucial` keeps the shutter closed, `warn` and
 * `info` are only shown (something changed that is worth a look; a note).
 */
export type ShootAlertLevel = 'crucial' | 'warn' | 'info'

export interface ShootAlert {
	level: ShootAlertLevel
	message: string
}

/** What a condition may return: a bare string is a crucial alert. */
export type ShootAlertLike = string | ShootAlert

type CanShootFn = (stores: Stores) => ShootAlertLike[]

const LEVELS: ShootAlertLevel[] = ['crucial', 'warn', 'info']

function toAlert(a: ShootAlertLike): ShootAlert {
	if (typeof a === 'string') return {level: 'crucial', message: a}
	return {level: LEVELS.includes(a.level) ? a.level : 'crucial', message: String(a.message)}
}

export const useShootAlertsStore = defineStore('shootAlerts', () => {
	const project = useProjectStore()
	const viewport = useViewportStore()
	const camera = useCameraStore()
	const timer = useTimerStore()
	const tracker = useTrackerStore()

	const canCheckShoot = computed(
		() => saferEval(project.shootCondition, {vec3}) as CanShootFn
	)

	/**
	 * Extra checks registered by code (a work-specific store, a plugin…),
	 * evaluated after the user's condition. Each returns the reasons the
	 * shutter should refuse right now, or an empty array.
	 */
	const providers = shallowRef<(() => ShootAlertLike[])[]>([])

	function registerAlertProvider(fn: () => ShootAlertLike[]) {
		providers.value = [...providers.value, fn]
		return () => {
			providers.value = providers.value.filter(p => p !== fn)
		}
	}

	const alerts = computed<ShootAlert[]>(() => {
		let list: ShootAlert[]
		const error = (e: unknown): ShootAlert => ({
			level: 'crucial',
			message: 'Shoot condition error: ' + (e instanceof Error ? e.message : String(e)),
		})
		try {
			list = canCheckShoot.value({project, viewport, camera, timer, tracker}).map(toAlert)
		} catch (e) {
			// The shoot condition is user-editable JS and may throw (e.g. when a
			// koma has no tracker info). Surface the error as an alert instead of
			// letting it crash the preview render and block seeking.
			list = [error(e)]
		}
		for (const provider of providers.value) {
			try {
				list = list.concat(provider().map(toAlert))
			} catch (e) {
				list.push(error(e))
			}
		}
		// Stable sort: what keeps the shutter closed first.
		return LEVELS.flatMap(level => list.filter(a => a.level === level))
	})

	/** The alerts that keep the shutter closed. */
	const blocking = computed(() => alerts.value.filter(a => a.level === 'crucial'))

	const canShoot = computed(() => blocking.value.length === 0)

	// Bumped whenever a shoot is blocked by these alerts. The preview watches it
	// to re-reveal the (possibly user-collapsed) alert pane so the reason the
	// shutter refused is back in view. A monotonic nonce, not a boolean, so two
	// failures in a row each fire the watcher.
	const revealNonce = ref(0)

	function requestReveal() {
		revealNonce.value++
	}

	return {
		alerts,
		blocking,
		canShoot,
		revealNonce,
		requestReveal,
		registerAlertProvider,
	}
})
