<!-- 设置页：参考 ink-mind 的「左侧分组导航 + 内容带」布局，提供多供应商与自定义模型管理。 -->
<template>
  <div class="ww-settings-layout">
    <SettingsNav :active-tab="activePanel" @update:active-tab="activePanel = $event" />

    <main class="ww-settings-main">
      <header class="ww-settings-header">
        <n-button size="small" quaternary @click="router.push('/')">返回</n-button>
        <div class="ww-settings-header-text">
          <h1>设置</h1>
          <p>{{ subtitle }}</p>
        </div>
        <n-button size="small" quaternary @click="store.setTheme(store.theme === 'dark' ? 'light' : 'dark')">
          {{ store.theme === 'dark' ? '切换浅色主题' : '切换深色主题' }}
        </n-button>
      </header>

      <div class="ww-settings-scroll">
        <div class="ww-settings-band">
          <!-- 供应商与模型 -->
          <SettingsSection v-if="activePanel === 'providers'" title="供应商与模型">
            <div class="settings-note">
              API Key 仅保留在主进程内存，落盘前经操作系统安全存储按供应商独立加密；渲染层无法读取明文。
              本机免密端点（如 <span class="ww-mono">http://127.0.0.1:3425/v1</span>）留空密钥即可直连；
              未配置可用模型时世界仍可打开、回看与导出，推演自动使用确定性规则引擎。
            </div>
            <div v-if="store.providerState?.runtime && runtimeOverridden" class="settings-note"
              style="border-left-color: var(--ww-pine)">
              当前由本地测试环境变量覆盖生效：<span class="ww-mono">{{ store.providerState.runtime.baseURL }}</span>
              · 模型 <span class="ww-mono">{{ store.providerState.runtime.model }}</span>
              （仅运行时生效，不写入磁盘配置）。
            </div>
            <div v-if="store.providerState?.notice" class="settings-note"
              style="border-left-color: var(--ww-danger)">
              {{ store.providerState.notice }}
            </div>
            <div v-if="!store.providerState?.keyStorageAvailable" class="settings-note"
              style="border-left-color: var(--ww-danger)">
              系统加密存储不可用，无法保存新的 API Key（请检查操作系统钥匙串服务）。
            </div>

            <div class="provider-list">
              <ProviderCard
                v-for="p in providers" :key="p.id" :provider="p" :default-model-id="defaultModelId"
                :discovering="discoveringId === p.id" :testing="testingId === p.id"
                :discovered-models="discoveredByProvider[p.id] ?? []"
                :discover-error="discoverErrorByProvider[p.id] ?? ''"
                :test-result="testResultByProvider[p.id] ?? null"
                @edit="openProviderForm(p)"
                @delete="confirmDeleteProvider(p)"
                @discover="discover(p.id)"
                @test="testProvider(p)"
                @add-model="openModelForm(p.id, null)"
                @edit-model="(m) => openModelForm(p.id, m)"
                @remove-model="(modelId) => removeModel(p, modelId)"
                @set-default="setDefault"
                @toggle-enabled="(enabled) => toggleEnabled(p, enabled)"
                @add-discovered="(ids) => addDiscovered(p, ids)"
              />
              <div v-if="!providers.length" class="provider-empty">
                <p>尚未配置任何供应商</p>
                <n-button type="primary" data-testid="provider-add" @click="openProviderForm(null)">添加供应商</n-button>
              </div>
            </div>
            <div v-if="providers.length" class="provider-list-footer">
              <n-button type="primary" data-testid="provider-add" @click="openProviderForm(null)">添加供应商</n-button>
            </div>
          </SettingsSection>

          <!-- 默认模型与生成参数 -->
          <SettingsSection v-else-if="activePanel === 'binding'" title="默认模型">
            <div class="settings-note">
              默认模型用于年度决策、叙事润色、神谕归一与章节初稿；未显式指定模型时所有功能均走此处所选模型。
              可添加多个供应商并在「供应商与模型」中切换默认，或为各模型点击「设为默认」。
            </div>
            <div v-if="!selectableModelOptions.length" class="provider-empty">
              <p>暂无可选模型，请先在「供应商与模型」中添加供应商与模型。</p>
              <n-button size="small" @click="activePanel = 'providers'">前往供应商与模型</n-button>
            </div>
            <template v-else>
              <n-form-item label="默认模型">
                <n-select v-model:value="selectedDefaultModel" :options="selectableModelOptions"
                  placeholder="选择供应商 / 模型" data-testid="default-model-select" style="width: 100%" />
              </n-form-item>
              <div class="wizard-grid">
                <n-form-item label="全局温度（0–2）">
                  <n-input-number v-model:value="genForm.temperature" :min="0" :max="2" :step="0.1" style="width: 100%" />
                </n-form-item>
                <n-form-item label="最大输出 Token">
                  <n-input-number v-model:value="genForm.maxTokens" :min="64" :step="128" style="width: 100%" />
                </n-form-item>
              </div>
              <div class="ww-row" style="justify-content: flex-end; margin-top: 8px">
                <n-button type="primary" :loading="genSaving" data-testid="generation-defaults-save" @click="saveGeneration">
                  保存生成参数
                </n-button>
              </div>
            </template>
            <BindingPanel />
          </SettingsSection>

          <!-- 开放 HTTP MCP 服务 -->
          <SettingsSection v-else-if="activePanel === 'mcp'" title="开放 HTTP MCP 服务">
            <div class="wizard-section">
              <div class="ww-between" style="justify-content: flex-end">
                <n-tag :type="store.mcpSettings?.running ? 'success' : store.mcpSettings?.error ? 'error' : 'default'" size="small">
                  {{ store.mcpSettings?.running ? '运行中' : store.mcpSettings?.error ? '启动失败' : '已停止' }}
                </n-tag>
              </div>
              <div class="settings-note">
                开启后，外部 AI 软件可通过标准 MCP（2026-07-28 无状态 Streamable HTTP）直接查询与操作世界：创建/编辑世界、推进与回退时间轴、下达神谕、查看编年史、控制实时模拟等。
                默认仅监听本机并开启 Bearer 令牌鉴权，令牌经系统加密存储；关闭开关或退出应用即停止服务。
              </div>

              <div class="wizard-grid">
                <n-form-item label="启用 MCP HTTP 服务">
                  <n-switch v-model:value="mcpForm.enabled" />
                </n-form-item>
                <n-form-item label="鉴权（Bearer 令牌）">
                  <n-switch v-model:value="mcpForm.requireAuth" :disabled="mcpForm.host === '0.0.0.0' || mcpForm.host === '::'" />
                </n-form-item>
              </div>
              <div class="wizard-grid">
                <n-form-item label="监听地址">
                  <n-select v-model:value="mcpForm.host" :options="mcpHostOptions" style="width: 100%" />
                </n-form-item>
                <n-form-item label="端口">
                  <n-input-number v-model:value="mcpForm.port" :min="1024" :max="65535" style="width: 100%" />
                </n-form-item>
              </div>

              <div v-if="(mcpForm.host === '0.0.0.0' || mcpForm.host === '::')" class="settings-note"
                style="border-left-color: var(--ww-danger)">
                监听所有网卡会让局域网设备访问本服务，已强制启用令牌鉴权；请妥善保管令牌，不要分享给不可信设备。
              </div>

              <div v-if="mcpForm.requireAuth" class="ww-row" style="gap: 8px; flex-wrap: wrap; margin: 4px 0 8px">
                <span class="ww-muted" style="font-size: 12px">Bearer 令牌：</span>
                <n-input v-model:value="mcpForm.token" type="password" show-password-on="click" readonly
                  placeholder="保存设置后自动生成" style="max-width: 380px" />
                <n-button size="small" @click="copy(mcpForm.token, '令牌')">复制令牌</n-button>
                <n-button size="small" secondary @click="regenerateToken">重新生成</n-button>
              </div>

              <div class="ww-row" style="justify-content: flex-end; gap: 8px; margin-top: 8px">
                <n-button :loading="mcpSaving" type="primary" @click="saveMcp">保存并应用</n-button>
              </div>

              <div v-if="store.mcpSettings?.error" class="settings-note" style="border-left-color: var(--ww-danger); margin-top: 10px">
                MCP 服务启动失败：{{ store.mcpSettings.error }}
              </div>

              <div v-if="mcpForm.enabled" style="margin-top: 12px">
                <div class="ww-row" style="gap: 8px; flex-wrap: wrap">
                  <span class="ww-muted" style="font-size: 12px">MCP 端点：</span>
                  <span class="ww-mono" style="font-size: 12px">{{ store.mcpSettings?.endpoint || endpointPreview }}</span>
                  <n-button size="tiny" quaternary @click="copy(store.mcpSettings?.endpoint || endpointPreview, '端点地址')">复制</n-button>
                </div>
                <div class="settings-note" style="margin-top: 8px">
                  <div class="ww-row" style="justify-content: space-between">
                    <span>外部 AI 客户端配置示例（Streamable HTTP）：</span>
                    <n-button size="tiny" quaternary @click="copy(clientConfigExample, '客户端配置')">复制配置</n-button>
                  </div>
                  <pre class="ww-mono" style="white-space: pre-wrap; word-break: break-all; font-size: 11px; margin: 6px 0 0">{{ clientConfigExample }}</pre>
                </div>
              </div>
            </div>
          </SettingsSection>

          <!-- 工作空间 -->
          <SettingsSection v-else-if="activePanel === 'workspace'" title="本地工作空间">
            <div class="wizard-section">
              <div class="ww-between">
                <div>
                  <div class="ww-mono" style="font-size: 12px">{{ store.workspace?.root || '默认' }}</div>
                  <div class="ww-muted" style="font-size: 11.5px; margin-top: 4px">
                    世界设定、事件日志、神谕与年度快照均以可读 JSON / JSONL 存储；原子写入与单实例锁保护数据一致。
                  </div>
                </div>
                <n-button size="small" @click="pickWorkspace">更换目录</n-button>
              </div>
            </div>
          </SettingsSection>

          <!-- 外观与关于 -->
          <div v-else-if="activePanel === 'appearance'">
            <SettingsSection title="外观">
              <div class="wizard-section">
                <div class="ww-between">
                  <div>
                    <div style="font-weight: 600">主题模式</div>
                    <div class="ww-muted" style="font-size: 12px">纸墨浅色 / 夜读深色，切换即刻生效并记住选择。</div>
                  </div>
                  <n-button size="small" @click="store.setTheme(store.theme === 'dark' ? 'light' : 'dark')">
                    {{ store.theme === 'dark' ? '切换浅色主题' : '切换深色主题' }}
                  </n-button>
                </div>
              </div>
            </SettingsSection>
            <AboutPanel />
          </div>
        </div>
      </div>
    </main>

    <ProviderFormDialog
      v-model:show="providerFormShow"
      :provider="editingProvider"
      :configured-ids="providers.map(p => p.id)"
      :catalog-options="store.providerState?.catalogOptions ?? []"
      :submitting="savingProvider"
      :error="providerFormError"
      @save="saveProvider"
    />
    <ModelDialog
      v-model:show="modelDialogShow"
      :model="editingModel"
      @save="saveModel"
    />
  </div>
