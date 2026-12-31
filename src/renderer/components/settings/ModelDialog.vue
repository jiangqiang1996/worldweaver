<!-- 单个模型手动新增 / 编辑弹窗。 -->
<template>
  <n-modal
    :show="show"
    preset="card"
    style="width: min(460px, 92vw)"
    :title="model ? '编辑模型' : '添加模型'"
    @update:show="(v: boolean) => $emit('update:show', v)"
  >
    <n-form label-placement="top">
      <n-form-item label="模型 ID">
        <n-input v-model:value="form.id" placeholder="例如 deepseek-chat" data-testid="model-form-id" />
      </n-form-item>
      <n-form-item label="显示名（可选）">
        <n-input v-model:value="form.name" placeholder="例如 DeepSeek V3" />
      </n-form-item>
      <div class="wizard-grid">
        <n-form-item label="上下文窗口（可选）">
          <n-input-number v-model:value="form.contextWindow" :min="1" style="width: 100%" />
        </n-form-item>
        <n-form-item label="最大输出 Token（可选）">
          <n-input-number v-model:value="form.maxTokens" :min="1" style="width: 100%" />
        </n-form-item>
      </div>
    </n-form>
    <template #footer>
      <div class="ww-row" style="justify-content: flex-end">
        <n-button @click="$emit('update:show', false)">取消</n-button>
        <n-button type="primary" :disabled="!form.id.trim()" data-testid="model-form-save" @click="submit">保存模型</n-button>
      </div>
    </template>
  </n-modal>
</template>

<script setup lang="ts">
import { reactive, watch } from 'vue'
import type { ProviderModel } from '../../../shared/provider'

const props = defineProps<{ show: boolean; model: ProviderModel | null }>()
const emit = defineEmits<{
  (e: 'update:show', value: boolean): void
  (e: 'save', value: ProviderModel): void
}>()
const form = reactive({ id: '', name: '', contextWindow: null as number | null, maxTokens: null as number | null })
watch(() => props.show, (visible) => {
  if (!visible) return
  form.id = props.model?.id ?? ''
  form.name = props.model?.name ?? ''
  form.contextWindow = props.model?.contextWindow ?? null
  form.maxTokens = props.model?.maxTokens ?? null
}, { immediate: true })
function submit() {
  emit('save', {
    id: form.id.trim(),
    ...(form.name.trim() ? { name: form.name.trim() } : {}),
    ...(form.contextWindow ? { contextWindow: form.contextWindow } : {}),
    ...(form.maxTokens ? { maxTokens: form.maxTokens } : {})
  })
}
</script>
