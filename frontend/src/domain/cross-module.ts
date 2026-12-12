// Cross-module data flow — editorial gazette management system
// 公报编辑场景关键跨模块数据流 + editorial 安全要素

import type { EntryRow, ActionResult } from '@/data/types'
import { allRows, listRows, refreshStore, saveRows } from '@/data/local-store'

// ====== Type definitions ======

export interface ApprovalChainNode {
  module: string
  id: number
  role: string
  status: string
  timestamp: string
}

export interface VersionDiff {
  field: string
  oldValue: string
  newValue: string
  hash: string
}

export interface PublishRule {
  field: string
  operator: 'eq' | 'neq' | 'contains' | 'not_contains'
  value: string
  message: string
}

export interface BuildSignResult {
  verified: boolean
  signature: string
  hash: string
  timestamp: string
}

// ====== Internal helpers ======

function simpleHash(input: string): string {
  let hash = 0
  for (let i = 0; i < input.length; i++) {
    const char = input.charCodeAt(i)
    hash = ((hash << 5) - hash) + char
    hash = hash & hash
  }
  return Math.abs(hash).toString(16).padStart(8, '0')
}

// ====== Flow 1: article + column（文稿关联栏目，栏目决定刊登类别） ======

export function getArticleColumns(articleId: number): EntryRow[] {
  const article = listRows('article').find(a => Number(a.id) === articleId)
  if (!article) return []
  const articleTag = String(article['文稿标识'] ?? article['公报编号'] ?? '')
  return listRows('column').filter(c => String(c['栏目标识'] ?? '').includes(articleTag))
}

export function validateColumnCategory(columnId: number, articleId: number): { valid: boolean; category: string; message: string } {
  const column = listRows('column').find(c => Number(c.id) === columnId)
  if (!column) return { valid: false, category: '', message: `栏目 ${columnId} 不存在` }
  const category = String(column['刊登类别'] ?? '')
  if (!category) return { valid: false, category: '', message: `栏目 ${columnId} 缺少刊登类别` }
  const article = listRows('article').find(a => Number(a.id) === articleId)
  if (!article) return { valid: false, category, message: `文稿 ${articleId} 不存在` }
  return { valid: true, category, message: `文稿 ${articleId} 划入栏目 ${columnId}，刊登类别：${category}` }
}

// ====== Flow 2: approval + publish（审签签发影响发布登记） ======

export function canPublishAfterApproval(articleCode: string): { allowed: boolean; approvals: EntryRow[]; reason: string } {
  const approvals = listRows('approval').filter(a => String(a['文稿编号'] ?? '') === articleCode)
  const approved = approvals.filter(a => a.status === '已核准' && !a.abnormal)
  const abnormal = approvals.filter(a => a.abnormal)
  if (abnormal.length > 0) {
    return { allowed: false, approvals: approved, reason: `存在 ${abnormal.length} 条异常审签记录` }
  }
  if (approved.length === 0) {
    return { allowed: false, approvals: [], reason: `文稿 ${articleCode} 尚无已核准的审签记录` }
  }
  return { allowed: true, approvals: approved, reason: `已有 ${approved.length} 条已核准审签` }
}

// ====== Flow 3: proofing + approval（校对不通过禁止签发） ======

export function checkProofingBeforeApproval(articleCode: string): { canApprove: boolean; failed: EntryRow[]; passed: EntryRow[]; message: string } {
  const proofings = listRows('proofing').filter(p => String(p['文稿编号'] ?? '') === articleCode)
  const failed = proofings.filter(p =>
    p.status === '已核准' && (String(p['校对意见'] ?? '').includes('不通过') || String(p['校对意见'] ?? '').includes('退稿')),
  )
  const passed = proofings.filter(p =>
    p.status === '已核准' && !String(p['校对意见'] ?? '').includes('不通过') && !String(p['校对意见'] ?? '').includes('退稿'),
  )
  return {
    canApprove: failed.length === 0 && passed.length > 0,
    failed,
    passed,
    message: failed.length > 0
      ? `校对不通过 ${failed.length} 条，禁止签发`
      : passed.length > 0
        ? `校对通过 ${passed.length} 条，可签发`
        : `尚无已完成的校对记录`,
  }
}

