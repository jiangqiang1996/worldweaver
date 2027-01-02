<template>
  <div class="wb-shell" v-if="bundle">
    <!-- 顶栏 -->
    <header class="wb-topbar">
      <div class="ww-row" style="min-width: 0">
        <n-button size="small" quaternary @click="router.push('/')">世界库</n-button>
        <span class="ww-border-strong" style="color: var(--ww-border-strong)">/</span>
        <span class="wb-title">{{ bundle.project.name }}</span>
        <span class="wb-year">第 {{ bundle.project.frontier }} 年</span>
        <span class="wb-status">
          <i class="wb-status-dot" :class="{ busy: store.isRunning || !!store.liveFrame?.running }" />
          {{ store.liveFrame?.running ? '实时演化中' : store.runStatus.runState === 'running' ? '模拟中' : store.runStatus.runState === 'paused' ? '已暂停' : '空闲' }}
        </span>
      </div>
      <div class="ww-row" style="gap: 6px">
        <n-button size="small" type="primary" :disabled="store.isRunning" @click="stepYear">单步 +1 年</n-button>
        <n-button size="small" :disabled="store.isRunning" @click="runYears(5)">快进 5 年</n-button>
        <n-button v-if="store.isRunning" size="small" @click="store.cancel()">取消快进</n-button>
        <n-button
          size="small"
          :type="store.autoEvolve ? 'warning' : 'primary'"
          :disabled="store.isRunning"
          data-testid="auto-evolve-toggle"
          @click="onToggleAuto"
        >{{ store.autoEvolve ? '停止演化' : '自动演化' }}</n-button>
        <span class="wb-status ww-num" style="margin: 0 6px">种子 {{ bundle.project.config.seed }} · 重演 {{ bundle.project.config.rerollCount }} · Token {{ bundle.project.stats.totalTokens }}</span>
        <n-button size="small" quaternary @click="toggleTheme">{{ store.theme === 'dark' ? '浅色' : '深色' }}</n-button>
        <n-button size="small" quaternary @click="router.push('/settings')">设置</n-button>
      </div>
    </header>

    <n-alert v-if="store.lastError" type="error" closable style="margin: 8px 12px 0" @close="store.lastError = ''">
      {{ store.lastError }}
    </n-alert>

    <div class="wb-body">
      <!-- 左栏：档案索引 -->
      <aside class="wb-left">
        <div class="wb-left-group">现世</div>
        <div class="nav-item" :class="{ active: activeNav === 'live' }" @click="activeNav = 'live'">
          <span class="nav-num">01</span>实时舆图
        </div>
        <div class="nav-item" :class="{ active: activeNav === 'story' }" @click="openCenter('story')">
          <span class="nav-num">02</span>编年故事
        </div>
        <div class="nav-item" :class="{ active: activeNav === 'relations' }" @click="activeNav = 'relations'">
          <span class="nav-num">03</span>关系网<span class="nav-count">{{ snapshotState.characters.length }}</span>
        </div>
        <div class="nav-item" :class="{ active: activeNav === 'evolution' }" @click="activeNav = 'evolution'">
          <span class="nav-num">04</span>自我演化
        </div>

        <div class="wb-left-group" style="margin-top: 10px">档案</div>
        <div class="nav-item" :class="{ active: activeNav === 'characters' }" @click="activeNav = 'characters'">
          <span class="nav-num">05</span>角色<span class="nav-count">{{ snapshotState.characters.length }}</span>
        </div>
        <div class="nav-item" :class="{ active: activeNav === 'factions' }" @click="activeNav = 'factions'">
          <span class="nav-num">06</span>势力<span class="nav-count">{{ snapshotState.factions.length }}</span>
        </div>
        <div class="nav-item" :class="{ active: activeNav === 'powerSystems' }" @click="activeNav = 'powerSystems'">
          <span class="nav-num">07</span>体系<span class="nav-count">{{ snapshotState.powerSystems.length }}</span>
        </div>
        <div class="nav-item" :class="{ active: activeNav === 'items' }" @click="activeNav = 'items'">
          <span class="nav-num">08</span>宝物<span class="nav-count">{{ snapshotState.items.length }}</span>
        </div>
        <div class="nav-item" :class="{ active: activeNav === 'regions' }" @click="activeNav = 'regions'">
          <span class="nav-num">09</span>区域<span class="nav-count">{{ snapshotState.regions.length }}</span>
        </div>

        <div class="wb-left-group" style="margin-top: 10px">记录</div>
        <div class="nav-item" :class="{ active: activeNav === 'divine' }" @click="activeNav = 'divine'">
          <span class="nav-num">10</span>神谕<span class="nav-count">{{ bundle.commands.length }}</span>
        </div>
        <div class="nav-item" :class="{ active: activeNav === 'debug' }" @click="activeNav = 'debug'">
          <span class="nav-num">11</span>调试
        </div>

        <div class="wb-left-group" style="margin-top: 10px">输出</div>
        <div class="nav-item" @click="exportChronicle"><span class="nav-num">—</span>导出编年史</div>
        <div class="nav-item" @click="openChapterModal"><span class="nav-num">—</span>生成章节初稿</div>
      </aside>

      <!-- 中央 -->
      <main class="wb-center">
        <LiveWorldView
          v-if="activeNav === 'live'"
          :frame="store.liveFrame"
          @start="onLiveStart"
          @pause="onLivePause"
          @speed="onLiveSpeed"
        />
        <RelationNetworkView
          v-else-if="activeNav === 'relations'"
          :state="snapshotState"
          :events="bundle.events"
          :frontier="bundle.project.frontier"
          :disabled="presetDisabled"
          @divine="onPresetDivine"
          @inspect-event="onInspectEvent"
        />
        <EvolutionView
          v-else-if="activeNav === 'evolution'"
          :state="snapshotState"
          :events="bundle.events"
          :start-year="bundle.project.startYear"
          :frontier="bundle.project.frontier"
          :auto-running="store.autoEvolve"
          :auto-interval-ms="store.autoIntervalMs"
          :intensity="bundle.project.config.evolutionIntensity"
          :disabled="store.isRunning"
          @toggle-auto="onToggleAuto"
          @interval="onAutoInterval"
          @intensity="onIntensityChange"
          @open-relations="activeNav = 'relations'"
          @inspect-event="onInspectEvent"
        />
        <template v-else>
          <div class="center-bar" v-if="activeNav === 'story'">
            <div class="center-tabs">
              <button class="center-tab" :class="{ active: centerTab === 'story' }" @click="centerTab = 'story'">故事流</button>
              <button class="center-tab" :class="{ active: centerTab === 'chronicle' }" @click="centerTab = 'chronicle'">编年索引</button>
              <button class="center-tab" :class="{ active: centerTab === 'changes' }" @click="centerTab = 'changes'">世界变迁</button>
            </div>
            <div class="ww-row" style="gap: 8px">
              <input v-model="search" class="timeline-input" style="width: 160px; text-align: left" placeholder="检索标题或正文" />
              <select v-model.number="minImportance" class="timeline-input" style="width: 110px; text-align: left" aria-label="重要度筛选">
                <option v-for="o in importanceFilterOptions" :key="o.value" :value="o.value">{{ o.label }}</option>
              </select>
              <label class="ww-muted" style="display: inline-flex; align-items: center; gap: 4px; font-size: 11.5px; cursor: pointer">
                <input v-model="onlyDivine" type="checkbox" /> 仅神谕
              </label>
            </div>
          </div>

          <div v-if="viewYear < bundle.project.frontier" class="lookback-bar ww-between">
            <span>历史回看：第 {{ viewYear }} 年末的只读快照，不会更改当前世界线。</span>
            <n-button size="tiny" quaternary @click="setViewYear(bundle.project.frontier)">回到前沿</n-button>
          </div>

          <div class="ww-scroll" style="flex: 1">
            <!-- 故事流 / 编年索引 / 世界变迁 -->
            <div v-if="activeNav === 'story'" class="story-list">
              <template v-if="centerTab === 'story'">
                <template v-for="group in groupedEvents" :key="group.year">
                  <div class="story-year-divider">
                    <span class="story-year-num">第 {{ group.year }} 年</span>
                    <span class="story-year-label">{{ group.events.length }} 条记事</span>
                  </div>
                  <div
                    v-for="e in group.events"
                    :key="e.id"
                    class="story-card"
                    :class="[`imp-${e.importance}`, { selected: selectedEventId === e.id }]"
                    @click="selectEvent(e)"
                  >
                    <div class="ww-between">
                      <div class="ww-row" style="gap: 7px; min-width: 0">
                        <span v-if="e.source === 'divine'" class="ww-seal" title="神谕">谕</span>
                        <span class="story-card-title">{{ e.title }}</span>
                      </div>
                      <span class="ww-muted ww-num" style="font-size: 11px; white-space: nowrap">
                        <span class="imp-mark" :class="e.importance >= 5 ? 'hot' : e.importance === 4 ? 'warm' : ''">{{ '◆'.repeat(Math.min(3, Math.max(1, e.importance - 2))) }}</span>
                        #{{ e.sequence }}
                      </span>
                    </div>
                    <div class="story-card-summary">{{ e.summary }}</div>
                    <div class="story-card-meta">
                      <span>{{ eventTypeLabel(e.type) }}</span>
                      <template v-for="pid in e.participantIds.slice(0, 4)" :key="pid">
                        <span class="sep">·</span><span>{{ charName(pid) }}</span>
                      </template>
                      <template v-if="e.factionIds.length">
                        <span class="sep">·</span><span>{{ e.factionIds.map(factionName).join('、') }}</span>
                      </template>
                      <template v-if="e.regionId">
                        <span class="sep">·</span><span>{{ regionName(e.regionId) }}</span>
                      </template>
                    </div>
                    <div v-if="selectedEventId === e.id" class="story-card-narrative">{{ e.narrative }}</div>
                  </div>
                </template>
                <div v-if="!groupedEvents.length" class="ww-muted" style="padding: 60px 0; text-align: center">
                  当前筛选下尚无记事，点击「单步 +1 年」开始推演。
                </div>
              </template>

              <table v-else-if="centerTab === 'chronicle'" class="chronicle-table">
                <thead>
                  <tr><th style="width: 74px">年份</th><th>记事</th><th style="width: 80px">类别</th><th style="width: 84px">重要度</th><th style="width: 64px">来源</th></tr>
                </thead>
                <tbody>
                  <tr v-for="e in filteredEvents" :key="e.id" :class="{ selected: selectedEventId === e.id }" @click="selectEvent(e)">
                    <td class="ww-num ww-muted">{{ e.year }}</td>
                    <td class="chronicle-title">{{ e.title }}</td>
                    <td class="ww-muted">{{ eventTypeLabel(e.type) }}</td>
                    <td><span class="imp-mark" :class="e.importance >= 5 ? 'hot' : e.importance === 4 ? 'warm' : ''">{{ '◆'.repeat(Math.min(3, Math.max(1, e.importance - 2))) }}</span></td>
                    <td>{{ e.source === 'divine' ? '神谕' : '推演' }}</td>
                  </tr>
                </tbody>
              </table>
              <div v-if="centerTab === 'chronicle' && !filteredEvents.length" class="ww-muted" style="padding: 60px 0; text-align: center">尚无编年条目</div>

              <template v-else>
                <div class="story-year-divider"><span class="story-year-num">格局变迁</span><span class="story-year-label">{{ worldChangeEvents.length }} 条</span></div>
                <div v-for="e in worldChangeEvents" :key="e.id" class="story-card" :class="[`imp-${e.importance}`, { selected: selectedEventId === e.id }]" @click="selectEvent(e)">
                  <div class="ww-between">
                    <span class="story-card-title">{{ e.title }}</span>
                    <span class="ww-muted ww-num" style="font-size: 11px">第 {{ e.year }} 年</span>
                  </div>
                  <div class="story-card-summary">{{ e.summary }}</div>
                  <div class="story-card-meta">
                    <span>前因：{{ e.causeEventIds.length ? e.causeEventIds.join('、') : '神谕或初始' }}</span>
                    <span class="sep">|</span>
                    <span>{{ e.effects.length }} 项状态变更</span>
                  </div>
                  <div v-if="selectedEventId === e.id" class="story-card-narrative">{{ e.narrative }}</div>
                </div>
                <div v-if="!worldChangeEvents.length" class="ww-muted" style="padding: 60px 0; text-align: center">尚无世界格局变迁</div>
              </template>
              <div v-if="hasMoreEvents" class="ww-row" style="justify-content: center; padding: 16px 0">
                <n-button size="small" quaternary @click="visibleLimit += 200">
                  加载更多（剩余 {{ filteredAll.length - filteredEvents.length }} 条）
                </n-button>
              </div>
            </div>

            <!-- 档案与记录 -->
            <div v-else class="archive-list">
              <div class="ww-between" style="margin-bottom: 12px">
                <h3 style="margin: 0; font-size: 18px">{{ navLabel }}</h3>
                <span class="ww-muted" style="font-size: 11.5px">{{ viewYear < bundle.project.frontier ? `第 ${viewYear} 年末快照` : '当前世界状态' }}</span>
              </div>

              <div v-if="activeNav === 'debug'" class="ww-card" style="padding: 14px 16px">
                <div class="ww-mono" style="font-size: 12px; line-height: 2.1">
                  <div>前沿年份：{{ bundle.project.frontier }} / 起始 {{ bundle.project.startYear }}</div>
                  <div>主种子：{{ bundle.project.config.seed }} · 回退次数：{{ bundle.project.config.rerollCount }} · 盐：{{ bundle.project.config.rerollSalt || '(无)' }}</div>
                  <div>调用次数：{{ bundle.project.stats.totalCalls }} · 累计 Token：{{ bundle.project.stats.totalTokens }}</div>
                  <div>年度预算：{{ bundle.project.config.budgets.perYearTokens }} · 总预算：{{ bundle.project.config.budgets.totalTokens }}</div>
                  <div>演化强度：{{ bundle.project.config.evolutionIntensity }} · 模型：{{ store.settings?.model || '未配置（离线规则引擎）' }}</div>
                  <div>事件总数：{{ bundle.events.length }} · 神谕总数：{{ bundle.commands.length }}</div>
                </div>
                <div class="inspector-label">最近推送</div>
                <div v-for="(p, i) in store.recentPush.slice(-8).reverse()" :key="i" class="diff-line">
                  {{ p.type }} · {{ ('reason' in p ? p.reason : '') || ('currentYear' in p ? p.currentYear : '') }} {{ ('message' in p ? p.message : '') || '' }}
                </div>
              </div>

              <div v-else-if="activeNav === 'divine'">
                <div v-for="c in [...bundle.commands].reverse()" :key="c.id" class="archive-row" style="display: block; margin-bottom: 8px; cursor: default">
                  <div class="ww-between">
                    <div class="ww-row" style="gap: 8px">
                      <span class="ww-seal">谕</span>
                      <span class="ww-serif" style="font-size: 14px">第 {{ c.year }} 年</span>
                      <span class="ww-pill" :class="c.status === 'applied' ? 'good' : c.status === 'failed' ? 'bad' : 'warn'">{{ statusLabel(c.status) }}</span>
                    </div>
                    <span class="ww-muted ww-num" style="font-size: 11px">{{ formatTime(c.createdAt) }}</span>
                  </div>
                  <div class="ww-serif" style="font-size: 14px; margin: 8px 0 4px">{{ c.rawText }}</div>
                  <div v-if="c.intent?.interpretation" class="ww-muted" style="font-size: 12px">解释：{{ c.intent.interpretation }}</div>
                  <div v-if="c.error" style="color: var(--ww-danger); font-size: 12px">{{ c.error }}</div>
                  <div v-if="c.intent?.changes?.length" class="ww-muted ww-num" style="font-size: 11px; margin-top: 4px">
                    状态变更 {{ c.intent.changes.length }} 条 · 事件 {{ c.eventIds.join('、') }}
                  </div>
                </div>
                <div v-if="!bundle.commands.length" class="ww-muted" style="padding: 40px 0; text-align: center">尚无神谕，可在底部项目助手（神谕）下达第一条。</div>
              </div>

              <template v-else>
                <input v-if="archiveList.length > 6" v-model="archiveSearch" class="timeline-input" style="width: 220px; text-align: left; margin-bottom: 10px" placeholder="筛选条目" />
                <div v-for="item in filteredArchive" :key="item.id" class="archive-row"
                  :class="{ dead: item.dead }" @click="selectedEntity = item">
                  <div>
                    <div class="archive-name">
                      {{ item.name }}
                      <span v-if="item.status" class="ww-pill" :class="statusPillClass(item.status)" style="margin-left: 6px">{{ statusLabel(item.status) }}</span>
                    </div>
                    <div class="archive-sub">{{ item.subtitle }}</div>
                  </div>
                  <span class="ww-muted" style="font-size: 11.5px">{{ item.dead ? '已故 · 不可编辑' : '详情 / 编辑' }}</span>
                </div>
                <div v-if="!filteredArchive.length" class="ww-muted" style="padding: 40px 0; text-align: center">暂无条目</div>
              </template>
            </div>
          </div>
        </template>
      </main>

      <!-- 右栏：检查器 -->
      <aside class="wb-right">
        <div class="ww-between" style="margin-bottom: 6px">
          <span class="ww-kicker">检查器</span>
          <n-button v-if="selectedEvent || selectedEntity" size="tiny" quaternary @click="selectedEvent = null; selectedEntity = null; selectedEventId = null">清除</n-button>
        </div>

        <div v-if="selectedEvent">
          <div class="inspector-title">{{ selectedEvent.title }}</div>
          <div class="ww-muted ww-num" style="font-size: 11.5px; margin-top: 4px">
            第 {{ selectedEvent.year }} 年 · {{ eventTypeLabel(selectedEvent.type) }} · 重要度 {{ selectedEvent.importance }}
          </div>
          <div class="inspector-label">叙事</div>
          <div class="inspector-body">{{ selectedEvent.narrative }}</div>
          <div class="inspector-label">前因</div>
          <div v-if="selectedEvent.causeEventIds.length" class="ww-row" style="flex-wrap: wrap; gap: 4px">
            <n-button v-for="cid in selectedEvent.causeEventIds" :key="cid" size="tiny" quaternary type="primary" @click="jumpToEvent(cid)">
              {{ eventTitle(cid) }}
            </n-button>
          </div>
          <div v-else class="ww-muted" style="font-size: 12px">无</div>
          <div class="inspector-label">状态变更（{{ selectedEvent.effects.length }}）</div>
          <div v-for="(ef, idx) in selectedEvent.effects" :key="idx" class="diff-line">
            <span class="op">{{ ef.op }}</span>{{ ef.path }}<span v-if="ef.value !== undefined"> = {{ shortValue(ef.value) }}</span>
          </div>
          <div v-if="!selectedEvent.effects.length" class="ww-muted" style="font-size: 12px">无</div>
        </div>

        <div v-else-if="selectedEntity">
          <div class="ww-between">
            <div class="inspector-title">{{ selectedEntity.name }}</div>
            <n-button v-if="canEditSelectedCharacter" size="tiny" type="primary" quaternary @click="openCharacterEdit">编辑角色</n-button>
          </div>
          <span v-if="selectedEntity.status" class="ww-pill" :class="statusPillClass(selectedEntity.status)">{{ statusLabel(selectedEntity.status) }}</span>
          <div class="ww-muted" style="font-size: 11.5px; margin: 8px 0">{{ selectedEntity.subtitle }}</div>
          <div v-if="selectedEntity.dead" class="ww-muted" style="font-size: 11.5px; margin-bottom: 8px; color: var(--ww-danger)">
            该角色已故，档案已锁定，不可编辑。
          </div>
          <div class="inspector-body" style="font-size: 13px">{{ selectedEntity.description }}</div>
          <div v-if="selectedEntity.extra" class="diff-line" style="margin-top: 10px; white-space: pre-wrap">{{ selectedEntity.extra }}</div>
          <div class="inspector-label">相关记事</div>
          <div v-for="e in relatedEvents(selectedEntity.id)" :key="e.id" style="margin-top: 5px">
            <n-button size="tiny" quaternary type="primary" @click="selectEvent(e)">第 {{ e.year }} 年 · {{ e.title }}</n-button>
          </div>
        </div>

        <div v-else>
          <div class="ww-muted" style="font-size: 12px; line-height: 1.8">
            点击记事或档案条目，在此查看叙事、因果与状态差异。
          </div>
          <div class="inspector-label">世界公理</div>
          <div v-for="(r, i) in snapshotState.rules" :key="i" class="ww-serif" style="font-size: 12.5px; margin-bottom: 5px">· {{ r }}</div>
          <div v-if="!snapshotState.rules.length" class="ww-muted" style="font-size: 12px">无</div>
        </div>
      </aside>
    </div>

    <!-- 底部：纪年标尺 + 朱笔神谕 -->
    <div class="wb-bottom">
      <TimelineBar
        :start-year="bundle.project.startYear"
        :frontier="bundle.project.frontier"
        :view-year="viewYear"
        :events="bundle.events"
        :disabled="store.isRunning"
        @view="setViewYear($event)"
        @rewind="onTimelineRewind"
      />
      <div class="divine-wrap" data-testid="project-assistant">
        <div class="ww-between" style="margin-bottom: 6px">
          <span class="ww-muted" style="font-size: 11px">项目级助手即神谕：任意自然语言均由独立代理逐角色分析影响与认知边界；问答不会改动世界状态；可开启联网检索</span>
          <n-button size="tiny" quaternary :disabled="!canReroll" @click="confirmReroll">回退并重演到原前沿（新随机源）</n-button>
        </div>
        <div style="height: 236px; border: 1px solid var(--ww-border); border-radius: 3px; overflow: hidden">
          <ChatPanel
            scope="project"
            :world-id="bundle.project.id"
            title="项目助手 · 神谕"
            subtitle="任意自然语言权威生效 · 逐角色隔离认知与内心 · 支持联网搜索"
            assistant-name="神谕代理"
            empty-title="向此世界降下神谕，或询问世界近况"
            empty-hint="例如「A 的父亲骤然离世，此事仅 A 一人知晓」「让李四内心变坏」；开启联网搜索可让神谕参考真实资料。"
            :suggestions="divineSuggestions"
            draft-key="project-assistant"
            input-class="divine-input"
            placeholder="可书写任何神谕，例如：A 的父亲骤然离世，此事仅 A 一人知晓；让李四内心变坏，暗中算计同门；天降陨石毁灭青云宗……"
            compact
          />
        </div>
        <div class="divine-foot">
          <span class="ww-muted" style="font-size: 11px">回退至神谕生效之前可完整撤销其影响 · Enter / Ctrl+Enter 发送，Shift+Enter 换行</span>
        </div>
      </div>
    </div>

    <!-- 回退二次确认 -->
    <n-modal v-model:show="showRewindConfirm" preset="dialog" title="确认回退时间轴" positive-text="确认回退" negative-text="取消" @positive-click="executeRewind">
      <div style="line-height: 1.9">
        <div style="padding: 8px 12px; border-left: 2px solid var(--ww-accent); background: var(--ww-accent-soft); font-size: 12.5px">
          第 {{ pendingRewindYear }} 年之后的已发生事件、角色记忆、神谕与快照将被丢弃且不可恢复。第 {{ pendingRewindYear }} 年及以前的历史与状态哈希保持不变。
        </div>
        <n-checkbox v-model:checked="rerollAfterRewind" style="margin-top: 12px">回退后立即以新随机源重演到原前沿（第 {{ bundle.project.frontier }} 年）</n-checkbox>
      </div>
    </n-modal>

    <!-- 导出 / 章节弹窗 -->
    <n-modal v-model:show="showExportModal" preset="card" :title="exportTitle" style="width: 760px; max-width: 92vw">
      <CodeMirrorEditor v-model="exportText" language="markdown" style="height: 420px" />
      <template #footer>
        <div class="ww-row" style="justify-content: flex-end">
          <n-button size="small" :disabled="exportLoading" @click="copyExport">复制到剪贴板</n-button>
          <n-button size="small" type="primary" :disabled="exportLoading" @click="downloadExport">下载 .md</n-button>
        </div>
      </template>
    </n-modal>

    <!-- 在世角色编辑弹窗 -->
    <n-modal v-model:show="showCharacterEdit" preset="card" title="编辑角色档案" style="width: 620px; max-width: 92vw">
      <div v-if="characterEdit" class="wizard-grid">
        <n-form-item label="姓名"><n-input v-model:value="characterEdit.name" size="small" /></n-form-item>
        <n-form-item label="身份"><n-input v-model:value="characterEdit.identity" size="small" /></n-form-item>
        <n-form-item label="Agent 温度" description="0–2；留空继承全局模型温度">
          <n-input-number v-model:value="characterEdit.temperature" size="small" :min="0" :max="2" :step="0.1"
            clearable placeholder="继承全局" style="width: 100%" />
        </n-form-item>
        <n-form-item label="Agent 重要度">
          <n-select v-model:value="characterEdit.importance" size="small" :options="importanceOptions" />
        </n-form-item>
        <n-form-item label="启用自主行动">
          <n-switch v-model:value="characterEdit.enabled" />
        </n-form-item>
        <n-form-item label="寿元（岁）" description="留空则继承当前境界设定">
          <n-input-number v-model:value="characterEdit.lifespanYears" size="small" :min="1" clearable
            placeholder="继承境界" style="width: 100%" />
        </n-form-item>
        <n-form-item label="性格" style="grid-column: 1 / -1">
          <n-input :value="characterEdit.personality" size="small"
            @update:value="(v: string) => characterEdit && (characterEdit.personality = v)" placeholder="顿号分隔" />
        </n-form-item>
        <n-form-item label="心性倾向">
          <n-select v-model:value="characterEdit.moral" size="small" clearable :options="moralOptions" />
        </n-form-item>
        <n-form-item label="内心想法 / 心性" style="grid-column: 1 / -1" description="可直接改写角色内心念头，如「内心变坏，暗中算计同门」或「幡然悔悟，决意护世」">
          <n-input v-model:value="characterEdit.mindset" type="textarea" size="small" :autosize="{ minRows: 2, maxRows: 5 }"
            placeholder="描述角色此刻的内心想法与善恶倾向" />
        </n-form-item>
        <n-form-item label="目标" style="grid-column: 1 / -1">
          <n-input :value="characterEdit.goals" size="small"
            @update:value="(v: string) => characterEdit && (characterEdit.goals = v)" placeholder="顿号分隔" />
        </n-form-item>
      </div>
      <template #footer>
        <div class="ww-row" style="justify-content: flex-end; gap: 8px">
          <n-button size="small" @click="showCharacterEdit = false">取消</n-button>
          <n-button size="small" type="primary" :loading="savingCharacter" @click="saveCharacterEdit">保存角色</n-button>
        </div>
      </template>
    </n-modal>
  </div>
  <div v-else class="ww-page" style="align-items: center; justify-content: center; gap: 14px">
    <template v-if="loadError">
      <n-alert type="error" :title="loadError" style="max-width: 520px" />
      <n-button size="small" @click="loadCurrent">重试打开世界</n-button>
      <n-button size="small" quaternary @click="router.push('/')">返回世界库</n-button>
    </template>
    <n-spin v-else size="large" />
  </div>
