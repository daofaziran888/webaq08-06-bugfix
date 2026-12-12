import { describe, it, expect, beforeEach } from 'vitest'

import { saveRows, listRows, onStoreExternalChange, refreshStore } from '@/data/local-store'
import { exportEntries } from '@/api/local-service'
import {
  previewArchiveSync,
  syncArchiveCopiesFromDistribution,
  handArchiveCorrection,
  handDistributionCheck,
  settleDistributionCheck,
  isArchiveConfirmed,
} from './cross-module'
import type { EntryRow } from '@/data/types'

// 甲：待确认档案（拟稿）；乙：流程中先被归档员登记归档（已核准、核定 2 份）。
function seedScenario() {
  saveRows('archive', [
    {
      id: 1, status: '拟稿', pending: true, abnormal: false,
      '归档日期': '2026-11-01', '保存份数': '0', '档案位置': 'A区-甲',
      '档案标识': 'ARCH-GB2026-JIA-1', '经手编辑': '周归档', '登记日期': '2026-11-01', '备注': '甲-待确认',
    },
    {
      id: 2, status: '待审读', pending: true, abnormal: false,
      '归档日期': '2026-11-01', '保存份数': '2', '档案位置': 'A区-乙',
      '档案标识': 'ARCH-GB2026-YI-2', '经手编辑': '吴归档', '登记日期': '2026-11-01', '备注': '乙-待确认',
    },
  ])
  saveRows('distribution', [
    {
      id: 1, status: '已核准', pending: false, abnormal: false,
      '公报编号': 'GB2026-JIA', '接收单位': '甲单位一', '分发日期': '2026-11-02',
      '分发标识': 'DST-JIA-1', '经手编辑': '郑分发', '登记日期': '2026-11-02', '备注': '',
    },
    {
      id: 2, status: '已核准', pending: false, abnormal: false,
      '公报编号': 'GB2026-YI', '接收单位': '乙单位一', '分发日期': '2026-11-02',
      '分发标识': 'DST-YI-1', '经手编辑': '郑分发', '登记日期': '2026-11-02', '备注': '',
    },
    {
      id: 3, status: '已核准', pending: false, abnormal: false,
      '公报编号': 'GB2026-YI', '接收单位': '乙单位二', '分发日期': '2026-11-03',
      '分发标识': 'DST-YI-2', '经手编辑': '郑分发', '登记日期': '2026-11-03', '备注': '',
    },
  ])
  saveRows('retract', [])
  saveRows('notice', [])
}

function archiveById(id: number): EntryRow {
  const row = listRows('archive').find((r) => Number(r.id) === id)
  if (!row) throw new Error(`archive ${id} missing`)
  return row
}

