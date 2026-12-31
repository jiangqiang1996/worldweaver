<template>
  <div class="ww-page">
    <header class="wb-topbar">
      <div class="ww-row">
        <n-button size="small" quaternary @click="router.push('/')">← 世界库</n-button>
        <span style="font-weight: 650">创建世界</span>
      </div>
      <div class="ww-row">
        <n-radio-group v-model:value="creationMode" size="small">
          <n-radio-button value="natural">自然语言创建</n-radio-button>
          <n-radio-button value="wizard">分步向导</n-radio-button>
        </n-radio-group>
        <n-button v-if="creationMode === 'wizard'" size="small" text @click="loadSample">载入仙侠示例</n-button>
      </div>
    </header>

    <div v-if="creationMode === 'natural'" class="wizard-shell">
      <n-card title="用一段话描述世界观与角色" size="small">
        <template #header-extra>
          <span class="ww-muted" style="font-size: 11px">由 AI 解析为区域 / 势力 / 体系 / 宝物 / 角色结构，可继续在分步向导中精修</span>
        </template>
        <n-alert type="info" style="margin-bottom: 12px" :show-icon="false">
          自由书写世界名、纪元、格局、规则、区域、势力、宝物与角色设定，无需任何固定格式；模型不可用时由确定性规则引擎解析，原文始终保留。
        </n-alert>
        <n-input
          v-model:value="naturalText" type="textarea" :autosize="{ minRows: 7, maxRows: 14 }"
          :input-props="{ 'data-testid': 'natural-world-input' } as never"
          placeholder="例如：创建一个仙侠世界《天剑纪》，起始 120 年，规则是境界不可越境。天剑宗与血刀门争夺灵脉，区域有天剑峰、后山禁地，宝物有青云印。张三，男，三十岁，天剑宗大弟子，性格沉稳，内心向善，目标是守护宗门……"
        />
        <div class="ww-row" style="justify-content: flex-end; margin-top: 12px; flex-wrap: wrap">
          <n-button size="small" @click="fillNaturalSample">填入示例描述</n-button>
          <n-button size="small" :loading="parsingNatural" data-testid="natural-parse-btn" @click="parseNatural">
            AI 解析为结构
          </n-button>
          <n-button v-if="naturalDraft" size="small" type="primary" :loading="creating" data-testid="natural-create-btn" @click="createFromNatural">
            直接创建世界并进入工作台
          </n-button>
        </div>
      </n-card>

      <n-card v-if="naturalDraft" title="解析结果预览" size="small" data-testid="natural-preview">
        <div class="wizard-grid">
          <n-form-item label="世界名称"><n-input v-model:value="naturalDraft.name" size="small" /></n-form-item>
          <n-form-item label="起始年份"><n-input-number v-model:value="naturalDraft.startYear" :min="1" :max="99999" size="small" style="width: 100%" /></n-form-item>
        </div>
        <div class="ww-muted" style="font-size: 12.5px; margin-bottom: 10px">{{ naturalDraft.summary }}</div>
        <div class="ww-row" style="flex-wrap: wrap; gap: 8px; font-size: 11.5px">
          <span class="ww-pill">区域 {{ naturalDraft.setting.regions.length }}</span>
          <span class="ww-pill">势力 {{ naturalDraft.setting.factions.length }}</span>
          <span class="ww-pill">体系 {{ naturalDraft.setting.powerSystems.length }}</span>
          <span class="ww-pill">宝物 {{ naturalDraft.setting.items.length }}</span>
          <span class="ww-pill">角色 {{ naturalDraft.characters.length }}</span>
          <span class="ww-muted">{{ naturalDraft.setting.regions.map(r => r.name).join('、') }}</span>
        </div>
        <div class="ww-row" style="justify-content: flex-end; margin-top: 12px">
          <n-button size="small" type="primary" quaternary @click="applyNaturalToWizard">应用到分步向导继续编辑 →</n-button>
        </div>
      </n-card>
    </div>

    <div v-else class="wizard-shell">
      <div class="wizard-steps">
        <template v-for="(s, i) in wizardSteps" :key="s.title">
          <div class="wizard-step" :class="{ active: step === i, done: step > i }">
            <div class="wizard-step-num">{{ step > i ? '✓' : `0${i + 1}` }}</div>
            <div>
              <div class="wizard-step-title">{{ s.title }}</div>
              <div class="wizard-step-sub">{{ s.sub }}</div>
            </div>
          </div>
          <div v-if="i < wizardSteps.length - 1" class="wizard-line" />
        </template>
      </div>

      <!-- Step 0 -->
      <n-card v-if="step === 0" title="基本信息" size="small">
        <div style="display: flex; flex-direction: column; gap: 14px">
          <div class="wizard-grid">
            <n-form-item label="世界名称" required>
              <n-input v-model:value="name" placeholder="例如：玄黄纪·青云之劫" />
            </n-form-item>
            <n-form-item label="起始年份">
              <n-input-number v-model:value="startYear" :min="1" :max="99999" style="width: 100%" />
            </n-form-item>
            <n-form-item label="纪元名称">
              <n-input v-model:value="eraName" placeholder="例如：玄黄" />
            </n-form-item>
            <n-form-item label="叙事风格">
              <n-input v-model:value="narrativeStyle" placeholder="古典仙侠，克制而有画面感" />
            </n-form-item>
          </div>
          <n-form-item label="世界观前提（一句话概括大格局）">
            <n-input v-model:value="premise" type="textarea" :autosize="{ minRows: 3, maxRows: 6 }" placeholder="正道与邪道为灵脉相争，后山禁地藏有上古秘辛……" />
          </n-form-item>
          <n-form-item label="世界基调">
            <n-input v-model:value="tone" placeholder="宏大、克制、因果分明" />
          </n-form-item>
          <n-form-item label="宏观规则（每行一条公理）">
            <n-input v-model:value="rulesText" type="textarea" :autosize="{ minRows: 3, maxRows: 6 }" placeholder="天道有常，境界不可贸然越境" />
          </n-form-item>
        </div>
      </n-card>

      <!-- Step 1 -->
      <n-card v-if="step === 1" title="宏观世界设定" size="small">
        <template #header-extra>
          <n-radio-group v-model:value="settingMode" size="small">
            <n-radio-button value="structured">结构化卡片</n-radio-button>
            <n-radio-button value="json">自由文本 / JSON</n-radio-button>
          </n-radio-group>
        </template>

        <div v-if="settingMode === 'json'">
          <n-alert type="info" style="margin-bottom: 10px" :show-icon="false">
            自由编辑 WorldSetting JSON，实时校验；可随时切回卡片视图。世界观只规定大格局，细节交由模拟涌现。
          </n-alert>
          <n-alert v-if="settingErrors.length" type="error" style="margin-bottom: 10px">
            <div v-for="(e, i) in settingErrors" :key="i">{{ e }}</div>
          </n-alert>
          <CodeMirrorEditor v-model="settingJson" language="json" style="height: 420px" />
          <div class="ww-row" style="justify-content: flex-end; margin-top: 10px">
            <n-button size="small" @click="parseSettingJson">校验并应用到卡片</n-button>
          </div>
        </div>

        <div v-else>
          <n-tabs type="line" animated>
            <n-tab-pane name="regions" :tab="`区域 (${setting.regions.length})`">
              <div v-for="r in setting.regions" :key="r.id" class="entity-row">
                <div style="flex: 1; display: flex; flex-direction: column; gap: 6px">
                  <div class="ww-row">
                    <n-input v-model:value="r.name" size="small" placeholder="名称" style="width: 160px" />
                    <n-input v-model:value="r.terrain" size="small" placeholder="地形" style="width: 120px" />
                    <n-input-number v-model:value="r.danger" size="small" :min="0" :max="10" style="width: 90px" placeholder="危险度" />
                    <n-select v-model:value="r.status" size="small" :options="regionStatusOptions" style="width: 110px" />
                  </div>
                  <n-input v-model:value="r.description" size="small" placeholder="描述" />
                </div>
                <n-button size="tiny" quaternary type="error" @click="removeEntity('regions', r.id)">删除</n-button>
              </div>
              <n-button size="small" dashed block @click="addRegion">+ 添加区域</n-button>
            </n-tab-pane>

            <n-tab-pane name="factions" :tab="`势力 (${setting.factions.length})`">
              <div v-for="f in setting.factions" :key="f.id" class="entity-row">
                <div style="flex: 1; display: flex; flex-direction: column; gap: 6px">
                  <div class="ww-row">
                    <n-input v-model:value="f.name" size="small" placeholder="名称" style="width: 160px" />
                    <n-input v-model:value="f.type" size="small" placeholder="类型（宗门/家族/王朝）" style="width: 150px" />
                    <n-select v-model:value="f.status" size="small" :options="factionStatusOptions" style="width: 110px" />
                  </div>
                  <n-input v-model:value="f.description" size="small" placeholder="理念与目标" />
                </div>
                <n-button size="tiny" quaternary type="error" @click="removeEntity('factions', f.id)">删除</n-button>
              </div>
              <n-button size="small" dashed block @click="addFaction">+ 添加势力</n-button>
            </n-tab-pane>

            <n-tab-pane name="powerSystems" :tab="`修炼体系 (${setting.powerSystems.length})`">
              <div v-for="ps in setting.powerSystems" :key="ps.id" class="entity-row">
                <div style="flex: 1; display: flex; flex-direction: column; gap: 6px">
                  <div class="ww-row">
                    <n-input v-model:value="ps.name" size="small" placeholder="体系名称" style="width: 160px" />
                    <n-select v-model:value="ps.status" size="small" :options="psStatusOptions" style="width: 110px" />
                  </div>
                  <n-input v-model:value="ps.description" size="small" placeholder="描述" />
                  <n-input :value="ps.realms.map(r => r.name).join('、')" size="small" placeholder="境界序列（用顿号分隔，从低到高）"
                    @update:value="(v: string) => updateRealms(ps, v)" />
                </div>
                <n-button size="tiny" quaternary type="error" @click="removeEntity('powerSystems', ps.id)">删除</n-button>
              </div>
              <n-button size="small" dashed block @click="addPowerSystem">+ 添加体系</n-button>
            </n-tab-pane>

            <n-tab-pane name="items" :tab="`宝物道具 (${setting.items.length})`">
              <div v-for="it in setting.items" :key="it.id" class="entity-row">
                <div style="flex: 1; display: flex; flex-direction: column; gap: 6px">
                  <div class="ww-row">
                    <n-input v-model:value="it.name" size="small" placeholder="名称" style="width: 150px" />
                    <n-select v-model:value="it.category" size="small" :options="itemCategoryOptions" style="width: 110px" />
                    <n-input v-model:value="it.rarity" size="small" placeholder="品阶" style="width: 100px" />
                  </div>
                  <n-input v-model:value="it.description" size="small" placeholder="能力与描述" />
                </div>
                <n-button size="tiny" quaternary type="error" @click="removeEntity('items', it.id)">删除</n-button>
              </div>
              <n-button size="small" dashed block @click="addItem">+ 添加宝物</n-button>
            </n-tab-pane>
          </n-tabs>
        </div>
      </n-card>

      <!-- Step 2 -->
      <n-card v-if="step === 2" title="用一段话定义角色 Agent" size="small">
        <template #header-extra>
          <n-button size="small" text @click="fillSamples">填入示例角色</n-button>
        </template>
        <n-alert type="info" style="margin-bottom: 12px" :show-icon="false">
          每行一个角色，可包含姓名、性别、年龄、外貌、身份、性格、内心想法/心性、目标等。原文将完整保留并参与提示词；解析后可在卡片中逐项校正。
        </n-alert>
        <n-input v-model:value="characterRaw" type="textarea" :autosize="{ minRows: 5, maxRows: 10 }"
          placeholder="张三，男，三十岁，外貌俊朗沉稳，青云宗大弟子，性格沉稳、重情义，目标是精进修为、守护宗门。" />
        <div class="ww-row" style="justify-content: space-between; margin: 12px 0">
          <div class="ww-muted" style="font-size: 12px">{{ characterLines.length }} 段角色描述</div>
          <n-button type="primary" size="small" :loading="parsing" @click="parseCharacters">解析为角色档案</n-button>
        </div>

        <div v-if="parsedCharacters.length">
          <n-divider title-placement="left">解析结果（可编辑）</n-divider>
          <n-card v-for="(c, idx) in parsedCharacters" :key="idx" size="small" style="margin-bottom: 10px">
            <template #header>
              <div class="ww-row">
                <n-input v-model:value="c.name" size="small" style="width: 130px" placeholder="姓名" />
                <n-select v-model:value="c.agent.importance" size="small" :options="importanceOptions" style="width: 110px" />
                <n-button size="tiny" quaternary type="error" @click="parsedCharacters.splice(idx, 1)">移除</n-button>
              </div>
            </template>
            <div class="wizard-grid">
              <n-form-item label="性别"><n-input v-model:value="c.profile.gender" size="small" /></n-form-item>
              <n-form-item label="年龄"><n-input-number v-model:value="c.profile.age" size="small" style="width: 100%" /></n-form-item>
              <n-form-item label="外貌"><n-input v-model:value="c.profile.appearance" size="small" /></n-form-item>
              <n-form-item label="身份"><n-input v-model:value="c.profile.identity" size="small" /></n-form-item>
              <n-form-item label="性格"><n-input :value="c.personality.join('、')" size="small"
                @update:value="(v: string) => c.personality = v.split(/[、,，]+/).filter(Boolean)" /></n-form-item>
              <n-form-item label="心性倾向">
                <n-select v-model:value="c.moral" size="small" clearable
                  :options="[{ label: '向善', value: 'good' }, { label: '中立', value: 'neutral' }, { label: '向恶', value: 'evil' }]" />
              </n-form-item>
              <n-form-item label="内心想法 / 心性" style="grid-column: 1 / -1">
                <n-input v-model:value="c.mindset" type="textarea" size="small" :autosize="{ minRows: 1, maxRows: 3 }"
                  placeholder="如：心存善念、暗中觊觎掌门之位……" />
              </n-form-item>
              <n-form-item label="目标"><n-input :value="c.goals.map(g => g.text).join('、')" size="small"
                @update:value="(v: string) => c.goals = v.split(/[、,，]+/).filter(Boolean).map(text => ({ text, priority: 1 }))" /></n-form-item>
              <n-form-item label="所属势力">
                <n-select v-model:value="c.affiliationId" size="small" clearable :options="factionOptions" />
              </n-form-item>
              <n-form-item label="初始位置">
                <n-select v-model:value="c.locationRegionId" size="small" clearable :options="regionOptions" />
              </n-form-item>
              <n-form-item label="Agent 温度" description="0–2；留空继承全局模型温度">
                <n-input-number v-model:value="c.agent.temperature" size="small" :min="0" :max="2" :step="0.1"
                  clearable placeholder="继承全局" style="width: 100%" />
              </n-form-item>
            </div>
          </n-card>
          <n-button size="small" dashed block @click="addManualCharacter">+ 手动添加角色</n-button>
        </div>
      </n-card>

      <!-- Step 3 -->
      <n-card v-if="step === 3" title="模拟参数" size="small">
        <div class="wizard-grid">
          <n-form-item label="随机种子" description="相同种子 + 快照可确定性回放">
            <n-input v-model:value="config.seed" />
          </n-form-item>
          <n-form-item label="演化强度" description="约束单位时间内格局剧变的概率">
            <n-select v-model:value="config.evolutionIntensity" :options="intensityOptions" />
          </n-form-item>
          <n-form-item label="年度 Token 预算" description="触顶后自动暂停（硬熔断）">
            <n-input-number v-model:value="config.perYearTokens" :min="1000" :step="10000" style="width: 100%" />
          </n-form-item>
          <n-form-item label="总 Token 预算">
            <n-input-number v-model:value="config.totalTokens" :min="1000" :step="100000" style="width: 100%" />
          </n-form-item>
          <n-form-item label="回退默认行为">
            <n-select v-model:value="config.rerollBehavior" :options="rerollOptions" />
          </n-form-item>
        </div>
        <n-divider title-placement="left">自动暂停条件</n-divider>
        <div class="ww-row" style="flex-wrap: wrap; gap: 18px">
          <n-checkbox v-model:checked="config.majorEvent">重大事件</n-checkbox>
          <n-checkbox v-model:checked="config.characterDeath">角色陨落</n-checkbox>
          <n-checkbox v-model:checked="config.divine">神谕生效</n-checkbox>
          <n-checkbox v-model:checked="config.budget">预算触顶</n-checkbox>
          <n-checkbox v-model:checked="config.modelFailure">模型连续失败</n-checkbox>
        </div>
        <n-divider title-placement="left">创建摘要</n-divider>
        <div class="ww-muted">
          世界「{{ name || '未命名' }}」· 起始第 {{ startYear }} 年 · {{ setting.regions.length }} 区域 / {{ setting.factions.length }} 势力 /
          {{ setting.powerSystems.length }} 体系 / {{ setting.items.length }} 宝物 · {{ parsedCharacters.length }} 个角色 Agent
        </div>
      </n-card>

      <div class="ww-row" style="justify-content: space-between; margin-top: 18px">
        <n-button :disabled="step === 0" @click="step--">上一步</n-button>
        <div class="ww-row">
          <n-button v-if="step < 3" type="primary" @click="nextStep">下一步</n-button>
          <n-button v-else type="primary" :loading="creating" @click="create">创建世界并进入工作台</n-button>
        </div>
      </div>
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed, onMounted, onUnmounted, reactive, ref, toRaw, watch } from 'vue'
import { useRouter } from 'vue-router'
import { useMessage } from 'naive-ui'
import CodeMirrorEditor from '../components/CodeMirrorEditor.vue'
import { api } from '../api'
import { useWorldStore } from '../stores/world'
import { WorldSettingSchema, type Character, type WorldSetting } from '../../shared/schema'
import { defaultSetting, sampleCharacterTexts } from '../../shared/engine/defaults'
import { parseCharacterText } from '../../shared/engine/character-parse'
import type { WorldDraft } from '../../shared/engine/world-parse'

