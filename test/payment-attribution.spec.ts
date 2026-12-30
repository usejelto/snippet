import type { Page } from '@playwright/test'
import { test, expect } from './fixtures'
import { lifecycle, spyOnStorage, storageCalls } from './harness/browser'
import { PRODUCT } from './harness/site'

const helper = '<script defer data-environment="test" src="https://cdn.jelto.example/jelto.checkout.js"></script>'
const endpoint = `https://cdn.jelto.example/api/v1/attribution/${PRODUCT}`

for (const [field, value] of [
  ['session_id', 'cs_test_fixture'],
  ['order_id', '123'],
  ['checkout_id', '11111111-1111-4111-8111-111111111111'],
]) {
  test(`payment return ${field} retains the original channel and pageview in this tab`, async ({ page, site }) => {
    await lifecycle(page)
    await site.install()
    const requests: Record<string, unknown>[] = []
    await page.route(endpoint, async (route) => {
      requests.push(route.request().postDataJSON())
      expect(route.request().headers()['referer']).toBeUndefined()
      await route.fulfill({ status: 202, contentType: 'application/json', headers: { 'Access-Control-Allow-Origin': 'https://site.example' }, body: '{"status":"accepted"}' })
    })
    site.defaults({ head: helper })
    await site.goto('/?utm_source=launch&utm_medium=social')
    const original = await page.evaluate(() => (window as unknown as { jelto(c: string): { pageviewId: string } }).jelto('context').pageviewId)
    await site.goto(`/welcome?${field}=${value}`)
    await expect.poll(() => requests.length).toBe(1)
    expect(requests[0]).toEqual({ environment: 'test', [field!]: value, cohort: 'launch~social', pageview_id: original })
  })
}

test('pre-load payment survives both scripts and automatic opt-out', async ({ page, site }) => {
  await lifecycle(page)
  await site.install()
  const requests: Record<string, unknown>[] = []
  await page.route(endpoint, async (route) => {
    requests.push(route.request().postDataJSON())
    await route.fulfill({ status: 202, contentType: 'application/json', headers: { 'Access-Control-Allow-Origin': 'https://site.example' }, body: '{"status":"accepted"}' })
  })
  site.defaults({ head: `<script>window.jelto = function() { (window.jelto.q = window.jelto.q || []).push(arguments) }; window.jelto('payment', { email: 'buyer@example.com', provider: 'stripe', environment: 'test' });</script>${helper.replace('data-environment', 'data-disable-payments="true" data-payment-memory="off" data-environment')}` })
  await spyOnStorage(page)
  await site.goto('/?utm_source=launch&session_id=cs_test_fixture')
  await expect.poll(() => requests.length).toBe(1)
  expect(requests[0]).toEqual({ email: 'buyer@example.com', provider: 'stripe', environment: 'test', cohort: 'launch' })
  expect(await storageCalls(page)).toEqual([])
})

test('provider return with no retained context does not invent acquisition', async ({ page, site }) => {
  await lifecycle(page)
  await site.install()
  const requests: unknown[] = []
  await page.route(endpoint, async (route) => {
    requests.push(route.request())
    await route.abort()
  })
  site.defaults({ head: helper })
  await site.goto('/welcome?session_id=cs_test_fixture')
  await page.evaluate(() => (window as unknown as { jelto: (c: string, p: unknown) => void }).jelto('payment', { email: 'buyer@example.com' }))
  expect(requests).toEqual([])
})

test('an internal navigation links its own pageview without manufacturing Direct', async ({ page, site, mockd }) => {
  await lifecycle(page)
  await site.install()
  const requests: Record<string, unknown>[] = []
  await page.route(endpoint, async (route) => {
    requests.push(route.request().postDataJSON())
    await route.fulfill({ status: 202, headers: { 'Access-Control-Allow-Origin': 'https://site.example' }, body: '{}' })
  })
  site.defaults({ head: helper.replace('data-environment', 'data-payment-memory="off" data-environment') })
  await page.goto('https://site.example/checkout', { referer: 'https://site.example/pricing' })
  await mockd.awaitEvents(1)
  const context = await page.evaluate(() => {
    const host = window as unknown as { jelto(c: string, value?: unknown): { pageviewId: string }; jeltoCheckoutMetadata(): Record<string, string> }
    const value = host.jeltoCheckoutMetadata()
    host.jelto('payment', { email: 'buyer@example.com', environment: 'test' })
    return { value, pageview: host.jelto('context').pageviewId }
  })
  expect(context.value).toEqual({ jelto_pageview: context.pageview })
  await expect.poll(() => requests.length).toBe(1)
  expect(requests[0]?.pageview_id).toBe(context.pageview)
  expect(requests[0]).not.toHaveProperty('cohort')
})