// ====== Flow 4: publish + archive（发布登记完成后触发归档） ======

export function triggerArchiveAfterPublish(articleCode: string): ActionResult {
  const publishes = listRows('publish').filter(p => String(p['公报编号'] ?? '') === articleCode && p.status === '已核准')
  if (publishes.length === 0) {
    return { ok: false, message: `公报 ${articleCode} 尚未完成发布登记` }
  }
  const archives = listRows('archive')
  const existing = archives.find(a => String(a['档案标识'] ?? '').includes(articleCode))
  if (existing) {
    return { ok: true, message: `公报 ${articleCode} 已有归档记录` }
  }
  const pubDate = String(publishes[0]['发布日期'] ?? new Date().toISOString().slice(0, 10))
  const id = Math.max(0, ...archives.map(r => Number(r.id))) + 1
  const entry: EntryRow = {
    id,
    '归档日期': pubDate,
    '保存份数': '1',
    '档案位置': `公报档案-${articleCode}`,
    '档案标识': `ARCH-${articleCode}-${id}`,
    '经手编辑': '系统自动',
    '登记日期': new Date().toISOString().slice(0, 10),
    '备注': `发布登记后自动归档`,
    status: '已核准',
    pending: false,
    abnormal: false,
  }
  saveRows('archive', [...archives, entry])
  return { ok: true, message: `公报 ${articleCode} 已自动归档` }
}

// ====== Flow 5: annex + format（附件形式影响格式审查） ======

const ANNEX_FORMAT_RULES: Record<string, string[]> = {
  '图表': ['图表编号检查', '图表标题对齐', '图表数据完整性'],
  '表格': ['表格边框线', '表头对齐', '表注格式'],
  '图片': ['图片清晰度', '图片标注', '图片版权声明'],
  '公式': ['公式编号', '公式书写规范', '符号一致性'],
  '附录': ['附录编号', '附录引用'],
  '附件': ['附件页码连续性', '附件签章'],
}

export function getFormatChecksForAnnex(annexId: number): { annex: EntryRow | null; rules: string[] } {
  const annex = listRows('annex').find(a => Number(a.id) === annexId)
  if (!annex) return { annex: null, rules: [] }
  const formType = String(annex['附件形式'] ?? '')
  const rules: string[] = []
  for (const [key, checks] of Object.entries(ANNEX_FORMAT_RULES)) {
    if (formType.includes(key)) rules.push(...checks)
  }
  return { annex, rules }
}

export function checkFormatForArticleAnnexes(articleCode: string): string[] {
  const annexes = listRows('annex')
  const rules = new Set<string>()
  for (const annex of annexes) {
    const { rules: annexRules } = getFormatChecksForAnnex(Number(annex.id))
    annexRules.forEach(r => rules.add(r))
  }
  return Array.from(rules)
}

// ====== Flow 6: reference + retract（被引用公报撤回触发更正） ======

export function checkReferencedRetractions(articleCode: string): { needsCorrection: boolean; retracted: string[]; message: string } {
  const references = listRows('reference').filter(r => String(r['引用文号'] ?? '') === articleCode && r.status === '已核准')
  const retracted: string[] = []
  for (const ref of references) {
    const cited = String(ref['被引用公报'] ?? '')
    const retracts = listRows('retract').filter(r => String(r['更正事项'] ?? '').includes(cited) && r.status === '已核准')
    if (retracts.length > 0) retracted.push(cited)
  }
  return {
    needsCorrection: retracted.length > 0,
    retracted,
    message: retracted.length > 0 ? `被引用公报 [${retracted.join(', ')}] 已被撤回，当前文稿需更正` : '引用的公报均正常',
  }
}

// ====== Flow 7: retract + publish（撤回完成后更新发布登记状态） ======

