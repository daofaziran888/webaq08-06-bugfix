<template>
  <section class="page" :data-module="meta.key">
    <header class="page-head">
      <div>
        <h2>{{ meta.name }}</h2>
        <p class="page-desc">{{ meta.desc }}</p>
      </div>
      <div class="page-actions">
        <button class="btn primary" data-testid="open-create" type="button" @click="openCreate">
          登记{{ meta.entity }}
        </button>
        <button class="btn" data-testid="export" type="button" @click="exportRows">
          导出{{ meta.name }}清单
        </button>
      </div>
    </header>

    <div class="stat-row">
      <article v-for="item in stats" :key="item.label" class="stat-card">
        <span class="stat-label">{{ item.label }}</span>
        <strong class="stat-value">{{ item.value }}</strong>
      </article>
    </div>

    <!-- Cross-module interaction panel -->
    <details class="cross-module-panel" open>
      <summary class="cm-header">跨模块数据流 · 安全审计 {{ crossState.length > 0 ? `(${crossState.length}项)` : '' }}</summary>
      <div class="cm-body">
        <div v-for="item in crossState" :key="item.key" class="cm-item" :class="item.severity">
          <span class="cm-label">{{ item.label }}</span>
          <span class="cm-value">{{ item.value }}</span>
          <span v-if="item.action" class="cm-action">
            <button class="link" type="button" @click="runCrossAction(item)">{{ item.action }}</button>
          </span>
        </div>
        <div v-if="!crossState.length" class="cm-empty">当前模块暂无跨模块数据流提示</div>
      </div>
    </details>

    <p class="status-legend">
      <span v-for="item in statusSummary" :key="item.status" class="legend-item">
        {{ item.status }}：{{ item.count }}
      </span>
    </p>

    <form class="filter-bar" @submit.prevent="reload">
      <label v-for="field in filterFields" :key="field" class="filter-item">
        <span>{{ field }}</span>
        <input v-model="filters[field]" :data-testid="`filter-${field}`" :placeholder="`按${field}检索`" />
      </label>
      <button class="btn" data-testid="query" type="submit">查询</button>
      <button class="btn ghost" data-testid="reset" type="button" @click="resetFilters">重置条件</button>
    </form>

    <!-- 归档管理：先核对本次待更新档案，再决定是否确认同步 -->
    <section
      v-if="meta.key === 'archive' && syncPreview"
      class="sync-panel"
      data-testid="sync-preview"
      ref="syncPanel"
    >
      <h3 class="sync-title">分发份数同步核对</h3>
      <p class="sync-hint">
        待确认档案按已办结分发更新份数；已确认档案沿用核定份数，迟到分发只登记差异、不自动改。
      </p>
      <div class="table-scroll"><table class="data-table" data-testid="preview-table">
        <thead>
          <tr>
            <th>档案标识</th>
            <th>当前状态</th>
            <th>当前份数</th>
            <th>已办结分发</th>
            <th>本次处理</th>
            <th>操作</th>
          </tr>
        </thead>
        <tbody>
          <tr
            v-for="item in syncPreview.items"
            :key="item.archiveId"
            :data-testid="`preview-row-${item.archiveId}`"
            :class="{ 'preview-update': item.willUpdate, 'preview-late': item.lateDifference }"
          >
            <td>{{ item.archiveTag }}</td>
            <td>{{ item.status }}</td>
            <td data-testid="current-copies">{{ item.currentCopies || '—' }}</td>
            <td data-testid="distribution-copies">{{ item.distributionCopies }}</td>
            <td data-testid="preview-action-label">
              <span v-if="item.willUpdate" class="tag tag-update">待更新为 {{ item.distributionCopies }} 份</span>
              <span v-else-if="item.lateDifference" class="tag tag-late">迟到差异，核定份数保留</span>
              <span v-else class="tag tag-keep">份数无需变动</span>
            </td>
            <td>
              <button
                v-if="item.lateDifference"
                class="link"
                type="button"
                :data-testid="`handoff-${item.archiveId}`"
                @click="openHandoff(item)"
              >
                移交迟到差异
              </button>
              <span v-else class="muted-text">—</span>
            </td>
          </tr>
        </tbody>
      </table></div>
      <footer class="sync-actions">
        <button class="btn primary" data-testid="confirm-sync" type="button" @click="confirmSync">
          确认同步（{{ syncPreview.pendingUpdates.length }} 笔待更新）
        </button>
        <button class="btn ghost" data-testid="cancel-sync" type="button" @click="cancelSync">
          暂不更新
        </button>
        <span class="sync-count" data-testid="late-count">
          迟到差异 {{ syncPreview.lateDifferences.length }} 笔 · 已确认冻结 {{ syncPreview.frozenCount }} 笔
        </span>
      </footer>
      <p v-if="syncResult" class="sync-result" data-testid="sync-result">
        {{ syncResult }}
      </p>
    </section>

    <div class="table-scroll"><table class="data-table">
      <thead>
        <tr>
          <th v-for="column in meta.fields" :key="column">{{ column }}</th>
          <th>当前状态</th>
          <th>可执行动作</th>
        </tr>
      </thead>
      <tbody>
        <tr v-for="row in rows" :key="String(row.id)" :data-testid="`row-${row.id}`" :data-status="String(row.status)">
          <td v-for="column in meta.fields" :key="column">{{ row[column] ?? '—' }}</td>
          <td>{{ row.status }}</td>
          <td class="row-actions">
            <button
              v-for="action in meta.actions"
              :key="action"
              class="link"
              type="button"
              :data-testid="`action-${row.id}-${action}`"
              @click="runAction(action, row)"
            >
              {{ action }}
            </button>
          </td>
        </tr>
        <tr v-if="!rows.length">
          <td :colspan="meta.fields.length + 2" class="empty-state">
            暂无{{ meta.name }}数据，可先登记{{ meta.entity }}
          </td>
        </tr>
      </tbody>
    </table></div>

    <div v-if="showCreate" class="modal-backdrop" data-testid="create-modal">
      <form class="modal" @submit.prevent="submitCreate">
        <h3>登记{{ meta.entity }}</h3>
        <label v-for="field in meta.fields" :key="field" class="create-field">
          <span>{{ field }}</span>
          <input v-model="createValues[field]" :data-testid="`create-${field}`" :required="meta.fields.slice(0, 3).includes(field)" />
        </label>
        <div class="page-actions">
          <button class="btn" type="button" @click="showCreate = false">取消</button>
          <button class="btn primary" data-testid="submit-create" type="submit" :disabled="creating">
            {{ creating ? '提交中…' : '确认登记' }}
          </button>
        </div>
      </form>
    </div>

    <!-- 归档管理：迟到差异移交，核定份数始终不自动改动 -->
    <div v-if="handoffTarget" class="modal-backdrop" data-testid="handoff-modal">
      <form class="modal" @submit.prevent="submitHandoff">
        <h3>移交迟到差异 · {{ handoffTarget.archiveTag }}</h3>
        <p class="page-desc">
          核定 {{ handoffTarget.currentCopies }} 份、已办结分发 {{ handoffTarget.distributionCopies }} 份；
          两条路径都只登记实际接手人，不自动改核定份数。
        </p>
        <div class="route-box">
          <label class="route-line">
            <input type="radio" value="archive" v-model="handoffRoute" data-testid="route-archive" />
            <span>交原归档员另开更正（生成待办更正单，份数只能由档案员人工更正）</span>
          </label>
          <label class="route-line">
            <input type="radio" value="distribution" v-model="handoffRoute" data-testid="route-distribution" />
            <span>当场交分发员从原分发单核对（核实前保留一项结算待办）</span>
          </label>
        </div>
        <label class="create-field">
          <span>实际接手人</span>
          <input v-model="handoffEditor" data-testid="handoff-editor" required placeholder="填写实际接手的档案员或分发员" />
        </label>
        <label class="create-field">
          <span>说明（可选）</span>
          <input v-model="handoffNote" data-testid="handoff-note" />
        </label>
        <div class="page-actions">
          <button class="btn" type="button" @click="handoffTarget = null">取消</button>
          <button class="btn primary" data-testid="submit-handoff" type="submit">确认移交</button>
        </div>
      </form>
    </div>

    <footer class="page-foot">
      <span>共 {{ total }} 条{{ meta.name }}记录</span>
      <span v-if="crossMessage" class="cross-info">{{ crossMessage }}</span>
      <span v-if="errorMessage" class="error-text">{{ errorMessage }}</span>
    </footer>
  </section>