const router = useRouter()
const store = useWorldStore()
const message = useMessage()

const wizardSteps = [
  { title: '基本信息', sub: '名称、纪元与基调' },
  { title: '世界设定', sub: '区域 / 势力 / 体系 / 宝物' },
  { title: '角色定义', sub: '一段话定义 Agent' },
  { title: '模拟参数', sub: '种子、预算与演化强度' }
]
const creationMode = ref<'natural' | 'wizard'>('natural')
const naturalText = ref('')
const naturalDraft = ref<WorldDraft | null>(null)
const parsingNatural = ref(false)
const step = ref(0)
const name = ref('玄黄纪·青云之劫')
const startYear = ref(100)
const eraName = ref('玄黄')
const tone = ref('宏大、克制、因果分明')
const narrativeStyle = ref('古典仙侠，克制而有画面感')
const premise = ref('')
const rulesText = ref('')

const setting = reactive<WorldSetting>(defaultSetting())
const settingMode = ref<'structured' | 'json'>('structured')
const settingJson = ref('')
const settingErrors = ref<string[]>([])

const characterRaw = ref('')
const parsedCharacters = ref<Character[]>([])
const parsing = ref(false)
const creating = ref(false)

const config = reactive({
  seed: 'worldweaver',
  evolutionIntensity: 'balanced' as 'conservative' | 'balanced' | 'radical',
  perYearTokens: 200000,
  totalTokens: 5000000,
  rerollBehavior: 'stay' as 'stay' | 'rerollToFrontier',
  majorEvent: true,
  characterDeath: true,
  divine: true,
  budget: true,
  modelFailure: true
})

