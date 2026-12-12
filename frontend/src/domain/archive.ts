import type { EntryRow } from '@/data/types'

export const MODULE = 'archive'
export const ENTITY = '归档管理'
export const NAME = '归档管理'
export const OPERATION_TERM = "登记归档"
export const FIELDS = ["归档日期", "保存份数", "档案位置", "档案标识", "经手编辑", "登记日期", "备注", "差异接手人", "差异来源", "差异状态"]
export const REQUIRED_FIELDS = ["归档日期", "保存份数", "档案位置"]
export const STATUS_ORDER = ["拟稿", "待审读", "已核准", "已撤回"]
export const ACTION_RULES: Record<string, string> = {"登记归档": "已核准", "送交审读": "待审读", "申请撤回": "已撤回"}

export function validate(values: Record<string, string>): string[] {
  return REQUIRED_FIELDS.filter((field) => !values[field]?.trim())
}

export function actionTarget(action: string): string | undefined {
  return ACTION_RULES[action]
}

export function domainSnapshot(rows: EntryRow[]) {
  return {
    module: MODULE,
    entity: ENTITY,
    artifact: `${ENTITY}状态记录`,
    count: rows.length,
    abnormal: rows.filter((row) => row.abnormal).length,
    byStatus: Object.fromEntries(
      STATUS_ORDER.map((status) => [status, rows.filter((row) => row.status === status).length]),
    ),
  }
}