export function updatePublishAfterRetract(retractId: number): ActionResult {
  const retract = listRows('retract').find(r => Number(r.id) === retractId && r.status === '已核准')
  if (!retract) return { ok: false, message: `撤回更正 ${retractId} 不存在或未完成` }
  const correction = String(retract['更正事项'] ?? '')
  const publishes = listRows('publish')
  let updated = 0
  const next = publishes.map(p => {
    const code = String(p['公报编号'] ?? '')
    if (correction.includes(code) || code.includes(correction)) {
      updated++
      return { ...p, status: '已撤回', abnormal: true, pending: false }
    }
    return p
  })
  if (updated > 0) saveRows('publish', next)
  return { ok: true, message: `撤回更正 ${retractId} 影响了 ${updated} 条发布登记` }
}

// ====== Flow 8: format + approval（格式审查结论影响审签条件） ======

export function getFormatConclusionForApproval(articleCode: string): { passed: boolean; conclusion: string; failures: EntryRow[] } {
  const formats = listRows('format')
  const relevant = formats.filter(f => {
    const item = String(f['格式项目'] ?? '')
    return item.includes(articleCode)
  })
  const failures = relevant.filter(f => {
    const c = String(f['审查结论'] ?? '')
    return c.includes('不合格') || c.includes('不通过')
  })
  return {
    passed: failures.length === 0 && relevant.length > 0,
    conclusion: failures.length > 0 ? '格式审查不合格，审签需复核' : '格式审查通过',
    failures,
  }
}

// ====== Flow 9: schedule + article（截稿日期影响文稿提交时限） ======

export function checkArticleDeadline(scheduleId: number): { deadline: string; overdue: EntryRow[]; onTime: EntryRow[] } {
  const schedule = listRows('schedule').find(s => Number(s.id) === scheduleId && s.status === '已核准')
  if (!schedule) return { deadline: '未设定', overdue: [], onTime: [] }
  const deadline = String(schedule['截稿日期'] ?? '')
  const articles = listRows('article')
  const overdue = articles.filter(a => String(a['登记日期'] ?? '') > deadline)
  const onTime = articles.filter(a => String(a['登记日期'] ?? '') <= deadline)
  return { deadline, overdue, onTime }
}

// ====== Flow 10: index + article（索引目录收录条目引用文稿信息） ======

export function buildIndexFromArticles(indexId: number): { entries: string[]; count: number } {
  const idx = listRows('index').find(i => Number(i.id) === indexId)
  if (!idx) return { entries: [], count: 0 }
  const year = String(idx['公报年度'] ?? '')
  const issue = String(idx['期号'] ?? '')
  const articles = listRows('article').filter(a => a.status === '已核准')
  const entries = articles.map(a => `${year}年第${issue}期：《${String(a['文稿标题'] ?? '')}》—${String(a['发文单位'] ?? '')}`)
  return { entries, count: articles.length }
}

// ====== Flow 11: notice + approval/proofing（编务通知影响审签校对流程） ======

export function getNoticeImpact(noticeId: number): { notice: EntryRow | null; affectedApprovals: EntryRow[]; affectedProofings: EntryRow[]; deadline: string } {
  const notice = listRows('notice').find(n => Number(n.id) === noticeId)
  if (!notice) return { notice: null, affectedApprovals: [], affectedProofings: [], deadline: '' }
  const target = String(notice['通知对象'] ?? '')
  const deadline = String(notice['完成时限'] ?? '')
  const approvals = listRows('approval').filter(a =>
    target === '全体' || String(a['经手编辑'] ?? '').includes(target) || target.includes(String(a['经手编辑'] ?? '')),
  )
  const proofings = listRows('proofing').filter(p =>
    target === '全体' || String(p['经手编辑'] ?? '').includes(target) || target.includes(String(p['经手编辑'] ?? '')),
  )
  return { notice, affectedApprovals: approvals, affectedProofings: proofings, deadline }
}

// ====== Flow 12: distribution + archive（分发记录关联归档保存份数） ======
//
// 同步规则以「提交同步那一刻档案是否已确认」为条件：
//   - 待确认档案（拟稿/待审读等）：按已经办结（已核准）的分发重新核算保存份数并写入；
//   - 已确认档案（登记归档后为「已核准」）：沿用归档员实际核定的份数，同步不得改动，
//     若之后又出现新的已核准分发，只登记为「迟到差异」，由人工走更正或分发核对，
//     系统绝不自动改核定份数。撤回的档案同样冻结，不再参与自动核算。

