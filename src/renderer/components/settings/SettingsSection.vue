<!-- 设置分区标题：与 ink-mind 的强调条分区一致，沿用纸墨配色。 -->
<template>
  <section class="ww-settings-section">
    <h3 class="ww-settings-section-title">{{ title }}</h3>
    <div class="ww-settings-section-content"><slot /></div>
  </section>
</template>

<script setup lang="ts">
defineProps<{ title: string }>()
</script>

<style scoped>
.ww-settings-section { margin-bottom: 24px; }
.ww-settings-section-title {
  display: flex; align-items: center; gap: 8px;
  margin: 0 0 14px; font-size: 15.5px; font-weight: 600;
}
.ww-settings-section-title::before {
  content: ''; width: 3px; height: 14px; border-radius: 2px;
  background: var(--ww-accent); flex: none;
}
</style>
