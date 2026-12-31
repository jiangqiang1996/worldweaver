<!-- 供应商表单弹窗：目录接入 / 自定义接入双模式，完整编辑协议、端点、密钥、模型与自定义请求头。 -->
<template>
  <n-modal
    :show="show"
    preset="card"
    style="width: min(880px, 94vw)"
    :title="isEdit ? `编辑供应商 · ${provider?.name}` : '添加供应商'"
    :mask-closable="!submitting"
    :closable="!submitting"
    :close-on-esc="!submitting"
    @update:show="(v: boolean) => $emit('update:show', v)"
  >
    <div class="provider-form-body">
      <div v-if="!isEdit" class="provider-source-row">
        <span class="provider-source-label">接入方式</span>
        <n-radio-group :value="source" size="small" @update:value="handleSourceChange">
          <n-radio-button value="catalog">官方目录预设</n-radio-button>
          <n-radio-button value="custom">自定义供应商</n-radio-button>
        </n-radio-group>
        <span v-if="source === 'custom'" class="ww-muted" style="font-size: 11.5px">
          任意 OpenAI 兼容 / Anthropic / Gemini 端点均可接入
        </span>
      </div>

      <div class="provider-form-layout" :class="{ 'with-catalog': source === 'catalog' && !isEdit }">
        <aside v-if="source === 'catalog' && !isEdit" class="provider-catalog-pane">
          <n-input v-model:value="catalogKeyword" size="small" clearable placeholder="搜索供应商" />
          <div class="provider-catalog-list">
            <button
              v-for="entry in filteredCatalog"
              :key="entry.id"
              type="button"
              class="provider-catalog-item"
              :class="{ active: selectedCatalogId === entry.id, added: configuredIds.includes(entry.id) }"
              :disabled="configuredIds.includes(entry.id)"
              @click="selectCatalog(entry)"
            >
              <span class="provider-catalog-name">{{ entry.name }}</span>
              <span class="provider-catalog-meta">
                <span>{{ entry.models.length }} 个预设模型</span>
                <span v-if="entry.keyOptional" class="ww-pill good">免密</span>
                <span v-if="configuredIds.includes(entry.id)" class="ww-pill">已添加</span>
              </span>
            </button>
            <p v-if="!filteredCatalog.length" class="ww-muted" style="font-size: 12px; text-align: center">无匹配供应商</p>
          </div>
        </aside>

        <div class="provider-form-detail">
          <div v-if="error" class="settings-note" style="border-left-color: var(--ww-danger)">{{ error }}</div>

          <div v-if="source === 'catalog' && !isEdit && !selectedCatalogId" class="provider-form-empty">
            请从左侧目录选择一个供应商，或切换到「自定义供应商」自行填写。
          </div>
          <n-form v-else label-placement="top" @submit.prevent>
            <div class="provider-form-grid">
              <n-form-item label="供应商标识">
                <n-input v-model:value="form.id" placeholder="deepseek / my-gateway"
                  :disabled="source === 'catalog' && !isEdit"
                  data-testid="provider-form-id" />
              </n-form-item>
              <n-form-item label="显示名称">
                <n-input v-model:value="form.name" placeholder="DeepSeek"
                  :disabled="source === 'catalog' && !isEdit"
                  data-testid="provider-form-name" />
              </n-form-item>
            </div>
            <n-form-item label="线协议">
              <n-select v-model:value="form.api" :options="apiOptions"
                :disabled="source === 'catalog' && !isEdit"
                data-testid="provider-form-api" />
            </n-form-item>
            <n-form-item label="API 端点（OpenAI 兼容根地址，如 https://api.deepseek.com/v1）">
              <n-input v-model:value="form.baseURL" placeholder="https://api.deepseek.com/v1"
                data-testid="provider-form-baseURL" />
            </n-form-item>
            <n-form-item :label="form.hasApiKey ? 'API Key（已安全保存，留空表示保持不变）' : 'API Key（本机免密端点可留空）'">
              <n-input v-model:value="form.apiKey" type="password" show-password-on="click"
                :placeholder="form.hasApiKey ? '••••••••（已配置）' : 'sk-... 或留空'"
                data-testid="provider-form-apiKey" />
            </n-form-item>
            <p v-if="catalogNote" class="ww-muted" style="font-size: 11.5px; margin: -6px 0 10px">{{ catalogNote }}</p>

            <div class="provider-form-subhead">
              <span>模型列表</span>
              <n-button size="tiny" @click="addModelRow">添加模型行</n-button>
            </div>
            <div v-for="(row, index) in form.models" :key="row.uid" class="provider-form-row">
              <n-input v-model:value="row.id" placeholder="模型 ID，如 deepseek-chat" data-testid="provider-form-model-id" />
              <n-input v-model:value="row.name" placeholder="显示名（可选）" style="max-width: 180px" />
              <n-button size="tiny" quaternary type="error" @click="form.models.splice(index, 1)">移除</n-button>
            </div>
            <p v-if="!form.models.length" class="ww-muted" style="font-size: 12px; margin: 0 0 8px">
              暂未添加模型，保存后可通过「添加模型」或「获取模型」补充。
            </p>

            <n-collapse style="margin-top: 12px">
              <n-collapse-item title="高级：自定义请求头">
                <div v-for="(row, index) in form.headers" :key="row.uid" class="provider-form-row">
                  <n-input v-model:value="row.key" placeholder="Header 名称" />
                  <n-input v-model:value="row.value" placeholder="Header 值" />
                  <n-button size="tiny" quaternary type="error" @click="form.headers.splice(index, 1)">移除</n-button>
                </div>
                <n-button size="tiny" @click="form.headers.push({ key: '', value: '', uid: nextUid() })">添加请求头</n-button>
                <p class="ww-muted" style="font-size: 11.5px; margin: 6px 0 0">
                  自定义请求头随供应商请求发送（如 OpenAI 兼容代理的鉴权头）。
                </p>
              </n-collapse-item>
            </n-collapse>
          </n-form>
        </div>
      </div>
    </div>

    <template #footer>
      <div class="ww-row" style="justify-content: flex-end">
        <n-button @click="$emit('update:show', false)">取消</n-button>
        <n-button type="primary" :loading="submitting" :disabled="!canSubmit"
          data-testid="provider-form-save" @click="submit">保存供应商</n-button>
      </div>
    </template>
  </n-modal>