</template>

<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref, watch } from 'vue'
import { useRouter } from 'vue-router'
import { useMessage } from 'naive-ui'
import TimelineBar from '../components/TimelineBar.vue'
import CodeMirrorEditor from '../components/CodeMirrorEditor.vue'
import LiveWorldView from '../components/LiveWorldView.vue'
import RelationNetworkView from '../components/RelationNetworkView.vue'
import EvolutionView from '../components/EvolutionView.vue'
import ChatPanel from '../components/chat/ChatPanel.vue'
import { api } from '../api'
import { useWorldStore } from '../stores/world'
import type { WorldEvent, WorldState } from '../../shared/schema'
import { realmName, relationsList } from '../../shared/engine/selectors'

const props = defineProps<{ id: string }>()
const router = useRouter()
const store = useWorldStore()
const message = useMessage()

const activeNav = ref<'live' | 'story' | 'relations' | 'evolution' | 'characters' | 'factions' | 'powerSystems' | 'items' | 'regions' | 'divine' | 'debug'>('live')
const centerTab = ref<'story' | 'chronicle' | 'changes'>('story')
const search = ref('')
const minImportance = ref(1)
const onlyDivine = ref(false)
const archiveSearch = ref('')
const viewYear = ref(0)
/** 是否跟随前沿：仅当用户主动点选历史回看时才脱离前沿，推演过程中自动跟随最新年份。 */
const followingFrontier = ref(true)
function setViewYear(y: number) {
  followingFrontier.value = y >= (bundle.value?.project.frontier ?? 0)
  viewYear.value = y
}
const historyState = ref<WorldState | null>(null)
const selectedEvent = ref<WorldEvent | null>(null)
const selectedEventId = ref<string | null>(null)
const selectedEntity = ref<ArchiveEntry | null>(null)
const divineSuggestions = [
  '从此此界禁止在青云山斗法',
  '张三的父亲昨夜离世，此事仅张三一人知晓，张三内心变坏',
  '天降陨石毁灭后山禁地，并赐下一件神器',
  '联网搜索古代宗门制度，为本世界补全新规'
]
const showRewindConfirm = ref(false)
const pendingRewindYear = ref(0)
const rerollAfterRewind = ref(false)
const showExportModal = ref(false)
const showCharacterEdit = ref(false)
const savingCharacter = ref(false)
const characterEdit = ref<{
  name: string
  identity: string
  personality: string
  mindset: string
  moral: 'good' | 'neutral' | 'evil' | null
  goals: string
  temperature: number | null
  importance: 'major' | 'normal' | 'minor'
  enabled: boolean
  lifespanYears: number | null
} | null>(null)
const importanceOptions = [
  { label: '核心 major', value: 'major' },
  { label: '重要 normal', value: 'normal' },
  { label: '背景 minor', value: 'minor' }
]
const moralOptions = [
  { label: '向善', value: 'good' },
  { label: '中立', value: 'neutral' },
  { label: '向恶', value: 'evil' }
]
const exportLoading = ref(false)
const exportText = ref('')
const exportTitle = ref('')
const loadError = ref('')
let snapshotSeq = 0