test('a tagged Lemon Squeezy link arrives with the metadata the checkout helper added', async ({ page, site }) => {
  await lifecycle(page)
  await site.install()
  const arrived: string[] = []
  await page.route('https://store.lemonsqueezy.com/**', async (route) => {
    arrived.push(route.request().url())
    await route.fulfill({ contentType: 'text/html', body: 'checkout' })
  })
  // The core loads first, so its capture listener sees the link before the helper decorates it.
  site.defaults({ head: helper, body: '<a id="buy" data-jelto-checkout="lemonsqueezy" data-jelto-event="start_checkout" href="https://store.lemonsqueezy.com/checkout/buy/plan">Buy</a>' })
  await site.goto('/pricing?utm_source=launch')
  const pageview = await page.evaluate(() => (window as unknown as { jelto(c: string): { pageviewId: string } }).jelto('context').pageviewId)
  await Promise.all([page.waitForURL(/store\.lemonsqueezy\.com/), page.click('#buy')])
  expect(arrived).toHaveLength(1)
  const query = new URL(arrived[0]!).searchParams
  expect(query.get('checkout[custom][jelto_pageview]')).toBe(pageview)
  expect(query.get('checkout[custom][jelto_cohort]')).toBe('launch')
})

interface Host {
  jelto(command: string, value?: unknown): { pageviewId: string }
  jeltoCheckoutMetadata(): Record<string, string>
}
const metadata = () => (window as unknown as Host).jeltoCheckoutMetadata()
const pageviewId = () => (window as unknown as Host).jelto('context').pageviewId
const key = 'jelto_payment_' + PRODUCT
const storedAt = (page: Page) => page.evaluate((k) => (JSON.parse(sessionStorage.getItem(k)!) as { at: number }).at, key)

/** Records every payment claim the helper posts. */
async function claims(page: Page): Promise<Record<string, unknown>[]> {
  const requests: Record<string, unknown>[] = []
  await page.route(endpoint, async (route) => {
    requests.push(route.request().postDataJSON() as Record<string, unknown>)
    await route.fulfill({ status: 202, headers: { 'Access-Control-Allow-Origin': 'https://site.example' }, body: '{}' })
  })
  return requests
}

/** A router navigation, once its pageview has been accepted. */
async function route(page: Page, path: string): Promise<void> {
  const before = await page.evaluate(pageviewId)
  await page.evaluate((p) => history.pushState({}, '', p), path)
  await page.waitForFunction((id) => (window as unknown as Host).jelto('context').pageviewId !== id && !!(window as unknown as Host).jelto('context').pageviewId, before)
}

test('a full load of an internal page keeps the campaign and its expiry, and moves only the pageview', async ({ page, site }) => {
  await lifecycle(page)
  await site.install()
  const requests = await claims(page)
  site.defaults({ head: helper, body: '<a id="buy" data-jelto-checkout="stripe" href="https://buy.stripe.com/x">Buy</a>' })
  await site.goto('/?utm_source=launch&utm_medium=social')
  const landed = await storedAt(page)
  await site.goto('/pricing', { from: 'https://site.example/features' })
  const pageview = await page.evaluate(pageviewId)
  expect(await page.evaluate(metadata)).toEqual({ jelto_cohort: 'launch~social', jelto_pageview: pageview })
  expect(await storedAt(page)).toBe(landed)
  const href = await page.evaluate(() => {
    document.addEventListener('click', (event) => event.preventDefault())
    const link = document.getElementById('buy') as HTMLAnchorElement
    link.click()
    return link.href
  })
  const reference = new URL(href).searchParams.get('client_reference_id')!
  expect(reference.slice(0, 41)).toBe(`jl2_${pageview}_`)
  expect(Buffer.from(reference.slice(41), 'base64url').toString()).toBe('launch~social')

  await site.goto('/welcome?session_id=cs_test_fixture')
  await expect.poll(() => requests.length).toBe(1)
  expect(requests[0]).toEqual({ environment: 'test', session_id: 'cs_test_fixture', cohort: 'launch~social', pageview_id: pageview })
})

