<script lang="ts" setup>
/**
 * Title-bar indicator + popover for aux (`yarn dev` / `yarn aux`, or the
 * desktop app's built-in one): whether koma's tools reach the outside (the
 * tools bridge that serves MCP and POST /call), who is on the other side
 * (MCP clients such as Claude Code), what was last called, and the OSC bridge.
 */
import {useIntervalFn} from '@vueuse/core'
import * as Tq from 'tweeq'
import {computed, ref, watch} from 'vue'

import {useOscStore} from '@/stores/osc'
import {AUX_HTTP_URL, registeredTools, useToolsStore} from '@/stores/tools'

const tools = useToolsStore()
const osc = useOscStore()

const open = ref(false)

/** What aux says about itself (GET /status): only it knows the MCP clients. */
interface BridgeStatus {
	sessions: number
	provider: {project?: string; origin?: string} | null
}
const bridge = ref<BridgeStatus | null>(null)

async function refresh() {
	if (!tools.connected) {
		bridge.value = null
		return
	}
	try {
		const res = await fetch(`${AUX_HTTP_URL}/status`)
		bridge.value = res.ok ? await res.json() : null
	} catch {
		bridge.value = null
	}
}

// Often enough for the icon's tooltip; quicker while the popover is open.
const slow = useIntervalFn(refresh, 10000, {immediateCallback: true})
const fast = useIntervalFn(refresh, 2000, {immediate: false})
watch(open, isOpen => (isOpen ? fast.resume() : fast.pause()))
watch(
	() => tools.connected,
	() => {
		void refresh()
		slow.resume()
	}
)

// "12 s ago" has to keep counting while the popover is open.
const now = ref(Date.now())
useIntervalFn(() => (now.value = Date.now()), 1000)

function ago(at: number) {
	const s = Math.max(0, Math.round((now.value - at) / 1000))
	if (s < 60) return `${s} s ago`
	if (s < 3600) return `${Math.floor(s / 60)} min ago`
	return `${Math.floor(s / 3600)} h ago`
}

const stateText = computed(() => (tools.connected ? 'Connected' : 'Not connected'))

const clientsText = computed(() => {
	if (!tools.connected) return '—'
	const n = bridge.value?.sessions
	if (n === undefined) return '…'
	return n === 0 ? 'none connected' : `${n} connected`
})

const lastCallText = computed(() => {
	const c = tools.lastCall
	if (!c) return 'none yet'
	return `${c.name} ${c.ok ? 'ok' : 'failed'} · ${c.ms} ms · ${ago(c.at)}`
})

const tone = computed(() => {
	if (!tools.connected) return undefined
	if (tools.lastCall && !tools.lastCall.ok) return 'warning'
	return undefined
})

const tooltip = computed(() => {
	if (!tools.connected) return `Aux / MCP: not connected`
	const n = bridge.value?.sessions
	return `Aux / MCP: connected${n === undefined ? '' : ` · ${n} MCP client${n === 1 ? '' : 's'}`} · ${tools.calls} call${tools.calls === 1 ? '' : 's'}`
})

const rows = computed(() => [
	{label: 'Tools bridge', value: tools.connected ? `${registeredTools().length} tools at ${AUX_HTTP_URL}` : 'not connected', on: tools.connected},
	{label: 'MCP clients', value: clientsText.value, on: tools.connected && (bridge.value?.sessions ?? 0) > 0},
	{label: 'Calls', value: `${tools.calls}`, on: undefined},
	{label: 'Last call', value: lastCallText.value, on: tools.lastCall ? tools.lastCall.ok : undefined},
	{label: 'OSC bridge', value: osc.connected ? 'connected' : 'not connected', on: osc.connected},
])
</script>

<template>
	<Tq.TitleBarStatus
		v-model:open="open"
		icon="mdi:api"
		:active="tools.connected"
		:tone="tone"
		:tooltip="tooltip"
		title="Aux / MCP"
		:state="stateText"
		:error="tools.lastError ?? (tools.lastCall && !tools.lastCall.ok ? tools.lastCall.error : undefined)"
		width="22rem"
	>
		<ul class="rows">
			<li v-for="row in rows" :key="row.label">
				<span class="dot" :class="{on: row.on === true, off: row.on === false}" />
				<span class="label">{{ row.label }}</span>
				<span class="value">{{ row.value }}</span>
			</li>
		</ul>
	</Tq.TitleBarStatus>
</template>

<style lang="stylus" scoped>
.rows
	display grid
	grid-template-columns min-content max-content 1fr
	gap 0.4em 0.6em
	align-items baseline
	font-size 0.9em

	li
		display grid
		grid-template-columns subgrid
		grid-column 1 / -1

.dot
	align-self center
	width 0.5em
	height 0.5em
	border-radius 50%
	border 1px solid var(--tq-color-text-mute)

	&.on
		border-color transparent
		background var(--tq-color-accent)

	&.off
		border-color transparent
		background var(--tq-color-text-mute)

.label
	color var(--tq-color-text-mute)

.value
	min-width 0
	overflow hidden
	text-overflow ellipsis
	white-space nowrap
</style>
