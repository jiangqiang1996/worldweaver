<template>
  <div class="rel-shell">
    <div class="rel-toolbar">
      <div class="ww-row" style="gap: 14px; flex-wrap: wrap">
        <span class="rel-title">关系网</span>
        <span class="ww-pill good">已相识 {{ graph.stats.acquaintancePairs }} 对</span>
        <span class="ww-pill">素昧平生 {{ graph.stats.strangerPairs }} 对</span>
        <span class="ww-pill" :class="graph.stats.isolatedCharacters ? 'warn' : 'good'">长期路人 {{ graph.stats.isolatedCharacters }} 人</span>
        <span class="ww-muted" style="font-size: 11.5px">初次相识 {{ graph.stats.firstMeetings }} 次 · 平均好感 {{ graph.stats.averageAffinity }}</span>
      </div>
      <div class="ww-row" style="gap: 8px">
        <input v-model="query" class="timeline-input" style="width: 150px; text-align: left" placeholder="筛选角色" />
        <label class="ww-muted" style="display: inline-flex; align-items: center; gap: 4px; font-size: 11.5px; cursor: pointer">
          <input v-model="onlyMet" type="checkbox" /> 只看已相识
        </label>
      </div>
    </div>

    <div class="rel-body">
      <div class="rel-canvas">
        <svg viewBox="0 0 760 520" preserveAspectRatio="xMidYMid meet" class="rel-svg">
          <text x="16" y="24" class="rel-map-title">人物缘分图谱</text>
          <text x="16" y="40" class="rel-map-sub">实线 = 已相识 · 虚线 = 刻意保持路人 · 点击人物查看关系</text>

          <g v-for="l in visibleLinks" :key="`${l.aId}|${l.bId}`"
            style="cursor: pointer" @click="selectedLinkKey = `${l.aId}|${l.bId}`; selectedActorId = ''">
            <line :x1="pos(l.aId).x" :y1="pos(l.aId).y" :x2="pos(l.bId).x" :y2="pos(l.bId).y"
              :stroke="linkColor(l)" :stroke-width="linkWidth(l)"
              :stroke-dasharray="l.met ? undefined : '5 5'"
              :stroke-opacity="l.met ? 0.8 : 0.45" />
            <text v-if="l.met && (l.affinity !== 0 || l.label)"
              :x="(pos(l.aId).x + pos(l.bId).x) / 2" :y="(pos(l.aId).y + pos(l.bId).y) / 2 - 4"
              text-anchor="middle" class="rel-edge-label">{{ l.label || stageLabel(l.stage) }} {{ l.affinity > 0 ? '+' : '' }}{{ l.affinity }}</text>
          </g>

          <g v-for="(p, id) in positions" :key="`n-${id}`" style="cursor: pointer"
            @click="selectActor(String(id))">
            <circle :cx="p.x" :cy="p.y" r="18"
              :fill="selectedActorId === id ? 'var(--ww-accent-soft)' : 'var(--ww-surface)'"
              :stroke="actorById(String(id))?.isolated ? 'var(--ww-gold)' : 'var(--ww-pine)'"
              :stroke-width="selectedActorId === id ? 2.2 : 1.3" />
            <text :x="p.x" :y="p.y + 4" text-anchor="middle" class="rel-node-initial">
              {{ actorById(String(id))?.name.slice(0, 1) || '?' }}
            </text>
            <text :x="p.x" :y="p.y + 32" text-anchor="middle" class="rel-node-name">{{ actorById(String(id))?.name }}</text>
            <text v-if="actorById(String(id))?.isolated" :x="p.x" :y="p.y + 44" text-anchor="middle" class="rel-node-tag">
              路人
            </text>
          </g>
        </svg>
        <div v-if="!graph.actors.length" class="rel-empty">尚无角色，请先在创建向导中定义角色。</div>
        <div class="rel-legend">
          <span><i class="rel-line" style="background: var(--ww-pine)" /> 友善 / 挚交</span>
          <span><i class="rel-line" style="background: var(--ww-danger)" /> 嫌隙 / 宿敌</span>
          <span><i class="rel-line dashed" /> 保持路人</span>
          <span><i class="rel-dot" style="background: var(--ww-gold)" /> 长期路人角色</span>
        </div>
      </div>

      <aside class="rel-side">
        <div v-if="selectedLink" class="rel-detail">
          <div class="ww-between">
            <div class="inspector-title">{{ selectedLink.aName }} ↔ {{ selectedLink.bName }}</div>
            <n-button size="tiny" quaternary @click="selectedLinkKey = ''">关闭</n-button>
          </div>
          <div class="ww-row" style="gap: 6px; margin: 8px 0">
            <span class="ww-pill" :class="selectedLink.affinity < 0 ? 'bad' : 'good'">{{ stageLabel(selectedLink.stage) }}</span>
            <span class="ww-muted ww-num" style="font-size: 11.5px">好感 {{ selectedLink.affinity }} · 信任 {{ selectedLink.trust }}</span>
          </div>
          <div class="ww-muted" style="font-size: 11.5px; line-height: 1.8">
            双向相识：{{ selectedLink.mutual ? '是' : '单向 / 未知' }} · 共同记事：{{ selectedLink.interactions }} 条
          </div>
          <div v-if="selectedLink.firstEventId" style="margin-top: 8px">
            <n-button size="tiny" quaternary type="primary" @click="emit('inspect-event', selectedLink.firstEventId!)">
              查看首次交集：{{ eventTitle(selectedLink.firstEventId) }}
            </n-button>
          </div>
          <div class="inspector-label">一键调整（神谕权威生效）</div>
          <div class="ww-row" style="gap: 6px; flex-wrap: wrap">
            <n-button size="tiny" :disabled="disabled" @click="divineFor('meet', selectedLink.aId, selectedLink.bId)">安排初次相识</n-button>
            <n-button size="tiny" :disabled="disabled" @click="divineFor('bond', selectedLink.aId, selectedLink.bId)">加深情谊</n-button>
            <n-button size="tiny" :disabled="disabled" @click="divineFor('avoid', selectedLink.aId, selectedLink.bId)">保持路人</n-button>
          </div>
        </div>

        <div v-else-if="selectedActor" class="rel-detail">
          <div class="ww-between">
            <div class="inspector-title">{{ selectedActor.name }}</div>
            <n-button size="tiny" quaternary @click="selectedActorId = ''">关闭</n-button>
          </div>
          <div class="ww-muted" style="font-size: 11.5px; margin-top: 6px">
            已相识 {{ selectedActor.acquaintedCount }} 人 · 未相识 {{ selectedActor.strangerCount }} 人
            <span v-if="selectedActor.isolated" style="color: var(--ww-gold)"> · 长期路人</span>
          </div>
          <div class="inspector-label">相识谱</div>
          <div v-for="l in actorLinks(selectedActor.id)" :key="l.bId" class="rel-link-row" @click="selectedLinkKey = `${l.aId}|${l.bId}`; selectedActorId = ''">
            <span>{{ otherName(l, selectedActor.id) }}</span>
            <span class="ww-muted ww-num" style="font-size: 11px">{{ stageLabel(l.stage) }} {{ l.affinity > 0 ? '+' : '' }}{{ l.affinity }}</span>
          </div>
          <div v-if="!actorLinks(selectedActor.id).length" class="ww-muted" style="font-size: 12px">尚与任何人素昧平生。</div>
          <div class="inspector-label">一键牵线</div>
          <div class="ww-row" style="gap: 6px; flex-wrap: wrap">
            <n-button size="tiny" :disabled="disabled" @click="divineFor('meet', selectedActor.id, partnerId)">安排与 {{ partnerName }} 相识</n-button>
            <n-button size="tiny" :disabled="disabled" @click="divineFor('bond', selectedActor.id, partnerId)">加深情谊</n-button>
            <n-button size="tiny" :disabled="disabled" @click="divineFor('avoid', selectedActor.id, partnerId)">保持路人</n-button>
          </div>
          <div style="margin-top: 8px">
            <select v-model="partnerId" class="timeline-input" style="width: 100%; text-align: left" aria-label="牵线对象">
              <option v-for="a in partnerOptions" :key="a.id" :value="a.id">{{ a.name }}{{ a.isolated ? '（路人）' : '' }}</option>
            </select>
          </div>
        </div>

        <div v-else class="rel-detail">
          <div class="inspector-title">缘分观察</div>
          <div class="ww-muted" style="font-size: 12px; line-height: 1.85; margin-top: 8px">
            点击图谱中的人物查看相识谱；也可不打字，直接用下方一键按钮降下神谕，让角色自然相识、情谊加深或始终保持路人。
          </div>
          <div class="inspector-label">长期路人</div>
          <div v-if="isolatedActors.length" class="ww-muted" style="font-size: 12px; line-height: 1.9">
            {{ isolatedActors.map(a => a.name).join('、') }}
          </div>
          <div v-else class="ww-muted" style="font-size: 12px">所有在世角色均已结下至少一段缘分。</div>
          <div class="inspector-label">最快捷操作</div>
          <n-button size="small" type="primary" :disabled="disabled || !canPairIsolated" @click="pairIsolated">
            让两位路人初次相识
          </n-button>
        </div>

        <div class="inspector-label">关系里程碑</div>
        <div class="rel-milestones">
          <div v-for="m in recentFirstMeetings" :key="m.id" class="rel-milestone" @click="emit('inspect-event', m.id)">
            <span class="ww-muted ww-num" style="font-size: 10.5px">第 {{ m.year }} 年</span>
            <span>{{ m.title }}</span>
          </div>
          <div v-if="!recentFirstMeetings.length" class="ww-muted" style="font-size: 12px">尚无初次相识记事，推进年份或用一键牵线开启交集。</div>
        </div>
      </aside>
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import type { WorldEvent, WorldState } from '../../shared/schema'
import {
  STAGE_LABEL, buildRelationGraph, isFirstMeetEvent, type RelationLink, type RelationStage
} from '../../shared/engine/relations'

