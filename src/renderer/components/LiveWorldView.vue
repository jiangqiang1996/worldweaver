<template>
  <div class="live-shell">
    <!-- 控制条 -->
    <div class="live-toolbar">
      <div class="ww-row" style="gap: 12px; flex-wrap: wrap">
        <n-button size="small" :type="frame?.running ? 'warning' : 'primary'" @click="frame?.running ? emit('pause') : emit('start')">
          {{ frame?.running ? '暂停时间' : '开始演化' }}
        </n-button>
        <div class="live-clock">{{ frame?.clock.dateLabel ?? '尚未开始' }}</div>
        <div style="min-width: 172px">
          <n-select
            size="small"
            :value="frame?.speed ?? 60"
            :options="speedOptions"
            @update:value="(v: number) => emit('speed', v)"
          />
        </div>
        <span class="ww-muted" style="font-size: 11.5px">真实 1 秒 = 世界中 {{ frame?.speedLabel ?? '1 小时' }}</span>
      </div>
      <div class="ww-row" style="gap: 14px; font-size: 11.5px; color: var(--ww-muted)">
        <span>角色 <b class="ww-num">{{ frame?.actors.length ?? 0 }}</b></span>
        <span>交谈 <b class="ww-num">{{ activeConversations }}</b></span>
        <span>行动 <b class="ww-num">{{ frame?.stats.totalActivities ?? 0 }}</b></span>
        <span>对白 <b class="ww-num">{{ frame?.stats.totalDialogues ?? 0 }}</b></span>
      </div>
    </div>

    <div v-if="frame?.stats.aggregated" class="live-agg-note">
      高倍速模式：按代表样本聚合展示移动与对话，年度格局结算仍完整执行。
    </div>

    <div class="live-body">
      <!-- 舆图 -->
      <div class="live-map-wrap">
        <svg class="live-map" viewBox="0 0 1000 680" preserveAspectRatio="xMidYMid meet">
          <defs>
            <pattern id="ww-grid" width="50" height="50" patternUnits="userSpaceOnUse">
              <path d="M 50 0 L 0 0 0 50" fill="none" stroke="var(--ww-border)" stroke-opacity="0.45" stroke-width="0.7" />
            </pattern>
          </defs>
          <rect x="0" y="0" width="1000" height="680" fill="url(#ww-grid)" />
          <text x="18" y="24" class="live-map-title">疆域舆图</text>
          <text x="18" y="40" class="live-map-sub">区域邻接 · 行迹 · 相遇</text>

          <!-- 区域邻接 -->
          <g v-for="link in adjacencyLinks" :key="link.key">
            <line :x1="link.x1" :y1="link.y1" :x2="link.x2" :y2="link.y2"
              stroke="var(--ww-border-strong)" stroke-width="1" stroke-dasharray="4 5" />
          </g>

          <!-- 区域节点：外圈为危险度刻度 -->
          <g v-for="r in frame?.regions ?? []" :key="r.id">
            <circle :cx="r.x" :cy="r.y" :r="regionRadius(r) + 7" fill="none"
              :stroke="regionStroke(r)" stroke-opacity="0.28" stroke-width="1" />
            <circle :cx="r.x" :cy="r.y" :r="regionRadius(r)" :fill="regionFill(r)"
              :stroke="regionStroke(r)" stroke-width="1.3" />
            <text :x="r.x" :y="r.y - regionRadius(r) - 14" text-anchor="middle"
              class="live-region-label">{{ r.name }}</text>
            <text :x="r.x" :y="r.y + 4" text-anchor="middle" class="live-region-danger">
              险 {{ r.danger }}
            </text>
          </g>

          <!-- 行迹 -->
          <g v-for="a in frame?.actors ?? []" :key="`trail-${a.id}`">
            <polyline v-if="a.trail.length > 1"
              :points="a.trail.map(p => `${p.x},${p.y}`).join(' ')"
              fill="none" :stroke="a.color" stroke-width="1.4" stroke-opacity="0.45"
              stroke-linecap="round" stroke-linejoin="round" />
          </g>

          <!-- 对话连线与引语 -->
          <g v-for="c in frame?.conversations ?? []" :key="c.id" :opacity="c.active ? 1 : 0.45">
            <template v-for="pid in c.participantIds" :key="pid">
              <line v-if="actorById(pid)"
                :x1="c.x" :y1="c.y" :x2="actorById(pid)!.x" :y2="actorById(pid)!.y"
                stroke="var(--ww-accent)" stroke-width="1" stroke-dasharray="2 3" />
            </template>
            <rect :x="c.x - 58" :y="c.y - 44" width="116" height="20" rx="1"
              fill="var(--ww-surface)" stroke="var(--ww-accent)" stroke-width="0.9" />
            <text :x="c.x" :y="c.y - 30" text-anchor="middle" fill="var(--ww-accent)" class="live-bubble-text">
              「{{ c.lines[c.lines.length - 1]?.text.slice(0, 8) || '交谈' }}…」
            </text>
          </g>

          <!-- 角色印记 -->
          <g v-for="a in frame?.actors ?? []" :key="`actor-${a.id}`"
            style="cursor: pointer" @click="selectedActorId = a.id">
            <circle v-if="a.talking" :cx="a.x" :cy="a.y" r="13" fill="none"
              :stroke="a.color" stroke-width="1" stroke-dasharray="2 2" />
            <circle :cx="a.x" :cy="a.y" r="7" :fill="a.color"
              stroke="var(--ww-surface)" stroke-width="1.5" />
            <text :x="a.x" :y="a.y + 22" text-anchor="middle" class="live-actor-name">{{ a.name }}</text>
            <text v-if="selectedActorId === a.id" :x="a.x" :y="a.y + 36" text-anchor="middle"
              class="live-actor-action">{{ a.label }}</text>
          </g>
        </svg>

        <div v-if="!frame" class="live-empty">
          <h3>上帝视角 · 实时世界</h3>
          <p class="ww-muted">开始演化后，角色将在区域间自主移动、寻访同伴并展开对白。</p>
          <n-button type="primary" size="small" @click="emit('start')">开始演化</n-button>
        </div>

        <div class="live-legend">
          <span><i class="dot" style="background:var(--ww-gold)" /> 角色与行迹</span>
          <span><i class="dot" style="background:var(--ww-accent)" /> 交谈中</span>
          <span><i class="dot" style="background:var(--ww-border-strong)" /> 区域邻接</span>
        </div>
      </div>

      <!-- 右侧：行动与对白 -->
      <aside class="live-side">
        <div v-if="selectedActor" class="live-selected">
          <div class="ww-between">
            <div class="ww-row" style="gap: 6px">
              <i class="dot" :style="{ background: selectedActor.color }" />
              <span class="ww-serif" style="font-weight: 600; font-size: 15px">{{ selectedActor.name }}</span>
            </div>
            <n-button size="tiny" quaternary @click="selectedActorId = null">关闭</n-button>
          </div>
          <div class="ww-muted" style="font-size: 11.5px; margin-top: 6px">
            当前：{{ selectedActor.label }}
          </div>
          <div class="ww-muted" style="font-size: 11.5px">
            所在：{{ regionName(selectedActor.regionId) }} · 坐标 ({{ selectedActor.x }}, {{ selectedActor.y }})
          </div>
          <div v-if="selectedActor.targetCharacterId" class="ww-muted" style="font-size: 11.5px">
            寻访：{{ actorById(selectedActor.targetCharacterId)?.name ?? '—' }}
          </div>
        </div>

        <div class="live-tabs">
          <button v-for="t in tabs" :key="t.key" class="live-tab" :class="{ active: sideTab === t.key }" @click="sideTab = t.key">
            {{ t.label }}
          </button>
        </div>

        <div class="live-feed">
          <template v-if="sideTab === 'actions'">
            <div v-for="a in frame?.actors ?? []" :key="a.id" class="live-row" @click="selectedActorId = a.id">
              <i class="dot" :style="{ background: a.color }" />
              <div style="flex: 1; min-width: 0">
                <div class="ww-between">
                  <span style="font-family: var(--ww-serif); font-weight: 600">{{ a.name }}</span>
                  <span class="ww-muted" style="font-size: 11px">{{ regionName(a.regionId) }}</span>
                </div>
                <div class="ww-muted live-ellipsis" style="font-size: 11.5px">{{ a.label }}</div>
              </div>
            </div>
            <div v-if="!frame?.actors.length" class="ww-muted" style="padding: 20px 6px; text-align: center">暂无角色</div>
          </template>

          <template v-else-if="sideTab === 'dialogue'">
            <div v-for="act in dialogueActivities" :key="act.id" class="live-dialogue">
              <div class="ww-between">
                <span style="font-family: var(--ww-serif); font-weight: 600; font-size: 12.5px">{{ act.characterName }}</span>
                <span class="ww-muted ww-num" style="font-size: 10px">{{ act.dateLabel }}</span>
              </div>
              <div class="live-dialogue-text">{{ act.text }}</div>
              <div v-if="act.targetCharacterId" class="ww-muted" style="font-size: 10.5px">
                → {{ actorById(act.targetCharacterId)?.name ?? '对话者' }}
              </div>
            </div>
            <div v-if="!dialogueActivities.length" class="ww-muted" style="padding: 20px 6px; text-align: center">角色相遇后会出现对白</div>
          </template>

          <template v-else>
            <div v-for="act in frame?.activities ?? []" :key="act.id" class="live-log-row">
              <span class="ww-muted ww-num" style="font-size: 10px; white-space: nowrap">{{ act.dateLabel.slice(-11) }}</span>
              <span class="ww-pill">{{ kindLabel(act.kind) }}</span>
              <span style="font-size: 11.5px">{{ act.text }}</span>
            </div>
            <div v-if="!frame?.activities.length" class="ww-muted" style="padding: 20px 6px; text-align: center">尚无行动记录</div>
          </template>
        </div>
      </aside>
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { TIME_SCALES, type LiveView } from '../../shared/engine/live'