/** 已确认 = 归档员已登记归档（已核准）。 */
export function isArchiveConfirmed(arc: EntryRow): boolean {
  return String(arc.status ?? '') === '已核准'
}

/** 冻结档 = 已确认或已撤回：份数只允许人工更正，同步不再覆盖。 */
export function isArchiveFrozen(arc: EntryRow): boolean {
  const status = String(arc.status ?? '')
  return status === '已核准' || status === '已撤回'
}

/** 找出与某条档案对应的、已经办结（已核准且非异常）的分发。 */
export function distributionsForArchive(arc: EntryRow, dists: EntryRow[]): EntryRow[] {
  const arcTag = String(arc['档案标识'] ?? '')
  return dists.filter((d) => {
    if (d.status !== '已核准' || d.abnormal) return false
    const code = String(d['公报编号'] ?? '')
    return arcTag.includes(code) || code.includes(arcTag)
  })
}

export interface ArchiveSyncItem {
  archiveId: number
  archiveTag: string
  status: string
  frozen: boolean
  confirmed: boolean
  currentCopies: string
  distributionCopies: string
  willUpdate: boolean
  lateDifference: boolean
  editor: string
}

export interface ArchiveSyncPreview {
  items: ArchiveSyncItem[]
  pendingUpdates: ArchiveSyncItem[]
  lateDifferences: ArchiveSyncItem[]
  frozenCount: number
}

export interface ArchiveSyncResult {
  updated: number
  skippedConfirmed: number
  lateDifference: number
  updatedRows: EntryRow[]
  preview: ArchiveSyncPreview
}

/** 只核算不落盘：供归档员在窄屏先核对「本次待更新的档案」，暂不确认更新。 */
export function previewArchiveSync(): ArchiveSyncPreview {
  refreshStore()
  const dists = listRows('distribution')
  const archives = listRows('archive')
  const items: ArchiveSyncItem[] = archives.map((arc) => {
    const match = distributionsForArchive(arc, dists)
    const currentCopies = String(arc['保存份数'] ?? '')
    const distributionCopies = String(match.length)
    const frozen = isArchiveFrozen(arc)
    const confirmed = isArchiveConfirmed(arc)
    const differs = currentCopies !== distributionCopies
    return {
      archiveId: Number(arc.id),
      archiveTag: String(arc['档案标识'] ?? ''),
      status: String(arc.status ?? ''),
      frozen,
      confirmed,
      currentCopies,
      distributionCopies,
      willUpdate: !frozen && differs && match.length > 0,
      lateDifference: frozen && differs,
      editor: String(arc['经手编辑'] ?? ''),
    }
  })
  return {
    items,
    pendingUpdates: items.filter((item) => item.willUpdate),
    lateDifferences: items.filter((item) => item.lateDifference),
    frozenCount: items.filter((item) => item.frozen).length,
  }
}

/**
 * 按确认结果决定同步口径：
 * 待确认档案写入按已办结分发核算出的份数；已确认/已撤回档案保留核定份数不动，
 * 仅把新增分发形成的迟到差异返回，交给人工处理。
 */
export function syncArchiveCopiesFromDistribution(): ArchiveSyncResult {
  const preview = previewArchiveSync()
  const dists = listRows('distribution')
  const archives = listRows('archive')
  let updated = 0
  let skippedConfirmed = 0
  let lateDifference = 0
  const updatedRows: EntryRow[] = []
  const next = archives.map((arc) => {
    const match = distributionsForArchive(arc, dists)
    const target = String(match.length)
    if (isArchiveFrozen(arc)) {
      if (isArchiveConfirmed(arc)) skippedConfirmed++
      if (String(arc['保存份数'] ?? '') !== target) lateDifference++
      return arc
    }
    if (match.length > 0 && String(arc['保存份数'] ?? '') !== target) {
      updated++
      const saved: EntryRow = { ...arc, '保存份数': target }
      updatedRows.push(saved)
      return saved
    }
    return arc
  })
  if (updated > 0) saveRows('archive', next)
  return { updated, skippedConfirmed, lateDifference, updatedRows, preview }
}