const props = defineProps<{
  state: WorldState
  events: WorldEvent[]
  frontier: number
  disabled?: boolean
}>()
const emit = defineEmits<{ divine: [text: string]; 'inspect-event': [id: string] }>()

const query = ref('')
const onlyMet = ref(false)
const selectedActorId = ref('')
const selectedLinkKey = ref('')
const partnerId = ref('')

const graph = computed(() => buildRelationGraph(props.state, props.events))
const eventsById = computed(() => new Map(props.events.map(e => [e.id, e])))
const isolatedActors = computed(() => graph.value.actors.filter(a => a.isolated))
const canPairIsolated = computed(() => isolatedActors.value.length >= 2)
const visibleActors = computed(() =>
  graph.value.actors.filter(a => !query.value || a.name.includes(query.value))
)
const visibleIds = computed(() => new Set(visibleActors.value.map(a => a.id)))
const visibleLinks = computed(() =>
  graph.value.links.filter(l =>
    visibleIds.value.has(l.aId) && visibleIds.value.has(l.bId) &&
    (!onlyMet.value || l.met)
  )
)
const positions = computed(() => {
  const out: Record<string, { x: number; y: number }> = {}
  const actors = visibleActors.value
  const n = actors.length
  actors.forEach((a, i) => {
    const angle = (i / Math.max(1, n)) * Math.PI * 2 - Math.PI / 2
    const rx = n <= 2 ? 180 : 270
    const ry = n <= 2 ? 120 : 185
    out[a.id] = {
      x: Math.round(380 + Math.cos(angle) * rx),
      y: Math.round(275 + Math.sin(angle) * ry)
    }
  })
  return out
})
function pos(id: string): { x: number; y: number } {
  return positions.value[id] ?? { x: 380, y: 275 }
}
const selectedActor = computed(() => graph.value.actors.find(a => a.id === selectedActorId.value) ?? null)
const selectedLink = computed(() =>
  graph.value.links.find(l => `${l.aId}|${l.bId}` === selectedLinkKey.value) ?? null
)
const partnerOptions = computed(() =>
  graph.value.actors.filter(a => a.id !== selectedActorId.value && a.alive)
)
const partnerName = computed(() =>
  partnerOptions.value.find(a => a.id === partnerId.value)?.name ?? partnerOptions.value[0]?.name ?? '对方'
)
watch(partnerOptions, (list) => {
  if (!list.some(a => a.id === partnerId.value)) partnerId.value = list[0]?.id ?? ''
}, { immediate: true })