interface ArchiveEntry {
  id: string
  name: string
  subtitle: string
  description: string
  status?: string
  extra?: string
  kind: string
  dead?: boolean
}

const bundle = computed(() => store.bundle)
const snapshotState = computed<WorldState>(() => historyState.value ?? bundle.value?.state ?? {
  regions: [], factions: [], powerSystems: [], items: [], characters: [], rules: []
})

const importanceFilterOptions = [
  { label: '全部重要度', value: 1 },
  { label: '≥ 2 普通', value: 2 },
  { label: '≥ 3 重要', value: 3 },
  { label: '≥ 4 重大', value: 4 },
  { label: '= 5 史诗', value: 5 }
]

watch(() => store.frontier, (f) => {
  if (followingFrontier.value || viewYear.value === 0 || viewYear.value > f) {
    followingFrontier.value = true
    viewYear.value = f
  }
  if (viewYear.value === f) historyState.value = null
})
watch(viewYear, async (y) => {
  const id = bundle.value?.project.id
  if (!id) return
  const seq = ++snapshotSeq
  if (y >= bundle.value!.project.frontier) { historyState.value = null; return }
  try {
    const snap = await api.worlds.snapshot(id, y)
    if (seq === snapshotSeq && id === currentWorldId.value) historyState.value = snap.state
  } catch (e) {
    if (seq === snapshotSeq) { historyState.value = null; message.error(String(e)) }
  }
})