const regionStatusOptions = [{ label: '正常', value: 'normal' }, { label: '废墟', value: 'ruined' }, { label: '隐秘', value: 'hidden' }, { label: '被占', value: 'occupied' }]
const factionStatusOptions = [{ label: '存续', value: 'active' }, { label: '衰落', value: 'declining' }, { label: '灭亡', value: 'destroyed' }]
const psStatusOptions = [{ label: '完好', value: 'intact' }, { label: '受损', value: 'damaged' }, { label: '失传', value: 'lost' }, { label: '崩坏', value: 'fragmented' }]
const itemCategoryOptions = [{ label: '法器', value: 'artifact' }, { label: '丹药', value: 'pill' }, { label: '功法', value: 'manual' }, { label: '材料', value: 'material' }, { label: '其他', value: 'other' }]
const importanceOptions = [{ label: '核心 major', value: 'major' }, { label: '重要 normal', value: 'normal' }, { label: '背景 minor', value: 'minor' }]
const intensityOptions = [{ label: '保守', value: 'conservative' }, { label: '均衡', value: 'balanced' }, { label: '激进', value: 'radical' }]
const rerollOptions = [{ label: '停在回退年份（默认）', value: 'stay' }, { label: '自动重演到原前沿', value: 'rerollToFrontier' }]