const recentFirstMeetings = computed(() =>
  graph.value.stats.firstMeetings > 0
    ? props.events.filter(isFirstMeetEvent).slice(-8).reverse()
    : []
)

function stageLabel(stage: RelationStage) { return STAGE_LABEL[stage] }
function actorById(id: string) { return graph.value.actors.find(a => a.id === id) }
function otherName(l: RelationLink, selfId: string) { return selfId === l.aId ? l.bName : l.aName }
function actorLinks(id: string) { return graph.value.links.filter(l => l.met && (l.aId === id || l.bId === id)) }
function eventTitle(id: string) { return eventsById.value.get(id)?.title ?? id }
function linkColor(l: RelationLink) {
  if (!l.met) return 'var(--ww-gold)'
  return l.affinity < -15 ? 'var(--ww-danger)' : l.affinity >= 25 ? 'var(--ww-pine)' : 'var(--ww-border-strong)'
}
function linkWidth(l: RelationLink) {
  return l.met ? Math.min(3.4, 1 + Math.abs(l.affinity) / 35) : 1
}
function selectActor(id: string) {
  selectedLinkKey.value = ''
  selectedActorId.value = id
  if (!partnerOptions.value.some(a => a.id === partnerId.value)) partnerId.value = partnerOptions.value[0]?.id ?? ''
}
function divineFor(action: 'meet' | 'bond' | 'avoid', aId: string, bId: string) {
  if (!aId || !bId || aId === bId || props.disabled) return
  const a = actorById(aId)?.name
  const b = actorById(bId)?.name
  if (!a || !b) return
  const text = action === 'meet'
    ? `让${a}与${b}在近期自然相遇，初次相识`
    : action === 'bond'
      ? `让${a}与${b}多往来，情谊加深`
      : `让${a}与${b}从此互不往来，保持路人`
  emit('divine', text)
}
function pairIsolated() {
  const [a, b] = isolatedActors.value
  if (a && b) divineFor('meet', a.id, b.id)
}
</script>

