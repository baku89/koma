<script setup lang="ts">
import {useTweeq} from 'tweeq'
import {computed} from 'vue'

import {useCameraStore} from '@/stores/camera'
import {useProjectStore} from '@/stores/project'
import {notifyError} from '@/utils/notify'

import {formatPlan} from '../plan'
import {
	SEQUENCE_STEP_LABELS,
	SEQUENCE_STEPS,
	type SequenceStep,
} from '../projectData'
import {useRigStore} from '../stores/machines'
import {usePrevizStore} from '../stores/previz'
import {useSequenceStore} from '../stores/sequence'

const Tq = useTweeq()
const project = useProjectStore()
const sequence = useSequenceStore()
const previz = usePrevizStore()
const rig = useRigStore()
const camera = useCameraStore()

const showSettings = Tq.config.ref('addsub.sequence.showSettings', false)

const addsub = computed(() => project.addsub)
const progress = computed(() => project.addsub.sequence)

const captureFrame = computed(() => project.captureShot.frame)
const previzFrame = computed(() => previz.frameFor(captureFrame.value))
const plan = computed(() => sequence.effectivePlan(captureFrame.value))

const planText = computed(() => {
	const p = plan.value
	if (!p) return null
	const text = formatPlan(p.plan)
	return p.kind === 'interpolated' ? `~ ${text} (${p.from}F→${p.to}F)` : text
})

const canGoToPlan = computed(
	() => !!plan.value && !sequence.running && !rig.busy && (rig.connected || !!camera.tethr)
)

async function setPlanFromCurrent() {
	try {
		await sequence.setPlanFromCurrent(captureFrame.value, project.captureShot.layer)
	} catch (e) {
		notifyError(e)
	}
}

async function goToPlan() {
	try {
		await sequence.goToPlan()
	} catch (e) {
		notifyError(e)
	}
}

const statusText = computed(() => {
	if (sequence.running) return sequence.message ?? 'Running'
	const p = progress.value
	if (!p) return 'Idle'
	switch (p.status) {
		case 'done':
			return `${p.frame}F done`
		case 'stopped':
			return `Stopped at ${SEQUENCE_STEP_LABELS[p.step]} (${p.frame}F)`
		case 'error':
			return `Error at ${SEQUENCE_STEP_LABELS[p.step]}: ${p.error ?? ''}`
		case 'paused':
			return `Paused before ${SEQUENCE_STEP_LABELS[p.step]} (${p.frame}F)`
		case 'running':
			return `${p.frame}F: ${SEQUENCE_STEP_LABELS[p.step]}`
		default:
			return `Interrupted at ${SEQUENCE_STEP_LABELS[p.step]} (${p.frame}F)`
	}
})

const activeSteps = computed(() => SEQUENCE_STEPS)

const canResume = computed(
	() => !sequence.running && !!progress.value && progress.value.status !== 'done'
)

function stepState(step: SequenceStep): 'done' | 'current' | 'todo' {
	const p = progress.value
	if (!p) return 'todo'
	if (p.done.includes(step)) return 'done'
	if (p.step === step) return 'current'
	return 'todo'
}

const resumeStep = computed<SequenceStep>({
	get: () => progress.value?.step ?? SEQUENCE_STEPS[0],
	set: v => {
		if (project.addsub.sequence) project.addsub.sequence = {...project.addsub.sequence, step: v}
	},
})

</script>