const factionOptions = computed(() => setting.factions.map(f => ({ label: f.name, value: f.id })))
const regionOptions = computed(() => setting.regions.map(r => ({ label: r.name, value: r.id })))
const characterLines = computed(() => characterRaw.value.split(/\n+/).map(s => s.trim()).filter(Boolean))

function syncToSetting() {
  setting.premise = premise.value
  setting.calendar = { startYear: startYear.value, eraName: eraName.value || undefined }
  setting.tone = tone.value
  setting.rules = rulesText.value.split(/\n+/).map(s => s.trim()).filter(Boolean)
}
function syncFromSetting() {
  premise.value = setting.premise
  startYear.value = setting.calendar.startYear
  eraName.value = setting.calendar.eraName ?? ''
  tone.value = setting.tone
  rulesText.value = setting.rules.join('\n')
}

function loadSample() {
  const s = defaultSetting()
  Object.assign(setting, s)
  syncFromSetting()
  characterRaw.value = sampleCharacterTexts().join('\n')
  premise.value = s.premise
  narrativeStyle.value = s.tone
  name.value = '玄黄纪·青云之劫'
}
loadSample()

function checkSettingJson(text: string): { data?: WorldSetting; errors: string[] } {
  try {
    const parsed = WorldSettingSchema.safeParse(JSON.parse(text))
    return parsed.success
      ? { data: parsed.data, errors: [] }
      : { errors: parsed.error.issues.map(i => `${i.path.join('.') || '<root>'}: ${i.message}`) }
  } catch (e) {
    return { errors: [e instanceof Error ? e.message : String(e)] }
  }
}