const currentWorldId = computed(() => bundle.value?.project.id ?? '')

function resetView() {
  snapshotSeq += 1
  followingFrontier.value = true
  viewYear.value = 0
  historyState.value = null
  selectedEvent.value = null
  selectedEventId.value = null
  selectedEntity.value = null
  search.value = ''
  archiveSearch.value = ''
  minImportance.value = 1
  onlyDivine.value = false
  visibleLimit.value = 200
  showRewindConfirm.value = false
  showExportModal.value = false
  loadError.value = ''
}

async function loadCurrent() {
  loadError.value = ''
  resetView()
  try {
    const b = await store.openWorld(props.id)
    if (!b) return
    setViewYear(store.frontier)
    await store.loadLiveView(props.id)
  } catch (e) {
    loadError.value = e instanceof Error ? e.message : String(e)
  }
}

onMounted(() => { void loadCurrent() })
watch(() => props.id, () => { void loadCurrent() })

function onKeydown(e: KeyboardEvent) {
  if (e.key === 'Escape') {
    if (showExportModal.value) showExportModal.value = false
    else if (showRewindConfirm.value) showRewindConfirm.value = false
    else { selectedEvent.value = null; selectedEventId.value = null; selectedEntity.value = null }
  }
}
onMounted(() => window.addEventListener('keydown', onKeydown))
onUnmounted(() => {
  window.removeEventListener('keydown', onKeydown)
  store.stopAutoEvolve()
})

