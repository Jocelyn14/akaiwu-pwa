import { test as base } from '@playwright/test'
import { FakeStack } from './support/fake-stack.js'
import { e2eOrigin } from './support/origin.js'

export const test = base.extend<{ fakeStack: FakeStack }>({
  fakeStack: async ({ context }, provide) => {
    const stack = new FakeStack()
    await context.route('http://supabase.e2e.test/**', (route) => stack.fulfillSupabase(route))
    await context.route(`${e2eOrigin}/api/**`, (route) => stack.fulfillConnector(route))
    await provide(stack)
    await stack.close()
  },
})

export { expect } from '@playwright/test'

export async function signIn(page: import('@playwright/test').Page): Promise<void> {
  await page.goto('/')
  await page.getByLabel('邮箱').fill('jo@example.test')
  await page.getByLabel('密码').fill('e2e-password')
  await page.getByRole('button', { name: '进入档案' }).click()
  await page.getByRole('heading', { name: '胶卷索引' }).waitFor()
}