export interface HandoffResult extends ActionResult {
  archiveId?: number
  retractId?: number
  noticeId?: number
}

function nextId(rows: EntryRow[]): number {
  return Math.max(0, ...rows.map((row) => Number(row.id) || 0)) + 1
}

function findArchive(archiveId: number): EntryRow | undefined {
  return listRows('archive').find((row) => Number(row.id) === archiveId)
}

function findLateDistribution(arc: EntryRow): EntryRow | undefined {
  const dists = listRows('distribution').filter((d) => d.status === '已核准' && !d.abnormal)
  const matched = distributionsForArchive(arc, dists)
  const counted = Number(arc['保存份数'] ?? 0) || 0
  return matched.slice(counted).find(Boolean)
}

// 路由一：同步员把迟到差异交回原归档员，只能由档案员「另开更正」。
// 只登记一条待办的撤回更正并在原档记录实际接手人，核定份数与已归档状态一律不动。
export function handArchiveCorrection(
  archiveId: number,
  editor: string,
  reason = '',
): HandoffResult {
  const arc = findArchive(archiveId)
  if (!arc) return { ok: false, message: `没有找到编号为 ${archiveId} 的归档档案` }
  if (!isArchiveConfirmed(arc)) {
    return { ok: false, message: '仅已确认档案的迟到差异需要另开更正，待确认档案请先同步份数' }
  }
  const editorName = editor.trim()
  if (!editorName) return { ok: false, message: '请填写实际接手的档案员' }
  if (String(arc['差异接手人'] ?? '') !== '') {
    return { ok: false, message: '该档案的迟到差异已移交，不得重复登记或自动改份数' }
  }
  const dists = listRows('distribution')
  const matched = distributionsForArchive(arc, dists)
  const target = String(matched.length)
  if (target === String(arc['保存份数'] ?? '')) {
    return { ok: false, message: '该档案份数与已办结分发一致，没有迟到差异需要更正' }
  }

  const retracts = listRows('retract')
  const id = nextId(retracts)
  const tag = String(arc['档案标识'] ?? '')
  const entry: EntryRow = {
    id,
    '撤回理由': reason.trim() || `归档核定份数与新增分发不一致，需档案员复核更正`,
    '更正事项': tag,
    '更正日期': new Date().toISOString().slice(0, 10),
    '更正标识': `RET-ARCH-${archiveId}-${id}`,
    '经手编辑': editorName,
    '登记日期': new Date().toISOString().slice(0, 10),
    '备注': `迟到分发差异：核定${String(arc['保存份数'] ?? '')}份，已办结分发${target}份；由档案员另开更正，系统不改核定份数`,
    status: '拟稿',
    pending: true,
    abnormal: false,
  }
  saveRows('retract', [...retracts, entry])

  const archives = listRows('archive')
  saveRows('archive', archives.map((row) => Number(row.id) === archiveId
    ? { ...row, '差异接手人': editorName, '差异来源': '档案员更正', '差异状态': '待更正' }
    : row))
  return {
    ok: true,
    message: `迟到差异已交档案员 ${editorName} 另开更正（更正单 ${id}），核定份数保持 ${String(arc['保存份数'] ?? '')} 份不变`,
    archiveId,
    retractId: id,
  }
}