</template>

<script setup lang="ts">
import { computed, onMounted, reactive, ref, watch } from 'vue'
import { useRouter } from 'vue-router'
import { useMessage, useDialog } from 'naive-ui'
import { useWorldStore } from '../stores/world'
import AboutPanel from '../components/AboutPanel.vue'
import SettingsNav, { type SettingsPanel } from '../components/settings/SettingsNav.vue'
import SettingsSection from '../components/settings/SettingsSection.vue'
import ProviderCard from '../components/settings/ProviderCard.vue'
import ProviderFormDialog from '../components/settings/ProviderFormDialog.vue'
import ModelDialog from '../components/settings/ModelDialog.vue'
import BindingPanel from '../components/settings/BindingPanel.vue'
import {
  modelRef, PROVIDER_CATALOG, type ProviderInput, type ProviderModel,
  type PublicProviderConfig
} from '../../shared/provider'

const router = useRouter()
const store = useWorldStore()
const message = useMessage()
const dialog = useDialog()
const activePanel = ref<SettingsPanel>('providers')

const subtitle = computed(() => ({
  providers: '配置多个模型供应商、自定义端点与模型清单，密钥按供应商独立加密保存',
  binding: '选择默认模型与全局生成参数',
  mcp: '向外部 AI 客户端开放本机世界操作接口',
  workspace: '管理世界档案落盘位置',
  appearance: '主题与关于作者'
}[activePanel.value]))