watch(settingMode, (mode) => {
  if (mode === 'json') settingJson.value = JSON.stringify(setting, null, 2)
  else if (settingJson.value && !applySettingJson(false)) settingMode.value = 'json'
})
watch(settingJson, (text) => {
  if (settingMode.value === 'json') settingErrors.value = checkSettingJson(text).errors
})

function applySettingJson(notifySuccess: boolean): boolean {
  const { data, errors } = checkSettingJson(settingJson.value)
  settingErrors.value = errors
  if (!data) return false
  Object.assign(setting, data)
  syncFromSetting()
  if (notifySuccess) message.success('设定校验通过')
  return true
}

function parseSettingJson() {
  if (applySettingJson(true)) settingMode.value = 'structured'
}

function nextId(prefix: string, list: Array<{ id: string }>) {
  const max = list.reduce((m, x) => {
    const n = /_(\d+)$/.exec(x.id)
    return n ? Math.max(m, Number(n[1])) : m
  }, 0)
  return `${prefix}_${max + 1}`
}
function addRegion() {
  setting.regions.push({ id: nextId('r', setting.regions), name: `新区域 ${setting.regions.length + 1}`, description: '', resources: [], danger: 1, adjacency: [], status: 'normal' })
}
function addFaction() {
  setting.factions.push({ id: nextId('f', setting.factions), name: `新势力 ${setting.factions.length + 1}`, type: '宗门', description: '', goals: [], regionIds: [], memberIds: [], resources: [], relations: {}, status: 'active' })
}
function addPowerSystem() {
  setting.powerSystems.push({ id: nextId('ps', setting.powerSystems), name: `新体系 ${setting.powerSystems.length + 1}`, description: '', paths: [], realms: [{ name: '初境', rank: 0 }, { name: '中境', rank: 1 }], costs: [], taboos: [], status: 'intact', historyEventIds: [] })
}
function addItem() {
  setting.items.push({ id: nextId('i', setting.items), name: `新宝物 ${setting.items.length + 1}`, category: 'artifact', rarity: '普通', description: '', status: 'intact' })
}
function removeEntity(key: 'regions' | 'factions' | 'powerSystems' | 'items', id: string) {
  const arr = setting[key] as Array<{ id: string }>
  const idx = arr.findIndex(e => e.id === id)
  if (idx >= 0) arr.splice(idx, 1)
}
function updateRealms(ps: WorldSetting['powerSystems'][number], text: string) {
  ps.realms = text.split(/[、,，]+/).map(s => s.trim()).filter(Boolean).map((name, rank) => ({ name, rank }))
}
function fillSamples() { characterRaw.value = sampleCharacterTexts().join('\n') }