function copyOf(exported: string, tag: string): string {
  const lines = exported.split('\n').slice(1)
  const line = lines.find((l) => l.includes(tag))
  expect(line, `导出中应包含 ${tag}`).toBeTruthy()
  // 列顺序：id, 归档日期, 保存份数, ...
  const cells = line!.split('","').map((c) => c.replace(/^"|'$/g, ''))
  return cells[2]
}

function statusOf(exported: string, tag: string): string {
  const lines = exported.split('\n').slice(1)
  const line = lines.find((l) => l.includes(tag))
  const cells = line!.split('","')
  return cells[cells.length - 1].replace(/"$/g, '')
}

describe('distribution → archive 同步按确认状态分流', () => {
  beforeEach(() => {
    seedScenario()
  })

  it('预览只列待确认档案的更新，暂不确认时数据不落盘', () => {
    const before = archiveById(1)['保存份数']
    const preview = previewArchiveSync()
    expect(preview.pendingUpdates.map((i) => i.archiveId)).toEqual([1])
    const jia = preview.items.find((i) => i.archiveId === 1)!
    expect(jia.currentCopies).toBe('0')
    expect(jia.distributionCopies).toBe('1')
    expect(jia.willUpdate).toBe(true)
    expect(jia.confirmed).toBe(false)
    const yi = preview.items.find((i) => i.archiveId === 2)!
    expect(yi.distributionCopies).toBe('2')
    expect(yi.willUpdate).toBe(false)
    // 仅预览，不写盘
    expect(archiveById(1)['保存份数']).toBe(before)
  })

  it('同步写入待确认档案的新份数，已确认档案保留核定份数并标记迟到差异', () => {
    // 乙在此期间被归档员实际登记归档，核定 2 份
    const confirmed = listRows('archive').map((r) =>
      Number(r.id) === 2 ? { ...r, status: '已核准', pending: false } : r)
    saveRows('archive', confirmed)
    expect(isArchiveConfirmed(archiveById(2))).toBe(true)

    // 第一次导出：乙核定 2 份、已核准
    const firstExport = exportEntries('archive').content
    expect(copyOf(firstExport, 'ARCH-GB2026-YI-2')).toBe('2')
    expect(statusOf(firstExport, 'ARCH-GB2026-YI-2')).toBe('已核准')

    // 迟到的第三笔乙分发
    saveRows('distribution', [
      ...listRows('distribution'),
      {
        id: 4, status: '已核准', pending: false, abnormal: false,
        '公报编号': 'GB2026-YI', '接收单位': '乙单位三', '分发日期': '2026-11-04',
        '分发标识': 'DST-YI-3', '经手编辑': '郑分发', '登记日期': '2026-11-04', '备注': '迟到',
      },
    ])

    const preview = previewArchiveSync()
    expect(preview.lateDifferences.map((i) => i.archiveId)).toEqual([2])

    const result = syncArchiveCopiesFromDistribution()
    expect(result.updated).toBe(1)
    expect(result.skippedConfirmed).toBe(1)
    expect(result.lateDifference).toBe(1)

    // 甲写入新增分发后的份数，仍是待确认、可继续登记
    const jia = archiveById(1)
    expect(jia['保存份数']).toBe('1')
    expect(jia.status).toBe('拟稿')
    expect(jia.pending).toBe(true)

    // 乙保有核定 2 份与已归档状态
    const yi = archiveById(2)
    expect(yi['保存份数']).toBe('2')
    expect(yi.status).toBe('已核准')
    expect(yi.pending).toBe(false)

    // 迟到那笔仍在分发台账可查
    expect(listRows('distribution').some((d) => String(d['分发标识']) === 'DST-YI-3')).toBe(true)

    // 再次同步幂等：甲无变化、乙仍不动
    const again = syncArchiveCopiesFromDistribution()
    expect(again.updated).toBe(0)
    expect(archiveById(2)['保存份数']).toBe('2')

    // 第二次导出与第一次核算口径一致：乙仍 2 份、已核准；甲为 1 份
    const secondExport = exportEntries('archive').content
    expect(copyOf(secondExport, 'ARCH-GB2026-YI-2')).toBe('2')
    expect(statusOf(secondExport, 'ARCH-GB2026-YI-2')).toBe('已核准')
    expect(copyOf(secondExport, 'ARCH-GB2026-JIA-1')).toBe('1')
  })

  it('路由一：交原归档员另开更正，只建更正待办、记录接手人，不改核定份数', () => {
    saveRows('archive', listRows('archive').map((r) =>
      Number(r.id) === 2 ? { ...r, status: '已核准', pending: false } : r))
    saveRows('distribution', [
      ...listRows('distribution'),
      {
        id: 4, status: '已核准', pending: false, abnormal: false,
        '公报编号': 'GB2026-YI', '接收单位': '乙单位三', '分发日期': '2026-11-04',
        '分发标识': 'DST-YI-3', '经手编辑': '郑分发', '登记日期': '2026-11-04', '备注': '',
      },
    ])
    syncArchiveCopiesFromDistribution()

    const noEditor = handArchiveCorrection(2, '  ')
    expect(noEditor.ok).toBe(false)

    const result = handArchiveCorrection(2, '吴归档', '请按新分发复核')
    expect(result.ok).toBe(true)
    expect(result.retractId).toBeGreaterThan(0)

    const retract = listRows('retract').find((r) => Number(r.id) === result.retractId)!
    expect(retract.pending).toBe(true)
    expect(String(retract['更正事项'])).toContain('ARCH-GB2026-YI-2')

    const yi = archiveById(2)
    expect(yi['保存份数']).toBe('2') // 核定份数不自动改
    expect(yi.status).toBe('已核准')
    expect(yi['差异接手人']).toBe('吴归档')
    expect(yi['差异来源']).toBe('档案员更正')
    expect(yi['差异状态']).toBe('待更正')

    // 不得重复移交
    expect(handArchiveCorrection(2, '吴归档').ok).toBe(false)
  })

  it('路由二：交分发员核对，核实前保留结算待办，核实后仍不改核定份数', () => {
    saveRows('archive', listRows('archive').map((r) =>
      Number(r.id) === 2 ? { ...r, status: '已核准', pending: false } : r))
    saveRows('distribution', [
      ...listRows('distribution'),
      {
        id: 4, status: '已核准', pending: false, abnormal: false,
        '公报编号': 'GB2026-YI', '接收单位': '乙单位三', '分发日期': '2026-11-04',
        '分发标识': 'DST-YI-3', '经手编辑': '郑分发', '登记日期': '2026-11-04', '备注': '',
      },
    ])
    syncArchiveCopiesFromDistribution()

    const result = handDistributionCheck(2, '郑分发')
    expect(result.ok).toBe(true)
    expect(result.noticeId).toBeGreaterThan(0)

    const notice = listRows('notice').find((n) => Number(n.id) === result.noticeId)!
    expect(notice.pending).toBe(true) // 核实前仍是结算待办

    const yi = archiveById(2)
    expect(yi['保存份数']).toBe('2')
    expect(yi['差异接手人']).toBe('郑分发')
    expect(yi['差异来源']).toBe('分发员核对')
    expect(yi['差异状态']).toBe('待结算')

    // 分发员核实后关闭待办，份数依旧不自动改
    const settled = settleDistributionCheck(2, '郑分发', '原分发单三笔均有效')
    expect(settled.ok).toBe(true)
    const after = listRows('notice').find((n) => Number(n.id) === result.noticeId)!
    expect(after.pending).toBe(false)
    expect(after.status).toBe('已核准')
    expect(archiveById(2)['保存份数']).toBe('2')
    expect(archiveById(2)['差异状态']).toBe('已核实待更正')

    // 重复核实被拒绝
    expect(settleDistributionCheck(2, '郑分发').ok).toBe(false)
  })

  it('待确认档案不允许走迟到差异移交，无实际差异时也不立案', () => {
    expect(handArchiveCorrection(1, '吴归档').ok).toBe(false)
    expect(handDistributionCheck(1, '郑分发').ok).toBe(false)
    // 乙此时份数与分发一致（2=2），没有差异
    expect(handDistributionCheck(2, '郑分发').ok).toBe(false)
  })

  it('撤回档案同样冻结，同步不改其份数', () => {
    saveRows('archive', listRows('archive').map((r) =>
      Number(r.id) === 2 ? { ...r, status: '已撤回', pending: false, abnormal: true } : r))
    const before = archiveById(2)['保存份数']
    const result = syncArchiveCopiesFromDistribution()
    expect(result.updated).toBe(1) // 只有甲
    expect(archiveById(2)['保存份数']).toBe(before)
    expect(archiveById(2).status).toBe('已撤回')
  })

  it('未办结（非已核准）分发不计入核算份数', () => {
    saveRows('distribution', [
      ...listRows('distribution'),
      {
        id: 5, status: '拟稿', pending: true, abnormal: false,
        '公报编号': 'GB2026-JIA', '接收单位': '甲单位二（拟稿）', '分发日期': '2026-11-05',
        '分发标识': 'DST-JIA-DRAFT', '经手编辑': '郑分发', '登记日期': '2026-11-05', '备注': '',
      },
    ])
    syncArchiveCopiesFromDistribution()
    expect(archiveById(1)['保存份数']).toBe('1')
  })
})

describe('本地存储跨窗口刷新', () => {
  it('外部 storage 事件使缓存失效，下一次读取拿到最新数据', async () => {
    const listeners: Record<string, EventListener> = {}
    const store = new Map<string, string>()
    const fakeWindow = {
      localStorage: {
        getItem: (k: string) => store.get(k) ?? null,
        setItem: (k: string, v: string) => void store.set(k, v),
      },
      addEventListener: (type: string, fn: EventListener) => { listeners[type] = fn },
      removeEventListener: () => undefined,
    }
    const originalWindow = (globalThis as { window?: unknown }).window
    const originalDocument = (globalThis as { document?: unknown }).document
    ;(globalThis as { window?: unknown }).window = fakeWindow
    ;(globalThis as { document?: unknown }).document = undefined
    try {
      const mod = await import('@/data/local-store')
      let hits = 0
      const off = mod.onStoreExternalChange(() => { hits++ })
      const fresh = { archive: [{ id: 99, status: '已核准', pending: false, abnormal: false }] }
      store.set(mod.storageKey(), JSON.stringify(fresh))
      listeners.storage(new Event('storage'))
      expect(hits).toBe(1)
      const rows = mod.refreshStore().archive
      expect(rows[0].id).toBe(99)
      off()
    } finally {
      ;(globalThis as { window?: unknown }).window = originalWindow
      ;(globalThis as { document?: unknown }).document = originalDocument
    }
  })
})
