<template>
  <div class="ev-shell">
    <div class="ev-toolbar">
      <div class="ww-row" style="gap: 10px; flex-wrap: wrap">
        <span class="ev-title">自我演化</span>
        <n-button size="small" :type="autoRunning ? 'warning' : 'primary'" :disabled="disabled" @click="emit('toggle-auto')">
          {{ autoRunning ? '停止自动演化' : '一键自动演化' }}
        </n-button>
        <span class="ww-muted" style="font-size: 11.5px">
          {{ autoRunning ? '逐年自动推进，触发自动暂停规则即停下' : '无需反复点击单步，世界自行向前演化' }}
        </span>
      </div>
      <div class="ww-row" style="gap: 8px; flex-wrap: wrap">
        <label class="ev-field">节奏
          <select :value="autoIntervalMs" class="timeline-input" style="width: 92px; text-align: left" aria-label="演化节奏" @change="onInterval">
            <option :value="1600">舒缓</option>
            <option :value="800">均衡</option>
            <option :value="250">疾速</option>
          </select>
        </label>
        <label class="ev-field">演化强度
          <select :value="intensity" class="timeline-input" style="width: 92px; text-align: left" aria-label="演化强度" @change="onIntensity">
            <option value="conservative">保守</option>
            <option value="balanced">均衡</option>
            <option value="radical">激进</option>
          </select>
        </label>
      </div>
    </div>

    <div class="ev-scroll">
      <div class="ev-kpis">
        <div v-for="k in kpis" :key="k.label" class="ev-kpi">
          <div class="ev-kpi-num ww-num" :data-testid="`ev-${k.key}`">{{ k.value }}</div>
          <div class="ev-kpi-label">{{ k.label }}</div>
        </div>
      </div>

      <div class="ev-grid">
        <div class="ev-panel">
          <div class="ev-panel-head ww-between">
            <span class="inspector-title">关系演化脉络</span>
            <n-button size="tiny" quaternary type="primary" @click="emit('open-relations')">打开关系网</n-button>
          </div>
          <div class="ww-muted" style="font-size: 11.5px; margin-bottom: 8px">
            初次相识与关系起伏均来自角色相遇、冲突与神谕，不强行安排剧情。
          </div>
          <div v-for="m in digest.shifts.slice(-16).reverse()" :key="m.id" class="ev-row" @click="emit('inspect-event', m.id)">
            <span class="ww-muted ww-num" style="font-size: 10.5px; min-width: 52px">第 {{ m.year }} 年</span>
            <span class="ev-row-title">{{ m.title }}</span>
            <span class="ww-pill" :class="m.firstMeet ? 'good' : ''">{{ m.firstMeet ? '初识' : '关系' }}</span>
          </div>
          <div v-if="!digest.shifts.length" class="ww-muted ev-empty">尚未出现关系转折；推进年份或一键牵线后在此留痕。</div>
        </div>

        <div class="ev-panel">
          <div class="ev-panel-head ww-between">
            <span class="inspector-title">世界格局与故事里程碑</span>
            <span class="ww-muted ww-num" style="font-size: 11px">共 {{ digest.milestones.length }} 条</span>
          </div>
          <div v-for="m in digest.milestones.slice(-16).reverse()" :key="m.id" class="ev-row" @click="emit('inspect-event', m.id)">
            <span class="ww-muted ww-num" style="font-size: 10.5px; min-width: 52px">第 {{ m.year }} 年</span>
            <span class="ev-row-title">{{ m.title }}</span>
            <span class="ww-pill">{{ typeLabel(m.type) }}</span>
          </div>
          <div v-if="!digest.milestones.length" class="ww-muted ev-empty">尚无格局里程碑，角色与势力的变化会逐年累积。</div>
        </div>
      </div>

      <div class="ev-panel" style="margin-top: 12px">
        <div class="ev-panel-head ww-between">
          <span class="inspector-title">长期路人观察</span>
          <span class="ww-muted" style="font-size: 11.5px">与任何在世角色都未相识，可能被故事遗忘</span>
        </div>
        <div v-if="digest.isolatedCharacters.length" class="ww-row" style="flex-wrap: wrap; gap: 6px">
          <span v-for="name in digest.isolatedCharacters" :key="name" class="ww-pill warn">{{ name }}</span>
        </div>
        <div v-else class="ww-muted" style="font-size: 12px">当前所有在世角色都已结下缘分。</div>
        <div class="ev-year-bars">
          <div v-for="y in digest.byYear.slice(-12)" :key="y.year" class="ev-year-bar">
            <span class="ww-muted ww-num" style="font-size: 10px">{{ y.year }}</span>
            <span class="ev-bar" :style="{ width: `${Math.max(8, Math.min(100, y.events * 12))}%` }" />
            <span class="ww-muted ww-num" style="font-size: 10px">{{ y.events }} 事 / {{ y.firstMeetings }} 识</span>
          </div>
        </div>
      </div>
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed } from 'vue'
import type { WorldEvent, WorldState } from '../../shared/schema'
import { buildEvolutionDigest } from '../../shared/engine/relations'

