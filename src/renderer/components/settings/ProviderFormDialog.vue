<!-- 供应商表单弹窗：对齐 ink-mind 目录接入 / 自定义接入双模式 + 高级字段行编辑 + 高级 JSON。
     目录全量由主进程从 pi-ai 内置目录下发；已添加条目禁用并标注，目录条目的协议/端点/模型由目录提供。 -->
<template>
  <n-modal
    :show="show"
    preset="card"
    :style="{ width: showCatalogPane ? 'min(1080px, 96vw)' : 'min(880px, 94vw)' }"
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
          <n-radio-button value="catalog" data-testid="provider-source-catalog">官方目录接入</n-radio-button>
          <n-radio-button value="custom" data-testid="provider-source-custom">自定义接入</n-radio-button>
        </n-radio-group>
        <span v-if="source === 'custom'" class="ww-muted" style="font-size: 11.5px">
          任意 OpenAI 兼容 / Responses / Anthropic / Gemini 端点均可接入
        </span>
      </div>

      <div class="provider-form-layout" :class="{ 'with-catalog': showCatalogPane }">
        <aside v-if="showCatalogPane" class="provider-catalog-pane">
          <div class="ww-between" style="margin-bottom: 6px">
            <span class="ww-kicker">官方目录</span>
            <span class="ww-muted" style="font-size: 10.5px">{{ filteredCatalog.length }} 项</span>
          </div>
          <n-input v-model:value="catalogKeyword" size="small" clearable placeholder="搜索供应商" />
          <div class="provider-catalog-list">
            <button
              v-for="entry in filteredCatalog"
              :key="entry.id"
              type="button"
              class="provider-catalog-item"
              :class="{ active: selectedCatalogId === entry.id, added: configuredIds.includes(entry.id) }"
              :disabled="configuredIds.includes(entry.id)"
              :aria-pressed="selectedCatalogId === entry.id"
              @click="selectCatalog(entry)"
            >
              <span class="provider-catalog-name">{{ entry.name }}</span>
              <span class="provider-catalog-meta">
                <span>{{ entry.modelCount }} 模型</span>
                <span v-if="entry.keyOptional" class="ww-pill good">免密</span>
                <span v-if="entry.requiresBaseUrl" class="ww-pill warn">需端点</span>
                <span v-if="entry.envFields.length" class="ww-pill">{{ entry.envFields.length }} 环境值</span>
                <span v-if="configuredIds.includes(entry.id)" class="ww-pill">已添加</span>
              </span>
            </button>
            <p v-if="!filteredCatalog.length" class="ww-muted" style="font-size: 12px; text-align: center">无匹配供应商</p>
          </div>
        </aside>

        <div class="provider-form-detail">
          <div v-if="error" class="settings-note" style="border-left-color: var(--ww-danger)">{{ error }}</div>
          <div v-if="localError" class="settings-note" style="border-left-color: var(--ww-danger)">{{ localError }}</div>

          <div v-if="catalogEmpty" class="provider-form-empty">
            请从左侧目录选择一个供应商，或切换到「自定义接入」自行填写。
          </div>
          <n-form v-else label-placement="top" @submit.prevent>
            <!-- 目录条目身份块 -->
            <div v-if="catalogMode" class="provider-identity">
              <span class="provider-identity-name">{{ form.name || selectedCatalog?.name }}</span>
              <span class="ww-pill good">官方目录</span>
              <span v-if="selectedCatalog?.keyOptional" class="ww-pill">可免密</span>
              <span v-if="selectedCatalog?.requiresBaseUrl" class="ww-pill warn">需自定义端点</span>
              <span class="ww-muted" style="font-size: 11px">
                标识 <code class="ww-mono">{{ form.id }}</code> · {{ selectedCatalog?.modelCount ?? 0 }} 个目录模型
              </span>
              <a v-if="selectedCatalog?.helpUrl" :href="selectedCatalog.helpUrl" target="_blank" rel="noopener">获取密钥 ↗</a>
            </div>

            <div class="provider-form-grid">
              <n-form-item label="供应商标识">
                <n-input v-model:value="form.id" placeholder="deepseek / my-gateway"
                  :disabled="catalogMode && !isEdit"
                  data-testid="provider-form-id" />
              </n-form-item>
              <n-form-item label="显示名称">
                <n-input v-model:value="form.name" placeholder="DeepSeek"
                  :disabled="catalogMode && !isEdit"
                  data-testid="provider-form-name" />
              </n-form-item>
            </div>
            <n-form-item label="线协议">
              <n-select v-model:value="form.api" :options="apiOptions"
                :disabled="catalogMode && !isEdit && !selectedCatalog?.requiresBaseUrl"
                data-testid="provider-form-api" />
            </n-form-item>
            <n-form-item label="API 端点（OpenAI 兼容根地址，如 https://api.deepseek.com/v1）">
              <n-input v-model:value="form.baseURL" placeholder="https://api.deepseek.com/v1"
                data-testid="provider-form-baseURL" />
              <p v-if="catalogMode && !selectedCatalog?.requiresBaseUrl" class="ww-muted" style="font-size: 11px; margin: 4px 0 0">
                目录自带的官方端点；如需自定义代理请直接修改。
              </p>
            </n-form-item>
            <n-form-item :label="form.hasApiKey ? 'API Key（已安全保存，留空表示保持不变）' : 'API Key（本机免密端点可留空）'">
              <ApiKeyInput v-model="form.apiKey" :has-key="form.hasApiKey"
                @clear="form.clearApiKey = true" />
            </n-form-item>
            <p v-if="catalogNote" class="ww-muted" style="font-size: 11.5px; margin: -6px 0 10px">{{ catalogNote }}</p>

            <!-- 目录附加环境值 -->
            <div v-if="catalogMode && envRows.length" class="advanced-section">
              <div class="advanced-label">附加环境值（非密钥，按环境变量名解析）</div>
              <div v-for="(row, index) in envRows" :key="row.uid" class="provider-form-row">
                <n-input v-model:value="row.key" placeholder="环境变量名" class="ww-mono" />
                <n-input v-model:value="row.value" placeholder="值" class="ww-mono" />
                <n-button size="tiny" quaternary type="error" @click="envRows.splice(index, 1)">移除</n-button>
              </div>
              <n-button size="tiny" @click="envRows.push({ key: '', value: '', uid: nextUid() })">添加环境值</n-button>
            </div>

            <!-- 模型列表（目录模式由目录提供只读预设；自定义模式手工行编辑） -->
            <div v-if="!catalogMode" class="provider-form-subhead">
              <span>模型列表</span>
              <n-button size="tiny" @click="addModelRow">添加模型行</n-button>
            </div>
            <template v-if="!catalogMode">
              <div v-for="(row, index) in form.models" :key="row.uid" class="provider-form-row">
                <n-input v-model:value="row.id" placeholder="模型 ID，如 deepseek-chat" data-testid="provider-form-model-id" />
                <n-input v-model:value="row.name" placeholder="显示名（可选）" style="max-width: 180px" />
                <n-button size="tiny" quaternary type="error" @click="form.models.splice(index, 1)">移除</n-button>
              </div>
              <p v-if="!form.models.length" class="ww-muted" style="font-size: 12px; margin: 0 0 8px">
                暂未添加模型，保存后可通过「添加模型」或「获取模型」补充。
              </p>
            </template>
            <div v-else class="ww-muted" style="font-size: 11.5px; margin: 4px 0 10px">
              保存后目录模型自动载入；可逐条编辑高级能力与容量，或从远端重新获取模型清单。
            </div>

            <n-collapse v-if="!catalogMode" style="margin-top: 12px">
              <n-collapse-item title="高级：请求头 / 容量覆盖 / 兼容配置">
                <div class="advanced-section">
                  <div class="advanced-label">自定义请求头</div>
                  <div v-for="(row, index) in headerRows" :key="row.uid" class="provider-form-row">
                    <n-input v-model:value="row.key" placeholder="Header 名称" class="ww-mono" />
                    <n-input v-model:value="row.value" placeholder="Header 值" class="ww-mono" />
                    <n-button size="tiny" quaternary type="error" @click="headerRows.splice(index, 1)">移除</n-button>
                  </div>
                  <n-button size="tiny" @click="headerRows.push({ key: '', value: '', uid: nextUid() })">添加请求头</n-button>
                </div>
                <div class="advanced-section">
                  <div class="advanced-label">模型容量覆盖（模型 ID / 上下文窗口 / 最大输出）</div>
                  <div v-for="(row, index) in overrideRows" :key="row.uid" class="provider-form-row">
                    <n-input v-model:value="row.modelId" placeholder="模型 ID" class="ww-mono" />
                    <n-input v-model:value="row.contextWindow" placeholder="上下文窗口" class="ww-mono" />
                    <n-input v-model:value="row.maxTokens" placeholder="最大输出" class="ww-mono" />
                    <n-button size="tiny" quaternary type="error" @click="overrideRows.splice(index, 1)">移除</n-button>
                  </div>
                  <n-button size="tiny" @click="overrideRows.push({ modelId: '', contextWindow: '', maxTokens: '', uid: nextUid() })">添加覆盖</n-button>
                </div>
                <div class="advanced-section">
                  <div class="advanced-label">兼容配置 JSON（如 thinkingFormat）</div>
                  <n-input v-model:value="compatText" type="textarea" :autosize="{ minRows: 3, maxRows: 8 }"
                    placeholder='{"thinkingFormat":"openai"}' class="ww-mono" />
                </div>
              </n-collapse-item>
            </n-collapse>
          </n-form>
        </div>
      </div>
    </div>

    <template #footer>
      <div class="ww-row" style="justify-content: flex-end">
        <n-button :disabled="submitting" @click="$emit('update:show', false)">取消</n-button>
        <n-button type="primary" :loading="submitting" :disabled="!canSubmit"
          data-testid="provider-form-save" @click="submit">保存供应商</n-button>
      </div>
    </template>
  </n-modal>
