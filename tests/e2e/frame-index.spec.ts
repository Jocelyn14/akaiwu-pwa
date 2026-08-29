import { expect, test } from '@playwright/test'

async function importRoll(page: import('@playwright/test').Page) {
  await page.getByRole('button', { name: '导入第一卷' }).click()
  await page.getByLabel('卷名').fill('雨后街行')
  await page.getByLabel('胶片型号').selectOption('Kodak Portra 400')
  await page.getByLabel('拍摄地点').fill('上海')
  await page.getByLabel('冲洗工艺').selectOption('C-41')
  await page.getByLabel('扫描方式').selectOption('Noritsu')
  const jpegDataUrl = await page.evaluate(() => {
    const canvas = document.createElement('canvas')
    canvas.width = 48
    canvas.height = 32
    const context = canvas.getContext('2d')!
    context.fillStyle = '#25334a'
    context.fillRect(0, 0, 48, 32)
    context.fillStyle = '#e33c2f'
    context.fillRect(7, 7, 16, 18)
    return canvas.toDataURL('image/jpeg', 0.9)
  })
  await page.getByLabel('JPEG 预览').setInputFiles({
    name: 'frame-01.jpg',
    mimeType: 'image/jpeg',
    buffer: Buffer.from(jpegDataUrl.split(',')[1]!, 'base64')
  })
  await page.getByRole('button', { name: '发布胶卷' }).click()
  await expect(page.getByRole('button', { name: '打开胶卷 雨后街行' })).toBeVisible()
}

test('imports, favorites and reloads the offline archive', async ({ page, context }, testInfo) => {
  await page.goto('/')
  await expect(page.getByRole('heading', { name: '胶卷索引' })).toBeVisible()
  await importRoll(page)

  await page.getByRole('button', { name: '打开胶卷 雨后街行' }).click()
  await page.getByRole('button', { name: '收藏 frame-01.jpg' }).click()
  await page.getByRole('button', { name: /^收藏$/ }).click()
  await expect(page.getByText('frame-01.jpg')).toBeVisible()
  await page.screenshot({ path: testInfo.outputPath('favorites.png'), fullPage: true })

  await page.evaluate(async () => { await navigator.serviceWorker.ready })
  await page.reload()
  await context.setOffline(true)
  await page.reload()
  await expect(page.getByRole('button', { name: '打开胶卷 雨后街行' })).toBeVisible()
  await context.setOffline(false)
})

test('keeps the mobile archive within the viewport and exposes bottom navigation', async ({ page }) => {
  await page.goto('/')
  await expect(page.getByRole('navigation', { name: '主要导航' })).toBeVisible()
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)
  expect(overflow).toBeLessThanOrEqual(1)
  const manifest = await page.locator('link[rel="manifest"]').getAttribute('href')
  expect(manifest).toBeTruthy()
})
