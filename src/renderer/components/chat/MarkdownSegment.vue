<!-- 轻量 Markdown 消息正文渲染（对齐 ink-mind MarkdownSegment 的阅读体验）：
     先整体转义 HTML 再解析围栏代码、标题、粗体、行内代码、列表与链接，不执行任何脚本。 -->
<template>
  <div class="ww-markdown" v-html="rendered" />
</template>

<script setup lang="ts">
import { computed } from 'vue'

const props = defineProps<{ text: string }>()

function escapeHtml(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
}

function inline(s: string): string {
  let out = escapeHtml(s)
  // 行内代码先占位，避免内部内容被粗体/链接规则误伤
  const codes: string[] = []
  out = out.replace(/`([^`]+)`/g, (_m, code: string) => {
    codes.push(`<code>${code}</code>`)
    return `\u0000CODE${codes.length - 1}\u0000`
  })
  out = out.replace(/\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g,
    '<a href="$2" target="_blank" rel="noopener noreferrer">$1</a>')
  out = out.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
  out = out.replace(/\u0000CODE(\d+)\u0000/g, (_m, i: string) => codes[Number(i)] ?? '')
  return out
}

function render(text: string): string {
  const lines = text.replace(/\r\n/g, '\n').split('\n')
  const html: string[] = []
  let inCode = false
  let codeLines: string[] = []
  let listType: 'ul' | 'ol' | null = null
  const closeList = () => { if (listType) { html.push(`</${listType}>`); listType = null } }
  const flushCode = () => {
    html.push(`<pre><code>${escapeHtml(codeLines.join('\n'))}</code></pre>`)
    codeLines = []
  }
  for (const line of lines) {
    if (line.startsWith('```')) {
      closeList()
      if (inCode) { flushCode(); inCode = false } else { inCode = true }
      continue
    }
    if (inCode) { codeLines.push(line); continue }
    const heading = /^(#{1,4})\s+(.+)$/.exec(line)
    if (heading) {
      closeList()
      const level = Math.min(6, heading[1].length + 2)
      html.push(`<h${level}>${inline(heading[2])}</h${level}>`)
      continue
    }
    const ul = /^\s*[-*]\s+(.+)$/.exec(line)
    const ol = /^\s*\d+\.\s+(.+)$/.exec(line)
    if (ul || ol) {
      const next = ul ? 'ul' : 'ol'
      if (listType !== next) { closeList(); html.push(`<${next}>`); listType = next }
      html.push(`<li>${inline((ul ?? ol)![1])}</li>`)
      continue
    }
    closeList()
    if (!line.trim()) continue
    html.push(`<p>${inline(line)}</p>`)
  }
  closeList()
  if (inCode) flushCode()
  return html.join('')
}

const rendered = computed(() => render(props.text || ''))
</script>

<style scoped>
.ww-markdown :deep(p) { margin: 0 0 6px; }
.ww-markdown :deep(p:last-child) { margin-bottom: 0; }
.ww-markdown :deep(h3), .ww-markdown :deep(h4), .ww-markdown :deep(h5), .ww-markdown :deep(h6) {
  margin: 8px 0 4px; font-family: var(--ww-serif); font-size: 13.5px;
}
.ww-markdown :deep(ul), .ww-markdown :deep(ol) { margin: 4px 0 6px; padding-left: 20px; }
.ww-markdown :deep(li) { margin: 2px 0; }
.ww-markdown :deep(code) {
  padding: 1px 4px; border-radius: 2px; background: var(--ww-surface-2);
  font-family: var(--ww-mono); font-size: 11.5px;
}
.ww-markdown :deep(pre) {
  margin: 6px 0; padding: 8px 10px; overflow-x: auto;
  border: 1px solid var(--ww-border); background: var(--ww-surface-2);
}
.ww-markdown :deep(pre code) { padding: 0; background: transparent; }
.ww-markdown :deep(a) { color: var(--ww-accent); text-decoration: underline; }
</style>
