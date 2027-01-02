<!-- 上下文用量条（对齐 ink-mind ContextUsage）：展示累计 token 与可压缩提示。 -->
<template>
  <div class="ww-context-usage" :title="`累计 ${usage.totalTokens} tokens，最近一轮 ${usage.lastTokens} tokens`">
    <span class="ww-muted" style="font-size: 11px">上下文</span>
    <span class="ww-context-bar"><span class="ww-context-fill" :style="{ width: `${ratio}%` }" /></span>
    <span class="ww-num" style="font-size: 10.5px">{{ usage.totalTokens }} tok</span>
    <n-button v-if="compressible" size="tiny" quaternary title="开启新会话以压缩上下文" @click="emit('compress')">压缩</n-button>
  </div>
</template>

<script setup lang="ts">
import { computed } from 'vue'
import type { AssistantContextUsage } from '../../../main/agent/assistant'

const props = withDefaults(defineProps<{ usage: AssistantContextUsage; compressible?: boolean }>(), { compressible: false })
const emit = defineEmits<{ compress: [] }>()
const ratio = computed(() => Math.min(100, Math.round(props.usage.totalTokens / 128_000 * 100)))
</script>

<style scoped>
.ww-context-usage { display: flex; align-items: center; gap: 8px; min-width: 0; }
.ww-context-bar { flex: 1; min-width: 40px; height: 4px; background: var(--ww-border); border-radius: 2px; overflow: hidden; }
.ww-context-fill { display: block; height: 100%; background: var(--ww-gold); }
</style>
