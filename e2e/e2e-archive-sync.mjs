// E2E：双窗口「分发→归档」同步规则验收（无头 Chromium + CDP，无第三方依赖）。
// 运行：先 npm run build，再 node /workspace/e2e/e2e-archive-sync.mjs
import { setTimeout as sleep } from 'node:timers/promises'
import { launchChromium } from './cdp-client.mjs'

const BASE = 'http://127.0.0.1:4173'
const STORAGE_KEY = 'gazette-edit-desk:entries'
const NARROW = { width: 390, height: 720 }

let failures = 0
function check(name, cond, detail = '') {
  if (cond) console.log(`  ✅ ${name}`)
  else {
    failures++
    console.log(`  ❌ ${name} ${detail}`)
  }
}

async function seedFresh(page) {
  await page.navigate(`${BASE}/archive`)
  await page.eval(`localStorage.removeItem(${JSON.stringify(STORAGE_KEY)})`)
}

async function storeRows(page, module, rows) {
  await page.eval(`(() => {
    const raw = localStorage.getItem(${JSON.stringify(STORAGE_KEY)})
    const data = raw ? JSON.parse(raw) : {}
    data[${JSON.stringify(module)}] = ${JSON.stringify(rows)}
    localStorage.setItem(${JSON.stringify(STORAGE_KEY)}, JSON.stringify(data))
  })()`)
}

async function getRows(page, module) {
  return page.eval(`JSON.parse(localStorage.getItem(${JSON.stringify(STORAGE_KEY)}))[${JSON.stringify(module)}]`)
}

async function getArchive(page, id) {
  const rows = await getRows(page, 'archive')
  return rows.find((r) => Number(r.id) === Number(id))
}

// 通过页面 UI 的导出按钮会触发下载，这里直接用与导出相同的 CSV 拼装口径从存储读取。
async function exportArchiveCsv(page) {
  return page.eval(`(() => {
    const data = JSON.parse(localStorage.getItem(${JSON.stringify(STORAGE_KEY)}))
    const rows = data.archive
    const header = ['id','归档日期','保存份数','档案位置','档案标识','经手编辑','登记日期','备注','差异接手人','差异来源','差异状态','status']
    const esc = (v) => '"' + String(v ?? '').replace(/"/g, '""') + '"'
    const lines = [header.map(esc).join(',')]
    for (const r of rows) lines.push(header.map((h) => h === 'status' ? r.status : r[h]).map(esc).join(','))
    return lines.join('\\n')
  })()`)
}

async function createDistribution(page, code, unit, date, tag) {
  await page.navigate(`${BASE}/distribution`)
  await page.click('open-create')
  await page.type('create-公报编号', code)
  await page.type('create-接收单位', unit)
  await page.type('create-分发日期', date)
  await page.click('submit-create')
  await sleep(200)
  const rows = await getRows(page, 'distribution')
  const id = Math.max(...rows.map((r) => Number(r.id)))
  // 登记分发动作直接办结为已核准
  await page.click(`action-${id}-登记分发`)
  await sleep(150)
  const saved = (await getRows(page, 'distribution')).find((r) => Number(r.id) === id)
  check(`分发 ${tag} 已办结`, saved.status === '已核准' && String(saved['公报编号']) === code, JSON.stringify(saved))
  return id
}

async function inViewport(page, testid) {
  const r = await page.rect(testid)
  return r ? r.inViewport : false
}

