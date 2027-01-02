<!-- API Key 输入（对齐 ink-mind ApiKeyInput）：已保存态明示留空即保持不变，并提供清除按钮。 -->
<template>
  <div class="ww-api-key-input">
    <n-input
      :value="modelValue"
      type="password"
      show-password-on="click"
      :placeholder="hasKey ? '••••••••（已加密保存，留空保持不变）' : 'sk-... 或本机免密端点留空'"
      data-testid="provider-form-apiKey"
      @update:value="(v: string) => emit('update:modelValue', v)"
    />
    <n-button v-if="hasKey" size="tiny" quaternary type="error" title="清除已保存的密钥"
      @click="handleClear">清除密钥</n-button>
  </div>
</template>

<script setup lang="ts">
const props = defineProps<{ modelValue: string; hasKey: boolean }>()
const emit = defineEmits<{ 'update:modelValue': [value: string]; clear: [] }>()
function handleClear() {
  emit('update:modelValue', '')
  emit('clear')
}
</script>

<style scoped>
.ww-api-key-input { display: flex; align-items: center; gap: 6px; }
.ww-api-key-input :deep(.n-input) { flex: 1; min-width: 0; }
</style>
