<template>
  <n-config-provider :theme="darkThemeChoice" :theme-overrides="themeOverrides">
    <n-dialog-provider>
      <n-message-provider>
        <n-notification-provider>
          <router-view />
        </n-notification-provider>
      </n-message-provider>
    </n-dialog-provider>
  </n-config-provider>
</template>

<script setup lang="ts">
import { computed, onMounted, watch } from 'vue'
import { darkTheme, type GlobalThemeOverrides } from 'naive-ui'
import { useWorldStore } from './stores/world'
import { api } from './api'

const store = useWorldStore()
const darkThemeChoice = computed(() => store.theme === 'dark' ? darkTheme : null)
const lightOverrides: GlobalThemeOverrides = {
  common: {
    primaryColor: '#9a3b2c',
    primaryColorHover: '#b04b3b',
    primaryColorPressed: '#7e2f23',
    primaryColorSuppl: '#9a3b2c',
    successColor: '#3f6250',
    warningColor: '#8a6b3d',
    errorColor: '#9a3b2c',
    infoColor: '#726b5f',
    bodyColor: '#f2efe7',
    cardColor: '#fbf9f3',
    modalColor: '#fbf9f3',
    popoverColor: '#fbf9f3',
    tableColor: '#fbf9f3',
    inputColor: '#fbf9f3',
    borderColor: '#d9d2c4',
    textColorBase: '#24211c',
    textColor1: '#24211c',
    textColor2: '#4b463e',
    textColor3: '#726b5f',
    borderRadius: '3px',
    borderRadiusSmall: '2px',
    fontFamily: '-apple-system, BlinkMacSystemFont, "PingFang SC", "Microsoft YaHei", "Segoe UI", sans-serif',
    fontSize: '13px'
  },
  Button: {
    textColorPrimary: '#fbf9f3',
    colorPrimary: '#9a3b2c',
    colorPrimaryHover: '#b04b3b',
    colorPrimaryPressed: '#7e2f23',
    border: '1px solid #d9d2c4'
  },
  Input: { border: '1px solid #d9d2c4', borderHover: '1px solid #b8ae9c', borderFocus: '1px solid #9a3b2c' },
  Tag: { borderRadius: '2px' }
}
const darkOverrides: GlobalThemeOverrides = {
  common: {
    ...lightOverrides.common,
    primaryColor: '#c96a56',
    primaryColorHover: '#d8806d',
    primaryColorPressed: '#a95443',
    primaryColorSuppl: '#c96a56',
    successColor: '#7ea48d',
    warningColor: '#b89862',
    errorColor: '#c96a56',
    bodyColor: '#191816',
    cardColor: '#23211d',
    modalColor: '#23211d',
    popoverColor: '#23211d',
    tableColor: '#23211d',
    inputColor: '#23211d',
    borderColor: '#3a352e',
    textColorBase: '#e6dfd1',
    textColor1: '#e6dfd1',
    textColor2: '#cfc7b8',
    textColor3: '#a19888'
  },
  Button: {
    textColorPrimary: '#1e1c19',
    colorPrimary: '#c96a56',
    colorPrimaryHover: '#d8806d',
    colorPrimaryPressed: '#a95443',
    border: '1px solid #3a352e'
  },
  Input: { border: '1px solid #3a352e', borderHover: '1px solid #544d42', borderFocus: '1px solid #c96a56' }
}
const themeOverrides = computed(() => store.theme === 'dark' ? darkOverrides : lightOverrides)

// Windows 下把应用顶栏接入系统窗口覆盖按钮（WCO）：标记平台、按当前主题同步原生按钮配色。
function syncWindowChrome() {
  const isWindows = /Windows/i.test(navigator.userAgent)
  document.documentElement.classList.toggle('ww-win', isWindows)
  if (!isWindows) return
  const styles = getComputedStyle(document.documentElement)
  const color = styles.getPropertyValue('--ww-surface').trim()
  const symbolColor = styles.getPropertyValue('--ww-text').trim()
  if (!color) return
  void api.titlebar.setOverlay({ color, symbolColor, height: 52 }).catch((err) => {
    console.warn('[WorldWeaver] 同步标题栏配色失败:', err)
  })
}

watch(() => store.theme, (v) => {
  document.documentElement.classList.toggle('dark', v === 'dark')
  syncWindowChrome()
}, { immediate: true })

onMounted(() => {
  syncWindowChrome()
  void store.init()
})
</script>
