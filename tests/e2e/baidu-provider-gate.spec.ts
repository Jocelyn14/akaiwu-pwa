import { expect, test, type BrowserContext, type Page } from '@playwright/test'
import {
  evaluateRealBaiduGate,
  renameBaiduFixture,
  waitForBaiduFixtureFilename,
  type BaiduFixtureMutation,
} from '../../src/test/real-baidu-acceptance.js'

const readiness = evaluateRealBaiduGate(process.env)
const enabled = readiness.enabled

function fixtureMutation(sourceFilename: string, targetFilename: string): BaiduFixtureMutation {
  return {
    fileApiUrl: process.env.BAIDU_FILE_API_URL!,
    accessToken: process.env.REAL_TEST_MUTATION_ACCESS_TOKEN!,
    folderPath: process.env.REAL_TEST_FOLDER_PATH!,
    sourceFilename,
    targetFilename,
  }
}

async function completeManualAuthorization(page: Page): Promise<void> {
  const applicationUrl = new URL(process.env.REAL_FRAME_INDEX_URL!)
  await page.getByRole('button', { name: /连接百度网盘|重新授权/ }).click()
  await page.waitForURL((url) => (
    url.origin === applicationUrl.origin && url.searchParams.get('baidu') === 'connected'
  ), { timeout: 10 * 60_000 })
  await page.getByRole('button', { name: /^设置$/ }).click()
  await expect(page.getByText(process.env.REAL_TEST_BAIDU_ACCOUNT_LABEL!)).toBeVisible()
}

async function openAcceptanceRoll(page: Page): Promise<void> {
  await page.getByRole('button', { name: /^胶卷$/ }).click()
  await page.getByRole('button', {
    name: `打开胶卷 ${process.env.REAL_TEST_ROLL_TITLE}`,
  }).click()
}

async function expectCachedPreview(page: Page, filename: string): Promise<void> {
  const preview = page.getByRole('img', { name: filename })
  await expect(preview).toBeVisible({ timeout: 5 * 60_000 })
  await expect(preview).toHaveJSProperty('complete', true)
  await expect.poll(
    () => preview.evaluate((image: HTMLImageElement) => image.naturalWidth),
    { timeout: 5 * 60_000 },
  ).toBeGreaterThan(0)
}

async function expandAssetDetails(page: Page): Promise<void> {
  for (const summary of await page.locator('.asset-details > summary').all()) {
    const isOpen = await summary.locator('xpath=..').evaluate(
      (details: HTMLDetailsElement) => details.open,
    )
    if (!isOpen) await summary.click()
  }
}

async function openBaiduSourceLink(
  page: Page,
  context: BrowserContext,
  filename: string,
): Promise<void> {
  const [sourcePage] = await Promise.all([
    context.waitForEvent('page'),
    page.getByRole('link', { name: `在百度网盘打开 ${filename}` }).click(),
  ])
  await sourcePage.waitForURL((url) => /(^|\.)baidu\.com$/.test(url.hostname))
  await sourcePage.waitForLoadState('domcontentloaded')
  await sourcePage.close()
}

async function applyExpectedRenameSync(page: Page, renamedFilename: string): Promise<void> {
  await page.getByRole('button', { name: /手动同步/ }).click()
  await expect(page.getByRole('heading', { name: '确认同步变更' })).toBeVisible()
  await expect(page.getByText('新增 0 · 更新 1 · 失联 0 · 冲突 0')).toBeVisible()
  await expect(page.getByText(renamedFilename, { exact: true })).toBeVisible()
  await page.getByRole('button', { name: '确认并应用同步' }).click()
  await expandAssetDetails(page)
  await expect(page.getByText(renamedFilename, { exact: true })).toBeVisible()
}

async function ensureServiceWorkerControl(page: Page): Promise<void> {
  await page.evaluate(async () => {
    if (!('serviceWorker' in navigator)) throw new Error('Service Worker is unavailable')
    await Promise.race([
      navigator.serviceWorker.ready,
      new Promise<never>((_, reject) => {
        window.setTimeout(() => reject(new Error('Service Worker did not become ready')), 30_000)
      }),
    ])
  })
  if (await page.evaluate(() => navigator.serviceWorker.controller === null)) {
    await page.reload()
    await openAcceptanceRoll(page)
  }
}