// 路由二：同步员当场交分发员从原分发单核对。
// 分发核实完成前在编务通知留一项「结算待办」，原档记录实际接手的分发员；份数仍不自动改。
export function handDistributionCheck(
  archiveId: number,
  editor: string,
  note = '',
): HandoffResult {
  const arc = findArchive(archiveId)
  if (!arc) return { ok: false, message: `没有找到编号为 ${archiveId} 的归档档案` }
  if (!isArchiveConfirmed(arc)) {
    return { ok: false, message: '仅已确认档案的迟到差异需要分发核对，待确认档案请先同步份数' }
  }
  const editorName = editor.trim()
  if (!editorName) return { ok: false, message: '请填写实际接手的分发员' }
  if (String(arc['差异接手人'] ?? '') !== '') {
    return { ok: false, message: '该档案的迟到差异已移交，不得重复登记或自动改份数' }
  }
  const dists = listRows('distribution')
  const matched = distributionsForArchive(arc, dists)
  const target = String(matched.length)
  if (target === String(arc['保存份数'] ?? '')) {
    return { ok: false, message: '该档案份数与已办结分发一致，没有迟到差异需要核对' }
  }
  const late = findLateDistribution(arc)

  const notices = listRows('notice')
  const id = nextId(notices)
  const tag = String(arc['档案标识'] ?? '')
  const entry: EntryRow = {
    id,
    '通知标题': `分发结算待办·${tag}`,
    '通知对象': editorName,
    '完成时限': new Date().toISOString().slice(0, 10),
    '通知标识': `NOT-ARCH-${archiveId}-${id}`,
    '经手编辑': editorName,
    '登记日期': new Date().toISOString().slice(0, 10),
    '备注': note.trim()
      || `请从原分发单核对迟到分发（${late ? String(late['分发标识'] ?? late.id) : '待查'}）：核定${String(arc['保存份数'] ?? '')}份、已办结分发${target}份；核实前保留本结算待办，系统不改核定份数`,
    status: '拟稿',
    pending: true,
    abnormal: false,
  }
  saveRows('notice', [...notices, entry])

  const archives = listRows('archive')
  saveRows('archive', archives.map((row) => Number(row.id) === archiveId
    ? { ...row, '差异接手人': editorName, '差异来源': '分发员核对', '差异状态': '待结算' }
    : row))
  return {
    ok: true,
    message: `迟到差异已交分发员 ${editorName} 核对（待办 ${id}），核实前保留结算待办，核定份数保持 ${String(arc['保存份数'] ?? '')} 份不变`,
    archiveId,
    noticeId: id,
  }
}

/** 分发员完成原分发单核实后关闭结算待办；核实结论仍不能自动改核定份数。 */
export function settleDistributionCheck(archiveId: number, editor: string, conclusion = ''): HandoffResult {
  const arc = findArchive(archiveId)
  if (!arc) return { ok: false, message: `没有找到编号为 ${archiveId} 的归档档案` }
  if (String(arc['差异来源'] ?? '') !== '分发员核对') {
    return { ok: false, message: '该档案没有待核实的分发结算待办' }
  }
  const editorName = editor.trim() || String(arc['差异接手人'] ?? '')
  const tag = String(arc['档案标识'] ?? '')
  const notices = listRows('notice')
  let settled = 0
  const nextNotices = notices.map((row) => {
    const isTodo = String(row['通知标识'] ?? '').startsWith(`NOT-ARCH-${archiveId}-`) && row.pending
    if (!isTodo) return row
    settled++
    return {
      ...row,
      status: '已核准',
      pending: false,
      '备注': `${String(row['备注'] ?? '')}｜${editorName} 核实完成：${conclusion.trim() || '原分发单核对无误，差异留档案员决定'}`,
    }
  })
  if (settled === 0) return { ok: false, message: '该档案的结算待办已关闭' }
  saveRows('notice', nextNotices)

  const archives = listRows('archive')
  saveRows('archive', archives.map((row) => Number(row.id) === archiveId
    ? { ...row, '差异状态': '已核实待更正' }
    : row))
  return {
    ok: true,
    message: `分发员 ${editorName} 已完成 ${tag} 的原分发单核实，结算待办关闭；核定份数未改，如需调整请档案员另开更正`,
    archiveId,
  }
}


// ====== Flow 13: handover summary（编务交接汇总待处理文稿及发布） ======

export function handoverSummary(): {
  pendingArticles: EntryRow[]
  pendingApprovals: EntryRow[]
  pendingPublishes: EntryRow[]
  pendingProofings: EntryRow[]
  totalPending: number
  editorWorkloads: Record<string, number>
} {
  const all = allRows()
  const pendingArticles = (all['article'] ?? []).filter(r => r.pending)
  const pendingApprovals = (all['approval'] ?? []).filter(r => r.pending)
  const pendingPublishes = (all['publish'] ?? []).filter(r => r.pending)
  const pendingProofings = (all['proofing'] ?? []).filter(r => r.pending)
  const workloads: Record<string, number> = {}
  for (const [, rows] of Object.entries(all)) {
    for (const row of rows) {
      if (row.pending) {
        const editor = String(row['经手编辑'] ?? '未分配')
        workloads[editor] = (workloads[editor] ?? 0) + 1
      }
    }
  }
  return {
    pendingArticles, pendingApprovals, pendingPublishes, pendingProofings,
    totalPending: pendingArticles.length + pendingApprovals.length + pendingPublishes.length + pendingProofings.length,
    editorWorkloads: workloads,
  }
}

