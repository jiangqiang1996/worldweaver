<!-- 设置侧栏：分组导航 + 即时过滤 + 版本落款（参考 ink-mind 的 SettingsNav 布局）。 -->
<template>
  <nav class="ww-settings-nav" data-testid="settings-nav">
    <div class="ww-settings-nav-filter">
      <n-input
        v-model:value="filterQuery"
        size="small"
        clearable
        placeholder="检索设置项"
        aria-label="检索设置项"
        data-testid="settings-nav-filter"
      >
        <template #prefix><n-icon :component="SearchOutline" /></template>
      </n-input>
    </div>
    <div class="ww-settings-nav-scroll">
      <p v-if="hasFilter && visibleGroups.length === 0" class="ww-settings-nav-empty">未找到匹配的设置项</p>
      <div v-for="group in visibleGroups" :key="group.id" class="ww-settings-nav-group">
        <div class="ww-settings-nav-group-title">{{ group.title }}</div>
        <button
          v-for="item in group.items"
          :key="item.id"
          type="button"
          class="ww-settings-nav-item"
          :class="{ active: item.id === activeTab }"
          :aria-current="item.id === activeTab ? 'page' : undefined"
          :data-testid="`settings-nav-${item.id}`"
          @click="$emit('update:activeTab', item.id)"
        >
          <n-icon :component="panelIcons[item.id]" :size="16" aria-hidden="true" />
          <span>{{ item.label }}</span>
        </button>
      </div>
    </div>
    <div class="ww-settings-nav-footer">WorldWeaver v{{ version }}</div>
  </nav>
</template>

<script setup lang="ts">
import { computed, ref } from 'vue'
import { SearchOutline, ServerOutline, OptionsOutline, LinkOutline, FolderOutline, ColorPaletteOutline } from '@vicons/ionicons5'
import pkg from '../../../../package.json'

export type SettingsPanel = 'providers' | 'binding' | 'mcp' | 'workspace' | 'appearance'

interface NavItem { id: SettingsPanel; label: string }
interface NavGroup { id: string; title: string; items: NavItem[] }

const panelIcons = {
  providers: ServerOutline,
  binding: OptionsOutline,
  mcp: LinkOutline,
  workspace: FolderOutline,
  appearance: ColorPaletteOutline
} as const

const NAV_GROUPS: Array<{ id: string; title: string; items: NavItem[] }> = [
  { id: 'models', title: '模型与接入', items: [
    { id: 'providers', label: '供应商与模型' },
    { id: 'binding', label: '默认模型' },
    { id: 'mcp', label: 'MCP 服务' }
  ] },
  { id: 'general', title: '通用', items: [
    { id: 'workspace', label: '工作空间' },
    { id: 'appearance', label: '外观与关于' }
  ] }
]

const version = pkg.version
const filterQuery = ref('')
const normalized = computed(() => filterQuery.value.trim().toLowerCase())
const hasFilter = computed(() => normalized.value.length > 0)
const visibleGroups = computed<NavGroup[]>(() => {
  if (!hasFilter.value) return NAV_GROUPS
  const needle = normalized.value
  return NAV_GROUPS
    .map(group => ({ ...group, items: group.items.filter(item => item.label.toLowerCase().includes(needle)) }))
    .filter(group => group.items.length > 0)
})

defineProps<{ activeTab: SettingsPanel }>()
defineEmits<{ (e: 'update:activeTab', value: SettingsPanel): void }>()
</script>

<style scoped>
.ww-settings-nav {
  width: 224px;
  flex: 0 0 224px;
  display: flex;
  flex-direction: column;
  overflow: hidden;
  background: var(--ww-surface-2);
  border-right: 1px solid var(--ww-border);
}
.ww-settings-nav-filter { flex: 0 0 auto; margin: 12px 12px 0; }
.ww-settings-nav-scroll { flex: 1 1 auto; min-height: 0; overflow-y: auto; padding-bottom: 12px; }
.ww-settings-nav-empty { margin: 16px; text-align: center; color: var(--ww-muted); font-size: 12px; }
.ww-settings-nav-footer {
  flex: 0 0 auto; padding: 8px 16px; border-top: 1px solid var(--ww-border);
  color: var(--ww-muted); font-size: 11px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
}
.ww-settings-nav-group { display: grid; }
.ww-settings-nav-group + .ww-settings-nav-group { margin-top: 10px; }
.ww-settings-nav-group-title {
  position: sticky; top: 0; z-index: 1;
  background: var(--ww-surface-2);
  padding: 6px 16px 4px;
  color: var(--ww-muted); font-size: 10.5px; font-weight: 600; letter-spacing: .12em;
}
.ww-settings-nav-item {
  display: flex; align-items: center; gap: 9px;
  margin: 1px 6px; padding: 7px 12px;
  border: none; border-radius: 3px; background: transparent;
  color: var(--ww-muted); font-size: 12.5px; text-align: left; cursor: pointer;
  transition: background-color .15s ease, color .15s ease;
}
.ww-settings-nav-item:hover { background: var(--ww-surface-3); color: var(--ww-text); }
.ww-settings-nav-item.active {
  background: var(--ww-accent-soft); color: var(--ww-accent); font-weight: 600;
}
@media (max-width: 780px) {
  .ww-settings-nav { width: 180px; flex-basis: 180px; }
}
@media (max-width: 600px) {
  .ww-settings-layout { flex-direction: column; }
  .ww-settings-nav { width: 100%; flex: 0 0 auto; border-right: none; border-bottom: 1px solid var(--ww-border); }
  .ww-settings-nav-scroll { display: flex; gap: 4px; overflow-x: auto; padding: 6px 12px; }
  .ww-settings-nav-group { display: contents; }
  .ww-settings-nav-group-title { display: none; }
  .ww-settings-nav-item { white-space: nowrap; margin: 0; flex: 0 0 auto; }
}
</style>