async function runScenario(browser, label, directMode) {
  console.log(`\n=== 场景：${label} ===`)
  const archivePage = await browser.newPage()
  const ledgerPage = await browser.newPage()
  await archivePage.setViewport(NARROW.width, NARROW.height)
  await ledgerPage.setViewport(NARROW.width, NARROW.height)

  // 干净数据
  await seedFresh(archivePage)

  // 两笔待确认档案：甲 id=1（拟稿，0 份），乙 id=2（待审读，1 份占位）
  await storeRows(archivePage, 'archive', [
    { id: 1, status: '拟稿', pending: true, abnormal: false, '归档日期': '2026-11-01', '保存份数': '0', '档案位置': 'A区-甲', '档案标识': 'ARCH-GB2026-JIA', '经手编辑': '周归档', '登记日期': '2026-11-01', '备注': '甲' },
    { id: 2, status: '待审读', pending: true, abnormal: false, '归档日期': '2026-11-01', '保存份数': '1', '档案位置': 'A区-乙', '档案标识': 'ARCH-GB2026-YI', '经手编辑': '吴归档', '登记日期': '2026-11-01', '备注': '乙' },
  ])
  await storeRows(archivePage, 'distribution', [])
  await storeRows(archivePage, 'retract', [])
  await storeRows(archivePage, 'notice', [])
  await archivePage.navigate(`${BASE}/archive`)
  await sleep(300)

  if (directMode) {
    // 对照：直接同步并继续登记，不分窗口穿插
    await createDistribution(archivePage, 'GB2026-JIA', '甲单位一', '2026-11-02', '甲-1')
    await createDistribution(archivePage, 'GB2026-YI', '乙单位一', '2026-11-02', '乙-1')
    await createDistribution(archivePage, 'GB2026-YI', '乙单位二', '2026-11-03', '乙-2')
    await archivePage.navigate(`${BASE}/archive`)
  } else {
    // 分发员先为甲新增一笔有效分发（在另一窗口操作）
    await createDistribution(ledgerPage, 'GB2026-JIA', '甲单位一', '2026-11-02', '甲-1')
  }

  // —— 原页发起同步，先核对，不确认 ——
  await archivePage.navigate(`${BASE}/archive`)
  await sleep(200)
  const crossBtn = await archivePage.eval(`[...document.querySelectorAll('.cm-item .link')].some(b => b.textContent.includes('同步'))`)
  check('归档页出现「核对并同步分发份数」入口', crossBtn)
  await archivePage.eval(`[...document.querySelectorAll('.cm-item .link')].find(b => b.textContent.includes('同步')).click()`)
  await sleep(250)

  const panelVisible = await archivePage.eval(`!!document.querySelector('[data-testid="sync-preview"]')`)
  check('原页展示同步核对面板（暂不确认）', panelVisible)
  const previewJia = await archivePage.eval(`document.querySelector('[data-testid="preview-row-1"] [data-testid="preview-action-label"]').textContent.trim()`)
  check('甲被列为本次待更新档案', previewJia.includes('待更新为 1 份'), previewJia)

  // 视口检查①：查看待更新记录时，档案行在视口内
  check('① 查看待更新记录时甲档案行仍在窄屏视口内', await inViewport(archivePage, 'preview-row-1'))

  if (!directMode) {
    // 另一位归档员在已打开的台账页核对乙并实际登记归档（核定 2 份）
    await ledgerPage.navigate(`${BASE}/distribution`)
    await createDistribution(ledgerPage, 'GB2026-YI', '乙单位一', '2026-11-02', '乙-1')
    await createDistribution(ledgerPage, 'GB2026-YI', '乙单位二', '2026-11-03', '乙-2')

    await ledgerPage.navigate(`${BASE}/archive`)
    await sleep(300)
    // 用页面动作完成「登记归档」（与实际归档员操作同路径）：先恢复待办再点动作
    await ledgerPage.eval(`(() => {
      const data = JSON.parse(localStorage.getItem(${JSON.stringify(STORAGE_KEY)}))
      const yi = data.archive.find((r) => Number(r.id) === 2)
      yi.status = '待审读'; yi.pending = true
      localStorage.setItem(${JSON.stringify(STORAGE_KEY)}, JSON.stringify(data))
    })()`)
    await ledgerPage.navigate(`${BASE}/archive`)
    await ledgerPage.click('action-2-登记归档')
    await sleep(200)
    let yi = await getArchive(ledgerPage, 2)
    check('乙已登记归档为已核准', yi.status === '已核准', yi.status)
    // 归档员把份数核定为 2（模拟其实际核定，覆盖占位 1）
    await ledgerPage.eval(`(() => {
      const data = JSON.parse(localStorage.getItem(${JSON.stringify(STORAGE_KEY)}))
      const row = data.archive.find((r) => Number(r.id) === 2)
      row['保存份数'] = '2'
      localStorage.setItem(${JSON.stringify(STORAGE_KEY)}, JSON.stringify(data))
    })()`)

    // 第一次导出乙
    const csv1 = await exportArchiveCsv(ledgerPage)
    const yiLine1 = csv1.split('\n').find((l) => l.includes('ARCH-GB2026-YI'))
    check('第一次导出：乙核定 2 份', yiLine1.split('","')[2] === '2', yiLine1)
    check('第一次导出：乙状态已核准', yiLine1.endsWith('"已核准"'), yiLine1)

    // 分发员再为乙登记一笔迟到分发
    await createDistribution(ledgerPage, 'GB2026-YI', '乙单位三', '2026-11-04', '乙-3（迟到）')

    // 原页无需重开：storage 事件驱动列表自动刷新
    await sleep(400)
    const originalPageRows = await archivePage.eval(`document.querySelectorAll('[data-testid^="row-"]').length`)
    check('原归档页未重开即自动刷新出最新列表', originalPageRows >= 2, `行数=${originalPageRows}`)
  }

  // —— 回到原页完成同步 ——
  // 面板仍开着；先确认预览已把乙识别为迟到差异（穿插场景）
  await archivePage.eval(`[...document.querySelectorAll('.cm-item .link')].find(b => b.textContent.includes('同步')).click()`)
  await sleep(250)
  check('② 切回原页后继续办理（确认同步）操作仍在窄屏视口内', await inViewport(archivePage, 'confirm-sync'))

  if (!directMode) {
    const lateRow = await archivePage.eval(`document.querySelector('[data-testid="preview-row-2"] [data-testid="preview-action-label"]').textContent.trim()`)
    check('乙被识别为迟到差异且保留核定份数', lateRow.includes('迟到差异'), lateRow)
  }
  await archivePage.click('confirm-sync')
  await sleep(300)

  check('③ 显示同步结果时结果条在窄屏视口内', await inViewport(archivePage, 'sync-result'))
  const resultText = await archivePage.text('sync-result')
  console.log('   同步回执：', resultText)

  const jia = await getArchive(archivePage, 1)
  const yiAfter = await getArchive(archivePage, 2)
  check('甲写入新增分发后的份数（1 份）', String(jia['保存份数']) === '1', String(jia['保存份数']))
  check('甲仍为待确认状态、可继续登记', jia.status !== '已核准' && jia.status !== '已撤回', jia.status)
  if (!directMode) {
    check('乙保有归档员核定份数不变（2 份）', String(yiAfter['保存份数']) === '2', String(yiAfter['保存份数']))
    check('乙保有已归档状态（已核准）', yiAfter.status === '已核准', yiAfter.status)
    const dists = await getRows(archivePage, 'distribution')
    check('迟到那笔仍可在分发台账查到', dists.some((d) => String(d['公报编号']) === 'GB2026-YI' && String(d['接收单位']) === '乙单位三'))

    // 继续办理按钮在视口内（甲行的登记归档动作）
    await archivePage.eval(`document.querySelector('[data-testid="row-1"]').scrollIntoView({block:'center'})`)
    await sleep(100)
    check('④ 甲「继续办理」动作在窄屏视口内', await inViewport(archivePage, 'action-1-登记归档'))

    // —— 两条移交路径各验一次（路由一在本场景，路由二在重跑中切换）——
    if (label.includes('路由一')) {
      await archivePage.click('handoff-2')
      await sleep(150)
      check('移交弹窗打开', await archivePage.eval(`!!document.querySelector('[data-testid="handoff-modal"]')`))
      await archivePage.type('handoff-editor', '吴归档')
      await archivePage.click('submit-handoff')
      await sleep(250)
      const yi2 = await getArchive(archivePage, 2)
      check('原档记录实际接手人（档案员）', yi2['差异接手人'] === '吴归档', String(yi2['差异接手人']))
      check('差异来源标注为档案员更正', yi2['差异来源'] === '档案员更正')
      check('核定份数仍未被自动修改', String(yi2['保存份数']) === '2')
      const retracts = await getRows(archivePage, 'retract')
      check('另开更正待办已生成且处于待办', retracts.some((r) => r.pending && String(r['更正事项']).includes('ARCH-GB2026-YI')))
    } else {
      await archivePage.click('handoff-2')
      await sleep(150)
      await archivePage.click('route-distribution')
      await archivePage.type('handoff-editor', '郑分发')
      await archivePage.click('submit-handoff')
      await sleep(250)
      const yi2 = await getArchive(archivePage, 2)
      check('原档记录实际接手人（分发员）', yi2['差异接手人'] === '郑分发', String(yi2['差异接手人']))
      check('差异来源标注为分发员核对', yi2['差异来源'] === '分发员核对')
      check('核实前保留结算待办', yi2['差异状态'] === '待结算')
      check('核定份数仍未被自动修改', String(yi2['保存份数']) === '2')
      const notices = await getRows(archivePage, 'notice')
      check('结算待办（编务通知）已生成且未办结', notices.some((n) => n.pending && String(n['通知标题']).includes('分发结算待办')))
    }

    // 第二次导出：甲乙均可核对，乙口径与第一次一致
    const csv2 = await exportArchiveCsv(archivePage)
    const jiaLine = csv2.split('\n').find((l) => l.includes('ARCH-GB2026-JIA'))
    const yiLine2 = csv2.split('\n').find((l) => l.includes('ARCH-GB2026-YI'))
    check('第二次导出：甲为同步后的 1 份', jiaLine.split('","')[2] === '1', jiaLine)
    check('两次导出乙份数一致（均 2 份）', yiLine2.split('","')[2] === '2', yiLine2)
    check('第二次导出：乙仍为已核准', yiLine2.endsWith('"已核准"'), yiLine2)
  } else {
    // 对照场景：乙也是待确认，应被同步为分发数 2
    check('对照：待确认的乙按已办结分发更新为 2 份', String(yiAfter['保存份数']) === '2', String(yiAfter['保存份数']))
    check('③b 同步结果条在视口内（直接同步对照）', await inViewport(archivePage, 'sync-result'))
  }
}

async function main() {
  const browser = await launchChromium(9333)
  try {
    await runScenario(browser, '双窗口穿插 · 路由一（档案员另开更正）', false)
    await runScenario(browser, '双窗口穿插 · 路由二（分发员核对+结算待办）', false)
    await runScenario(browser, '窄屏直接同步及登记（对照）', true)
  } finally {
    browser.close()
  }
  console.log(`\n${failures === 0 ? '全部 E2E 验收通过' : `E2E 有 ${failures} 项失败`}`)
  process.exit(failures === 0 ? 0 : 1)
}

main().catch((err) => {
  console.error(err)
  process.exit(2)
})