function openCenter(tab: 'story' | 'chronicle' | 'changes') {
  centerTab.value = tab
  activeNav.value = 'story'
}

async function onLiveStart() {
  try {
    await store.startLive(props.id, bundle.value?.project.config.liveSpeed)
    message.success('上帝视角实时模拟已开始')
  } catch (e) { message.error(String(e)) }
}
async function onLivePause() {
  try { await store.pauseLive(props.id) } catch (e) { message.error(String(e)) }
}
async function onLiveSpeed(speed: number) {
  try { await store.setLiveSpeed(props.id, speed) } catch (e) { message.error(String(e)) }
}

const visibleLimit = ref(200)
watch([search, minImportance, onlyDivine, centerTab, viewYear], () => { visibleLimit.value = 200 })
const filteredAll = computed(() => {
  const all = bundle.value?.events ?? []
  return all
    .filter(e => e.year <= viewYear.value)
    .filter(e => e.importance >= minImportance.value)
    .filter(e => !onlyDivine.value || e.source === 'divine')
    .filter(e => !search.value || e.title.includes(search.value) || e.narrative.includes(search.value) || e.summary.includes(search.value))
    .sort((a, b) => a.year - b.year || a.sequence - b.sequence)
})
const filteredEvents = computed(() => filteredAll.value.slice(0, visibleLimit.value))
const hasMoreEvents = computed(() => filteredAll.value.length > visibleLimit.value)
const groupedEvents = computed(() => {
  const groups: Array<{ year: number; events: WorldEvent[] }> = []
  for (const e of filteredEvents.value) {
    let g = groups[groups.length - 1]
    if (!g || g.year !== e.year) { g = { year: e.year, events: [] }; groups.push(g) }
    g.events.push(e)
  }
  return groups
})
const worldChangeEvents = computed(() => filteredEvents.value.filter(e =>
  ['worldchange', 'faction', 'destroy', 'forge', 'breakthrough'].includes(e.type) && e.importance >= 3
))

