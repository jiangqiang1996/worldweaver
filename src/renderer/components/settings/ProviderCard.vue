<!-- 单个供应商卡片：身份、凭据状态、模型清单、模型发现与连接测试（参考 ink-mind 的 ProviderCard）。 -->
<template>
  <div class="provider-card" :class="{ disabled: !provider.enabled }" :data-testid="`provider-card-${provider.id}`">
    <div class="provider-card-head">
      <div class="provider-card-title-row">
        <span class="provider-card-name">{{ provider.name }}</span>
        <span class="ww-pill">{{ provider.catalog ? '目录预设' : '自定义' }}</span>
        <span class="ww-pill" :class="provider.hasApiKey ? 'good' : 'warn'">
          {{ provider.hasApiKey ? '密钥已加密' : '无密钥' }}
        </span>
        <span v-if="!provider.enabled" class="ww-pill bad">已停用</span>
      </div>
      <n-switch :value="provider.enabled" size="small" :data-testid="`provider-enabled-${provider.id}`"
        @update:value="(v: boolean) => $emit('toggle-enabled', v)" />
    </div>

    <div class="provider-card-meta">
      <span>标识 <code class="ww-mono">{{ provider.id }}</code></span>
      <span>协议 <code class="ww-mono">{{ provider.api }}</code></span>
      <span>端点 <code class="ww-mono provider-endpoint">{{ provider.baseURL }}</code></span>
    </div>

    <div class="provider-models">
      <div v-if="provider.models.length === 0" class="provider-models-empty">
        尚未添加模型，可手动添加或从远端获取模型清单。
      </div>
      <div v-for="model in provider.models" :key="model.id" class="provider-model-row">
        <div class="provider-model-info">
          <span class="ww-mono provider-model-id">{{ model.id }}</span>
          <span v-if="(model.label || model.name) && (model.label || model.name) !== model.id" class="ww-muted">
            {{ model.label || model.name }}
          </span>
          <span v-if="model.api" class="ww-pill">{{ model.api }}</span>
          <span v-if="model.reasoningEfforts" class="ww-pill good">思考档位</span>
          <span v-if="model.contextWindow" class="ww-muted ww-num" style="font-size: 10.5px">
            上下文 {{ model.contextWindow }}
          </span>
          <span v-if="model.maxTokens" class="ww-muted ww-num" style="font-size: 10.5px">
            输出 {{ model.maxTokens }}
          </span>
        </div>
        <div class="provider-model-actions">
          <span v-if="defaultModelId === modelRef(provider.id, model.id)" class="ww-pill good">默认</span>
          <n-button v-else size="tiny" quaternary :disabled="!provider.enabled"
            @click="$emit('set-default', modelRef(provider.id, model.id))">设为默认</n-button>
          <n-button size="tiny" quaternary @click="$emit('edit-model', model)">编辑</n-button>
          <n-button size="tiny" quaternary type="error" @click="$emit('remove-model', model.id)">移除</n-button>
        </div>
      </div>
    </div>

    <div v-if="discoveredModels.length" class="provider-discovered">
      <div class="ww-between" style="flex-wrap: wrap; gap: 6px">
        <span>发现 {{ discoveredModels.length }} 个模型（勾选后批量加入）</span>
        <div class="ww-row" style="gap: 6px">
          <n-button size="tiny" quaternary @click="selectAll">全选</n-button>
          <n-button size="tiny" quaternary @click="selectNone">清空</n-button>
          <n-button size="tiny" type="primary" @click="$emit('add-discovered', selectedDiscovered)">
            添加所选（{{ selectedDiscovered.length }}）
          </n-button>
        </div>
      </div>
      <div class="provider-discovered-list">
        <n-checkbox-group v-model:value="selectedDiscovered" class="provider-discovered-group">
          <n-checkbox v-for="m in discoveredModels" :key="m.id" :value="m.id">
            <span class="ww-mono">{{ m.id }}</span>
            <span v-if="m.contextWindow" class="ww-muted" style="font-size: 10.5px; margin-left: 6px">
              {{ m.contextWindow }} 上下文
            </span>
            <span v-if="m.reasoningEfforts" class="ww-pill good" style="margin-left: 6px">思考</span>
          </n-checkbox>
        </n-checkbox-group>
      </div>
    </div>
    <div v-if="discoverError" class="provider-inline-note error">{{ discoverError }}</div>
    <div v-if="testResult" class="provider-inline-note" :class="testResult.ok ? 'ok' : 'error'">
      {{ testResult.message }}
      <span v-if="testResult.models.length"> · 可用模型：{{ testResult.models.join('、') }}</span>
    </div>

    <div class="provider-card-actions">
      <n-button size="small" @click="$emit('add-model')">添加模型</n-button>
      <n-button size="small" :loading="discovering" @click="$emit('discover')">获取模型</n-button>
      <n-button size="small" :loading="testing" @click="$emit('test')">测试连接</n-button>
      <n-button size="small" @click="$emit('edit')">编辑供应商</n-button>
      <n-button size="small" quaternary type="error" @click="$emit('delete')">删除</n-button>
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { modelRef, PROVIDER_API_LABELS, type PublicProviderConfig, type ProviderModel } from '../../../shared/provider'