</template>

<script setup lang="ts">
import { computed, reactive, ref, watch } from 'vue'
import {
  PROVIDER_APIS, PROVIDER_API_LABELS, PROVIDER_CATALOG,
  type CatalogProvider, type ProviderApi, type ProviderInput, type PublicProviderConfig
} from '../../../shared/provider'

interface Row { uid: number; id: string; name: string }
interface HeaderRow { uid: number; key: string; value: string }
let uid = 0
const nextUid = () => ++uid

const props = defineProps<{
  show: boolean
  provider: PublicProviderConfig | null
  configuredIds: string[]
  submitting: boolean
  error: string
}>()
const emit = defineEmits<{
  (e: 'update:show', value: boolean): void
  (e: 'save', value: ProviderInput): void
}>()

const isEdit = computed(() => !!props.provider)
const source = ref<'catalog' | 'custom'>('catalog')
const catalogKeyword = ref('')
const selectedCatalogId = ref<string | null>(null)
const form = reactive({
  id: '', name: '', api: 'openai-completions' as ProviderApi, baseURL: '',
  apiKey: '', hasApiKey: false, models: [] as Row[], headers: [] as HeaderRow[]
})

const apiOptions = PROVIDER_APIS.map(api => ({ label: PROVIDER_API_LABELS[api], value: api }))
const filteredCatalog = computed(() => {
  const q = catalogKeyword.value.trim().toLowerCase()
  return q ? PROVIDER_CATALOG.filter(c => `${c.id} ${c.name} ${c.baseURL}`.toLowerCase().includes(q)) : PROVIDER_CATALOG
})
const selectedCatalog = computed(() => PROVIDER_CATALOG.find(c => c.id === selectedCatalogId.value) ?? null)
const catalogNote = computed(() => selectedCatalog.value?.note ?? '')
const canSubmit = computed(() =>
  !!form.id.trim() && !!form.name.trim() && !!form.baseURL.trim() &&
  (!isEdit.value && source.value === 'catalog' ? !!selectedCatalog.value : true)
)

