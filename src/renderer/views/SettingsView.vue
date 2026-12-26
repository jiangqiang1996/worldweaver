<template>
  <div class="ww-page">
    <header class="ww-topbar">
      <div class="ww-row">
        <n-button size="small" quaternary @click="router.push('/')">返回</n-button>
        <span class="ww-kicker">配置</span>
        <span class="ww-serif" style="font-size: 16px; font-weight: 600">设置</span>
      </div>
      <n-button size="small" quaternary @click="store.setTheme(store.theme === 'dark' ? 'light' : 'dark')">
        {{ store.theme === 'dark' ? '切换浅色主题' : '切换深色主题' }}
      </n-button>
    </header>

    <div class="settings-list">
      <div class="wizard-section">
        <h3>模型接入</h3>
        <div class="settings-note">
          API Key 仅保留在主进程内存，落盘前经操作系统安全存储加密；渲染层无法读取明文。
          本机免密端点（如 <span class="ww-mono">http://127.0.0.1:3425/v1</span>）留空密钥即可直连；未配置可用模型时世界仍可打开、回看与导出，推演自动使用确定性规则引擎。
        </div>

        <div class="wizard-grid">
          <n-form-item label="供应商标识">
            <n-input v-model:value="form.provider" placeholder="deepseek" />
          </n-form-item>
          <n-form-item label="模型 ID">
            <n-input v-model:value="form.model" placeholder="deepseek-chat" />
          </n-form-item>
        </div>
        <n-form-item label="OpenAI 兼容端点">
          <n-input v-model:value="form.baseURL" placeholder="https://api.deepseek.com" />
        </n-form-item>
        <n-form-item :label="form.hasApiKey ? 'API Key（已安全保存，留空表示保持不变）' : 'API Key（本机免密端点可留空）'">
          <n-input v-model:value="form.apiKey" type="password" show-password-on="click"
            :placeholder="form.hasApiKey ? '••••••••（已配置）' : 'sk-... 或留空'" />
        </n-form-item>
        <div class="wizard-grid">
          <n-form-item label="温度"><n-input-number v-model:value="form.temperature" :min="0" :max="2" :step="0.1" style="width: 100%" /></n-form-item>
          <n-form-item label="最大输出 Token"><n-input-number v-model:value="form.maxTokens" :min="64" :step="128" style="width: 100%" /></n-form-item>
        </div>

        <div class="ww-row" style="justify-content: flex-end; margin-top: 8px">
          <n-button :loading="testing" @click="test">测试连接</n-button>
          <n-button type="primary" :loading="saving" @click="save">保存设置</n-button>
        </div>
        <div v-if="testResult" class="settings-note" style="margin: 12px 0 0; border-left-color: var(--ww-pine)"
          :style="testResult.ok ? {} : { borderLeftColor: 'var(--ww-danger)' }">
          {{ testResult.message }}
          <span v-if="testResult.models.length"> · 可用模型：{{ testResult.models.join('、') }}</span>
        </div>
      </div>

      <div class="wizard-section">
        <div class="ww-between">
          <h3>开放 HTTP MCP 服务</h3>
          <n-tag :type="store.mcpSettings?.running ? 'success' : store.mcpSettings?.error ? 'error' : 'default'" size="small">
            {{ store.mcpSettings?.running ? '运行中' : store.mcpSettings?.error ? '启动失败' : '已停止' }}
          </n-tag>
        </div>
        <div class="settings-note">
          开启后，外部 AI 软件可通过标准 MCP（Streamable HTTP，兼容旧版 HTTP+SSE）直接查询与操作世界：创建/编辑世界、推进与回退时间轴、下达神谕、查看编年史、控制实时模拟等。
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

      <div class="wizard-section">
        <h3>本地工作空间</h3>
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

      <div class="wizard-section">
        <h3>关于</h3>
        <div class="ww-muted" style="font-size: 12px; line-height: 1.9">
          WorldWeaver 世界织者 · 本地优先、多角色 Agent 驱动的世界模拟器与自动编年史。<br />
          技术栈：Electron + Vue 3 + Naive UI + TypeScript + zod + DeepSeek Harness（dsh）+ AI SDK + CodeMirror 6。
        </div>
      </div>
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed, onMounted, reactive, ref, watch } from 'vue'
import { useRouter } from 'vue-router'
import { useMessage } from 'naive-ui'
import { useWorldStore } from '../stores/world'