const providers = computed<PublicProviderConfig[]>(() => store.providerState?.providers ?? [])
const defaultModelId = computed(() => store.providerState?.defaultModelId ?? null)
const runtimeOverridden = computed(() => {
  const st = store.providerState
  const r = st?.runtime
  if (!st || !r) return false
  const eff = st.providers.find(p => p.id === r.provider)
  return !!eff && (eff.baseURL !== r.baseURL || !eff.models.some(m => m.id === r.model))
})
const selectableModelOptions = computed(() => providers.value.flatMap(p =>
  p.enabled ? p.models.map(m => ({ label: `${p.name} / ${m.name || m.id}`, value: modelRef(p.id, m.id) })) : []
))
const selectedDefaultModel = computed({
  get: () => defaultModelId.value,
  set: async (value: string | null) => {
    try {
      await store.setDefaultModel(value)
      message.success('默认模型已更新')
    } catch (e) { message.error(String(e)) }
  }
})

const genForm = reactive({ temperature: 0.8, maxTokens: 900 })
const genSaving = ref(false)
function syncGenForm() {
  const s = store.providerState
  if (!s) return
  genForm.temperature = s.temperature
  genForm.maxTokens = s.maxTokens
}
onMounted(() => { syncGenForm(); syncMcpForm() })
watch(() => store.providerState, syncGenForm)
async function saveGeneration() {
  genSaving.value = true
  try {
    await store.setGenerationDefaults({ temperature: genForm.temperature, maxTokens: genForm.maxTokens })
    message.success('生成参数已保存')
  } catch (e) { message.error(String(e)) } finally { genSaving.value = false }
}