const archiveList = computed<ArchiveEntry[]>(() => {
  const s = snapshotState.value
  switch (activeNav.value) {
    case 'characters':
      return s.characters.map(c => ({
        id: c.id, name: c.name, kind: 'character', dead: !c.state.alive,
        subtitle: [c.profile.gender, c.profile.age !== undefined ? `${c.profile.age}岁` : '', c.profile.identity].filter(Boolean).join(' · '),
        description: c.profile.background || c.definitionRaw || '无简介',
        status: c.state.alive ? 'alive' : 'dead',
        extra: [
          `境界：${realmName(c, s)}`,
          `位置：${regionName(c.locationRegionId)}`,
          `势力：${factionName(c.affiliationId)}`,
          `Agent 温度：${c.agent.temperature ?? '继承全局'}`,
          `血脉：上代 ${c.lineage.parentIds.map(charName).join('、') || '—'} / 后代 ${c.lineage.childIds.map(charName).join('、') || '—'}`,
          `性格：${c.personality.join('、') || '—'}`,
          `内心：${c.mindset || '—'}${c.moral ? `（${moralLabel(c.moral)}）` : ''}`,
          `目标：${c.goals.map(g => g.text).join('、') || '—'}`,
          `物品：${c.inventoryItemIds.map(id => s.items.find(i => i.id === id)?.name ?? id).join('、') || '—'}`,
          `相识：${relationsList(c).filter(r => r.met !== false).map(r => `${charName(r.targetId)}(${r.affinity})`).join('、') || '素昧平生'}`
        ].join('\n')
      }))
    case 'factions':
      return s.factions.map(f => ({
        id: f.id, name: f.name, kind: 'faction', status: f.status,
        subtitle: `${f.type} · 成员 ${f.memberIds.length + (f.leaderId ? 1 : 0)} · 领地 ${f.regionIds.map(regionName).join('、') || '—'}`,
        description: f.description,
        extra: `目标：${f.goals.join('、') || '—'}\n资源：${f.resources.join('、') || '—'}`
      }))
    case 'powerSystems':
      return s.powerSystems.map(p => ({
        id: p.id, name: p.name, kind: 'powerSystem', status: p.status,
        subtitle: `境界：${p.realms.map(r => r.name).join(' → ')}`,
        description: p.description,
        extra: `路径：${p.paths.map(x => x.name).join('、') || '—'}\n代价：${p.costs.join('、') || '—'}\n禁忌：${p.taboos.join('、') || '—'}`
      }))
    case 'items':
      return s.items.map(i => ({
        id: i.id, name: i.name, kind: 'item', status: i.status,
        subtitle: `${i.rarity} · ${categoryLabel(i.category)} · ${i.ownerCharacterId ? '持有者 ' + charName(i.ownerCharacterId) : regionName(i.locationRegionId)}`,
        description: i.description,
        extra: `能力：${i.ability || '—'}\n代价：${i.cost || '—'}\n出现在：${i.originEventId || '初始设定'}`
      }))
    case 'regions':
      return s.regions.map(r => ({
        id: r.id, name: r.name, kind: 'region', status: r.status,
        subtitle: `${r.terrain || '未知地形'} · 危险度 ${r.danger} · 归属 ${factionName(r.ownerFactionId)}`,
        description: r.description,
        extra: `资源：${r.resources.join('、') || '—'}\n相邻：${r.adjacency.map(regionName).join('、') || '—'}`
      }))
    default: return []
  }
})
const filteredArchive = computed(() => archiveList.value.filter(a =>
  !archiveSearch.value || a.name.includes(archiveSearch.value) || a.description.includes(archiveSearch.value)
))

