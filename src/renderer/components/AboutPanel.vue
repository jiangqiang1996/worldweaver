<!-- 关于作者面板：软件信息、作者、仓库链接与支持方式。
     worldweaver 暂无独立设置导航 / constants 文案真源，文案按本项目约定内联于组件（与 SettingsView 一致）；
     版本号在构建期由 Vite 从 package.json 内联（单一版本真源，渲染层不运行时读盘、不硬编码字面量）；
     图片为随包资源（src/renderer/assets/author），经 Vite 资源管线指纹化，不走运行时文件读取。 -->
<template>
  <div class="wizard-section about-panel" data-testid="about-panel">
    <h3>关于作者</h3>

    <div class="about-head">
      <p class="about-intro">世界织者（WorldWeaver）是一款本地优先、多角色 Agent 驱动的世界模拟与自动编年史桌面应用，由随心独立开发与维护。</p>
      <p class="about-stack ww-muted">技术栈：Electron + Vue 3 + Naive UI + TypeScript + zod + DeepSeek Harness（dsh）+ AI SDK + CodeMirror 6。</p>
    </div>

    <div class="about-meta">
      <div class="about-meta-row">
        <span class="about-meta-label">作者</span>
        <span class="about-meta-value" data-testid="about-author-name">随心</span>
      </div>
      <div class="about-meta-row">
        <span class="about-meta-label">版本</span>
        <span class="about-meta-value">{{ version }}</span>
      </div>
    </div>

    <section class="about-block" data-testid="about-links">
      <h4 class="about-block-title">相关链接</h4>
      <div class="about-links">
        <a
          v-for="link in repoLinks"
          :key="link.url"
          class="about-repo-link"
          :href="link.url"
          target="_blank"
          rel="noopener noreferrer"
        >
          {{ link.label }}<span class="about-link-url">{{ link.url }}</span>
        </a>
      </div>
    </section>

    <section class="about-block" data-testid="about-support">
      <h4 class="about-block-title">支持作者</h4>
      <p class="about-support-intro">开源不易，如果世界织者对你有帮助，欢迎请作者喝一杯咖啡，或关注作者的公众号、视频号与抖音号。</p>
      <!-- 四张支持方式卡片：赞赏码 / 公众号 / 视频号 / 抖音号。网格随宽度自适应换列，
           图片按原始比例显示（不裁剪二维码边缘），点击卡片在新窗口打开原图便于扫码。 -->
      <div class="about-support-grid">
        <figure v-for="card in supportCards" :key="card.title" class="about-support-card">
          <a :href="card.src" target="_blank" rel="noopener noreferrer" class="about-support-image-link">
            <img :src="card.src" :alt="card.title" class="about-support-image" loading="lazy">
          </a>
          <figcaption class="about-support-caption">
            <span class="about-support-title">{{ card.title }}</span>
            <span v-if="card.hint" class="about-support-hint">{{ card.hint }}</span>
          </figcaption>
        </figure>
      </div>
    </section>
  </div>
</template>

<script setup lang="ts">
import rewardImage from '../assets/author/reward.png'
import officialAccountImage from '../assets/author/official-account.png'
import wechatChannelsImage from '../assets/author/wechat-channels.jpg'
import douyinImage from '../assets/author/douyin.png'
import pkg from '../../../package.json'

interface RepoLink {
  label: string
  url: string
}

interface SupportCard {
  title: string
  src: string
  hint?: string
}

/** 应用版本号：构建期内联自 package.json（app.getVersion() 同源）。 */
const version: string = pkg.version

/** 同时提供 GitHub 主仓库与 Gitee 镜像（覆盖 ink-mind 仅 Gitee 单链接）。 */
const repoLinks: RepoLink[] = [
  { label: 'GitHub 仓库', url: 'https://github.com/jiangqiang1996/worldweaver' },
  { label: 'Gitee 镜像', url: 'https://gitee.com/jiangqiang1996/worldweaver' }
]

const supportCards: SupportCard[] = [
  { title: '赞赏码', src: rewardImage },
  { title: '微信公众号', src: officialAccountImage },
  { title: '微信视频号', src: wechatChannelsImage },
  { title: '抖音号', src: douyinImage, hint: '作者不定时直播分享 ComfyUI、漫剧、小说与 AI 使用技巧' }
]
</script>

<style scoped>
.about-panel { display: grid; gap: 14px; }
.about-panel > h3 { margin: 0; }
.about-head { display: grid; gap: 6px; }
.about-intro { margin: 0; color: var(--ww-text); font-size: 13px; line-height: 1.8; }
.about-stack { margin: 0; font-size: 12px; line-height: 1.7; }

.about-meta {
  display: grid; gap: 8px; padding: 12px 14px;
  border: 1px solid var(--ww-border); border-radius: 3px; background: var(--ww-surface-2);
}
.about-meta-row { display: flex; align-items: baseline; gap: 14px; }
.about-meta-label { flex: 0 0 5em; color: var(--ww-muted); font-size: 12px; }
.about-meta-value { color: var(--ww-text); font-size: 13px; font-weight: 600; }

.about-block { display: grid; gap: 10px; }
.about-block-title {
  margin: 0; padding-bottom: 6px; border-bottom: 1px solid var(--ww-border);
  color: var(--ww-text); font-size: 14px; font-weight: 600;
}
.about-links { display: grid; gap: 6px; }
.about-repo-link {
  display: flex; flex-wrap: wrap; align-items: baseline; gap: 4px 12px;
  color: var(--ww-accent); font-size: 13px; text-decoration: none; word-break: break-all;
}
.about-repo-link:hover { text-decoration: underline; }
.about-link-url { color: var(--ww-muted); font-size: 12px; }

.about-support-intro { margin: 0; color: var(--ww-muted); font-size: 12px; line-height: 1.7; }
.about-support-grid {
  display: grid; grid-template-columns: repeat(auto-fill, minmax(150px, 1fr)); gap: 12px;
}
.about-support-card {
  display: grid; gap: 8px; margin: 0; padding: 10px;
  border: 1px solid var(--ww-border); border-radius: 3px; background: var(--ww-surface-2);
}
.about-support-image-link {
  display: block; border-radius: 2px; overflow: hidden; background: var(--ww-surface);
}
.about-support-image { display: block; width: 100%; height: auto; object-fit: contain; }
.about-support-caption { display: grid; gap: 2px; text-align: center; }
.about-support-title { color: var(--ww-text); font-size: 12.5px; font-weight: 600; }
.about-support-hint { color: var(--ww-muted); font-size: 11px; line-height: 1.6; }
</style>
