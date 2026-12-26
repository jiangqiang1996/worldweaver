<template>
  <div class="timeline-wrap">
    <div class="timeline-head">
      <div class="ww-row" style="gap: 8px">
        <span class="timeline-title">纪年标尺</span>
        <span class="ww-muted ww-num" style="font-size: 11.5px">起始 {{ startYear }}</span>
        <span class="ww-muted">·</span>
        <span class="ww-serif ww-num" style="font-size: 12.5px; color: var(--ww-accent)">前沿 {{ frontier }}</span>
        <span v-if="viewYear !== frontier" class="ww-muted" style="font-size: 11.5px">
          · 回看第 {{ viewYear }} 年（只读）
        </span>
      </div>
      <div class="ww-row" style="gap: 6px">
        <input
          v-model.number="target"
          class="timeline-input"
          type="number"
          :min="startYear"
          :max="maxYear"
          :disabled="disabled"
          aria-label="目标年份"
        />
        <n-button size="tiny" :disabled="disabled || target === frontier" @click="emit('fast-forward', target)">
          {{ target > frontier ? '快进至该年' : '回退至该年' }}
        </n-button>
        <n-button size="tiny" quaternary @click="emit('view', startYear)">回看起点</n-button>
        <n-button size="tiny" quaternary @click="emit('view', frontier)">回到前沿</n-button>
      </div>
    </div>

    <div class="timeline-axis" @click="onAxisClick">
      <span
        v-for="t in ticks"
        :key="`tick-${t.year}`"
        class="timeline-tick"
        :class="{ major: t.major }"
        :style="{ left: `${percent(t.year)}%` }"
      />
      <span
        v-for="t in ticks"
        :key="`label-${t.year}`"
        v-show="t.label"
        class="timeline-tick-label"
        :style="{ left: `${percent(t.year)}%` }"
      >{{ t.year }}</span>
      <span
        v-for="m in markers"
        :key="`ev-${m.year}`"
        class="timeline-notch"
        :class="[`imp-${m.importance}`, { divine: m.source === 'divine' }]"
        :style="{ left: `${percent(m.year)}%` }"
        :title="`第 ${m.year} 年：${m.title}`"
      />
      <span class="timeline-frontier" :style="{ left: `${percent(frontier)}%` }" title="当前前沿" />
      <span v-if="viewYear !== frontier" class="timeline-cursor" :style="{ left: `${percent(viewYear)}%` }" title="回看位置" />
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import type { WorldEvent } from '../../shared/schema'

const props = defineProps<{
  startYear: number
  frontier: number
  viewYear: number
  events: WorldEvent[]
  disabled?: boolean
}>()
const emit = defineEmits<{
  'fast-forward': [year: number]
  'view': [year: number]
}>()

const maxYear = computed(() => Math.max(props.startYear + 20, props.frontier + 10))
const target = ref(props.frontier)
watch(() => props.frontier, (v) => { target.value = v })

const markers = computed(() => {
  const byYear = new Map<number, WorldEvent>()
  for (const e of props.events) {
    const cur = byYear.get(e.year)
    if (!cur || e.importance > cur.importance || (e.source === 'divine' && cur.source !== 'divine')) {
      byYear.set(e.year, e)
    }
  }
  return Array.from(byYear.values()).sort((a, b) => a.year - b.year)
})

const ticks = computed(() => {
  const span = maxYear.value - props.startYear
  const step = span <= 30 ? 5 : span <= 100 ? 10 : span <= 300 ? 25 : 50
  const out: Array<{ year: number; major: boolean; label: boolean }> = []
  for (let y = props.startYear; y <= maxYear.value; y++) {
    const major = y % step === 0 || y === props.frontier
    out.push({ year: y, major, label: y % step === 0 || y === props.frontier })
  }
  return out
})

function percent(year: number): number {
  return Math.max(0, Math.min(100, ((year - props.startYear) / Math.max(1, maxYear.value - props.startYear)) * 100))
}
function onAxisClick(e: MouseEvent) {
  const el = e.currentTarget as HTMLElement
  const rect = el.getBoundingClientRect()
  const ratio = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width))
  const year = Math.round(props.startYear + ratio * (maxYear.value - props.startYear))
  target.value = year
  if (year <= props.frontier) emit('view', year)
}
</script>
