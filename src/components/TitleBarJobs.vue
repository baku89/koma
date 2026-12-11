<script lang="ts" setup>
/**
 * Title-bar list of background jobs (stores/jobs.ts): an export running
 * beside the shooting, with how far it has got and a way to cancel it. Shown
 * while there is any job; finished ones stay until dismissed.
 */
import * as Tq from 'tweeq'
import {computed} from 'vue'

import {type Job, useJobsStore} from '@/stores/jobs'

const jobs = useJobsStore()

const failed = computed(() => jobs.jobs.some(j => j.status === 'error'))

const state = computed(() => {
	const n = jobs.running.length
	if (n === 0) return 'idle'
	const p = jobs.progress
	return p === undefined ? `${n} running` : `${n} running · ${Math.round(p * 100)} %`
})

const tooltip = computed(() => {
	const j = jobs.running[0] ?? jobs.jobs[0]
	return j ? {title: 'Jobs', description: `${j.label} — ${statusText(j)}`} : 'Jobs'
})

function elapsed(j: Job) {
	const sec = Math.round(((j.endedAt ?? Date.now()) - j.startedAt) / 1000)
	return sec >= 60 ? `${Math.floor(sec / 60)}:${String(sec % 60).padStart(2, '0')}` : `${sec} s`
}

function statusText(j: Job) {
	switch (j.status) {
		case 'running':
			return j.progress === undefined ? 'running' : `${Math.round(j.progress * 100)} %`
		case 'done':
			return `done in ${elapsed(j)}`
		case 'cancelled':
			return 'cancelled'
		case 'error':
			return 'failed'
	}
}
</script>

<template>
	<Tq.TitleBarStatus
		v-if="jobs.jobs.length > 0"
		icon="mdi:progress-clock"
		:active="jobs.running.length > 0"
		:tone="failed ? 'error' : jobs.running.length > 0 ? 'busy' : undefined"
		:tooltip="tooltip"
		title="Jobs"
		:state="state"
		width="20rem"
	>
		<div class="jobs">
			<div v-for="j in jobs.jobs" :key="j.id" class="job">
				<div class="head">
					<span class="label">{{ j.label }}</span>
					<Tq.InputButton
						v-if="j.status === 'running'"
						subtle
						icon="mdi:close"
						tooltip="Cancel"
						@click="jobs.cancel(j.id)"
					/>
					<Tq.InputButton
						v-else
						subtle
						icon="mdi:check"
						tooltip="Dismiss"
						@click="jobs.dismiss(j.id)"
					/>
				</div>
				<Tq.Progress :value="j.status === 'running' ? j.progress : j.status === 'done' ? 1 : 0">
					{{ j.detail ?? '' }}
					<template #right>{{ statusText(j) }}</template>
				</Tq.Progress>
				<div v-if="j.error" class="error">{{ j.error }}</div>
			</div>
		</div>
	</Tq.TitleBarStatus>
</template>

<style lang="stylus" scoped>
.jobs
	max-height 60vh
	overflow-y auto
	display flex
	flex-direction column
	gap var(--tq-gap-section)

.job
	display flex
	flex-direction column
	gap var(--tq-gap-group)

.head
	display flex
	justify-content space-between
	align-items center
	gap var(--tq-gap-control)

.label
	overflow-wrap anywhere

.error
	color var(--tq-color-error)
	overflow-wrap anywhere
</style>
