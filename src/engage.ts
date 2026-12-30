// Send pageview totals, never deltas: the server reduces engagement by pv using max(e)
// and the last sd it received.

import type { Config, Outgoing } from './types'
import { send, flush } from './send'

let pv = '' // the live pageview's `id`; '' once it has been replaced
let url = ''
let eng = 0 // engaged ms banked while the clock was last stopped
let mark = -1 // performance.now() when the clock started; -1 = stopped
let reach = 0 // the scroll-reach pixel maximum, NEVER a percentage
let sentE = 0 // engaged ms at the last engagement sent for this `pv`, before the wire's cap
let sentSd = -1 // its `sd`; -1 = none sent yet
let sentAt = 0 // when that engagement was sent, or when the pageview started
let raf = 0

/** Engaged ms right now, whether or not the clock is running. */
function ms(): number {
  return mark < 0 ? eng : eng + performance.now() - mark
}

function start(): void {
  if (mark < 0 && !document.hidden && document.hasFocus()) mark = performance.now()
}

function stop(m: number): void {
  eng = ms()
  mark = -1
  fire(m)
}

/** The scroll-reach maximum: `reach = max(reach, scrollY + innerHeight)`, in pixels. */
function sample(): void {
  const r = scrollY + innerHeight
  if (r > reach) reach = r
}

/**
 * Measure document height at send time. Including clientHeight makes short pages report
 * 100% scroll depth.
 */
function height(): number {
  const d = document.documentElement
  const b = document.body
  return Math.max(d.scrollHeight, d.offsetHeight, d.clientHeight, b.scrollHeight, b.offsetHeight, b.clientHeight, 1)
}

// `m`: 0 = a replacing pageview or an event, 1 = hidden or `pagehide`, 2 = focus loss.
// Only focus loss (`m === 2`) is subject to the volume gate below; hidden and focus loss
// both flush the outgoing batch immediately.
function fire(m: number): void {
  if (!pv) return
  sample()
  const e = Math.round(ms())
  // Scroll depth may decrease when the document grows; do not clamp it to a previous
  // value.
  const sd = Math.min(100, Math.round((reach / height()) * 100))
  // Compare the uncapped time: a reader past the 30-minute cap sends the same `e` again,
  // and that beacon is how the server learns the visit is still going on.
  if (e === sentE && sd === sentSd) return
  // Focus-loss flushes below the volume gate retain their time for the next flush.
  if (m === 2 && (sentSd < 0 || sd === sentSd) && e - sentE < 3000) return
  sentE = e
  sentSd = sd
  sentAt = performance.now()
  send({ n: 'engagement', u: url, pv, e: Math.min(18e5, e), sd, i: false })
  if (m) flush(true)
}

/**
 * Use a monotonic clock while visible and focused. Blur must also check hasFocus():
 * switching applications need not fire visibilitychange.
 * Scroll sampling is passive and coalesced through requestAnimationFrame; height is
 * re-read at send time when ResizeObserver is unavailable.
 */
// eslint-disable-next-line @typescript-eslint/no-unused-vars -- every init takes the config; engagement reads none of it
export function initEngage(_c: Config): void {
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) stop(1)
    else start()
  })
  addEventListener('pagehide', () => stop(1))
  addEventListener('blur', () => {
    if (!document.hasFocus()) stop(2)
  })
  addEventListener('focus', start)
  addEventListener(
    'scroll',
    () => {
      raf ||= requestAnimationFrame(() => {
        raf = 0
        sample()
      })
    },
    { passive: true },
  )
}

/** Adopt only a pageview that was sent, so excluded pageviews never acquire engagement. */
export function pvStart(id: string, u: string): void {
  pv = id
  url = u
  eng = 0
  reach = 0
  sentE = 0
  sentSd = -1
  sentAt = performance.now()
  mark = -1
  start()
  sample()
}

/**
 * Flush the outgoing pageview without the focus-loss volume gate, then detach it before
 * its replacement is sent.
 */
export function pvEnd(): void {
  fire(0)
  pv = ''
}

/**
 * Queue a click or custom event. After five minutes without an engagement, queue the
 * reading first, in the same request: an event alone cannot tell the server that its
 * visitor was reading, and 30 silent minutes end a visit. Five minutes stays far below
 * that limit and adds nothing to the events of an ordinary short page.
 */
export function event(ev: Outgoing): void {
  if (performance.now() - sentAt > 3e5) fire(0)
  send(ev)
}