function fillNaturalSample() {
  naturalText.value = [
    '《玄黄纪·青云之劫》',
    '玄黄纪第100年开始，正道青云宗与邪道血刀门为灵脉相争，后山禁地藏有上古秘辛。',
    '规则：境界不可贸然越境；禁止在青云山斗法。',
    '区域有青云山、后山禁地、东海之滨，宝物有青云印、筑基丹、血刀。',
    '修仙境界分为炼气、筑基、金丹、元婴。',
    ...sampleCharacterTexts()
  ].join('\n')
}

async function parseNatural() {
  if (!naturalText.value.trim()) { message.warning('请先写一段世界观或故事描述'); return }
  parsingNatural.value = true
  try {
    const res = await api.worlds.parseDraft(naturalText.value.trim())
    naturalDraft.value = res.draft
    message.success(res.usedModel ? 'AI 已解析为结构化世界草稿' : '已解析为结构化世界草稿（离线规则引擎）')
  } catch (e) { message.error(String(e)) } finally { parsingNatural.value = false }
}

function applyNaturalToWizard() {
  const d = naturalDraft.value
  if (!d) return
  name.value = d.name
  startYear.value = d.startYear
  eraName.value = d.eraName ?? ''
  tone.value = d.tone
  narrativeStyle.value = d.narrativeStyle
  Object.assign(setting, JSON.parse(JSON.stringify(d.setting)))
  syncFromSetting()
  characterRaw.value = d.characters.map((c) => c.raw).join('\n')
  parsedCharacters.value = JSON.parse(JSON.stringify(d.characters.map((c) => c.character)))
  creationMode.value = 'wizard'
  step.value = 0
}

