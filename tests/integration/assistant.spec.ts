import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const handlers = new Map<string, (event: unknown, payload: unknown) => Promise<unknown>>()
const pushes: unknown[] = []
const windows: Array<{ isDestroyed: () => boolean; webContents: { send: (ch: string, p: unknown) => void }; setTitleBarOverlay: () => void }> = []

vi.mock('electron', () => ({
  app: { getPath: () => root, isPackaged: false },
  safeStorage: {
    isEncryptionAvailable: () => true,
    encryptString: (s: string) => Buffer.from(`cipher:${s}`),
    decryptString: (b: Buffer) => b.toString('utf8').replace(/^cipher:/, '')
  },
  ipcMain: {
    handle: (ch: string, fn: (event: unknown, payload: unknown) => Promise<unknown>) => { handlers.set(ch, fn) },
    removeHandler: (ch: string) => { handlers.delete(ch) }
  },
  dialog: {
    showOpenDialog: () => Promise.resolve({ canceled: true, filePaths: [] }),
    showSaveDialog: () => Promise.resolve({ canceled: true, filePath: '' })
  },
  BrowserWindow: { getAllWindows: () => windows }
}))

const { IPC } = await import('../../src/shared/ipc-channels')
const { IpcController } = await import('../../src/main/ipc/handlers')

let root: string
let controller: InstanceType<typeof IpcController>

function call<T = any>(channel: string, payload?: unknown): Promise<{ ok: boolean; data?: T; error?: string }> {
  const handler = handlers.get(channel)
  if (!handler) throw new Error(`未注册 IPC：${channel}`)
  return handler({}, payload) as Promise<{ ok: boolean; data?: T; error?: string }>
}

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'ww-assistant-'))
  windows.length = 0
  pushes.length = 0
  windows.push({
    isDestroyed: () => false,
    webContents: { send: (_ch, p) => pushes.push(p) },
    setTitleBarOverlay: () => undefined
  })
  controller = new IpcController()
  await controller.start()
})

afterEach(async () => {
  await controller.stop()
  await rm(root, { recursive: true, force: true })
})

describe('全局助手与项目级神谕助手 IPC 链路', () => {
  it('全局助手通过多轮自然语言对话解析草案并创建世界', async () => {
    const first = await call(IPC.ASSISTANT_SEND, {
      scope: 'global', text: '创建一个仙侠世界《天剑纪》，起始 120 年，天剑宗与血刀门争夺灵脉，区域有天剑峰、后山禁地，角色有陆离，男，二十五岁，天剑宗弟子，性格沉稳，目标是守护宗门。'
    })
    expect(first.ok, first.error).toBe(true)
    expect(first.data!.assistantMessage.action?.kind).toBe('draft_ready')
    const draft = first.data!.assistantMessage.pendingDraft
    expect(draft?.name).toBe('天剑纪')
    expect(draft?.startYear).toBe(120)
    expect(draft?.characters.some((c: any) => c.character.name === '陆离')).toBe(true)

    const confirm = await call(IPC.ASSISTANT_SEND, {
      scope: 'global', sessionId: first.data!.sessionId, text: '创建世界'
    })
    expect(confirm.ok, confirm.error).toBe(true)
    expect(confirm.data!.assistantMessage.action?.kind).toBe('world_created')
    const worldId = confirm.data!.assistantMessage.action!.worldId!
    expect(worldId).toBeTruthy()
    const list = await call(IPC.WORLDS_LIST)
    expect(list.data!.some((w: any) => w.id === worldId)).toBe(true)
  })

  it('全局助手支持一步直接创建与联网搜索工具', async () => {
    const created = await call(IPC.ASSISTANT_SEND, {
      scope: 'global', text: '直接创建一个赛博朋克世界，霓虹城与巨某公司对抗。'
    })
    expect(created.ok, created.error).toBe(true)
    expect(created.data!.assistantMessage.action?.kind).toBe('world_created')
    const search = await call(IPC.ASSISTANT_SEND, {
      scope: 'global', sessionId: created.data!.sessionId, text: '/search 唐代官制'
    })
    expect(search.ok, search.error).toBe(true)
    // 网络不可用时也必须如实返回，不伪造来源
    expect(search.data!.assistantMessage.text.length).toBeGreaterThan(0)
  })

  it('项目级助手即神谕：权威生效、认知隔离、问答不改状态、可中止与开新会话', async () => {
    const built = await call(IPC.WORLDS_CREATE_FROM_TEXT, {
      text: '创建《玄黄纪》，起始 100 年，张三，男，三十岁，青云宗大弟子；张老汉，男，六十岁，张三之父；李四，女，二十五岁，青云宗弟子。'
    })
    expect(built.ok, built.error).toBe(true)
    const worldId = built.data!.project.id
    expect(built.data!.state.characters.map((c: any) => c.name)).toEqual(expect.arrayContaining(['张三', '张老汉', '李四']))

    const divine = await call(IPC.ASSISTANT_SEND, {
      scope: 'project', worldId, text: '张三的父亲张老汉昨夜离世，此事仅张三一人知晓，张三内心变坏'
    })
    expect(divine.ok, divine.error).toBe(true)
    expect(divine.data!.assistantMessage.action?.kind).toBe('divine_applied')
    const after = await call(IPC.WORLDS_GET, { worldId })
    const a = after.data!.state.characters.find((c: any) => c.name === '张三')!
    const father = after.data!.state.characters.find((c: any) => c.name === '张老汉')!
    const b = after.data!.state.characters.find((c: any) => c.name === '李四')!
    expect(father.state.alive).toBe(false)
    expect(a.mindset).toContain('内心变坏')
    expect(a.moral).toBe('evil')
    expect(b.memory.privateNotes).toEqual([])
    const divineEvent = after.data!.events.find((e: any) => e.source === 'divine')!
    expect(divineEvent.visibility).toBe('private')
    expect(b.memory.knownEventIds).not.toContain(divineEvent.id)

    const countBefore = after.data!.events.length
    const question = await call(IPC.ASSISTANT_SEND, {
      scope: 'project', worldId, sessionId: divine.data!.sessionId, text: '这个世界上有哪些角色？'
    })
    expect(question.ok, question.error).toBe(true)
    expect(question.data!.assistantMessage.action?.kind).not.toBe('divine_applied')
    const afterQ = await call(IPC.WORLDS_GET, { worldId })
    expect(afterQ.data!.events.length).toBe(countBefore)

    const fresh = await call(IPC.ASSISTANT_NEW_SESSION, { scope: 'project', worldId })
    expect(fresh.ok, fresh.error).toBe(true)
    const history = await call(IPC.ASSISTANT_HISTORY, { scope: 'project', worldId, sessionId: fresh.data!.sessionId })
    expect(history.data).toEqual([])
    expect(await call(IPC.ASSISTANT_ABORT, {
      scope: 'project', worldId, sessionId: fresh.data!.sessionId
    })).toEqual({ ok: true, data: true })
    // 错误作用域不得中止其它会话
    expect(await call(IPC.ASSISTANT_ABORT, {
      scope: 'global', sessionId: fresh.data!.sessionId
    })).toEqual({ ok: true, data: false })
  })
})