const props = defineProps<{
  provider: PublicProviderConfig
  defaultModelId: string | null
  discovering: boolean
  testing: boolean
  discoveredModels: ProviderModel[]
  discoverError: string
  testResult: { ok: boolean; message: string; models: string[] } | null
}>()

defineEmits<{
  (e: 'edit'): void
  (e: 'delete'): void
  (e: 'discover'): void
  (e: 'test'): void
  (e: 'add-model'): void
  (e: 'edit-model', model: ProviderModel): void
  (e: 'remove-model', modelId: string): void
  (e: 'set-default', ref: string): void
  (e: 'toggle-enabled', enabled: boolean): void
  (e: 'add-discovered', modelIds: string[]): void
}>()

const selectedDiscovered = ref<string[]>([])
watch(() => props.discoveredModels, (models) => {
  const existing = new Set(props.provider.models.map(m => m.id))
  selectedDiscovered.value = models.filter(m => !existing.has(m.id)).map(m => m.id)
}, { immediate: true })
function selectAll() { selectedDiscovered.value = props.discoveredModels.map(m => m.id) }
function selectNone() { selectedDiscovered.value = [] }
const apiLabel = computed(() => PROVIDER_API_LABELS[props.provider.api] ?? props.provider.api)
</script>

<style scoped>
.provider-card {
  padding: 14px 16px; border: 1px solid var(--ww-border); border-radius: 3px;
  background: var(--ww-surface); display: grid; gap: 10px;
}
.provider-card.disabled { opacity: .65; }
.provider-card-head { display: flex; align-items: center; justify-content: space-between; gap: 10px; }
.provider-card-title-row { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
.provider-card-name { font-family: var(--ww-serif); font-size: 15.5px; font-weight: 600; }
.provider-card-meta { display: flex; gap: 6px 16px; flex-wrap: wrap; font-size: 11.5px; color: var(--ww-muted); }
.provider-endpoint { word-break: break-all; }
.provider-models { border-top: 1px solid var(--ww-border); border-bottom: 1px solid var(--ww-border); }
.provider-models-empty { padding: 10px 0; font-size: 12px; color: var(--ww-muted); }
.provider-model-row {
  display: flex; align-items: center; justify-content: space-between; gap: 10px;
  padding: 7px 0; border-top: 1px dashed var(--ww-border);
}
.provider-model-row:first-child { border-top: none; }
.provider-model-info { display: flex; align-items: baseline; gap: 8px; min-width: 0; flex-wrap: wrap; }
.provider-model-id { font-size: 12.5px; word-break: break-all; }
.provider-model-actions { display: flex; align-items: center; gap: 6px; flex-shrink: 0; }
.provider-discovered { display: grid; gap: 8px; padding: 10px; background: var(--ww-surface-2); border: 1px solid var(--ww-border); }
.provider-discovered-list { max-height: 160px; overflow-y: auto; }
.provider-discovered-group { display: flex; flex-direction: column; gap: 6px; }
.provider-inline-note {
  padding: 7px 10px; border-left: 2px solid var(--ww-gold); background: var(--ww-gold-soft);
  font-size: 12px; color: var(--ww-muted);
}
.provider-inline-note.ok { border-left-color: var(--ww-pine); }
.provider-inline-note.error { border-left-color: var(--ww-danger); }
.provider-card-actions { display: flex; gap: 8px; flex-wrap: wrap; }
</style>