const navLabel = computed(() => ({
  characters: '角色档案', factions: '势力档案', powerSystems: '修炼体系', items: '宝物谱',
  regions: '区域志', divine: '神谕记录', debug: '调试面板', story: '编年故事', live: '实时舆图',
  relations: '关系网', evolution: '自我演化'
}[activeNav.value]))
const presetDisabled = computed(() =>
  store.isRunning || !!store.liveFrame?.running || (!!bundle.value && viewYear.value < bundle.value.project.frontier)
)
const canReroll = computed(() => !!bundle.value && bundle.value.project.frontier > bundle.value.project.startYear && !store.isRunning)

function onToggleAuto() {
  if (store.autoEvolve) store.stopAutoEvolve('已停止自我演化')
  else store.startAutoEvolve()
}
function onAutoInterval(ms: number) {
  const wasRunning = store.autoEvolve
  store.autoIntervalMs = ms
  if (wasRunning) {
    store.stopAutoEvolve()
    store.startAutoEvolve(ms)
  }
}
async function onIntensityChange(value: string) {
  try {
    await store.updateConfig({ evolutionIntensity: value as 'conservative' | 'balanced' | 'radical' })
    message.success(`演化强度已调整为「${{ conservative: '保守', balanced: '均衡', radical: '激进' }[value] ?? value}」`)
  } catch (e) { message.error(String(e)) }
}
async function onPresetDivine(text: string) {
  const res = await store.divine(text)
  if (res?.applied) message.success('神谕已权威生效，关系已结算')
}
function onInspectEvent(id: string) {
  const e = bundle.value?.events.find(x => x.id === id)
  if (!e) return
  activeNav.value = 'story'
  centerTab.value = 'story'
  selectEvent(e)
}
const canEditSelectedCharacter = computed(() =>
  !!selectedEntity.value && selectedEntity.value.kind === 'character' && !selectedEntity.value.dead &&
  !!bundle.value && viewYear.value >= bundle.value.project.frontier && !store.isRunning && !store.liveFrame?.running
)

function openCharacterEdit() {
  const id = selectedEntity.value?.id
  const ch = snapshotState.value.characters.find((c) => c.id === id)
  if (!ch || !ch.state.alive) return
  characterEdit.value = {
    name: ch.name,
    identity: ch.profile.identity ?? '',
    personality: ch.personality.join('、'),
    mindset: ch.mindset ?? '',
    moral: ch.moral ?? null,
    goals: ch.goals.map((g) => g.text).join('、'),
    temperature: ch.agent.temperature ?? null,
    importance: ch.agent.importance,
    enabled: ch.agent.enabled,
    lifespanYears: ch.state.lifespanYears ?? null
  }
  showCharacterEdit.value = true
}
async function saveCharacterEdit() {
  const form = characterEdit.value
  const id = selectedEntity.value?.id
  if (!form || !id) return
  if (!form.name.trim()) { message.warning('姓名不能为空'); return }
  savingCharacter.value = true
  try {
    const updated = await store.updateCharacter(id, {
      name: form.name.trim(),
      profile: { identity: form.identity.trim() },
      personality: form.personality.split(/[、,，]+/).map(s => s.trim()).filter(Boolean),
      mindset: form.mindset.trim(),
      ...(form.moral ? { moral: form.moral } : {}),
      goals: form.goals.split(/[、,，]+/).map(s => s.trim()).filter(Boolean).map(text => ({ text, priority: 1 })),
      agent: {
        enabled: form.enabled,
        importance: form.importance,
        ...(form.temperature === null ? {} : { temperature: form.temperature })
      },
      ...(form.lifespanYears === null ? {} : { state: { lifespanYears: form.lifespanYears } })
    })
    if (updated) {
      // 从最新状态重算检查器条目，避免身份/温度/血脉等附加信息停留在旧快照
      const fresh = archiveList.value.find((a) => a.id === updated.id)
      if (fresh) selectedEntity.value = fresh
      message.success('角色档案已保存')
    }
    showCharacterEdit.value = false
  } catch (e) { message.error(String(e)) } finally { savingCharacter.value = false }
}