const router = useRouter()
const store = useWorldStore()
const message = useMessage()
const saving = ref(false)
const testing = ref(false)
const testResult = ref<{ ok: boolean; message: string; models: string[] } | null>(null)
const form = reactive({
  provider: 'deepseek',
  baseURL: 'https://api.deepseek.com',
  model: 'deepseek-chat',
  apiKey: '',
  hasApiKey: false,
  temperature: 0.8,
  maxTokens: 900
})

const mcpSaving = ref(false)
const mcpHostOptions = [
  { label: '127.0.0.1（仅本机，推荐）', value: '127.0.0.1' },
  { label: 'localhost（仅本机）', value: 'localhost' },
  { label: '0.0.0.0（允许局域网访问，需令牌）', value: '0.0.0.0' }
]
const mcpForm = reactive({
  enabled: false,
  host: '127.0.0.1',
  port: 3939,
  requireAuth: true,
  token: ''
})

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
  Object.assign(mcpForm, {
    enabled: m.enabled, host: m.host, port: m.port, requireAuth: m.requireAuth, token: m.token
  })
}

onMounted(() => {
  const s = store.settings
  if (s) Object.assign(form, {
    provider: s.provider, baseURL: s.baseURL, model: s.model,
    hasApiKey: s.hasApiKey, temperature: s.temperature ?? 0.8, maxTokens: s.maxTokens ?? 900
  })
  syncMcpForm()
})
watch(() => store.mcpSettings, syncMcpForm)

async function copy(text: string, label: string) {
  if (!text) { message.warning('内容为空'); return }
  try {
    await navigator.clipboard.writeText(text)
    message.success(`${label}已复制`)
  } catch {
    message.error('复制失败，请手动选中复制')
  }
}
async function saveMcp() {
  mcpSaving.value = true
  try {
    const res = await store.saveMcpSettings({
      enabled: mcpForm.enabled,
      host: mcpForm.host,
      port: mcpForm.port,
      requireAuth: mcpForm.requireAuth,
      ...(mcpForm.token ? { token: mcpForm.token } : {})
    })
    syncMcpForm()
    message.success(res.running ? 'MCP 服务已启动' : (res.error ? `MCP 启动失败：${res.error}` : 'MCP 设置已保存'))
  } catch (e) { message.error(String(e)) } finally { mcpSaving.value = false }
}
async function regenerateToken() {
  try {
    const res = await store.regenerateMcpToken()
    mcpForm.token = res.token
    message.success('令牌已重新生成并生效，请更新外部 AI 客户端中的 Authorization')
  } catch (e) { message.error(String(e)) }
}

async function save() {
  saving.value = true
  try {
    await store.saveSettings({
      provider: form.provider,
      baseURL: form.baseURL,
      model: form.model,
      temperature: form.temperature,
      maxTokens: form.maxTokens,
      ...(form.apiKey.trim() ? { apiKey: form.apiKey.trim() } : {})
    })
    form.apiKey = ''
    form.hasApiKey = !!store.settings?.hasApiKey
    message.success('设置已保存')
  } catch (e) { message.error(String(e)) } finally { saving.value = false }
}
async function test() {
  testing.value = true
  testResult.value = null
  try {
    await save()
    testResult.value = await store.testModel()
  } catch (e) { message.error(String(e)) } finally { testing.value = false }
}
async function pickWorkspace() {
  try { await store.pickWorkspace(); message.success('工作空间已切换') }
  catch (e) { message.error(String(e)) }
}
</script>
