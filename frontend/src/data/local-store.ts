import { SEED_ROWS } from './seed'
import type { EntryRow } from './types'

// 本地持久化：数据放在 localStorage 里，刷新、关掉再打开都还在。
const STORAGE_KEY = 'gazette-edit-desk:entries'

function clone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T
}

function readStorage(): Record<string, EntryRow[]> {
  const fallback = clone(SEED_ROWS)
  if (typeof window === 'undefined' || !window.localStorage) {
    return fallback
  }
  const raw = window.localStorage.getItem(STORAGE_KEY)
  if (!raw) {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(fallback))
    return fallback
  }
  try {
    const parsed = JSON.parse(raw) as Record<string, EntryRow[]>
    return { ...fallback, ...parsed }
  } catch {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(fallback))
    return fallback
  }
}

let cache: Record<string, EntryRow[]> | null = null

// 其他标签页/窗口写入 localStorage 后，本页的内存缓存即过期。
// storage 事件只在「别的窗口」写入时触发，本窗口自己的写入走 saveRows，缓存自行更新。
type StoreListener = () => void
const externalListeners = new Set<StoreListener>()
let storageBound = false

function bindStorageEvents(): void {
  if (storageBound || typeof window === 'undefined') return
  storageBound = true
  const invalidate = (): void => {
    cache = null
    externalListeners.forEach((listener) => listener())
  }
  window.addEventListener('storage', (event: StorageEvent) => {
    if (!event.key || event.key === STORAGE_KEY) invalidate()
  })
  // 从 bfcache 恢复或页面重新展示时，主动丢弃缓存，避免带着旧数据继续办理。
  window.addEventListener('pageshow', (event: PageTransitionEvent) => {
    if (event.persisted) invalidate()
  })
  if (typeof document !== 'undefined') {
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible') invalidate()
    })
  }
}

/** 订阅其他窗口对本地数据的写入；返回取消订阅函数。 */
export function onStoreExternalChange(listener: StoreListener): () => void {
  bindStorageEvents()
  externalListeners.add(listener)
  return () => {
    externalListeners.delete(listener)
  }
}

/** 丢弃内存缓存并重新读取存储，供跨窗口同步前调用。 */
export function refreshStore(): Record<string, EntryRow[]> {
  // 没有持久化后端（如 node 测试环境）时，内存缓存本身就是唯一数据源，不能丢弃。
  if (typeof window !== 'undefined' && window.localStorage) {
    cache = null
  }
  return allRows()
}

export function allRows(): Record<string, EntryRow[]> {
  if (cache === null) {
    cache = readStorage()
  }
  return cache
}

export function listRows(key: string): EntryRow[] {
  return allRows()[key] ?? []
}

export function saveRows(key: string, rows: EntryRow[]): void {
  const next = { ...allRows(), [key]: rows }
  cache = next
  if (typeof window !== 'undefined' && window.localStorage) {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(next))
  }
}

export function resetRows(key: string): EntryRow[] {
  const rows = clone(SEED_ROWS[key] ?? [])
  saveRows(key, rows)
  return rows
}

export function storageKey(): string {
  return STORAGE_KEY
}