</template>

<script setup lang="ts">
import { computed, reactive, ref, watch } from 'vue'
import {
  PROVIDER_APIS, PROVIDER_API_LABELS,
  type CatalogProviderOption, type ProviderApi, type ProviderInput, type PublicProviderConfig
} from '../../../shared/provider'
import {
  headerRowsFrom, overrideRowsFrom, validateHeaderRows, headersFromRows,
  validateOverrideRows, overridesFromRows, parseAdvancedJson, keyValueRowsFrom,
  validateKeyValueRows, keyValueFromRows, type HeaderRow, type OverrideRow
} from '../../../shared/provider-advanced'
import ApiKeyInput from './ApiKeyInput.vue'

interface ModelRow { uid: number; id: string; name: string }
interface UidHeaderRow extends HeaderRow { uid: number }
interface UidOverrideRow extends OverrideRow { uid: number }
let uid = 0
const nextUid = () => ++uid
const withUids = <T,>(rows: T[]): Array<T & { uid: number }> => rows.map(r => ({ ...r, uid: nextUid() }))

const props = defineProps<{
  show: boolean
  provider: PublicProviderConfig | null
  configuredIds: string[]
  catalogOptions: readonly CatalogProviderOption[]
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
const localError = ref('')
const form = reactive({
  id: '', name: '', api: 'openai-completions' as ProviderApi, baseURL: '',
  apiKey: '', hasApiKey: false, clearApiKey: false, models: [] as ModelRow[]
})
const envRows = ref<UidHeaderRow[]>([])
const headerRows = ref<UidHeaderRow[]>([])
const overrideRows = ref<UidOverrideRow[]>([])
const compatText = ref('')

const apiOptions = PROVIDER_APIS.map(api => ({ label: PROVIDER_API_LABELS[api], value: api }))
const catalogMode = computed(() => isEdit.value ? props.provider?.catalog === true : source.value === 'catalog')
const showCatalogPane = computed(() => !isEdit.value && source.value === 'catalog')
const filteredCatalog = computed(() => {
  const q = catalogKeyword.value.trim().toLowerCase()
  return q
    ? props.catalogOptions.filter(c => `${c.id} ${c.name} ${c.baseUrl ?? ''}`.toLowerCase().includes(q))
    : props.catalogOptions
})
const selectedCatalog = computed(() => props.catalogOptions.find(c => c.id === selectedCatalogId.value) ?? null)
const catalogNote = computed(() => selectedCatalog.value && !selectedCatalog.value.keyOptional
  ? '目录条目需填写 API Key（或已通过本机凭据链配置）。' : selectedCatalog.value?.keyOptional ? '该目录支持免密/环境凭据，API Key 可留空。' : '')
const catalogEmpty = computed(() => showCatalogPane.value && !selectedCatalog.value)
const canSubmit = computed(() =>
  !!form.id.trim() && !!form.name.trim() && !!form.baseURL.trim() && !catalogEmpty.value
)

function resetForm() {
  localError.value = ''
  catalogKeyword.value = ''
  source.value = 'catalog'
  selectedCatalogId.value = null
  envRows.value = []
  headerRows.value = []
  overrideRows.value = []
  compatText.value = ''
  const p = props.provider
  form.id = p?.id ?? ''
  form.name = p?.name ?? ''
  form.api = p?.api ?? 'openai-completions'
  form.baseURL = p?.baseURL ?? ''
  form.apiKey = ''
  form.hasApiKey = p?.hasApiKey ?? false
  form.clearApiKey = false
  form.models = (p?.models ?? []).map(m => ({ uid: nextUid(), id: m.id, name: m.name ?? '' }))
  envRows.value = withUids(keyValueRowsFrom(p?.env))
  headerRows.value = withUids(headerRowsFrom(p?.headers))
  overrideRows.value = withUids(overrideRowsFrom(p?.modelOverrides))
  compatText.value = p?.compat && Object.keys(p.compat).length ? JSON.stringify(p.compat, null, 2) : ''
  if (p) {
    source.value = p.catalog ? 'catalog' : 'custom'
    selectedCatalogId.value = p.catalog ? p.id : null
  } else {
    const first = props.catalogOptions.find(c => !props.configuredIds.includes(c.id))
    if (first) selectCatalog(first)
  }
}
watch(() => props.show, (visible) => { if (visible) resetForm() }, { immediate: true })

function handleSourceChange(next: 'catalog' | 'custom') {
  source.value = next
  if (next === 'catalog') {
    const first = props.catalogOptions.find(c => !props.configuredIds.includes(c.id))
    if (first) selectCatalog(first)
    else { selectedCatalogId.value = null }
  } else {
    selectedCatalogId.value = null
    envRows.value = []
    form.id = ''
    form.name = ''
    form.api = 'openai-completions'
    form.baseURL = 'https://api.openai.com/v1'
    form.hasApiKey = false
    form.models = [{ uid: nextUid(), id: '', name: '' }]
  }
}

function selectCatalog(entry: CatalogProviderOption) {
  selectedCatalogId.value = entry.id
  form.id = entry.id
  form.name = entry.name
  form.api = (entry.api as ProviderApi) ?? 'openai-completions'
  form.baseURL = entry.baseUrl || 'https://api.openai.com/v1'
  form.models = []
  envRows.value = withUids(entry.envFields.map(f => ({ key: f.name, value: '' })))
}

function addModelRow() { form.models.push({ uid: nextUid(), id: '', name: '' }) }

function submit() {
  localError.value = ''
  if (validateKeyValueRows(envRows.value) !== 'ok') { localError.value = '附加环境值存在键为空的行'; return }
  if (validateHeaderRows(headerRows.value) !== 'ok') { localError.value = '请求头存在键为空的行'; return }
  const ov = validateOverrideRows(overrideRows.value)
  if (ov !== 'ok') { localError.value = ov === 'bad-id' ? '容量覆盖行缺少模型 ID' : '容量覆盖须为正整数'; return }
  const compat = parseAdvancedJson(compatText.value)
  if (!compat.ok) { localError.value = compat.error === 'invalid-json' ? '兼容配置不是合法 JSON' : '兼容配置必须是 JSON 对象'; return }
  const env = keyValueFromRows(envRows.value)
  const headers = headersFromRows(headerRows.value)
  const modelOverrides = overridesFromRows(overrideRows.value)
  emit('save', {
    id: form.id.trim(),
    name: form.name.trim(),
    api: form.api,
    baseURL: form.baseURL.trim(),
    ...(form.clearApiKey ? { apiKey: '' } : form.apiKey.trim() ? { apiKey: form.apiKey.trim() } : {}),
    enabled: props.provider?.enabled ?? true,
    models: form.models.filter(m => m.id.trim()).map(m => ({
      id: m.id.trim(), ...(m.name.trim() ? { name: m.name.trim() } : {})
    })),
    ...(headers ? { headers } : {}),
    ...(modelOverrides ? { modelOverrides } : {}),
    ...(Object.keys(compat.value).length ? { compat: compat.value } : {}),
    ...(env ? { env } : {}),
    ...(catalogMode.value ? { catalog: true } : {}),
    ...(selectedCatalog.value?.keyOptional ? { keyOptional: true } : {}),
    ...(selectedCatalog.value?.requiresBaseUrl ? { requiresBaseUrl: true } : {})
  })
}
</script>

<style scoped>
.provider-form-body { display: grid; gap: 12px; }
.provider-source-row { display: flex; align-items: center; gap: 10px; flex-wrap: wrap; }
.provider-source-label { font-size: 12px; color: var(--ww-muted); }
.provider-form-layout { display: flex; gap: 16px; min-height: 340px; }
.provider-catalog-pane {
  width: 260px; flex: 0 0 260px; display: flex; flex-direction: column; gap: 8px;
  padding-right: 12px; border-right: 1px solid var(--ww-border);
}
.provider-catalog-list { flex: 1; overflow-y: auto; max-height: 460px; display: grid; gap: 4px; align-content: start; }
.provider-catalog-item {
  display: grid; gap: 3px; padding: 7px 9px; text-align: left;
  border: 1px solid transparent; border-radius: 3px; background: transparent; cursor: pointer;
}
.provider-catalog-item:hover:not(:disabled) { background: var(--ww-surface-2); }
.provider-catalog-item.active { border-color: var(--ww-accent); background: var(--ww-accent-soft); }
.provider-catalog-item.added { opacity: .5; cursor: not-allowed; }
.provider-catalog-name { font-size: 12.5px; font-weight: 600; color: var(--ww-text); }
.provider-catalog-meta { display: flex; gap: 5px; align-items: center; flex-wrap: wrap; font-size: 10.5px; color: var(--ww-muted); }
.provider-form-detail { flex: 1; min-width: 0; }
.provider-form-empty { padding: 60px 20px; text-align: center; color: var(--ww-muted); font-size: 13px; }
.provider-identity {
  display: flex; align-items: center; gap: 8px; flex-wrap: wrap;
  padding: 8px 10px; margin-bottom: 12px; background: var(--ww-surface-2); border: 1px solid var(--ww-border);
}
.provider-identity-name { font-family: var(--ww-serif); font-size: 14px; font-weight: 600; }
.provider-identity a { color: var(--ww-accent); font-size: 11.5px; text-decoration: none; }
.provider-form-grid { display: grid; grid-template-columns: 1fr 1fr; gap: 12px; }
.provider-form-subhead { display: flex; align-items: center; justify-content: space-between; margin: 8px 0 6px; font-size: 12px; font-weight: 600; }
.provider-form-row { display: flex; gap: 8px; align-items: center; margin-bottom: 6px; }
.provider-form-row > :first-child { flex: 1; }
.advanced-section { display: grid; gap: 6px; padding: 8px 0; }
.advanced-label { font-size: 12px; font-weight: 600; color: var(--ww-muted); }
@media (max-width: 700px) {
  .provider-catalog-pane { width: 150px; flex-basis: 150px; }
  .provider-form-grid { grid-template-columns: 1fr; }
}
</style>
