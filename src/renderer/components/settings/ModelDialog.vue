<!-- 单个模型手动新增 / 编辑弹窗（对齐 ink-mind ProviderModelDialog）：容量、线协议覆盖、思考档位表与 compat。 -->
<template>
  <n-modal
    :show="show"
    preset="card"
    style="width: min(560px, 94vw)"
    :title="model ? '编辑模型' : '添加模型'"
    @update:show="(v: boolean) => $emit('update:show', v)"
  >
    <div class="ww-model-form">
      <n-form label-placement="top">
        <div class="wizard-grid">
          <n-form-item label="模型 ID">
            <n-input v-model:value="form.id" placeholder="例如 deepseek-chat" data-testid="model-form-id" />
          </n-form-item>
          <n-form-item label="显示名（可选）">
            <n-input v-model:value="form.name" placeholder="例如 DeepSeek V3" />
          </n-form-item>
        </div>
        <n-form-item label="模型级线协议覆盖（可选，缺省继承供应商）">
          <n-select v-model:value="form.api" clearable :options="apiOptions" />
        </n-form-item>
        <div class="wizard-grid">
          <n-form-item label="上下文窗口（可选）">
            <n-input v-model:value="form.contextWindow" placeholder="如 128000" class="ww-mono" />
          </n-form-item>
          <n-form-item label="最大输出 Token（可选）">
            <n-input v-model:value="form.maxTokens" placeholder="如 8192" class="ww-mono" />
          </n-form-item>
        </div>
        <n-form-item label="思考档位表 JSON（可选，档位 → wire 拼写）">
          <n-input v-model:value="form.reasoningEfforts" type="textarea"
            :autosize="{ minRows: 2, maxRows: 5 }" class="ww-mono"
            placeholder='{"off":null,"low":"low","high":"high"}' />
        </n-form-item>
        <n-form-item label="兼容配置 JSON（可选）">
          <n-input v-model:value="form.compat" type="textarea"
            :autosize="{ minRows: 2, maxRows: 5 }" class="ww-mono"
            placeholder='{"thinkingFormat":"openai"}' />
        </n-form-item>
      </n-form>
      <div v-if="error" class="settings-note" style="border-left-color: var(--ww-danger)">{{ error }}</div>
    </div>
    <template #footer>
      <div class="ww-row" style="justify-content: flex-end">
        <n-button @click="$emit('update:show', false)">取消</n-button>
        <n-button type="primary" :disabled="!form.id.trim()" data-testid="model-form-save" @click="submit">保存模型</n-button>
      </div>
    </template>
  </n-modal>
</template>

<script setup lang="ts">
import { computed, reactive, ref, watch } from 'vue'
import {
  PROVIDER_APIS, PROVIDER_API_LABELS,
  type ProviderApi, type ProviderModel
} from '../../../shared/provider'
import { parseCapacityInput, parseAdvancedJson, isReasoningEffortsShape } from '../../../shared/provider-advanced'

const props = defineProps<{ show: boolean; model: ProviderModel | null }>()
const emit = defineEmits<{
  (e: 'update:show', value: boolean): void
  (e: 'save', value: ProviderModel): void
}>()
const apiOptions = PROVIDER_APIS.map(api => ({ label: PROVIDER_API_LABELS[api], value: api }))
const error = ref('')
const form = reactive({
  id: '', name: '', api: null as ProviderApi | null,
  contextWindow: '', maxTokens: '', reasoningEfforts: '', compat: ''
})
watch(() => props.show, (visible) => {
  if (!visible) return
  error.value = ''
  form.id = props.model?.id ?? ''
  form.name = props.model?.label ?? props.model?.name ?? ''
  form.api = props.model?.api ?? null
  form.contextWindow = props.model?.contextWindow ? String(props.model.contextWindow) : ''
  form.maxTokens = props.model?.maxTokens ? String(props.model.maxTokens) : ''
  form.reasoningEfforts = props.model?.reasoningEfforts ? JSON.stringify(props.model.reasoningEfforts, null, 2) : ''
  form.compat = props.model?.compat ? JSON.stringify(props.model.compat, null, 2) : ''
}, { immediate: true })

const parsedContext = computed(() => parseCapacityInput(form.contextWindow))
const parsedMaxTokens = computed(() => parseCapacityInput(form.maxTokens))

function submit() {
  error.value = ''
  if (Number.isNaN(parsedContext.value) || Number.isNaN(parsedMaxTokens.value)) {
    error.value = '容量字段须为正整数或留空'; return
  }
  const efforts = parseAdvancedJson(form.reasoningEfforts)
  if (!efforts.ok) { error.value = '思考档位表必须是合法 JSON 对象'; return }
  if (Object.keys(efforts.value).length && !isReasoningEffortsShape(efforts.value)) {
    error.value = '思考档位表不合法（限 pi-ai 七档，非 off 档须填 wire 值且至少含一个非 off 档）'; return
  }
  const compat = parseAdvancedJson(form.compat)
  if (!compat.ok) { error.value = '兼容配置必须是合法 JSON 对象'; return }
  emit('save', {
    id: form.id.trim(),
    ...(form.name.trim() ? { name: form.name.trim(), label: form.name.trim() } : {}),
    ...(form.api ? { api: form.api } : {}),
    ...(parsedContext.value !== undefined ? { contextWindow: parsedContext.value } : {}),
    ...(parsedMaxTokens.value !== undefined ? { maxTokens: parsedMaxTokens.value } : {}),
    ...(Object.keys(efforts.value).length ? { reasoningEfforts: efforts.value as Record<string, string | null> } : {}),
    ...(Object.keys(compat.value).length ? { compat: compat.value } : {})
  })
}
</script>

<style scoped>
.ww-model-form { display: grid; gap: 8px; }
</style>