const props = defineProps<{
  state: WorldState
  events: WorldEvent[]
  startYear: number
  frontier: number
  autoRunning: boolean
  autoIntervalMs: number
  intensity: string | number
  disabled?: boolean
}>()
const emit = defineEmits<{
  'toggle-auto': []
  interval: [ms: number]
  intensity: [value: string]
  'open-relations': []
  'inspect-event': [id: string]
}>()

const digest = computed(() => buildEvolutionDigest(props.state, props.events, props.startYear, props.frontier))
const kpis = computed(() => [
  { key: 'years', label: '已演化年数', value: digest.value.yearsSimulated },
  { key: 'first-meetings', label: '初次相识', value: digest.value.counts.firstMeetings },
  { key: 'encounters', label: '相遇记事', value: digest.value.counts.encounters },
  { key: 'conflicts', label: '冲突', value: digest.value.counts.conflicts },
  { key: 'births', label: '血脉诞生', value: digest.value.counts.births },
  { key: 'breakthroughs', label: '境界突破', value: digest.value.counts.breakthroughs },
  { key: 'forges', label: '宝物炼制', value: digest.value.counts.forges },
  { key: 'world-changes', label: '格局变迁', value: digest.value.counts.worldChanges },
  { key: 'isolated', label: '长期路人', value: digest.value.isolatedCharacters.length }
])

function onInterval(e: Event) {
  emit('interval', Number((e.target as HTMLSelectElement).value))
}
function onIntensity(e: Event) {
  emit('intensity', (e.target as HTMLSelectElement).value)
}
function typeLabel(t: WorldEvent['type']) {
  return ({
    action: '行动', encounter: '相遇', dialogue: '对白', conflict: '冲突', breakthrough: '突破', acquire: '获取',
    forge: '炼制', destroy: '毁灭', faction: '势力', birth: '诞生', death: '陨落', worldchange: '世界变迁',
    divine: '神谕', summary: '阶段总结'
  } as Record<string, string>)[t] ?? t
}
</script>

<style scoped>
.ev-shell { position: absolute; inset: 0; display: flex; flex-direction: column; min-height: 0; }
.ev-toolbar {
  display: flex; align-items: center; justify-content: space-between; gap: 12px; flex-wrap: wrap;
  padding: 9px 16px; border-bottom: 1px solid var(--ww-border); background: var(--ww-surface);
}
.ev-title { font-family: var(--ww-serif); font-size: 16px; font-weight: 600; }
.ev-field { display: inline-flex; align-items: center; gap: 5px; font-size: 11.5px; color: var(--ww-muted); }
.ev-scroll { flex: 1; overflow-y: auto; padding: 14px 16px; background: var(--ww-surface-2); }
.ev-kpis { display: grid; grid-template-columns: repeat(auto-fit, minmax(96px, 1fr)); gap: 8px; margin-bottom: 12px; }
.ev-kpi { background: var(--ww-surface); border: 1px solid var(--ww-border); padding: 10px 8px; text-align: center; }
.ev-kpi-num { font-family: var(--ww-serif); font-size: 22px; font-weight: 600; color: var(--ww-accent); }
.ev-kpi-label { font-size: 11px; color: var(--ww-muted); margin-top: 2px; }
.ev-grid { display: grid; grid-template-columns: 1fr 1fr; gap: 12px; }
.ev-panel { background: var(--ww-surface); border: 1px solid var(--ww-border); padding: 12px 14px; }
.ev-panel-head { margin-bottom: 8px; }
.ev-row {
  display: flex; align-items: center; gap: 8px; padding: 6px 4px; cursor: pointer;
  border-bottom: 1px solid var(--ww-border); font-size: 12px;
}
.ev-row:hover { background: var(--ww-surface-3); }
.ev-row-title { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.ev-empty { font-size: 12px; padding: 16px 0; text-align: center; }
.ev-year-bars { margin-top: 12px; display: flex; flex-direction: column; gap: 5px; }
.ev-year-bar { display: flex; align-items: center; gap: 8px; }
.ev-bar { height: 6px; background: var(--ww-pine); opacity: .65; border-radius: 1px; }
@media (max-width: 1100px) { .ev-grid { grid-template-columns: 1fr; } }
</style>
