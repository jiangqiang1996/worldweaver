<!-- 按代理模型绑定面板（对齐 ink-mind BindingPanel）：为助手、神谕与每个世界角色单独绑定模型、
     思考档位与采样温度；未绑定者跟随默认模型与全局温度。 -->
<template>
  <div class="ww-binding-panel">
    <div class="settings-note">
      每个角色本质上都是一个由 DeepSeek Harness 驱动的独立 Agent。可在此为助手、神谕或单个角色指定专属模型、
      思考档位与温度；留空即继承默认模型与全局生成参数，切换模型不会清除温度偏好。
    </div>
    <div class="wizard-grid">
      <n-form-item label="选择代理">
        <n-select v-model:value="selectedAgentId" :options="agentOptions" data-testid="binding-agent-select" />
      </n-form-item>
      <n-form-item label="专属模型（留空跟随默认）">
        <n-select v-model:value="bindingModel" :options="modelOptions" clearable
          :disabled="!selectedAgentId" data-testid="binding-model-select" />
      </n-form-item>
    </div>
    <div class="wizard-grid">
      <n-form-item label="思考档位">
        <n-select v-model:value="bindingThinking" :options="thinkingOptions"
          :disabled="!selectedAgentId" />
      </n-form-item>
      <n-form-item label="采样温度（0–2，留空继承全局）">
        <n-input-number v-model:value="bindingTemperature" :min="0" :max="2" :step="0.1"
          clearable :disabled="!selectedAgentId" style="width: 100%" />
      </n-form-item>
    </div>
    <div class="ww-row" style="justify-content: flex-end; gap: 8px">
      <n-button size="small" :disabled="!selectedAgentId || !hasChanges" @click="resetAgent">还原</n-button>
      <n-button size="small" type="primary" :loading="saving" :disabled="!selectedAgentId"
        data-testid="binding-save" @click="save">保存代理绑定</n-button>
    </div>
    <div v-if="bindings.bindings.length" class="ww-binding-list">
      <div class="ww-kicker">已配置绑定（{{ bindings.bindings.length }}）</div>
      <div v-for="b in bindings.bindings" :key="b.agentId" class="ww-binding-row">
        <span class="ww-mono">{{ agentLabel(b.agentId) }}</span>
        <span class="ww-muted">{{ b.modelId || '跟随默认模型' }}</span>
        <span v-if="b.thinkingLevel" class="ww-pill">思考 {{ b.thinkingLevel }}</span>
        <span v-if="b.temperature !== undefined" class="ww-pill">温度 {{ b.temperature }}</span>
        <n-button size="tiny" quaternary type="error" @click="removeBinding(b.agentId)">清除</n-button>
      </div>
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed, onMounted, reactive, ref, watch } from 'vue'
import { useMessage } from 'naive-ui'
import { useWorldStore } from '../../stores/world'
import { THINKING_LEVELS } from '../../../shared/reasoning-efforts'
import { temperatureRangeForApi } from '../../../shared/model-temperature'

const store = useWorldStore()
const message = useMessage()
const bindings = computed(() => store.providerState?.bindings ?? { defaultModelId: null, bindings: [] })
const saving = ref(false)
const modelOptions = ref<Array<{ label: string; value: string }>>([])
const modelApiByValue = ref<Record<string, string>>({})
const selectedAgentId = ref<string>('assistant')
const bindingModel = ref<string | null>(null)
const bindingThinking = ref<string>('auto')
const bindingTemperature = ref<number | null>(null)
const loaded = reactive({ model: null as string | null, thinking: 'auto', temperature: null as number | null })

const agentOptions = computed(() => {
  const base = [
    { label: '世界织者助手（全局）', value: 'assistant' },
    { label: '朱笔神谕（项目）', value: 'oracle' }
  ]
  const chars = (store.bundle?.state.characters ?? []).map(c => ({
    label: `角色 · ${c.name}（${c.id}）`,
    value: `character:${c.id}`
  }))
  const extras = bindings.value.bindings
    .filter(b => !['assistant', 'oracle'].includes(b.agentId) && !chars.some(c => c.value === b.agentId))
    .map(b => ({ label: `代理 · ${b.agentId}`, value: b.agentId }))
  return [...base, ...chars, ...extras]
})

function agentLabel(id: string): string {
  return agentOptions.value.find(a => a.value === id)?.label ?? id
}

const thinkingOptions = [
  { label: '跟随默认', value: 'auto' },
  ...THINKING_LEVELS.map(level => ({ label: level, value: level }))
]

function syncFromBindings() {
  const b = bindings.value.bindings.find(x => x.agentId === selectedAgentId.value)
  bindingModel.value = b?.modelId ?? null
  bindingThinking.value = b?.thinkingLevel ?? 'auto'
  bindingTemperature.value = b?.temperature ?? null
  loaded.model = bindingModel.value
  loaded.thinking = bindingThinking.value
  loaded.temperature = bindingTemperature.value
}

const hasChanges = computed(() =>
  bindingModel.value !== loaded.model ||
  bindingThinking.value !== loaded.thinking ||
  bindingTemperature.value !== loaded.temperature
)

watch(selectedAgentId, syncFromBindings)
watch(() => bindings.value, syncFromBindings, { deep: true })

onMounted(async () => {
  try {
    const options = await store.listModelOptions()
    modelOptions.value = options.map(o => ({ label: o.label, value: o.value }))
    modelApiByValue.value = Object.fromEntries(options.map(o => [o.value, o.api]))
  } catch (e) { message.error(String(e)) }
  syncFromBindings()
})

function resetAgent() { syncFromBindings() }

async function save() {
  saving.value = true
  try {
    const apiType = bindingModel.value ? modelApiByValue.value[bindingModel.value] : undefined
    const range = temperatureRangeForApi(apiType)
    const temperature = bindingTemperature.value
    if (temperature !== null && (temperature < range.min || temperature > range.max)) {
      message.error(`该协议温度范围为 ${range.min}–${range.max}`)
      return
    }
    await store.saveBindings({
      bindings: [{
        agentId: selectedAgentId.value,
        modelId: bindingModel.value,
        ...(bindingThinking.value !== 'auto' ? { thinkingLevel: bindingThinking.value } : {}),
        ...(temperature === null ? { temperature: null } : { temperature })
      }]
    })
    message.success('代理绑定已保存')
  } catch (e) { message.error(String(e)) } finally { saving.value = false }
}

async function removeBinding(agentId: string) {
  try {
    await store.saveBindings({ bindings: [{ agentId, modelId: null, temperature: null }] })
    message.success('代理绑定已清除，恢复跟随默认模型')
  } catch (e) { message.error(String(e)) }
}
</script>

<style scoped>
.ww-binding-panel { display: grid; gap: 10px; }
.ww-binding-list { display: grid; gap: 6px; margin-top: 8px; }
.ww-binding-row {
  display: flex; align-items: center; gap: 10px; flex-wrap: wrap;
  padding: 6px 10px; border: 1px solid var(--ww-border); background: var(--ww-surface); font-size: 12px;
}
.ww-binding-row > :first-child { font-weight: 600; }
</style>