<style scoped>
.rel-shell { position: absolute; inset: 0; display: flex; flex-direction: column; min-height: 0; }
.rel-toolbar {
  display: flex; align-items: center; justify-content: space-between; gap: 10px; flex-wrap: wrap;
  padding: 9px 16px; border-bottom: 1px solid var(--ww-border); background: var(--ww-surface);
}
.rel-title { font-family: var(--ww-serif); font-size: 16px; font-weight: 600; }
.rel-body { display: flex; flex: 1; min-height: 0; }
.rel-canvas { flex: 1; position: relative; min-width: 0; background: var(--ww-surface-2); }
.rel-svg { position: absolute; inset: 0; width: 100%; height: 100%; }
.rel-map-title { font-family: var(--ww-serif); font-size: 15px; font-weight: 600; fill: var(--ww-text); }
.rel-map-sub { font-size: 10px; letter-spacing: .06em; fill: var(--ww-muted); }
.rel-edge-label { font-size: 9.5px; fill: var(--ww-muted); paint-order: stroke; stroke: var(--ww-surface-2); stroke-width: 3px; }
.rel-node-initial { font-family: var(--ww-serif); font-size: 14px; font-weight: 600; fill: var(--ww-text); }
.rel-node-name { font-family: var(--ww-serif); font-size: 11.5px; font-weight: 600; fill: var(--ww-text); paint-order: stroke; stroke: var(--ww-surface-2); stroke-width: 3px; }
.rel-node-tag { font-size: 9.5px; fill: var(--ww-gold); }
.rel-empty { position: absolute; inset: 0; display: flex; align-items: center; justify-content: center; color: var(--ww-muted); font-size: 13px; }
.rel-legend {
  position: absolute; left: 14px; bottom: 10px; display: flex; gap: 12px; flex-wrap: wrap;
  font-size: 10.5px; color: var(--ww-muted); background: var(--ww-surface);
  border: 1px solid var(--ww-border); padding: 4px 10px;
}
.rel-legend span { display: inline-flex; align-items: center; gap: 5px; }
.rel-line { width: 14px; height: 2px; display: inline-block; }
.rel-line.dashed { border-top: 2px dashed var(--ww-gold); height: 0; }
.rel-dot { width: 7px; height: 7px; border-radius: 50%; display: inline-block; }
.rel-side {
  width: 320px; flex-shrink: 0; border-left: 1px solid var(--ww-border);
  background: var(--ww-surface-2); padding: 12px 14px; overflow-y: auto;
}
.rel-detail { padding-bottom: 10px; border-bottom: 1px solid var(--ww-border); margin-bottom: 10px; }
.rel-link-row {
  display: flex; justify-content: space-between; gap: 8px; padding: 5px 4px; cursor: pointer;
  border-bottom: 1px solid var(--ww-border); font-size: 12px;
}
.rel-link-row:hover { background: var(--ww-surface-3); }
.rel-milestones { display: flex; flex-direction: column; gap: 5px; }
.rel-milestone {
  display: flex; flex-direction: column; gap: 2px; padding: 6px 8px; cursor: pointer;
  background: var(--ww-surface); border: 1px solid var(--ww-border); font-size: 11.5px;
}
.rel-milestone:hover { border-color: var(--ww-accent); }
</style>
