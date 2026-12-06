<script lang="ts" setup>
/**
 * Title-bar indicator + popover for one FluidNC machine store: connection
 * state at a glance, connect/disconnect and the log. Typed G-code goes
 * through the machine's panel (MachinePanel, under "Step").
 * Mirrors the camera connection popup (click toggle, light-dismiss guard,
 * focus trick so the drag region doesn't swallow the click).
 */
import * as Tq from 'tweeq'
import {computed, nextTick, ref, watch} from 'vue'

import type {MachineStore} from '@/stores/machine'

const props = defineProps<{
	machine: MachineStore
}>()

const icon = computed(() => props.machine.def.icon)

const logEl = ref<HTMLPreElement | null>(null)

const logText = computed(() =>
	props.machine.log
		.slice(-200)
		.map(e => (e.dir === 'tx' ? '› ' : e.dir === 'sys' ? '• ' : '') + e.text)
		.join('\n')
)

watch(logText, async () => {
	await nextTick()
	if (logEl.value) logEl.value.scrollTop = logEl.value.scrollHeight
})

const tooltip = computed(() => {
	const m = props.machine
	if (!m.connected) return `${m.def.label}: not connected`
	return `${m.def.label}: ${machineName.value} — ${m.state ?? '…'}${portText.value}`
})

/** " (#2 · CP210x 10c4:ea60)" while connected, else "". */
const portText = computed(() =>
	props.machine.portLabel ? ` (${props.machine.portLabel})` : ''
)

const machineName = computed(() =>
	props.machine.unidentified
		? 'not identified'
		: (props.machine.buildInfo?.machineName ?? '')
)

const tone = computed(() => {
	const s = props.machine.state
	if (!props.machine.connected) return undefined
	if (s === 'Alarm') return 'error'
	if (s === 'Run' || s === 'Jog' || s === 'Home') return 'busy'
	if (s === 'Hold' || s === 'Door') return 'warning'
	return undefined
})

const stateText = computed(() => {
	const m = props.machine
	if (m.connected) return `${machineName.value} · ${m.state ?? '…'}${portText.value}`
	return m.connecting ? 'Connecting…' : 'Not connected'
})

const errorText = computed(() => {
	const m = props.machine
	if (m.alarm) return `ALARM:${m.alarm.code} ${m.alarm.message}`
	return undefined
})
</script>

<template>
	<Tq.TitleBarStatus
		:icon="icon"
		:active="machine.connected"
		:tone="tone"
		:tooltip="tooltip"
		:title="machine.def.label"
		:state="stateText"
		:error="errorText"
	>
		<div v-if="!machine.alarm && machine.lastError" class="error-row">
			{{ machine.lastError }}
		</div>
		<!-- Picked while held: only resume / reset get through until the
		     controller is released and can say which machine it is. -->
		<template v-if="machine.unidentified">
			<div class="held-row">
				{{
					machine.state === 'Alarm'
						? 'A limit alarm: the controller answers nothing but a reset (Ctrl-X).'
						: "The controller can't say which machine it is until it is released."
				}}
			</div>
			<Tq.InputGroup>
				<Tq.InputButton
					label="Resume"
					icon="mdi:play"
					tooltip="Resume (~): carries on with whatever motion was held"
					@click="machine.resume()"
				/>
				<Tq.InputButton
					label="Reset"
					icon="mdi:restart-alert"
					tooltip="Soft reset (Ctrl-X): drops whatever motion was held"
					@click="machine.reset()"
				/>
			</Tq.InputGroup>
		</template>
		<Tq.InputGroup>
			<Tq.InputButton
				:label="machine.connected ? 'Disconnect' : 'Connect…'"
				:icon="machine.connected ? 'mdi:link-off' : 'mdi:link'"
				:disabled="machine.connecting"
				@click="machine.connected ? machine.disconnect() : machine.connect()"
			/>
			<Tq.InputButton
				label="Unlock"
				icon="mdi:lock-open-variant"
				:disabled="!machine.connected || machine.unidentified"
				@click="machine.unlock()"
			/>
			<Tq.InputButton
				label="Home"
				icon="mdi:home"
				:disabled="!machine.connected || machine.unidentified || machine.busy"
				@click="machine.home()"
			/>
		</Tq.InputGroup>
		<pre ref="logEl">{{ logText }}</pre>
	</Tq.TitleBarStatus>
</template>

<style lang="stylus" scoped>
pre
	white-space pre-wrap
	overflow-wrap anywhere
	margin 0
	max-height 20lh
	overflow-y auto
	font-size 0.85em
	user-select text
	cursor text

.error-row
	font-size 0.85em
	color var(--tq-color-text-mute)

.held-row
	font-size 0.85em
	color var(--tq-color-warning)
</style>