async function createFromNatural() {
  const d = naturalDraft.value
  if (!d) return
  creating.value = true
  try {
    const b = await api.worlds.createFromText(naturalText.value.trim(), toRaw(d))
    await store.openWorld(b.project.id)
    message.success('世界创建成功')
    await router.push(`/world/${b.project.id}`)
  } catch (e) { message.error(String(e)) } finally { creating.value = false }
}

async function parseCharacters() {
  if (!characterLines.value.length) { message.warning('请先输入至少一段角色描述'); return }
  parsing.value = true
  try {
    parsedCharacters.value = (await api.worlds.parseCharacters(characterLines.value)).map(r => r.fields)
    message.success(`已解析 ${parsedCharacters.value.length} 个角色`)
  } catch (e) { message.error(String(e)) } finally { parsing.value = false }
}
function addManualCharacter() {
  parsedCharacters.value.push({
    ...parseCharacterText(`新角色${parsedCharacters.value.length + 1}，男，二十岁`),
    id: `c_${parsedCharacters.value.length + 1}`,
    locationRegionId: setting.regions[0]?.id
  })
}

function validateBasics(): boolean {
  if (!name.value.trim()) { message.warning('请填写世界名称'); return false }
  if (!Number.isInteger(startYear.value) || startYear.value < 1 || startYear.value > 99999) {
    message.warning('起始年份须为 1–99999 的整数'); return false
  }
  return true
}