// ---------- 供应商表单 ----------
const providerFormShow = ref(false)
const editingProvider = ref<PublicProviderConfig | null>(null)
const savingProvider = ref(false)
const providerFormError = ref('')
function openProviderForm(provider: PublicProviderConfig | null) {
  editingProvider.value = provider
  providerFormError.value = ''
  providerFormShow.value = true
}
async function saveProvider(input: ProviderInput) {
  savingProvider.value = true
  providerFormError.value = ''
  try {
    await store.saveProvider(input)
    providerFormShow.value = false
    message.success(editingProvider.value ? '供应商已更新' : '供应商已添加')
  } catch (e) {
    providerFormError.value = String(e)
  } finally { savingProvider.value = false }
}
function confirmDeleteProvider(provider: PublicProviderConfig) {
  dialog.warning({
    title: '删除供应商',
    content: `确定删除「${provider.name}」及其模型配置吗？已加密保存的 API Key 将一并清除。`,
    positiveText: '删除',
    negativeText: '取消',
    onPositiveClick: async () => {
      try {
        await store.deleteProvider(provider.id)
        message.success('供应商已删除')
      } catch (e) { message.error(String(e)) }
    }
  })
}
async function toggleEnabled(provider: PublicProviderConfig, enabled: boolean) {
  try {
    await store.setProviderEnabled(provider.id, enabled)
    message.success(enabled ? '供应商已启用' : '供应商已停用')
  } catch (e) { message.error(String(e)) }
}