function resetForm() {
  catalogKeyword.value = ''
  source.value = 'catalog'
  selectedCatalogId.value = null
  const p = props.provider
  form.id = p?.id ?? ''
  form.name = p?.name ?? ''
  form.api = p?.api ?? 'openai-completions'
  form.baseURL = p?.baseURL ?? ''
  form.apiKey = ''
  form.hasApiKey = p?.hasApiKey ?? false
  form.models = (p?.models ?? []).map(m => ({ uid: nextUid(), id: m.id, name: m.name ?? '' }))
  form.headers = Object.entries(p?.headers ?? {}).map(([key, value]) => ({ uid: nextUid(), key, value }))
  if (p) {
    source.value = p.catalog ? 'catalog' : 'custom'
    selectedCatalogId.value = p.catalog ? p.id : null
  } else {
    const first = PROVIDER_CATALOG.find(c => !props.configuredIds.includes(c.id))
    if (first) selectCatalog(first)
  }
}
watch(() => props.show, (visible) => { if (visible) resetForm() }, { immediate: true })

function handleSourceChange(next: 'catalog' | 'custom') {
  source.value = next
  if (next === 'catalog') {
    const first = PROVIDER_CATALOG.find(c => !props.configuredIds.includes(c.id))
    if (first) selectCatalog(first)
  } else {
    selectedCatalogId.value = null
    form.id = ''
    form.name = ''
    form.api = 'openai-completions'
    form.baseURL = 'https://api.openai.com/v1'
    form.models = [{ uid: nextUid(), id: '', name: '' }]
  }
}

function selectCatalog(entry: CatalogProvider) {
  selectedCatalogId.value = entry.id
  form.id = entry.id
  form.name = entry.name
  form.api = entry.api
  form.baseURL = entry.baseURL
  form.models = entry.models.slice(0, 4).map(id => ({ uid: nextUid(), id, name: '' }))
}

function addModelRow() {
  form.models.push({ uid: nextUid(), id: '', name: '' })
}

function submit() {
  const headers: Record<string, string> = {}
  for (const row of form.headers) {
    if (row.key.trim()) headers[row.key.trim()] = row.value
  }
  emit('save', {
    id: form.id.trim(),
    name: form.name.trim(),
    api: form.api,
    baseURL: form.baseURL.trim(),
    ...(form.apiKey.trim() ? { apiKey: form.apiKey.trim() } : {}),
    enabled: props.provider?.enabled ?? true,
    models: form.models.filter(m => m.id.trim()).map(m => ({
      id: m.id.trim(), ...(m.name.trim() ? { name: m.name.trim() } : {})
    })),
    ...(Object.keys(headers).length ? { headers } : {}),
    ...(source.value === 'catalog' ? { catalog: true } : {})
  })
}
</script>

<style scoped>
.provider-form-body { display: grid; gap: 12px; }
.provider-source-row { display: flex; align-items: center; gap: 10px; flex-wrap: wrap; }
.provider-source-label { font-size: 12px; color: var(--ww-muted); }
.provider-form-layout { display: flex; gap: 16px; min-height: 340px; }
.provider-catalog-pane {
  width: 240px; flex: 0 0 240px; display: flex; flex-direction: column; gap: 8px;
  padding-right: 12px; border-right: 1px solid var(--ww-border);
}
.provider-catalog-list { flex: 1; overflow-y: auto; max-height: 420px; display: grid; gap: 4px; align-content: start; }
.provider-catalog-item {
  display: grid; gap: 3px; padding: 7px 9px; text-align: left;
  border: 1px solid transparent; border-radius: 3px; background: transparent; cursor: pointer;
}
.provider-catalog-item:hover:not(:disabled) { background: var(--ww-surface-2); }
.provider-catalog-item.active { border-color: var(--ww-accent); background: var(--ww-accent-soft); }
.provider-catalog-item.added { opacity: .5; cursor: not-allowed; }
.provider-catalog-name { font-size: 12.5px; font-weight: 600; color: var(--ww-text); }
.provider-catalog-meta { display: flex; gap: 6px; align-items: center; font-size: 10.5px; color: var(--ww-muted); }
.provider-form-detail { flex: 1; min-width: 0; }
.provider-form-empty { padding: 60px 20px; text-align: center; color: var(--ww-muted); font-size: 13px; }
.provider-form-grid { display: grid; grid-template-columns: 1fr 1fr; gap: 12px; }
.provider-form-subhead { display: flex; align-items: center; justify-content: space-between; margin: 8px 0 6px; font-size: 12px; font-weight: 600; }
.provider-form-row { display: flex; gap: 8px; align-items: center; margin-bottom: 6px; }
.provider-form-row > :first-child { flex: 1; }
@media (max-width: 700px) {
  .provider-catalog-pane { width: 150px; flex-basis: 150px; }
  .provider-form-grid { grid-template-columns: 1fr; }
}
</style>
