<script lang="ts" setup>
/**
 * Title-bar indicator + popover for the LED wall (stores/led.ts): connection
 * state at a glance, connect/disconnect and the quick outputs. Same
 * interaction pattern as the machine and camera popups.
 */
import * as Tq from 'tweeq'
import {computed} from 'vue'

import {LED_MODE_ICONS, LED_MODE_LABELS, LED_MODES, useLedStore} from '../stores/led'

const led = useLedStore()

const stateText = computed(() => {
	if (!led.connected) return led.connecting ? 'Connecting…' : 'Not connected'
	const i = led.info
	const px = i?.lines.reduce((a, l) => a + l.count, 0)
	const port = led.portLabel ? ` (${led.portLabel})` : ''
	return (i ? `v${i.version} · ${i.lines.length} lines · ${px} px` : 'Connected') + port
})

const modeText = computed(() => {
	if (!led.connected) return ''
	if (led.chasing) return 'chase'
	switch (led.mode) {
		case 'work':
			return 'work light'
		case 'live':
			return led.liveInfo ? `live (Houdini) ${led.liveInfo.fps.toFixed(0)} fps` : 'live (waiting)'
		case 'faces':
			return 'faces'
		default:
			return 'off (manual)'
	}
})

const tooltip = computed(() => `LED Wall: ${stateText.value}${modeText.value ? ` — ${modeText.value}` : ''}`)

const tone = computed(() => {
	if (!led.connected) return undefined
	if (led.lastError) return 'error'
	if (led.chasing || led.mode === 'work') return 'warning'
	return undefined
})
</script>

<template>
	<Tq.TitleBarStatus
		icon="mdi:led-strip-variant"
		:active="led.connected"
		:tone="tone"
		:tooltip="tooltip"
		title="LED Wall"
		:state="stateText"
		:error="led.lastError ?? undefined"
		width="max-content"
	>
		<div class="body">
			<Tq.InputButton
				:label="led.connected ? 'Disconnect' : 'Connect…'"
				:icon="led.connected ? 'mdi:link-off' : 'mdi:link'"
				:disabled="led.connecting"
				@click="led.connected ? led.disconnect() : led.connect()"
			/>
			<Tq.InputRadio
				:modelValue="led.mode"
				:options="[...LED_MODES]"
				:labels="LED_MODE_LABELS"
				:tooltips="LED_MODE_LABELS"
				:icons="LED_MODE_ICONS"
				@update:modelValue="led.setMode($event)"
			/>
			<div class="mode">
				{{ modeText || '—' }}
				<template v-if="led.lastShow"> · {{ led.lastShow.latencyMs.toFixed(0) }} ms</template>
			</div>
		</div>
	</Tq.TitleBarStatus>
</template>

<style lang="stylus" scoped>
.body
	// As wide as the widest row of buttons; the text rows wrap inside that.
	min-width 17rem
	display flex
	flex-direction column
	gap 0.5em

// Text rows take the menu's width instead of setting it.
.mode
	width 0
	min-width 100%
	font-size 0.85em
	color var(--tq-color-text-mute)
	overflow hidden
	text-overflow ellipsis
	white-space nowrap
</style>