</template>

<script setup lang="ts">
import { computed, nextTick, onMounted, onUnmounted, ref } from 'vue'

import {
  createEntry,
  downloadEntries,
  listEntries,
  moduleMeta,
  runAction as applyAction,
} from '@/api/local-service'
import { onStoreExternalChange } from '@/data/local-store'
import type { EntryRow } from '@/data/types'
import {
  canPublishAfterApproval,
  checkProofingBeforeApproval,
  triggerArchiveAfterPublish,
  checkReferencedRetractions,
  updatePublishAfterRetract,
  verifyApprovalChain,
  getCrossModuleDashboard,
  previewArchiveSync,
  syncArchiveCopiesFromDistribution,
  handArchiveCorrection,
  handDistributionCheck,
  monthlyStatistics,
} from '@/domain/cross-module'
import type { ArchiveSyncItem, ArchiveSyncPreview } from '@/domain/cross-module'

const props = defineProps<{ moduleKey: string }>()
const meta = moduleMeta(props.moduleKey)
const rows = ref<EntryRow[]>([])
const total = ref(0)
const errorMessage = ref('')
const crossMessage = ref('')
const filters = ref<Record<string, string>>({})
const filterFields = meta.fields.slice(0, 3)
const showCreate = ref(false)
const creating = ref(false)
const createValues = ref<Record<string, string>>({})