function charName(id?: string) { return snapshotState.value.characters.find(c => c.id === id)?.name ?? id ?? '' }
function factionName(id?: string) { return snapshotState.value.factions.find(f => f.id === id)?.name ?? id ?? '' }
function regionName(id?: string) { return snapshotState.value.regions.find(r => r.id === id)?.name ?? id ?? '' }
function eventTitle(id: string) { return bundle.value?.events.find(e => e.id === id)?.title ?? id }
function statusPillClass(status?: string) {
  if (status === 'destroyed' || status === 'dead' || status === 'ruined' || status === 'lost' || status === 'fragmented' || status === 'failed') return 'bad'
  if (status === 'declining' || status === 'damaged' || status === 'sealed' || status === 'pending') return 'warn'
  return 'good'
}
function statusLabel(status?: string) {
  return ({
    alive: '在世', dead: '已故', active: '存续', declining: '衰落', destroyed: '灭亡',
    normal: '正常', ruined: '废墟', hidden: '隐秘', occupied: '被占',
    intact: '完好', damaged: '受损', lost: '遗失/失传', sealed: '封印', fragmented: '崩坏',
    applied: '已生效', failed: '失败', pending: '待生效'
  } as Record<string, string>)[status ?? ''] ?? status ?? ''
}
function eventTypeLabel(t: string) {
  return ({
    action: '行动', encounter: '相遇', dialogue: '对白', conflict: '冲突', breakthrough: '突破', acquire: '获取',
    forge: '炼制', destroy: '毁灭', faction: '势力', birth: '诞生', death: '陨落', worldchange: '世界变迁',
    divine: '神谕', summary: '阶段总结'
  } as Record<string, string>)[t] ?? t
}
function categoryLabel(c: string) {
  return ({ artifact: '法器', pill: '丹药', manual: '功法', material: '材料', other: '其他' } as Record<string, string>)[c] ?? c
}
function moralLabel(m: 'good' | 'neutral' | 'evil') {
  return ({ good: '向善', neutral: '中立', evil: '向恶' } as const)[m]
}
function shortValue(v: unknown) {
  const s = typeof v === 'string' ? v : JSON.stringify(v)
  return (s ?? '').length > 48 ? s.slice(0, 48) + '…' : s
}
function formatTime(iso: string) {
  try { return new Date(iso).toLocaleString('zh-CN') } catch { return iso }
}
function relatedEvents(id: string) {
  return (bundle.value?.events ?? []).filter(e =>
    e.participantIds.includes(id) || e.factionIds.includes(id) || e.regionId === id ||
    e.effects.some(ef => ef.path.includes(id))
  ).slice(-10).reverse()
}
function selectEvent(e: WorldEvent) {
  selectedEvent.value = e
  selectedEventId.value = e.id
  selectedEntity.value = null
}
function jumpToEvent(id: string) {
  const e = bundle.value?.events.find(x => x.id === id)
  if (e) selectEvent(e)
}
function toggleTheme() { store.setTheme(store.theme === 'dark' ? 'light' : 'dark') }

async function stepYear() {
  try { await store.advance(1) } catch (e) { message.error(String(e)) }
}
async function runYears(n: number) {
  try { await store.advance(n) } catch (e) { message.error(String(e)) }
}
function onTimelineRewind(year: number) {
  if (!bundle.value || year >= bundle.value.project.frontier) return
  pendingRewindYear.value = year
  rerollAfterRewind.value = false
  showRewindConfirm.value = true
}
async function executeRewind() {
  try {
    const res = await store.rewind(pendingRewindYear.value, rerollAfterRewind.value)
    if (!res) return
    setViewYear(res.frontier)
    message.success(`已回退至第 ${res.frontier} 年并重新采样`)
  } catch (e) { message.error(String(e)) }
}
function confirmReroll() {
  if (!bundle.value) return
  pendingRewindYear.value = bundle.value.project.frontier - 1
  rerollAfterRewind.value = true
  showRewindConfirm.value = true
}
async function exportChronicle() {
  if (!bundle.value) return
  exportLoading.value = true
  try {
    exportTitle.value = '编年史导出（Markdown）'
    exportText.value = await api.worlds.chronicle(bundle.value.project.id, { includeDivine: true })
    showExportModal.value = true
  } catch (e) { message.error(String(e)) } finally { exportLoading.value = false }
}
async function openChapterModal() {
  if (!bundle.value) return
  exportLoading.value = true
  try {
    exportTitle.value = '章节初稿（只读生成，不改变模拟状态）'
    const res = await api.worlds.chapter(bundle.value.project.id, bundle.value.project.startYear, bundle.value.project.frontier)
    exportText.value = res.text
    showExportModal.value = true
  } catch (e) { message.error(String(e)) } finally { exportLoading.value = false }
}
async function copyExport() {
  try { await navigator.clipboard.writeText(exportText.value); message.success('已复制') }
  catch { message.warning('剪贴板不可用，请手动选择复制') }
}
function downloadExport() {
  const blob = new Blob([exportText.value], { type: 'text/markdown;charset=utf-8' })
  const a = document.createElement('a')
  a.href = URL.createObjectURL(blob)
  a.download = `${bundle.value?.project.name ?? 'worldweaver'}.md`
  a.click()
  URL.revokeObjectURL(a.href)
}
</script>
