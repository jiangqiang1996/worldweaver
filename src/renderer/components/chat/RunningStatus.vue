<!-- 本轮运行指示（对齐 ink-mind RunningStatus）：自持时钟，展示「思考中，用时 N 秒 ···」与分隔线。 -->
<template>
  <div class="ww-turn-status" :data-holding="holding || undefined" :aria-hidden="holding || undefined">
    <span v-if="!holding" class="ww-visually-hidden" role="status" aria-live="polite">思考中</span>
    <span class="ww-turn-status-divider" :data-visible="divider || undefined" aria-hidden="true" />
    <span class="ww-turn-status-content">
      <span class="ww-turn-status-icon" aria-hidden="true">
        <svg viewBox="0 0 16 16" fill="none" width="100%" height="100%">
          <path d="M8.844 13.742C8.967 12.328 8.45 10.4 8.45 9.65C8.45 8.94 8.88 8.43 9.6 8.43C11.285 8.43 12.106 8.281 12.685 8.104C13.71 7.791 14.585 6.768 15.055 5.945C15.137 5.803 14.99 5.641 14.829 5.671C13.829 5.86 12.828 5.376 11.827 4.978C10.659 4.514 9.491 4.707 8.935 4.876C8.805 4.915 8.658 4.819 8.636 4.686C8.468 3.643 7.405 2.615 5.498 2.238C4.54 2.048 3.748 1.574 3.347 1.202C3.252 1.113 3.088 1.125 3.03 1.242C2.628 2.059 2.168 3.82 5.248 6.115C5.82 6.494 6.31 6.785 6.574 7.637C6.72 8.104 6.157 9.168 6.061 9.368C5.157 11.27 5.089 12.19 4.926 13.742" stroke="currentColor" stroke-width="1" stroke-linecap="round" stroke-linejoin="round" />
        </svg>
      </span>
      <span class="ww-shimmer">{{ label }}</span>
    </span>
  </div>
</template>

<script setup lang="ts">
import { computed, onUnmounted, ref, watch } from 'vue'

const props = withDefaults(defineProps<{
  startTime?: number | null
  paused?: boolean
  holding?: boolean
  divider?: boolean
}>(), { startTime: null, paused: false, holding: false, divider: false })

const now = ref(Date.now())
let timer: ReturnType<typeof setInterval> | null = null
function stopClock() { if (timer) { clearInterval(timer); timer = null } }
watch(() => [props.startTime, props.paused, props.holding] as const, ([startTime, paused, holding]) => {
  stopClock()
  if (startTime === null || startTime === undefined || paused || holding) return
  now.value = Date.now()
  timer = setInterval(() => { now.value = Date.now() }, 1000)
}, { immediate: true })
onUnmounted(stopClock)

function formatDuration(ms: number): string {
  const total = Math.floor(ms / 1000)
  const m = Math.floor(total / 60)
  const s = total % 60
  return m ? `${m} 分 ${String(s).padStart(2, '0')} 秒` : `${Math.max(1, s)} 秒`
}
const label = computed(() => props.startTime === null || props.startTime === undefined
  ? '思考中'
  : `思考中，用时 ${formatDuration(Math.max(1000, now.value - props.startTime))} ···`)
</script>

<style scoped>
.ww-turn-status { padding: 6px 10px; color: var(--ww-accent); font-size: 11.5px; }
.ww-turn-status-divider { display: block; height: 1px; margin-bottom: 6px; background: var(--ww-border); visibility: hidden; }
.ww-turn-status-divider[data-visible] { visibility: visible; }
.ww-turn-status-content { display: flex; align-items: center; gap: 6px; }
.ww-turn-status-icon { width: 13px; height: 13px; flex: 0 0 auto; }
.ww-visually-hidden { position: absolute; width: 1px; height: 1px; overflow: hidden; clip: rect(0, 0, 0, 0); }
.ww-shimmer { animation: ww-shimmer 2s ease-in-out infinite; }
@keyframes ww-shimmer { 0%, 100% { opacity: .55 } 50% { opacity: 1 } }
</style>