// 分发→归档同步：先预览核对，再确认提交；迟到差异走人工移交。
const syncPreview = ref<ArchiveSyncPreview | null>(null)
const syncResult = ref('')
const syncPanel = ref<HTMLElement | null>(null)
const handoffTarget = ref<ArchiveSyncItem | null>(null)
const handoffRoute = ref<'archive' | 'distribution'>('archive')
const handoffEditor = ref('')
const handoffNote = ref('')
const stats = computed(() => [
  { label: meta.metrics[0], value: total.value },
  { label: meta.metrics[1], value: rows.value.filter((row) => row.status === meta.statuses[1]).length },
  {
    label: meta.metrics[2],
    value: rows.value.filter((row) => row.status === (meta.statuses.includes('已确认') ? '已确认' : meta.statuses[meta.statuses.length - 1])).length,
  },
])

interface CrossItem { key: string; label: string; value: string; severity: 'info' | 'warn' | 'error'; action?: string; actionArgs?: Record<string, unknown> }

const crossState = computed<CrossItem[]>(() => {
  const items: CrossItem[] = []
  const key = meta.key

  if (key === 'approval') {
    for (const row of rows.value) {
      const code = String(row['文稿编号'] ?? '')
      if (code) {
        const pf = checkProofingBeforeApproval(code)
        items.push({
          key: `proofing-${code}`,
          label: `校对→审签 (${code})`,
          value: pf.message,
          severity: pf.canApprove ? 'info' : 'warn',
          action: !pf.canApprove && pf.failed.length > 0 ? '查看校对失败详情' : undefined,
        })
      }
    }
  }

  if (key === 'publish') {
    for (const row of rows.value) {
      const code = String(row['公报编号'] ?? '')
      if (code) {
        const ap = canPublishAfterApproval(code)
        items.push({
          key: `approval-${code}`,
          label: `审签→发布 (${code})`,
          value: ap.reason,
          severity: ap.allowed ? 'info' : 'warn',
        })
      }
    }
  }

  if (key === 'retract') {
    for (const row of rows.value) {
      if (row.status === '已核准') {
        const pid = Number(row.id)
        items.push({
          key: `retract-publish-${pid}`,
          label: `撤回→发布 (ID:${pid})`,
          value: '撤回完成后将更新发布登记状态',
          severity: 'warn',
          action: '执行关联发布更新',
          actionArgs: { fn: 'updatePublishAfterRetract', id: pid },
        })
      }
    }
    if (rows.value.length === 0) {
      for (const row of rows.value) {
        items.push({
          key: `ref-check`,
          label: '引用撤回检查',
          value: '检查被引用公报是否已撤回',
          severity: 'info',
        })
        break
      }
    }
  }

  if (key === 'archive') {
    for (const row of rows.value) {
      const code = String(row['档案标识'] ?? '') || String(row['备注'] ?? '')
      items.push({
        key: `dist-archive-${row.id}`,
        label: `分发→归档`,
        value: '按确认状态同步：待确认档案跟分发份数，已确认档案保留核定份数并登记迟到差异',
        severity: 'info',
        action: '核对并同步分发份数',
        actionArgs: { fn: 'syncArchiveCopiesFromDistribution' },
      })
      break
    }
  }

  if (key === 'format') {
    items.push({
      key: 'format-approval-link',
      label: '格式审查→审签',
      value: '格式审查不合格则禁止签发',
      severity: 'info',
    })
  }

  if (key === 'schedule') {
    for (const row of rows.value.filter(r => r.status === '已核准')) {
      items.push({
        key: `deadline-${row.id}`,
        label: `截稿日期`,
        value: `截稿日：${String(row['截稿日期'] ?? '-')}，检查文稿提交时限`,
        severity: 'info',
      })
      break
    }
  }

  if (key === 'handover') {
    items.push({
      key: 'handover-summary',
      label: '待处理汇总',
      value: '汇总所有待处理文稿、审签、校对与发布登记',
      severity: 'info',
    })
  }

  if (key === 'monthly') {
    for (const row of rows.value.filter(r => r.status === '已核准')) {
      const month = String(row['统计月份'] ?? '')
      if (month) {
        const stats = monthlyStatistics(month)
        items.push({
          key: `stats-${month}`,
          label: `统计：${month}`,
          value: `刊发${stats.publishCount}篇，退稿率${stats.rejectRate}%`,
          severity: 'info',
        })
      }
      break
    }
  }

  if (key === 'audit') {
    items.push({
      key: 'audit-format-link',
      label: '质量检查→格式审查',
      value: '质量检查结论影响格式审查规则的严格程度',
      severity: 'info',
    })
  }

  // Security audit for article
  if (key === 'article') {
    for (const row of rows.value.filter(r => r.status === '已核准')) {
      const code = String(row['公报编号'] ?? row['文稿标识'] ?? '')
      if (code) {
        const chain = verifyApprovalChain(code)
        items.push({
          key: `security-${code}`,
          label: `安全审核 (${code})`,
          value: chain.verified ? '审核链完整' : chain.missing.join('；'),
          severity: chain.verified ? 'info' : 'error',
        })
      }
    }
  }

  if (key === 'column') {
    items.push({
      key: 'column-article-link',
      label: '栏目→文稿',
      value: '栏目刊登类别决定文稿归类',
      severity: 'info',
    })
  }

  if (key === 'annex') {
    items.push({
      key: 'annex-format-link',
      label: '附件→格式审查',
      value: '附件形式决定格式审查的审查项目',
      severity: 'info',
    })
  }

  if (key === 'reference') {
    for (const row of rows.value.filter(r => r.status === '已核准')) {
      const code = String(row['引用文号'] ?? '')
      if (code) {
        const rr = checkReferencedRetractions(code)
        items.push({
          key: `ref-retract-${code}`,
          label: `引用→撤回 (${code})`,
          value: rr.message,
          severity: rr.needsCorrection ? 'error' : 'info',
        })
      }
    }
  }

  if (key === 'notice') {
    items.push({
      key: 'notice-flow-link',
      label: '通知→审签/校对',
      value: '编务通知下达后影响审签和校对流程',
      severity: 'info',
    })
  }

  return items
})