// ====== Flow 14: monthly statistics（编务月报统计刊发数量和退稿率） ======

export function monthlyStatistics(month: string): {
  publishCount: number
  rejectCount: number
  rejectRate: number
  articleTotal: number
} {
  const prefix = month.length === 7 ? month : `${month.slice(0, 4)}-${month.slice(4, 6)}`
  const publishes = listRows('publish').filter(p => String(p['发布日期'] ?? '').startsWith(prefix) && p.status === '已核准')
  const articles = listRows('article').filter(a => String(a['登记日期'] ?? '').startsWith(prefix))
  const rejected = articles.filter(a => a.status === '已撤回')
  return {
    publishCount: publishes.length,
    rejectCount: rejected.length,
    rejectRate: articles.length > 0 ? Math.round((rejected.length / articles.length) * 10000) / 100 : 0,
    articleTotal: articles.length,
  }
}

// ====== Flow 15: audit + format（质量检查结论影响格式审查规则） ======

export function getAuditImpactOnFormat(): { conclusion: string; extraRules: string[]; audits: EntryRow[] } {
  const audits = listRows('audit').filter(a => a.status === '已核准')
  const extraRules: string[] = []
  for (const audit of audits) {
    const c = String(audit['检查结论'] ?? '')
    if (c.includes('不合格')) extraRules.push('格式审查加严', '补充人工复核')
    if (c.includes('高风险')) extraRules.push('全流程复核', '主管二次审批')
  }
  return {
    conclusion: audits.length > 0 ? String(audits[audits.length - 1]['检查结论'] ?? '') : '无检查记录',
    extraRules,
    audits,
  }
}

// ====== Editorial Security Layer ======

// Security 1: 审核链完整性验证
export function verifyApprovalChain(articleCode: string): {
  verified: boolean
  chain: ApprovalChainNode[]
  missing: string[]
} {
  const chain: ApprovalChainNode[] = []
  const missing: string[] = []

  const article = listRows('article').find(a => {
    const code = String(a['公报编号'] ?? '')
    const tag = String(a['文稿标识'] ?? '')
    return code === articleCode || tag === articleCode
  })
  if (!article) { missing.push('文稿不存在'); return { verified: false, chain, missing } }
  if (article.status !== '已核准') {
    missing.push(`文稿状态为${article.status}，需已核准`)
  } else {
    chain.push({ module: 'article', id: Number(article.id), role: '编辑', status: '已核准', timestamp: String(article['登记日期'] ?? '') })
  }

  const proofs = listRows('proofing').filter(p => String(p['文稿编号'] ?? '') === articleCode && p.status === '已核准')
  if (proofs.length === 0) {
    missing.push('缺少已核准的校对记录')
  } else {
    proofs.forEach(p => chain.push({ module: 'proofing', id: Number(p.id), role: '校对员', status: '已核准', timestamp: String(p['登记日期'] ?? '') }))
  }

  const approvals = listRows('approval').filter(a => String(a['文稿编号'] ?? '') === articleCode && a.status === '已核准')
  if (approvals.length === 0) {
    missing.push('缺少已核准的审签记录')
  } else {
    approvals.forEach(a => chain.push({ module: 'approval', id: Number(a.id), role: '签发人', status: '已核准', timestamp: String(a['登记日期'] ?? '') }))
  }

  const formatResult = getFormatConclusionForApproval(articleCode)
  if (!formatResult.passed) {
    missing.push('格式审查未完全通过')
  } else if (formatResult.failures.length === 0 && formatResult.conclusion !== '') {
    chain.push({ module: 'format', id: 0, role: '格式审查员', status: '已核准', timestamp: '-' })
  }

  return { verified: missing.length === 0, chain, missing }
}