for (const from of [undefined, 'https://mail.example.org/inbox']) {
  test(`a single-page app keeps the campaign after its URL loses it (${from ? 'landing referrer' : 'no referrer'})`, async ({ page, site }) => {
    await lifecycle(page)
    await site.install()
    site.defaults({ head: helper })
    await site.goto('/?utm_source=newsletter&utm_medium=email', { from })
    await route(page, '/pricing')
    expect(await page.evaluate(metadata)).toEqual({ jelto_cohort: 'newsletter~email', jelto_pageview: await page.evaluate(pageviewId) })
  })
}

test('a first-touch label keeps its flag across internal pages', async ({ page, site }) => {
  await lifecycle(page)
  await site.install()
  site.defaults({ head: helper })
  await site.goto('/')
  await page.evaluate((k) => sessionStorage.setItem(k, JSON.stringify({ cohort: 'launch', first: true, at: Date.now() - 60_000 })), key)
  await site.goto('/pricing')
  expect(await page.evaluate(metadata)).toEqual({ jelto_cohort: 'launch', jelto_jt: 'first', jelto_pageview: await page.evaluate(pageviewId) })
})

test('a tagged page replaces the remembered channel; a bare referrer in the middle of a visit does not', async ({ page, site }) => {
  await lifecycle(page)
  await site.install()
  site.defaults({ head: helper })
  await site.goto('/?utm_source=launch')
  await site.goto('/account', { from: 'https://accounts.example.org/signin' })
  expect(await page.evaluate(metadata)).toMatchObject({ jelto_cohort: 'launch' })
  await site.goto('/?utm_source=partner')
  expect(await page.evaluate(metadata)).toMatchObject({ jelto_cohort: 'partner' })
})

test('an expired channel is replaced by a referrer and is never restated as Direct', async ({ page, site }) => {
  await lifecycle(page)
  await site.install()
  const requests = await claims(page)
  await page.clock.install()
  site.defaults({ head: helper })
  await site.goto('/?utm_source=launch')
  await page.evaluate(() => history.pushState({}, '', '/pricing'))
  await page.clock.runFor(1_000)
  await page.clock.fastForward('31:00')
  // Read twice: the first answer is remembered and must not turn into Direct.
  for (let i = 0; i < 2; i++) expect(await page.evaluate(metadata)).toEqual({ jelto_pageview: await page.evaluate(pageviewId) })
  await page.evaluate(() => (window as unknown as Host).jelto('payment', { email: 'buyer@example.com' }))
  await expect.poll(() => requests.length).toBe(1)
  expect(requests[0]).not.toHaveProperty('cohort')

  await page.evaluate((k) => sessionStorage.setItem(k, JSON.stringify({ cohort: 'launch', first: false, at: Date.now() - 1_800_001 })), key)
  await site.goto('/', { from: 'https://news.ycombinator.com/item?id=1' })
  expect(await page.evaluate(metadata)).toMatchObject({ jelto_cohort: 'ref:news.ycombinator.com' })
})

test('observed Direct traffic stays Direct after an internal page', async ({ page, site }) => {
  await lifecycle(page)
  await site.install()
  const requests = await claims(page)
  site.defaults({ head: helper })
  await site.goto('/')
  await site.goto('/pricing', { from: 'https://site.example/' })
  await site.goto('/welcome?session_id=cs_test_fixture')
  await expect.poll(() => requests.length).toBe(1)
  expect(requests[0]).toMatchObject({ cohort: '' })
})