const props = defineProps<{ frame: LiveView | null }>()
const emit = defineEmits<{ start: []; pause: []; speed: [number] }>()

const tabs = [
  { key: 'dialogue', label: '对白' },
  { key: 'actions', label: '角色行动' },
  { key: 'log', label: '行动日志' }
] as const
const sideTab = ref<'actions' | 'dialogue' | 'log'>('dialogue')
const selectedActorId = ref<string | null>(null)
watch(() => props.frame?.worldId, () => { selectedActorId.value = null })

const speedOptions = TIME_SCALES.map((s) => ({ label: s.label, value: s.minutesPerSecond }))
const activeConversations = computed(() => props.frame?.conversations.filter(c => c.active).length ?? 0)
const selectedActor = computed(() => props.frame?.actors.find((a) => a.id === selectedActorId.value) ?? null)
const dialogueActivities = computed(() =>
  (props.frame?.activities ?? []).filter((a) => a.kind === 'dialogue').slice(0, 60)
)

function actorById(id: string) { return props.frame?.actors.find((a) => a.id === id) }
function regionName(id?: string) { return props.frame?.regions.find((r) => r.id === id)?.name ?? '荒野' }
function regionRadius(r: LiveView['regions'][number]) { return r.status === 'ruined' ? 22 : 26 + Math.min(8, r.danger) }
function regionFill(r: LiveView['regions'][number]) {
  if (r.status === 'ruined') return 'color-mix(in srgb, var(--ww-danger) 8%, transparent)'
  if (r.status === 'hidden') return 'color-mix(in srgb, var(--ww-gold) 8%, transparent)'
  return 'color-mix(in srgb, var(--ww-pine) 7%, transparent)'
}
function regionStroke(r: LiveView['regions'][number]) {
  if (r.status === 'ruined') return 'var(--ww-danger)'
  if (r.status === 'hidden') return 'var(--ww-gold)'
  return 'var(--ww-pine)'
}
function kindLabel(k: string) {
  const m: Record<string, string> = {
    move: '移动', gather: '寻访', dialogue: '对白', cultivate: '修炼',
    explore: '探索', rest: '休整', conflict: '冲突', divine: '神谕', idle: '静候'
  }
  return m[k] ?? k
}