// ---------- 模型增删改 ----------
const modelDialogShow = ref(false)
const modelDialogProviderId = ref('')
const editingModel = ref<ProviderModel | null>(null)
function openModelForm(providerId: string, model: ProviderModel | null) {
  modelDialogProviderId.value = providerId
  editingModel.value = model
  modelDialogShow.value = true
}
function providerPayload(provider: PublicProviderConfig, models: ProviderModel[]): ProviderInput {
  return {
    id: provider.id,
    name: provider.name,
    api: provider.api,
    baseURL: provider.baseURL,
    enabled: provider.enabled,
    models,
    ...(provider.headers ? { headers: provider.headers } : {}),
    ...(provider.catalog ? { catalog: true } : {})
  }
}
async function saveModel(model: ProviderModel) {
  const provider = providers.value.find(p => p.id === modelDialogProviderId.value)
  if (!provider) return
  const models = editingModel.value
    ? provider.models.map(m => m.id === editingModel.value?.id ? model : m)
    : [...provider.models.filter(m => m.id !== model.id), model]
  try {
    await store.saveProvider(providerPayload(provider, models))
    modelDialogShow.value = false
    message.success('模型已保存')
  } catch (e) { message.error(String(e)) }
}
async function removeModel(provider: PublicProviderConfig, modelId: string) {
  try {
    await store.saveProvider(providerPayload(provider, provider.models.filter(m => m.id !== modelId)))
    message.success('模型已移除')
  } catch (e) { message.error(String(e)) }
}
async function addDiscovered(provider: PublicProviderConfig, ids: string[]) {
  if (!ids.length) { message.warning('请先勾选要添加的模型'); return }
  const discovered = discoveredByProvider[provider.id] ?? []
  const additions = discovered.filter(m => ids.includes(m.id))
  const existing = new Set(provider.models.map(m => m.id))
  const models = [...provider.models, ...additions.filter(m => !existing.has(m.id))]
  try {
    await store.saveProvider(providerPayload(provider, models))
    message.success(`已添加 ${models.length - provider.models.length} 个模型`)
  } catch (e) { message.error(String(e)) }
}

// ---------- 模型发现与连接测试 ----------
const discoveringId = ref<string | null>(null)
const discoveredByProvider = reactive<Record<string, ProviderModel[]>>({})
const discoverErrorByProvider = reactive<Record<string, string>>({})
async function discover(providerId: string) {
  discoveringId.value = providerId
  discoverErrorByProvider[providerId] = ''
  try {
    discoveredByProvider[providerId] = await store.discoverModels(providerId)
    message.success('模型清单已获取')
  } catch (e) {
    discoveredByProvider[providerId] = []
    discoverErrorByProvider[providerId] = String(e)
  } finally { discoveringId.value = null }
}

const testingId = ref<string | null>(null)
const testResultByProvider = reactive<Record<string, { ok: boolean; message: string; models: string[] } | null>>({})
async function testProvider(provider: PublicProviderConfig) {
  testingId.value = provider.id
  testResultByProvider[provider.id] = null
  try {
    // 默认生效供应商走无参探测，保持测试车道环境变量覆盖的既有语义
    const payload = provider.id === store.providerState?.effective?.providerId ? undefined : { providerId: provider.id }
    testResultByProvider[provider.id] = await store.testModel(payload)
  } catch (e) {
    testResultByProvider[provider.id] = { ok: false, message: String(e), models: [] }
  } finally { testingId.value = null }
}
async function setDefault(ref: string) {
  try { await store.setDefaultModel(ref); message.success('默认模型已更新') }
  catch (e) { message.error(String(e)) }
}