// Security 2: 版本差异校验
export function diffVersions(oldValues: Record<string, string>, newValues: Record<string, string>): VersionDiff[] {
  const diffs: VersionDiff[] = []
  const allKeys = new Set([...Object.keys(oldValues), ...Object.keys(newValues)])
  for (const key of allKeys) {
    const ov = oldValues[key] ?? ''
    const nv = newValues[key] ?? ''
    if (ov !== nv) {
      diffs.push({ field: key, oldValue: ov, newValue: nv, hash: simpleHash(`${key}:${ov}:${nv}`) })
    }
  }
  return diffs
}

// Security 3: 发布规则过滤
const PUBLISH_RULES: PublishRule[] = [
  { field: '文稿标题', operator: 'neq', value: '', message: '文稿标题不能为空' },
  { field: '发文单位', operator: 'neq', value: '', message: '发文单位不能为空' },
  { field: '公报编号', operator: 'neq', value: '', message: '公报编号不能为空' },
]

export function applyPublishRules(article: EntryRow): { passed: boolean; failures: PublishRule[] } {
  const failures: PublishRule[] = []
  for (const rule of PUBLISH_RULES) {
    const v = String(article[rule.field] ?? '')
    let ok = false
    switch (rule.operator) {
      case 'neq': ok = v !== rule.value; break
      case 'eq': ok = v === rule.value; break
      case 'contains': ok = v.includes(rule.value); break
      case 'not_contains': ok = !v.includes(rule.value); break
    }
    if (!ok) failures.push(rule)
  }
  if (article.status !== '已核准') {
    failures.push({ field: 'status', operator: 'eq', value: '已核准', message: `文稿必须已核准（当前${article.status}）` })
  }
  return { passed: failures.length === 0, failures }
}

// Security 4: 构建逆向验签
export function reverseVerifyBuild(signature: string, content: string): BuildSignResult {
  const hash = simpleHash(JSON.stringify(content))
  const expected = `SIG-${hash}`
  return {
    verified: signature === expected,
    signature,
    hash: expected,
    timestamp: new Date().toISOString(),
  }
}

// ====== Cross-module dashboard (aggregated view) ======

export function getCrossModuleDashboard(): {
  pendingTotal: number
  abnormalTotal: number
  archiveReady: string[]
  formatBlocked: string[]
  securityAlerts: string[]
  moduleCounts: Record<string, number>
} {
  const all = allRows()
  let pendingTotal = 0
  let abnormalTotal = 0
  const archiveReady: string[] = []
  const formatBlocked: string[] = []
  const securityAlerts: string[] = []
  const counts: Record<string, number> = {}

  for (const [mod, rows] of Object.entries(all)) {
    counts[mod] = rows.length
    for (const row of rows) {
      if (row.pending) pendingTotal++
      if (row.abnormal) abnormalTotal++
    }
  }

  // Archive-ready checks
  const published = (all['publish'] ?? []).filter(p => p.status === '已核准')
  const archiveIds = new Set((all['archive'] ?? []).map(a => String(a['档案标识'] ?? '')))
  for (const pub of published) {
    const code = String(pub['公报编号'] ?? '')
    if (!Array.from(archiveIds).some(id => id.includes(code))) {
      archiveReady.push(code)
    }
  }

  // Format-blocked
  const formats = all['format'] ?? []
  for (const f of formats) {
    if (String(f['审查结论'] ?? '').includes('不合格')) {
      formatBlocked.push(String(f['格式项目'] ?? `审查-${f.id}`))
    }
  }

  // Security alerts: verify approval chain for each article
  for (const article of all['article'] ?? []) {
    const code = String(article['公报编号'] ?? article['文稿标识'] ?? '')
    if (code) {
      const chain = verifyApprovalChain(code)
      if (!chain.verified) {
        securityAlerts.push(`文稿 ${code} - ${chain.missing.join(', ')}`)
      }
    }
  }

  return { pendingTotal, abnormalTotal, archiveReady, formatBlocked, securityAlerts, moduleCounts: counts }
}