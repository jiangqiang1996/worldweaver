// 角色归一化（纯逻辑）：把自然语言解析出的草稿与世界设定对齐。
// - 补全 id / 出生年（起始年 - 年龄）；
// - 依据“身份短语优先、原文唯一势力次之”匹配归属势力；
// - 依据原文出现的区域名匹配所在地，缺省回退到势力大本营，再回退到首个区域。
// 只填充缺失字段，绝不覆盖已显式指定的 id / 归属 / 位置。
import type { Character, WorldSetting } from '../schema'

export function normalizeCharacters(
  input: Character[],
  setting: WorldSetting,
  startYear: number
): Character[] {
  return input.map((c, idx) => {
    const ch: Character = structuredClone(c)
    if (!ch.id || ch.id === 'c_tmp') ch.id = `c_${idx + 1}`

    if (typeof ch.profile?.age === 'number' && typeof ch.profile.birthYear !== 'number') {
      ch.profile = { ...ch.profile, birthYear: startYear - ch.profile.age }
    }

    const identity = ch.profile?.identity ?? ''
    const raw = ch.definitionRaw ?? ''

    if (!ch.affiliationId) {
      let fac = setting.factions.find((f) => f.name && identity.includes(f.name))
      if (!fac) {
        const matches = setting.factions.filter((f) => f.name && raw.includes(f.name))
        // 原文同时提到多个势力（敌对/场景描述）时不要瞎猜；仅在唯一命中时归属。
        if (matches.length === 1) fac = matches[0]
      }
      if (fac) ch.affiliationId = fac.id
    }

    if (!ch.locationRegionId) {
      const region = setting.regions.find((r) => r.name && raw.includes(r.name))
      if (region) {
        ch.locationRegionId = region.id
      } else if (ch.affiliationId) {
        const fac = setting.factions.find((f) => f.id === ch.affiliationId)
        const home = fac?.regionIds?.[0]
        if (home) ch.locationRegionId = home
      } else if (setting.regions[0]) {
        ch.locationRegionId = setting.regions[0].id
      }
    }

    return ch
  })
}
