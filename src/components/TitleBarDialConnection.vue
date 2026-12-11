<script lang="ts" setup>
/**
 * Title-bar indicator + popover for the Detent Dial (stores/dial.ts): whether
 * the knob is there, what it turns now, connect / disconnect.
 */
import * as Tq from 'tweeq'
import {computed} from 'vue'

import {useDialStore} from '@/stores/dial'

const dial = useDialStore()

const stateText = computed(() => {
	if (!dial.connected) return dial.connecting ? 'Connecting…' : 'Not connected'
	const i = dial.info
	const version = i ? `v${i.fwMajor}.${i.fwMinor} · ` : ''
	return `${version}${dial.portLabel}`
})

const turningText = computed(() => {
	const t = dial.turning
	if (!t) return '—'
	return t.what === 'timeline' ? 'Timeline, a frame a click' : `Selected input (${t.type})`
})

const tooltip = computed(
	() => `Detent Dial: ${dial.connected ? `turns ${turningText.value.toLowerCase()}` : stateText.value.toLowerCase()}`
)
</script>

<template>
	<Tq.TitleBarStatus
		v-if="dial.supported"
		icon="mdi:knob"
		:active="dial.connected"
		:tone="dial.lastError && !dial.connected ? 'warning' : undefined"
		:tooltip="tooltip"
		title="Detent Dial"
		:state="stateText"
		:error="dial.lastError ?? undefined"
		width="max-content"
	>
		<div class="body">
			<Tq.InputButton
				:label="dial.connected ? 'Disconnect' : 'Connect…'"
				:icon="dial.connected ? 'mdi:link-off' : 'mdi:link'"
				:disabled="dial.connecting"
				@click="dial.connected ? dial.disconnect() : dial.connect()"
			/>
			<div v-if="dial.connected" class="turning">Turns: {{ turningText }}</div>
		</div>
	</Tq.TitleBarStatus>
</template>

<style lang="stylus" scoped>
.body
	min-width 15rem
	display flex
	flex-direction column
	gap 0.5em

.turning
	color var(--tq-color-text-mute)
</style>