function runCrossAction(item: CrossItem) {
  crossMessage.value = ''
  try {
    const fn = String(item.actionArgs?.fn ?? '')
    if (fn === 'updatePublishAfterRetract') {
      const result = updatePublishAfterRetract(Number(item.actionArgs?.id))
      crossMessage.value = result.message
      void loadRows({ preserveScroll: true })
    } else if (fn === 'syncArchiveCopiesFromDistribution') {
      openSyncPreview()
    }
  } catch (error) {
    crossMessage.value = error instanceof Error ? error.message : '跨模块操作失败'
  }
}

// 窄屏下先把本次待更新/迟到差异列出来，滚动到核对面板，归档员可暂不确认。
function openSyncPreview() {
  syncResult.value = ''
  syncPreview.value = previewArchiveSync()
  void nextTick(() => {
    syncPanel.value?.scrollIntoView({ block: 'nearest', behavior: 'auto' })
  })
}

function cancelSync() {
  syncPreview.value = null
  syncResult.value = ''
}

async function confirmSync() {
  const result = syncArchiveCopiesFromDistribution()
  const lateNote = result.lateDifference > 0
    ? `；${result.lateDifference} 笔已确认档案存在迟到差异，核定份数未改，请在下方移交处理`
    : ''
  syncResult.value = `同步完成：更新 ${result.updated} 笔待确认档案，保留 ${result.skippedConfirmed} 笔已确认档案的核定份数${lateNote}`
  // 重新核对一遍，刷新面板中的迟到差异与可继续办理状态。
  syncPreview.value = previewArchiveSync()
  await loadRows({ preserveScroll: true })
  await nextTick(() => syncPanel.value?.scrollIntoView({ block: 'nearest', behavior: 'auto' }))
}

