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
          :max="frontier"
          :disabled="disabled || frontier <= startYear"
          aria-label="回退目标年份"
          title="仅可回退到当前前沿之前的年份"
        />
        <n-button size="tiny" :disabled="disabled || clampedTarget >= frontier" @click="commitRewind">
          回退至该年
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
      <span class="timeline-frontier" :style="{ left: `${percent(frontier)}%` }" title="当前前沿（不可向前拖动）" />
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
  'rewind': [year: number]
  'view': [year: number]
}>()

/** 时间轴只覆盖已发生的 [startYear, frontier]，不允许向前拖到未来年份。 */
const maxYear = computed(() => Math.max(props.startYear, props.frontier))
const target = ref(props.frontier)
watch(() => props.frontier, (v) => { target.value = v })

/** 目标年份钳制在 [startYear, frontier]，且仅允许回退到前沿之前。 */
const clampedTarget = computed(() =>
  Math.round(Math.min(maxYear.value, Math.max(props.startYear, Number(target.value) || props.frontier)))
)
function commitRewind() {
  const year = clampedTarget.value
  target.value = year
  if (year < props.frontier) emit('rewind', year)
}

/** 大数据量下按像素密度聚合事件标记，避免每年生成 DOM 节点。 */
const markers = computed(() => {
  const byYear = new Map<number, WorldEvent>()
  for (const e of props.events) {
    if (e.year > maxYear.value) continue
    const cur = byYear.get(e.year)
    if (!cur || e.importance > cur.importance || (e.source === 'divine' && cur.source !== 'divine')) {
      byYear.set(e.year, e)
    }
  }
  const years = Array.from(byYear.keys()).sort((a, b) => a - b)
  if (years.length <= 240) return years.map((y) => byYear.get(y)!)
  const bucketSize = Math.ceil(years.length / 240)
  const out: WorldEvent[] = []
  for (let i = 0; i < years.length; i += bucketSize) {
    let best = byYear.get(years[i])!
    for (let j = i; j < Math.min(years.length, i + bucketSize); j++) {
      const e = byYear.get(years[j])!
      if (e.importance > best.importance || (e.source === 'divine' && best.source !== 'divine')) best = e
    }
    out.push(best)
  }
  return out
})

const ticks = computed(() => {
  const span = maxYear.value - props.startYear
  let step = span <= 30 ? 5 : span <= 100 ? 10 : span <= 300 ? 25 : 50
  step = Math.max(step, Math.ceil(span / 160))
  const majorStep = step * 4
  const out: Array<{ year: number; major: boolean; label: boolean }> = []
  for (let y = props.startYear; y <= maxYear.value; y += step) {
    const major = y === props.frontier || y === props.startYear || (y - props.startYear) % majorStep === 0
    out.push({ year: y, major, label: major || (y - props.startYear) % (step * 2) === 0 })
  }
  if (out[out.length - 1]?.year !== maxYear.value) {
    out.push({ year: maxYear.value, major: false, label: false })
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
  emit('view', year)
}
</script>
