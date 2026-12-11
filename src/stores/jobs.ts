/**
 * Long-running work that goes on beside the shooting (an export, an import):
 * each job has a label, how far it has got and a way to cancel it, and the
 * title bar lists them (TitleBarJobs.vue). Finished jobs stay in the list
 * until dismissed, so a failure is not missed.
 */
import {defineStore} from 'pinia'
import {computed, ref} from 'vue'

export interface Job {
	id: number
	label: string
	/** 0 to 1; undefined while how far is not known. */
	progress?: number
	/** What is being counted ("120 / 4356 frames"). */
	detail?: string
	status: 'running' | 'done' | 'error' | 'cancelled'
	error?: string
	startedAt: number
	endedAt?: number
}

export interface JobHandle {
	readonly signal: AbortSignal
	/** `done` of `total`, or a fraction 0 to 1 with no total. */
	progress(done: number, total?: number, detail?: string): void
	detail(text: string): void
}

export const useJobsStore = defineStore('jobs', () => {
	const jobs = ref<Job[]>([])
	const controllers = new Map<number, AbortController>()
	let nextId = 1

	const running = computed(() => jobs.value.filter(j => j.status === 'running'))

	/** Overall progress of what is running (undefined: unknown or nothing). */
	const progress = computed(() => {
		const known = running.value.filter(j => j.progress !== undefined)
		if (known.length === 0) return undefined
		return known.reduce((sum, j) => sum + (j.progress ?? 0), 0) / known.length
	})

	/**
	 * Run `work` as a job. Resolves with its result; rejects as it does (an
	 * abort is recorded as cancelled, anything else as an error).
	 */
	async function run<T>(label: string, work: (job: JobHandle) => Promise<T>): Promise<T> {
		const id = nextId++
		const controller = new AbortController()
		controllers.set(id, controller)
		jobs.value = [{id, label, status: 'running', startedAt: Date.now()}, ...jobs.value]
		const patch = (p: Partial<Job>) => {
			jobs.value = jobs.value.map(j => (j.id === id ? {...j, ...p} : j))
		}
		const handle: JobHandle = {
			signal: controller.signal,
			progress(done, total, detail) {
				patch({progress: total === undefined ? done : total > 0 ? done / total : undefined, detail})
			},
			detail(text) {
				patch({detail: text})
			},
		}
		try {
			const result = await work(handle)
			patch({status: 'done', progress: 1, endedAt: Date.now()})
			return result
		} catch (e) {
			const aborted = controller.signal.aborted || (e instanceof DOMException && e.name === 'AbortError')
			patch({
				status: aborted ? 'cancelled' : 'error',
				error: aborted ? undefined : e instanceof Error ? e.message : String(e),
				endedAt: Date.now(),
			})
			throw e
		} finally {
			controllers.delete(id)
		}
	}

	function cancel(id: number) {
		controllers.get(id)?.abort()
	}

	/** Remove a finished job from the list (all finished ones without an id). */
	function dismiss(id?: number) {
		jobs.value = jobs.value.filter(j => j.status === 'running' || (id !== undefined && j.id !== id))
	}

	return {jobs, running, progress, run, cancel, dismiss}
})
