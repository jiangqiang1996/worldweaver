<!-- 对话面板表头（对齐 ink-mind ChatPanelHeader）：收起、标题、代理选择、历史与新会话动作。 -->
<template>
  <header class="ww-chat-panel-head">
    <div style="min-width: 0; display: flex; align-items: center; gap: 8px">
      <span class="ww-seal">{{ scope === 'global' ? '全' : '谕' }}</span>
      <span class="ww-serif" style="font-size: 14px; font-weight: 600; white-space: nowrap">{{ title }}</span>
      <span v-if="busy" class="ww-chat-busy">生成中</span>
    </div>
    <div class="ww-row" style="gap: 4px; flex-shrink: 0">
      <n-select v-if="allowAgentSwitch" :value="scope" size="tiny" :options="agentOptions" :disabled="busy"
        style="width: 126px" aria-label="切换代理" @update:value="(v: string) => emit('switch-agent', v as 'global' | 'project')" />
      <span v-else class="ww-pill">{{ scope === 'global' ? '全局代理' : '项目代理' }}</span>
      <n-button size="tiny" quaternary :disabled="busy" data-testid="chat-history-toggle"
        @click="emit('toggle-history')">历史</n-button>
      <n-button size="tiny" quaternary :disabled="busy" title="新会话" @click="emit('new-session')">新会话</n-button>
      <n-button v-if="closable" size="tiny" quaternary aria-label="收起助手" @click="emit('close')">收起</n-button>
    </div>
  </header>
</template>

<script setup lang="ts">
withDefaults(defineProps<{ scope: 'global' | 'project'; title: string; busy: boolean; closable?: boolean; allowAgentSwitch?: boolean }>(), {
  closable: false, allowAgentSwitch: false
})
const emit = defineEmits<{ 'switch-agent': [scope: 'global' | 'project']; 'toggle-history': []; 'new-session': []; close: [] }>()
const agentOptions = [
  { label: '世界织者助手', value: 'global' },
  { label: '朱笔神谕', value: 'project' }
]
</script>

<style scoped>
.ww-chat-panel-head { flex: 0 0 auto; }
</style>
