import { test, expect, signIn } from './fixtures.js'

async function expectNoHorizontalOverflow(page: import('@playwright/test').Page): Promise<void> {
  const overflow = await page.evaluate(() =>
    document.documentElement.scrollWidth - document.documentElement.clientWidth)
  expect(overflow).toBeLessThanOrEqual(1)
}

async function connectFakeBaidu(
  page: import('@playwright/test').Page,
  fakeStack: import('./support/fake-stack.js').FakeStack,
): Promise<void> {
  await page.getByRole('button', { name: '连接百度网盘' }).click()
  await page.waitForURL('**/api/baidu/oauth/fake-consent?**')
  await fakeStack.completeOAuth(page.url())
  await page.goto('/?baidu=connected')
  await page.getByRole('button', { name: /^设置$/ }).click()
  await expect(page.getByText('Deterministic Baidu Account')).toBeVisible()
}

test('runs the fake Baidu reference workflow without losing local marks', async ({
  page,
  context,
  fakeStack,
}) => {
  test.setTimeout(60_000)
  await signIn(page)

  await page.getByRole('button', { name: /^设置$/ }).click()
  await connectFakeBaidu(page, fakeStack)

  await page.getByRole('button', { name: /^胶卷$/ }).click()
  await page.getByRole('button', { name: '导入第一卷' }).click()
  await page.getByRole('radio', { name: '百度网盘文件夹' }).click()
  await page.getByRole('button', { name: '选择百度网盘文件夹' }).click()
  await expectNoHorizontalOverflow(page)
  await page.getByRole('button', { name: '选择文件夹 Film' }).click()
  await page.getByLabel('卷名').fill('E2E 远程胶卷')
  await page.getByLabel('胶片型号').selectOption('Kodak Portra 400')
  await page.getByRole('button', { name: '检查并创建胶卷' }).click()
  await expect(page.getByText('新增 2 · 更新 0 · 失联 0 · 冲突 0')).toBeVisible()
  await expectNoHorizontalOverflow(page)
  await page.getByRole('button', { name: '确认并应用同步' }).click()

  await page.getByRole('button', { name: '打开胶卷 E2E 远程胶卷' }).click()
  await expect(page.getByText('2 个源资产')).toBeVisible()
  await page.getByRole('button', { name: '收藏 001.jpg' }).click()
  await page.getByRole('button', { name: '编辑标签 001.jpg' }).click()
  await page.getByLabel('新标签名称 001.jpg').fill('街头')
  await page.getByRole('button', { name: '创建并添加标签' }).click()
  const assignedTag = page.locator('.tag-editor > span').filter({ hasText: /^街头$/ })
  await expect(assignedTag).toBeVisible()

  fakeStack.applyRemoteChanges()
  await page.getByRole('button', { name: /手动同步/ }).click()
  await expect(page.getByText('新增 1 · 更新 1 · 失联 1 · 冲突 0')).toBeVisible()
  await expectNoHorizontalOverflow(page)
  await page.getByRole('button', { name: '确认并应用同步' }).click()
  await expect(page.getByText('003.jpg')).toBeVisible()
  await page.getByText('2 个源资产').click()
  await expect(page.getByText('001-renamed.jpg')).toBeVisible()
  await expect(page.getByText('源文件不可用')).toBeVisible()
  await expect(page.getByRole('button', { name: '取消收藏 001.jpg' })).toBeEnabled()
  await expect(assignedTag).toBeVisible()
  const onlinePreview = page.getByRole('img', { name: '001.jpg' })
  await expect.poll(() => onlinePreview.evaluate((image: HTMLImageElement) => image.naturalWidth))
    .toBeGreaterThan(0)

  await page.evaluate(async () => { await navigator.serviceWorker.ready })
  const cachedPreviewRequests = await page.evaluate(async () => {
    const cache = await caches.open('frame-index-private-previews')
    return (await cache.keys()).map((request) => ({
      url: request.url,
      authorization: request.headers.get('authorization'),
    }))
  })
  expect(cachedPreviewRequests.length).toBeGreaterThan(0)
  for (const cachedRequest of cachedPreviewRequests) {
    const cachedUrl = new URL(cachedRequest.url)
    expect(cachedUrl.origin).toBe('http://supabase.e2e.test')
    expect(cachedUrl.pathname).toMatch(/^\/storage\/v1\/object\/(?:sign|authenticated)\/previews\//)
    expect(cachedUrl.search).toBe('')
    expect(cachedRequest.authorization).toBeNull()
    expect(cachedRequest.url).not.toContain('token=')
  }
  await context.setOffline(true)
  await page.reload()
  await expect(page.getByRole('button', { name: '打开胶卷 E2E 远程胶卷' })).toBeVisible()
  await page.evaluate(() => window.dispatchEvent(new Event('offline')))
  await page.getByRole('button', { name: '打开胶卷 E2E 远程胶卷' }).click()
  const cachedPreview = page.getByRole('img', { name: '001.jpg' })
  await expect(cachedPreview).toBeVisible()
  await expect(cachedPreview).toHaveJSProperty('complete', true)
  expect(await cachedPreview.evaluate((image: HTMLImageElement) => image.naturalWidth)).toBeGreaterThan(0)
  await expect(page.getByRole('button', { name: '取消收藏 001.jpg' })).toBeEnabled()
  await expect(page.locator('.tag-editor > span').filter({ hasText: /^街头$/ })).toBeVisible()
  await expect(page.getByText('需要联网')).toBeVisible()
  await expect(page.getByRole('button', { name: '在百度网盘打开' })).toBeDisabled()
  await expect(page.getByRole('button', { name: /手动同步/ })).toBeDisabled()
  await page.getByText('2 个源资产').click()
  await expect(page.getByRole('button', { name: '在百度网盘打开 001-renamed.jpg' })).toBeDisabled()
  await context.setOffline(false)
  await page.evaluate(() => window.dispatchEvent(new Event('online')))

  await page.getByRole('button', { name: /^设置$/ }).click()
  await page.getByRole('button', { name: '断开连接' }).click()
  await page.getByRole('button', { name: '确认断开' }).click()
  await expect(page.getByRole('button', { name: '连接百度网盘' })).toBeVisible()
  await connectFakeBaidu(page, fakeStack)
  await page.getByRole('button', { name: /^胶卷$/ }).click()
  await page.getByRole('button', { name: '打开胶卷 E2E 远程胶卷' }).click()
  await expect(page.getByRole('button', { name: '取消收藏 001.jpg' })).toBeEnabled()
  await expect(assignedTag).toBeVisible()
  await expectNoHorizontalOverflow(page)

  await page.getByRole('button', { name: /^设置$/ }).click()
  await page.getByRole('button', { name: '退出当前账户' }).click()
  await expect(page.getByRole('button', { name: '进入档案' })).toBeVisible()
  await expect.poll(() => page.evaluate(async () => caches.has('frame-index-private-previews')))
    .toBe(false)
})