test('real Baidu account acceptance gate', async ({ page, context }) => {
  test.setTimeout(20 * 60_000)
  test.skip(
    !enabled,
    `百度真实账号联调未验收：${process.env.RUN_REAL_BAIDU === '1'
      ? `缺少外部前置条件 ${readiness.missing.join(', ')}`
      : 'RUN_REAL_BAIDU!=1'}`,
  )

  const originalFilename = process.env.REAL_TEST_JPEG_FILENAME!
  const renamedFilename = process.env.REAL_TEST_RENAMED_JPEG_FILENAME!
  const rename = fixtureMutation(originalFilename, renamedFilename)
  const restore = fixtureMutation(renamedFilename, originalFilename)
  let remoteFixtureIsRenamed = false

  await page.goto(process.env.REAL_FRAME_INDEX_URL!)
  await page.getByLabel('邮箱').fill(process.env.REAL_TEST_EMAIL!)
  await page.getByLabel('密码').fill(process.env.REAL_TEST_PASSWORD!)
  await page.getByRole('button', { name: '进入档案' }).click()
  await page.getByRole('button', { name: /^设置$/ }).click()
  await completeManualAuthorization(page)

  await page.getByRole('button', { name: /^胶卷$/ }).click()
  await page.getByRole('button', { name: /导入第一卷|新建胶卷/ }).click()
  await page.getByRole('radio', { name: '百度网盘文件夹' }).click()
  await page.getByRole('button', { name: '选择百度网盘文件夹' }).click()
  const folderChoice = page.getByRole('button', {
    name: `选择文件夹 ${process.env.REAL_TEST_FOLDER_NAME}`,
  })
  await expect(page.getByText(process.env.REAL_TEST_FOLDER_PATH!, { exact: true })).toBeVisible()
  await folderChoice.click()
  await expect(page.getByText(process.env.REAL_TEST_FOLDER_PATH!, { exact: true })).toBeVisible()
  await page.getByLabel('卷名').fill(process.env.REAL_TEST_ROLL_TITLE!)
  await page.getByLabel('胶片型号').selectOption('Kodak Portra 400')
  await page.getByRole('button', { name: '检查并创建胶卷' }).click()
  await expect(page.getByRole('heading', { name: '确认同步变更' })).toBeVisible()
  await page.getByRole('button', { name: '确认并应用同步' }).click()

  await openAcceptanceRoll(page)
  await expectCachedPreview(page, originalFilename)
  await expectCachedPreview(page, process.env.REAL_TEST_TIFF_RAW_FILENAME!)
  await expandAssetDetails(page)
  await expect(page.getByText(originalFilename, { exact: true })).toBeVisible()
  await expect(page.getByText(process.env.REAL_TEST_TIFF_RAW_FILENAME!, { exact: true })).toBeVisible()

  await page.getByRole('button', { name: `收藏 ${originalFilename}` }).click()
  await page.getByRole('button', { name: `编辑标签 ${originalFilename}` }).click()
  await page.getByLabel(`新标签名称 ${originalFilename}`).fill('真实百度验收')
  await page.getByRole('button', { name: '创建并添加标签' }).click()

  try {
    await renameBaiduFixture(rename)
    remoteFixtureIsRenamed = true
    await waitForBaiduFixtureFilename(rename, renamedFilename)
    await applyExpectedRenameSync(page, renamedFilename)
    await expect(page.getByRole('button', { name: `取消收藏 ${originalFilename}` })).toBeEnabled()
    await expect(page.locator('.tag-editor > span').filter({ hasText: /^真实百度验收$/ })).toBeVisible()
    await expectCachedPreview(page, originalFilename)
    await openBaiduSourceLink(page, context, renamedFilename)

    await ensureServiceWorkerControl(page)
    await expectCachedPreview(page, originalFilename)
    await context.setOffline(true)
    await page.reload()
    await openAcceptanceRoll(page)
    await expectCachedPreview(page, originalFilename)
    await expect(page.getByRole('button', { name: `取消收藏 ${originalFilename}` })).toBeEnabled()
    await expect(page.locator('.tag-editor > span').filter({ hasText: /^真实百度验收$/ })).toBeVisible()
    await expect(page.getByText('需要联网')).toBeVisible()
    await expect(page.getByRole('button', { name: '在百度网盘打开' })).toBeDisabled()
    await expect(page.getByRole('button', { name: /手动同步/ })).toBeDisabled()
    await expandAssetDetails(page)
    await expect(page.getByRole('button', {
      name: `在百度网盘打开 ${renamedFilename}`,
    })).toBeDisabled()

    await context.setOffline(false)
    await page.evaluate(() => window.dispatchEvent(new Event('online')))
    await page.getByRole('button', { name: /^设置$/ }).click()
    const disconnect = page.getByRole('button', { name: '断开连接' })
    await expect(disconnect).toBeEnabled()
    await disconnect.click()
    await page.getByRole('button', { name: '确认断开' }).click()
    await completeManualAuthorization(page)
    await openAcceptanceRoll(page)
    await expect(page.getByRole('button', { name: `取消收藏 ${originalFilename}` })).toBeEnabled()
    await expect(page.locator('.tag-editor > span').filter({ hasText: /^真实百度验收$/ })).toBeVisible()

    await renameBaiduFixture(restore)
    remoteFixtureIsRenamed = false
    await waitForBaiduFixtureFilename(restore, originalFilename)
    await applyExpectedRenameSync(page, originalFilename)
  } finally {
    if (remoteFixtureIsRenamed) {
      await renameBaiduFixture(restore)
      await waitForBaiduFixtureFilename(restore, originalFilename)
    }
  }
})
