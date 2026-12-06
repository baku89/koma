<script lang="ts" setup>
/**
 * Title-bar indicator for the project inbox (stores/inbox.ts): appears once
 * a patch — a tool call over the aux bridge, or Houdini over the relay — has
 * been handled this session, lit until its popover is opened. Lists what was
 * applied or rejected, and why.
 */
import * as Tq from 'tweeq'
import {computed, ref, watch} from 'vue'

import {useInboxStore} from '@/stores/inbox'

const inbox = useInboxStore()

const open = ref(false)
watch(open, isOpen => {
	if (isOpen) inbox.markSeen()
})

const latest = computed(() => inbox.entries[0])
const hasError = computed(
	() => inbox.unseen > 0 && inbox.entries.slice(0, inbox.unseen).some(e => e.status === 'rejected')
)

const tooltip = computed(() => {
	const e = latest.value
	if (!e) return 'Inbox'
	return {
		title: e.status === 'applied' ? 'Inbox: patch applied' : 'Inbox: patch rejected',
		description: e.note || e.name,
	}
})

function summary(e: (typeof inbox.entries)[number]) {
	if (e.status === 'rejected') return 'rejected'
	return e.skipped > 0 ? `${e.applied} applied · ${e.skipped} skipped` : `${e.applied} applied`
}
</script>

<template>
	<Tq.TitleBarStatus
		v-if="inbox.entries.length > 0"
		v-model:open="open"
		icon="mdi:inbox-arrow-down"
		:active="inbox.unseen > 0"
		:tone="hasError ? 'error' : undefined"
		:tooltip="tooltip"
		title="Inbox"
		state="patches from tools / relay"
		width="19rem"
	>
		<div class="entries">
			<div
				v-for="e in inbox.entries"
				:key="`${e.name}@${e.at}`"
				class="entry"
				:class="e.status"
			>
				<div class="head">
					<span class="note">{{ e.note || e.name }}</span>
					<span class="state tq-font-numeric">{{ new Date(e.at).toLocaleTimeString() }}</span>
				</div>
				<div class="state" :class="{error: e.status === 'rejected'}">
					{{ summary(e) }}<template v-if="e.note"> · {{ e.name }}</template>
				</div>
				<div v-if="e.error" class="detail error">{{ e.error }}</div>
				<div v-for="(m, i) in e.messages.slice(0, 5)" :key="i" class="detail">{{ m }}</div>
				<div v-if="e.messages.length > 5" class="detail">… {{ e.messages.length - 5 }} more</div>
			</div>
		</div>
	</Tq.TitleBarStatus>
</template>

<style lang="stylus" scoped>
.entries
	max-height 60vh
	overflow-y auto
	display flex
	flex-direction column
	gap 0.5em

.head
	display flex
	justify-content space-between
	align-items baseline
	gap 0.5em

.note
	font-weight bold
	overflow-wrap anywhere

.state
	font-size 0.85em
	opacity 0.7
	white-space nowrap

	&.error
		color var(--tq-color-error)
		opacity 1

.entry
	padding-top 0.4em
	border-top 1px solid var(--tq-color-border, rgba(128, 128, 128, 0.3))

.detail
	font-size 0.8em
	color var(--tq-color-text-mute)
	overflow-wrap anywhere

	&.error
		color var(--tq-color-error)
</style>