function nextStep() {
  if (step.value === 0) {
    if (!validateBasics()) return
    syncToSetting()
    const parsed = WorldSettingSchema.safeParse(setting)
    if (!parsed.success) { message.error(parsed.error.issues[0]?.message ?? '设定校验失败'); return }
  }
  if (step.value === 1) {
    if (settingMode.value === 'json' && !applySettingJson(false)) {
      message.error(settingErrors.value[0] ?? '设定校验失败')
      return
    }
    const parsed = WorldSettingSchema.safeParse(setting)
    if (!parsed.success) { message.error(parsed.error.issues[0]?.message ?? '设定校验失败'); return }
    if (!setting.regions.length) { message.warning('至少需要 1 个区域'); return }
  }
  step.value++
}

async function create() {
  if (!validateBasics()) { step.value = 0; return }
  if (!parsedCharacters.value.length) {
    message.warning('请先在「角色定义」步骤解析或添加角色')
    step.value = 2
    return
  }
  creating.value = true
  try {
    syncToSetting()
    const chars = JSON.parse(JSON.stringify(parsedCharacters.value.map(c => ({
      raw: c.definitionRaw || c.name,
      character: { ...c, profile: { ...c.profile, birthYear: undefined } }
    }))))
    const b = await store.createWorld({
      name: name.value,
      setting: JSON.parse(JSON.stringify(setting)),
      characters: chars,
      config: {
        startYear: startYear.value,
        seed: config.seed,
        evolutionIntensity: config.evolutionIntensity,
        budgets: { perYearTokens: config.perYearTokens, totalTokens: config.totalTokens, hardStop: true },
        narrativeStyle: narrativeStyle.value,
        rerollBehavior: config.rerollBehavior,
        autoPause: {
          majorEvent: config.majorEvent,
          characterDeath: config.characterDeath,
          divine: config.divine,
          budget: config.budget,
          modelFailure: config.modelFailure
        }
      }
    })
    message.success('世界创建成功')
    await router.push(`/world/${b.project.id}`)
  } catch (e) { message.error(String(e)) } finally { creating.value = false }
}

function onKeydown(e: KeyboardEvent) {
  if (e.ctrlKey && e.key === 'Enter') {
    e.preventDefault()
    if (creationMode.value === 'natural') {
      if (!parsingNatural.value) void parseNatural()
      return
    }
    if (step.value < 3) nextStep()
    else if (!creating.value) void create()
  }
}
onMounted(() => window.addEventListener('keydown', onKeydown))
onUnmounted(() => window.removeEventListener('keydown', onKeydown))
</script>