const adjacencyLinks = computed(() => {
  const regions = props.frame?.regions ?? []
  const byId = new Map(regions.map((r) => [r.id, r]))
  const out: Array<{ key: string; x1: number; y1: number; x2: number; y2: number }> = []
  const seen = new Set<string>()
  for (const r of regions) {
    for (const adj of r.adjacency) {
      const key = [r.id, adj].sort().join('|')
      if (seen.has(key)) continue
      seen.add(key)
      const other = byId.get(adj)
      if (other) out.push({ key, x1: r.x, y1: r.y, x2: other.x, y2: other.y })
    }
  }
  return out
})
</script>

<style scoped>
.live-shell { position: absolute; inset: 0; display: flex; flex-direction: column; min-height: 0; }
.live-toolbar {
  display: flex; align-items: center; justify-content: space-between; gap: 12px; flex-wrap: wrap;
  padding: 9px 16px; border-bottom: 1px solid var(--ww-border); background: var(--ww-surface);
}
.live-clock { font-family: var(--ww-serif); font-size: 15px; font-weight: 600; letter-spacing: .02em; font-variant-numeric: tabular-nums; }
.live-agg-note {
  padding: 5px 16px; font-size: 11.5px; color: var(--ww-muted);
  background: var(--ww-surface-2); border-bottom: 1px solid var(--ww-border);
}
.live-body { display: flex; flex: 1; min-height: 0; }
.live-map-wrap { flex: 1; position: relative; min-width: 0; min-height: 0; overflow: hidden; }
.live-map { position: absolute; inset: 0; width: 100%; height: 100%; background: var(--ww-surface-2); }
.live-map-title { font-family: var(--ww-serif); font-size: 16px; font-weight: 600; fill: var(--ww-text); }
.live-map-sub { font-size: 10px; letter-spacing: .12em; fill: var(--ww-muted); }
.live-region-label { font-family: var(--ww-serif); font-size: 13px; font-weight: 600; fill: var(--ww-text); }
.live-region-danger { font-size: 9.5px; fill: var(--ww-muted); }
.live-actor-name { font-family: var(--ww-serif); font-size: 11px; font-weight: 600; fill: var(--ww-text); paint-order: stroke; stroke: var(--ww-surface-2); stroke-width: 3px; }
.live-actor-action { font-size: 10px; fill: var(--ww-accent); paint-order: stroke; stroke: var(--ww-surface-2); stroke-width: 3px; }
.live-bubble-text { font-family: var(--ww-serif); font-size: 10px; }
.live-legend {
  position: absolute; left: 14px; bottom: 10px; display: flex; gap: 14px; font-size: 10.5px;
  color: var(--ww-muted); background: var(--ww-surface); border: 1px solid var(--ww-border); padding: 4px 10px;
}
.live-legend span { display: inline-flex; align-items: center; gap: 5px; }
.dot { display: inline-block; width: 7px; height: 7px; border-radius: 50%; flex-shrink: 0; }
.live-empty {
  position: absolute; inset: 0; display: flex; flex-direction: column; align-items: center;
  justify-content: center; gap: 8px; background: color-mix(in srgb, var(--ww-surface-2) 86%, transparent);
}
.live-empty h3 { margin: 0; font-size: 19px; }
.live-empty p { margin: 0 0 6px; font-size: 12.5px; }
.live-side {
  width: 340px; flex-shrink: 0; border-left: 1px solid var(--ww-border);
  background: var(--ww-surface-2); display: flex; flex-direction: column; min-height: 0;
}
.live-selected { padding: 10px 14px; border-bottom: 1px solid var(--ww-border); background: var(--ww-surface); }
.live-tabs { display: flex; border-bottom: 1px solid var(--ww-border); background: var(--ww-surface); }
.live-tab {
  flex: 1; padding: 8px 4px; border: none; border-bottom: 2px solid transparent;
  background: transparent; color: var(--ww-muted); font-family: var(--ww-serif); font-size: 12.5px; cursor: pointer;
}
.live-tab:hover { color: var(--ww-text); }
.live-tab.active { color: var(--ww-accent); border-bottom-color: var(--ww-accent); font-weight: 600; }
.live-feed { flex: 1; overflow-y: auto; padding: 8px 12px; }
.live-row { display: flex; align-items: center; gap: 9px; padding: 7px 6px; border-bottom: 1px solid var(--ww-border); cursor: pointer; }
.live-row:hover { background: var(--ww-surface-3); }
.live-ellipsis { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.live-dialogue { padding: 8px 10px; margin-bottom: 7px; background: var(--ww-surface); border: 1px solid var(--ww-border); }
.live-dialogue-text { font-family: var(--ww-serif); font-size: 13px; line-height: 1.75; margin-top: 4px; word-break: break-word; }
.live-log-row { display: flex; align-items: flex-start; gap: 6px; padding: 5px 0; border-bottom: 1px solid var(--ww-border); line-height: 1.5; }
</style>
