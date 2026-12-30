// Optional payment attribution. Channel context and the existing pageview reference
// may be remembered in this tab for 30 minutes;
// payment references and emails are sent to the provider-verifying intake.
export {}
type Context = { cohort?: string; first: boolean; pageview_id?: string }
type Metadata = { jelto_cohort?: string; jelto_jt?: 'first'; jelto_entry_page?: string; jelto_pageview?: string }
type Payment = { email?: string; provider?: string; environment?: string; session_id?: string; order_id?: string; checkout_id?: string }
type API = ((command: string, value?: unknown) => unknown) & { q?: ArrayLike<unknown>[] }
const g = window as unknown as { jelto?: API; jeltoCheckoutMetadata?: () => Metadata; __jeltoEntry?: () => Metadata }
const tag = document.currentScript as HTMLScriptElement | null
const mainTag = document.querySelector<HTMLScriptElement>('script[data-product][src$="jelto.js"],script[data-product][src$="jelto.cookie.js"]')
const product = tag?.dataset.product || mainTag?.dataset.product
const api = g.jelto
const query = new URLSearchParams(location.search)
const initial = query.get('jelto_ignore') === '1' ? undefined : (api?.('attribution') as Context | undefined)
if (product && tag && api && typeof initial?.cohort === 'string' && !g.jeltoCheckoutMetadata) {
  const memory = tag.dataset.paymentMemory !== 'off'
  const key = 'jelto_payment_' + product
  const ttl = 1800000
  const enabled = () => !!api('attribution')
  const isProvider = (host: string) => /(^|\.)(stripe\.com|lemonsqueezy\.com|polar\.sh)$/.test(host)
  let saved: (Context & { at: number }) | null = null
  if (memory) {
    try {
      const stored = JSON.parse(sessionStorage.getItem(key) || 'null')
      if (stored && ((typeof stored.cohort === 'string' && stored.cohort.length <= 512) || (stored.cohort === undefined && stored.pageview_id)) && (!stored.pageview_id || (typeof stored.pageview_id === 'string' && /^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(stored.pageview_id))) && typeof stored.first === 'boolean' && stored.at <= Date.now() && stored.at > Date.now() - ttl)
        saved = stored
      else sessionStorage.removeItem(key)
    } catch {
      /* unreadable or refused storage: start with nothing saved */
    }
  }
  const live = () => (saved && saved.at > Date.now() - ttl ? saved : null)
  function remember(value: Context, at = Date.now()): Context {
    if (memory && (!live() || saved!.cohort !== value.cohort || saved!.first !== value.first || saved!.pageview_id !== value.pageview_id)) {
      saved = { ...value, at }
      try {
        sessionStorage.setItem(key, JSON.stringify(saved))
      } catch {
        /* refused storage: the context lasts for this page only */
      }
    }
    return value
  }
  function context(): Context | null {
    if (!enabled()) return null
    let now = api!('attribution') as Context
    if (!now || typeof now.cohort !== 'string' || now.cohort.length > 512) return null
    const q = new URLSearchParams(location.search)
    const returning = ['session_id', 'order_id', 'checkout_id'].some((k) => q.has(k))
    const provider = now.cohort.startsWith('ref:') && isProvider(now.cohort.slice(4))
    const known = live()
    if (returning || provider) return known || (now.cohort && !provider ? now : null)
    const page = api!('context') as { active: boolean; pageviewId?: string }
    const pageview_id = (page?.active && page.pageviewId) || undefined
    // A page without a tagged channel keeps the one this tab arrived with, and its expiry.
    // A bare referrer is not a new channel: a single-page app shows its landing referrer on
    // every route, and a sign-in or bank page sends the visitor back in the middle of a visit.
    if (typeof known?.cohort === 'string' && (!now.cohort || now.cohort.startsWith('ref:'))) return remember({ cohort: known.cohort, first: known.first, pageview_id: pageview_id || known.pageview_id }, known.at)
    now = { ...now, pageview_id }
    // Direct is claimed only when this tab has not seen a channel, even one that has expired.
    if (now.cohort || (!document.referrer && (!saved || saved.cohort === ''))) return remember(now)
    return pageview_id ? remember({ first: now.first, pageview_id }) : null
  }
  context()
  function metadata(): Metadata {
    const value = context()
    return { ...(value?.cohort && { jelto_cohort: value.cohort, ...(value.first && { jelto_jt: 'first' as const }) }), ...(value?.pageview_id && { jelto_pageview: value.pageview_id }), ...g.__jeltoEntry?.() }
  }
  g.jeltoCheckoutMetadata = metadata
  let endpoint = ''
  try {
    const url = new URL(tag.dataset.paymentEndpoint || '/api/v1/attribution/' + product, tag.src)
    if (/^https?:$/.test(url.protocol)) endpoint = url.href
  } catch {
    /* an unparseable endpoint leaves payment reporting off */
  }
  const environment = tag.dataset.environment || 'live'
  const sent = new Set<string>()
  function payment(value: unknown): void {
    try {
      if (!endpoint || !value || typeof value !== 'object' || !enabled()) return
      const input = value as Payment
      const channel = context()
      const entry_page = g.__jeltoEntry?.().jelto_entry_page
      if (!channel && !entry_page) return
      const body = JSON.stringify({ provider: input.provider, environment: input.environment || environment, email: input.email, session_id: input.session_id, order_id: input.order_id, checkout_id: input.checkout_id, cohort: channel?.cohort, pageview_id: channel?.pageview_id, entry_page, ...(channel?.first && { jt: 'first' }) })
      if (body.length > 4096 || sent.has(body) || sent.size >= 20) return
      sent.add(body)
      let tries = 0
      const deliver = () => {
        if (!enabled()) return
        fetch(endpoint, { method: 'POST', body, credentials: 'omit', referrerPolicy: 'no-referrer', keepalive: true })
          .then((response) => {
            if (response.status === 429 || response.status >= 500) {
              const after = response.headers.get('Retry-After') || ''
              retry(Number(after) * 1000 || Date.parse(after) - Date.now() || 0)
            }
          })
          .catch(() => retry())
      }
      const retry = (delay = 0) => ++tries < 3 && delay <= 300000 && setTimeout(deliver, Math.max(tries * 1000, delay))
      deliver()
    } catch {
      /* a payment that cannot be reported is dropped, never thrown into the host page */
    }
  }
  // Preserve the third argument of existing custom event calls.
  g.jelto = function (command: string, ...args: unknown[]) {
    if (command === 'payment') payment(args[0])
    else return (api as (...args: unknown[]) => unknown)(command, ...args)
  } as API
  const pending = api.q || []
  api.q = []
  try {
    for (const call of pending) if (call[0] === 'payment') payment(call[1])
  } catch {
    /* a malformed queued call must not throw into the host page */
  }
  if (tag.dataset.disablePayments !== 'true' && mainTag?.dataset.disablePayments !== 'true') {
    const fields = ['session_id', 'order_id', 'checkout_id'] as const
    const patterns = [/^cs_(live|test)_[A-Za-z0-9]{1,240}$/, /^[1-9][0-9]{0,19}$/, /^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i]
    if (fields.filter((k) => query.has(k)).length === 1) {
      fields.forEach((field, index) => {
        const value = query.get(field) || ''
        if (query.getAll(field).length === 1 && patterns[index]!.test(value) && (index !== 0 || value.startsWith('cs_' + environment + '_')) && (index !== 2 || value.replace(/[-0]/g, ''))) payment({ [field]: value })
      })
    }
  }
  const decorated = new WeakMap<HTMLAnchorElement, { before: string; after: string }>()
  function decorate(event: Event): void {
    const link = event.target instanceof Element ? event.target.closest<HTMLAnchorElement>('a[data-jelto-checkout]') : null
    if (!link) return
    try {
      const previous = decorated.get(link)
      if (previous && link.href === previous.after) link.href = previous.before
      const before = link.href
      const value = metadata()
      if (!value.jelto_cohort && !value.jelto_entry_page && !value.jelto_pageview) return
      const url = new URL(link.href)
      if (url.protocol !== 'https:') return
      const provider = link.dataset.jeltoCheckout
      const params = url.searchParams
      const host = url.hostname
      if (provider === 'stripe' && /^(buy|checkout)\.stripe\.com$/.test(host)) {
        if ((value.jelto_cohort || value.jelto_pageview) && !params.has('client_reference_id')) {
          const bytes = new TextEncoder().encode(value.jelto_cohort || '')
          const prefix = (value.jelto_jt === 'first' ? 'jf' : 'jl') + (value.jelto_pageview ? '2_' + value.jelto_pageview + '_' : '1_')
          let reference =
            prefix +
            btoa(String.fromCharCode(...bytes))
              .replace(/\+/g, '-')
              .replace(/\//g, '_')
              .replace(/=+$/, '')
          if (reference.length > 200 && value.jelto_pageview) reference = prefix
          if (reference.length <= 200) params.set('client_reference_id', reference)
        }
      } else if (/^lemon_?squeezy$/.test(provider!) && host.endsWith('.lemonsqueezy.com')) {
        for (const [key, data] of Object.entries(value)) params.set(`checkout[custom][${key}]`, data)
      } else if (provider === 'polar' && (host === 'polar.sh' || host === 'sandbox.polar.sh')) {
        const existing: unknown = JSON.parse(params.get('metadata') || '{}')
        if (!existing || typeof existing !== 'object' || Array.isArray(existing)) return
        params.set('metadata', JSON.stringify({ ...existing, ...value }))
      } else return
      link.href = url.href
      decorated.set(link, { before, after: link.href })
    } catch {
      /* a link that cannot be parsed stays undecorated */
    }
  }
  document.addEventListener('click', decorate, true)
  document.addEventListener('auxclick', decorate, true)
}
