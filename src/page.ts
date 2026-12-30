import type { Config, EventOptions, PageContext, Props } from './types'
import { blocked, excluded, pageUrl, urlPath } from './config'
import { send, stopped, uuid } from './send'
import { cohort, remember, firstTouch } from './cohort'
import { event, pvEnd, pvStart } from './engage'

let cfg: Config
/** The current page's URL, used by the helpers and as the next referrer. */
let cur = ''
/** Its path, with the fragment in hash mode: what makes a route change a new page. */
let path = ''
/** The first automatic pageview is held until the tab is visible. */
let waiting = false
let timer = 0
let pageviewId: string | null = null
let active = true

function context(): PageContext {
  return { active: active && !blocked(cfg) && !stopped(), pageviewId, url: cur }
}

function changed(): void {
  dispatchEvent(new Event('jelto:pageview'))
}

/**
 * Initialize after other modules: this drains the queued API calls and may send the first
 * pageview. Automatic pageviews wait until visible; explicit calls keep the caller’s
 * timing.
 */
export function initPage(c: Config): void {
  cfg = c

  const g = window as unknown as { jelto?: unknown }
  // The loader stub's queue holds api() argument lists, replayed below.
  const stub = g.jelto as { q?: Parameters<typeof api>[] } | undefined
  g.jelto = api

  if (c.autoPageview) {
    if (c.spa) {
      for (const k of ['pushState', 'replaceState'] as const) {
        const inner = history[k]
        history[k] = function (this: History, d: unknown, t: string, u?: string | URL | null): void {
          inner.call(this, d, t, u)
          moved()
        }
      }
      addEventListener('popstate', moved)
    }
    if (c.hash) addEventListener('hashchange', moved)
    addEventListener('pageshow', (e) => {
      if (e.persisted) pageview()
    })
    addEventListener('visibilitychange', shown)
    waiting = document.hidden
  }

  const calls = stub?.q?.splice?.(0) || []
  // Only a pageview carries the referrer, so queued events follow the automatic one.
  // Queued pageviews keep their place before it.
  if (c.autoPageview && !waiting) {
    calls.push(['pageview'])
    calls.sort((a, b) => +(a?.[0] == 'event') - +(b?.[0] == 'event'))
  }
  for (const call of calls) {
    try {
      api.apply(0, call)
    } catch {
      /* a malformed queued call must not throw into the host page */
    }
  }
}

/** A prerendered or background tab waits, and fires once. */
function shown(): void {
  if (waiting && !document.hidden) {
    waiting = false
    pageview()
  }
}

function api(cmd: string, a?: unknown, b?: unknown, options?: EventOptions): string | PageContext | { cohort: string; first: boolean } | void {
  try {
    if (cmd == 'event') event({ n: a as string, props: b as Props, i: options?.interactive })
    else if (cmd == 'pageview') pageview(a as { u?: string; r?: string })
    else if (cmd == 'context') return context()
    else if (cmd == 'cohort') return cohort()
    else if (cmd == 'attribution' && context().active) return { cohort: cohort(), first: firstTouch }
    else if (cmd == 'payment' && context().active) {
      const q = ((api as typeof api & { q?: unknown[] }).q ||= [])
      if (q.length < 20) q.push([cmd, a])
    }
  } catch {
    /* a bad call must not throw into the host page */
  }
}

/**
 * Wait for router URL/title updates before sending. Only a new path is a new page: a
 * query change updates the URL the helpers read and sends nothing.
 */
function moved(): void {
  clearTimeout(timer)
  if (waiting || (same() && active)) return
  // Cancel helper dwell immediately, before the existing route debounce.
  active = false
  changed()
  timer = setTimeout(() => {
    // A router may leave and return before its URL settles. Preserve the unchanged-page
    // rule and resume the original helper context in that case.
    if (same() && pageviewId) {
      active = true
      changed()
    } else pageview({ r: cur })
  }, 300)
}

/** Whether the tab still shows the current page; keeps that page's URL up to date. */
function same(): boolean {
  if (urlPath(cfg, location.href) != path) return false
  cur = pageUrl(cfg)
  return true
}

/**
 * Resolve supplied URLs to absolute URLs and omit non-HTTP referrers to avoid rejecting
 * the whole event. Flush outgoing engagement before replacing the pageview; start new
 * engagement only after send succeeds.
 */
function pageview(o?: { u?: string; r?: string }): void {
  try {
    const u = o?.u ? new URL(o.u, location.href).href : pageUrl(cfg)
    const p = urlPath(cfg, u)
    pvEnd()
    pageviewId = null
    const r = o?.r ?? document.referrer
    const id = uuid()
    // send() refuses a blocked or stopped page.
    active =
      !excluded(cfg, p) &&
      send({
        n: 'pageview',
        id,
        u,
        r: /^https?:\/\//.test(r) ? r : undefined,
        w: screen.width,
      })
    if (active) {
      // Write first-touch memory after sending, so newly stored attribution applies to
      // subsequent events.
      remember()
      cur = u
      path = p
      pageviewId = id
      pvStart(id, u)
    }
    changed()
  } catch {
    /* a failed pageview must not throw into the host page */
  }
}