// ---------- MCP 与工作空间 ----------
const mcpSaving = ref(false)
const mcpHostOptions = [
  { label: '127.0.0.1（仅本机，推荐）', value: '127.0.0.1' },
  { label: 'localhost（仅本机）', value: 'localhost' },
  { label: '0.0.0.0（允许局域网访问，需令牌）', value: '0.0.0.0' }
]
const mcpForm = reactive({ enabled: false, host: '127.0.0.1', port: 3939, requireAuth: true, token: '' })
const endpointPreview = computed(() => {
  const host = mcpForm.host === '0.0.0.0' ? '127.0.0.1' : mcpForm.host === 'localhost' ? '127.0.0.1' : mcpForm.host
  return `http://${host.includes(':') ? `[${host}]` : host}:${mcpForm.port}/mcp`
})
const clientConfigExample = computed(() => JSON.stringify({
  mcpServers: {
    worldweaver: {
      url: store.mcpSettings?.endpoint || endpointPreview.value,
      ...(mcpForm.requireAuth ? { headers: { Authorization: `Bearer ${mcpForm.token || '<你的令牌>'}` } } : {})
    }
  }
}, null, 2))
function syncMcpForm() {
  const m = store.mcpSettings
  if (!m) return
  Object.assign(mcpForm, { enabled: m.enabled, host: m.host, port: m.port, requireAuth: m.requireAuth, token: m.token })
}
watch(() => store.mcpSettings, syncMcpForm)
watch(() => mcpForm.host, (host) => { if (host === '0.0.0.0' || host === '::') mcpForm.requireAuth = true })
async function copy(text: string, label: string) {
  if (!text) { message.warning('内容为空'); return }
  try { await navigator.clipboard.writeText(text); message.success(`${label}已复制`) }
  catch { message.error('复制失败，请手动选中复制') }
}
async function saveMcp() {
  mcpSaving.value = true
  try {
    const res = await store.saveMcpSettings({
      enabled: mcpForm.enabled, host: mcpForm.host, port: mcpForm.port,
      requireAuth: mcpForm.requireAuth, ...(mcpForm.token ? { token: mcpForm.token } : {})
    })
    syncMcpForm()
    if (res.error) message.error(`MCP 启动失败：${res.error}`)
    else message.success(res.running ? 'MCP 服务已启动' : 'MCP 设置已保存')
  } catch (e) { message.error(String(e)) } finally { mcpSaving.value = false }
}
async function regenerateToken() {
  try {
    const res = await store.regenerateMcpToken()
    mcpForm.token = res.token
    message.success('令牌已重新生成并生效，请更新外部 AI 客户端中的 Authorization')
  } catch (e) { message.error(String(e)) }
}
async function pickWorkspace() {
  try { await store.pickWorkspace(); message.success('工作空间已切换') }
  catch (e) { message.error(String(e)) }
}
</script>

<style scoped>
.ww-settings-layout { display: flex; height: 100%; overflow: hidden; background: var(--ww-bg); }
.ww-settings-main { flex: 1; min-width: 0; display: flex; flex-direction: column; overflow: hidden; }
.ww-settings-header {
  flex: 0 0 auto; display: flex; align-items: center; gap: 16px;
  padding: 12px 24px; border-bottom: 1px solid var(--ww-border); background: var(--ww-surface);
}
.ww-settings-header-text { flex: 1; min-width: 0; }
.ww-settings-header-text h1 { margin: 0; font-size: 18px; line-height: 1.4; }
.ww-settings-header-text p { margin: 0; color: var(--ww-muted); font-size: 12px; }
.ww-settings-scroll { flex: 1; min-height: 0; overflow-y: auto; padding: 20px 24px 48px; }
.ww-settings-band { width: 100%; max-width: 920px; margin: 0 auto; }
.provider-list { display: grid; gap: 12px; }
.provider-list-footer { display: flex; justify-content: flex-end; margin-top: 14px; }
.provider-empty {
  padding: 40px 20px; text-align: center; color: var(--ww-muted);
  border: 1px dashed var(--ww-border-strong); border-radius: 3px; background: var(--ww-surface);
}
.provider-empty p { margin: 0 0 14px; }
</style>