<template>
	<Tq.ParameterGroup name="addsub.sequence" label="Shot Sequence" icon="mdi:play-box-multiple">
		<template #headingRight>
			<Tq.InputButton
				subtle
				:label="showSettings ? 'Hide Settings' : 'Settings'"
				@click="showSettings = !showSettings"
			/>
		</template>

		<Tq.Parameter label="Status" icon="mdi:information-outline">
			<span class="status" :class="progress?.status">{{ statusText }}</span>
		</Tq.Parameter>

		<Tq.Parameter label="Frame" icon="mdi:film" hint="Capture frame → previz frame">
			<span class="tq-font-numeric">
				{{ captureFrame }} → {{ captureFrame + addsub.previzFrameOffset }}
				<span class="mute">
					{{
						previzFrame
							? [previzFrame.pose ? 'pose' : '', previzFrame.gcode ? 'gcode' : '']
									.filter(Boolean)
									.join(' · ') || 'no data'
							: previz.available
								? 'not in previz'
								: 'no previz/ folder'
					}}
				</span>
			</span>
		</Tq.Parameter>

		<Tq.Parameter
			label="Plan"
			icon="mdi:map-marker-path"
			:hint="{
				title: 'Planned rig pose for the capture frame',
				description: 'Seeking never moves the rig; only Go or the sequence does.',
			}"
		>
			<div class="plan">
				<span class="tq-font-numeric plan-text" :class="{mute: !planText}">
					{{ planText ?? 'none' }}
				</span>
				<Tq.InputButton
					icon="mdi:crosshairs-gps"
					label="Go"
					:tooltip="{
						title: 'Go to plan',
						description: 'Move the rig to the planned pose (at the rig feed, after the limits check) and put the planned settings on the camera.',
					}"
					:disabled="!canGoToPlan"
					@click="goToPlan"
				/>
				<Tq.InputButton
					icon="mdi:content-save-outline"
					subtle
					narrow
					:tooltip="{
						title: 'Set plan from current',
						description: 'Record the rig\'s current axes and the camera\'s current settings as this frame\'s plan.',
					}"
					:disabled="!rig.connected && !camera.tethr"
					@click="setPlanFromCurrent"
				/>
				<Tq.InputButton
					icon="mdi:close"
					subtle
					narrow
					tooltip="Clear this frame's plan"
					:disabled="plan?.kind !== 'explicit'"
					@click="sequence.setPlan(captureFrame, null)"
				/>
			</div>
		</Tq.Parameter>

		<li class="steps">
			<span v-for="step in activeSteps" :key="step" class="step" :class="stepState(step)">
				<Tq.Icon
					:icon="
						stepState(step) === 'done'
							? 'mdi:check-circle'
							: stepState(step) === 'current'
								? sequence.running
									? 'mdi:progress-clock'
									: 'mdi:pause-circle-outline'
								: 'mdi:circle-outline'
					"
				/>
				{{ SEQUENCE_STEP_LABELS[step] }}
			</span>
		</li>

		<Tq.Parameter label="Run" icon="mdi:play">
			<div class="buttons">
				<Tq.InputButton
					label="One Frame"
					icon="mdi:play"
					:disabled="sequence.running"
					@click="sequence.start({frame: captureFrame})"
				/>
				<Tq.InputButton
					label="Continuous"
					icon="mdi:play-circle"
					:disabled="sequence.running"
					@click="sequence.start({frame: captureFrame, continuous: true})"
				/>
				<Tq.InputButton
					:label="`→ Out (${sequence.rangeStart() ?? project.previewRange[1]}F–${project.previewRange[1]}F)`"
					icon="mdi:ray-start-end"
					:tooltip="{
						title: 'Shoot the preview range',
						description: 'Run the sequence from the capture frame (the in-point when the capture frame is before it) to the out-point, then stop. Frames that already have a shot are re-shot (the old shot goes to the trash).',
					}"
					:disabled="sequence.running"
					@click="sequence.startRange()"
				/>
			</div>
		</Tq.Parameter>
		<Tq.Parameter label="Control" icon="mdi:stop">
			<div class="buttons">
				<Tq.InputButton
					label="Stop"
					icon="mdi:stop"
					:disabled="!sequence.running"
					@click="sequence.stop()"
				/>
				<Tq.InputButton
					label="Finish Frame"
					icon="mdi:pause"
					:disabled="!sequence.running || !sequence.continuous"
					tooltip="Finish the current frame, then stop"
					@click="sequence.pauseAfterFrame()"
				/>
			</div>
		</Tq.Parameter>
		<Tq.Parameter v-if="canResume" label="Resume" icon="mdi:restart" hint="Resume the interrupted frame from a step">
			<div class="buttons">
				<Tq.InputDropdown
					v-model="resumeStep"
					:options="[...activeSteps]"
					:labels="activeSteps.map(s => SEQUENCE_STEP_LABELS[s])"
				/>
				<Tq.InputButton label="Resume" icon="mdi:restart" @click="sequence.resume(resumeStep)" />
				<Tq.InputButton icon="mdi:close" subtle narrow tooltip="Discard progress" @click="sequence.clearProgress()" />
			</div>
		</Tq.Parameter>

		<li v-if="sequence.warnings.length" class="warnings">
			<div v-for="(w, i) in sequence.warnings" :key="i">⚠ {{ w }}</div>
		</li>

		<template v-if="showSettings">
			<Tq.ParameterHeading>Plan</Tq.ParameterHeading>
			<Tq.Parameter label="Previz offset" icon="mdi:numeric" hint="previz frame = timeline frame + offset">
				<Tq.InputNumber v-model="project.addsub.previzFrameOffset" :step="1" :precision="0" />
			</Tq.Parameter>
			<Tq.Parameter
				label="Plan tolerance"
				icon="mdi:target-variant"
				:hint="{
					title: 'Plan tolerance',
					description: 'How far the rig may be from the planned pose and still pass the shoot condition: mm for X/Y/Z, degrees for A/B/C.',
				}"
			>
				<Tq.InputGroup>
					<Tq.InputNumber v-model="project.addsub.planTolerance.linear" :min="0" :max="50" :precision="2" suffix=" mm" />
					<Tq.InputNumber v-model="project.addsub.planTolerance.rotary" :min="0" :max="45" :precision="2" suffix=" °" />
				</Tq.InputGroup>
			</Tq.Parameter>

			<Tq.Parameter
				label="Auto move"
				icon="mdi:camera-marker-outline"
				:hint="{
					title: 'Auto move',
					description: 'After a shot, the rig moves by itself to the next frame\'s plan if that is less than this far away (straight line in X/Y/Z). Further than that it stays put. 0 = never.',
				}"
			>
				<Tq.InputNumber v-model="project.addsub.autoMoveMaxDistance" :min="0" :max="1000" :precision="0" suffix=" mm" />
			</Tq.Parameter>

			<Tq.ParameterHeading>Run</Tq.ParameterHeading>
			<Tq.Parameter
				label="Pause"
				icon="mdi:pause-circle-outline"
				:hint="{
					title: 'Pause on every frame before the shot',
					description: 'After the cut, with the table at its park position, the run stops and buzzes so the block can be cleaned; Resume shoots and goes on. A marker labelled “pause…” does the same on its frame alone.',
				}"
			>
				<Tq.InputSwitch
					:modelValue="project.addsub.pauseEveryFrame ?? false"
					@update:modelValue="project.addsub.pauseEveryFrame = $event"
				/>
			</Tq.Parameter>
			<Tq.ParameterHeading>Rig</Tq.ParameterHeading>
			<Tq.Parameter label="Feed" icon="mdi:speedometer" hint="Rig move feed, mm/min">
				<Tq.InputNumber v-model="project.addsub.rigFeed" :min="1" :max="20000" :step="10" :precision="0" suffix=" mm/min" />
			</Tq.Parameter>
			<Tq.Parameter label="Settle" icon="mdi:timer-sand" hint="Wait after the rig stops, always in full">
				<Tq.InputNumber v-model="project.addsub.settleMs" :min="0" :max="60000" :step="100" :precision="0" suffix=" ms" />
			</Tq.Parameter>
			<Tq.Parameter
				label="Until Still"
				icon="mdi:vibrate-off"
				:hint="{
					title: 'Wait until the live view is still',
					description: 'After the settle time, keep waiting while the live view moves more than it did before the rig moved — up to the limit, then shoot anyway.',
				}"
			>
				<div class="buttons">
					<Tq.InputCheckbox v-model="project.addsub.settleStill" />
					<Tq.InputNumber
						v-model="project.addsub.settleMaxMs"
						:min="0"
						:max="120000"
						:step="1000"
						:precision="0"
						suffix=" ms"
						:disabled="!project.addsub.settleStill"
					/>
				</div>
			</Tq.Parameter>
			<Tq.ParameterHeading>Calibration</Tq.ParameterHeading>
			<Tq.Parameter
				label="Pupil offset"
				icon="mdi:eye"
				hint="Entrance pupil from the head's rotation centre, camera coordinates (mm): X right, Y up, Z back. The lens looks down −Z, so a pupil 80 mm in front is Z −80."
			>
				<Tq.InputVec v-model="project.addsub.calibration.pupilOffset" />
			</Tq.Parameter>
		</template>
	</Tq.ParameterGroup>
</template>

<style lang="stylus" scoped>
.status

	&.error
		color var(--tq-color-error)

	&.stopped
		color var(--tq-color-warning)

.mute
	color var(--tq-color-text-mute)

.plan
	display flex
	align-items center
	gap var(--tq-gap-control)

.plan-text
	flex 1 1 0
	min-width 0
	overflow hidden
	text-overflow ellipsis
	white-space nowrap

.steps
	grid-column 1 / 3
	list-style none
	display flex
	flex-wrap wrap
	gap var(--tq-gap-group)
	padding 0 0 var(--tq-gap-group) var(--tq-gap-section)

.step
	display inline-flex
	align-items center
	gap 0.25em
	color var(--tq-color-text-mute)

	&.done
		color var(--tq-color-text)

	&.current
		color var(--tq-color-accent)

.buttons
	display flex
	flex-wrap wrap
	align-items center
	gap var(--tq-gap-group)

	> .TqInputNumber, > .TqInputDropdown
		flex 1 1 6em
		min-width 0

.warnings
	grid-column 1 / 3
	list-style none
	color var(--tq-color-warning)
	padding 0 0 var(--tq-gap-group) var(--tq-gap-section)
</style>