function openHandoff(item: ArchiveSyncItem) {
  handoffTarget.value = item
  handoffRoute.value = 'archive'
  handoffEditor.value = item.editor && !item.editor.includes('样例') ? item.editor : ''
  handoffNote.value = ''
}

async function submitHandoff() {
  if (!handoffTarget.value) return
  const target = handoffTarget.value
  const result = handoffRoute.value === 'archive'
    ? handArchiveCorrection(target.archiveId, handoffEditor.value, handoffNote.value)
    : handDistributionCheck(target.archiveId, handoffEditor.value, handoffNote.value)
  if (!result.ok) {
    errorMessage.value = result.message
    return
  }
  crossMessage.value = result.message
  errorMessage.value = ''
  handoffTarget.value = null
  syncPreview.value = previewArchiveSync()
  await loadRows({ preserveScroll: true })
  await nextTick(() => syncPanel.value?.scrollIntoView({ block: 'nearest', behavior: 'auto' }))
}
const statusSummary = computed(() =>
  meta.statuses.map((status) => ({
    status,
    count: rows.value.filter((row) => String(row.status) === status).length,
  })),
)

function resetFilters() {
  filters.value = {}
  void reload()
}

async function exportRows() {
  errorMessage.value = ''
  try {
    await downloadEntries(meta.key, filters.value)
  } catch (error) {
    errorMessage.value = error instanceof Error ? error.message : '导出失败'
  }
}

function openCreate() {
  createValues.value = Object.fromEntries(meta.fields.map((field) => [field, '']))
  errorMessage.value = ''
  showCreate.value = true
}

async function submitCreate() {
  creating.value = true
  errorMessage.value = ''
  try {
    const result = await createEntry(meta.key, createValues.value)
    if (!result.ok) throw new Error(result.message)
    showCreate.value = false
    await reload()
  } catch (error) {
    errorMessage.value = error instanceof Error ? error.message : '登记失败'
  } finally {
    creating.value = false
  }
}

async function runAction(action: string, row: EntryRow) {
  errorMessage.value = ''
  try {
    const result = await applyAction(meta.key, Number(row.id), action)
    if (!result.ok) throw new Error(result.message)
    await reload()
  } catch (error) {
    errorMessage.value = error instanceof Error ? error.message : '操作失败'
  }
}

let requestNumber = 0
async function loadRows(options: { preserveScroll?: boolean } = {}) {
  const current = ++requestNumber
  // 窄屏重新拉取列表前后保持同一视口：正在核对的档案行与「继续办理」按钮不跳动、不丢失。
  const scrollY = window.scrollY
  errorMessage.value = ''
  try {
    const payload = await listEntries(meta.key, filters.value)
    if (current !== requestNumber) return
    rows.value = payload.items
    total.value = payload.total
    if (options.preserveScroll) {
      await nextTick()
      window.scrollTo({ top: scrollY })
    }
  } catch (error) {
    if (current === requestNumber) errorMessage.value = error instanceof Error ? error.message : '业务列表读取失败'
  }
}

async function reload() {
  await loadRows()
}

let unsubscribeStore: (() => void) | null = null
onMounted(() => {
  void reload()
  // 另一窗口登记分发/归档后，本页缓存自动失效并重载，原页无需重开即可看到变化。
  unsubscribeStore = onStoreExternalChange(() => {
    void loadRows({ preserveScroll: true })
  })
})

onUnmounted(() => {
  unsubscribeStore?.()
})
</script>
