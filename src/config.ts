// Read snippet configuration from its script tag.

import type { Config } from './types'

/** The built-in default download extensions, replaced wholesale by `data-file-types`. */
const FILE_TYPES = 'dmg pkg zip exe msi appimage deb rpm tar.gz snap'

/** Return null when data-product is missing, disabling initialization. */
export function readConfig(): Config | null {
  const el = document.currentScript as HTMLScriptElement | null
  const d = el?.dataset
  if (!d?.product) return null
  let endpoint = 'https://in.jelto.io/v1/e'
  if ('endpoint' in d) {
    try {
      if (!d.endpoint?.trim()) return null
      const url = new URL(d.endpoint, location.href)
      if (!/^https?:$/.test(url.protocol) || url.username || url.password || url.href.includes('#')) return null
      endpoint = url.href
    } catch {
      return null
    }
  }
  return {
    product: d.product,
    endpoint,
    hash: 'hash' in d,
    spa: d.spa !== 'off',
    exclude: split(d.exclude || ''),
    fileTypes: split((d.fileTypes || FILE_TYPES).toLowerCase()).map((t) => t.replace(/^\./, '')),
    allowLocalhost: 'allowLocalhost' in d,
    memory: d.memory === 'on',
    autoPageview: d.autoPageview !== 'off',
  }
}

function split(v: string): string[] {
  return v.split(/[,\s]+/).filter(Boolean)
}

/**
 * Check page-wide exclusions before installing any listeners, timers, storage access or
 * history wrappers. Supplied and SPA URLs are checked separately by excluded().
 */
export function blocked(c: Config): boolean {
  if (new URLSearchParams(location.search).get('jelto_ignore') === '1') return true
  const w = window as unknown as Record<string, unknown>
  if (navigator.webdriver || w._phantom || w.__nightmare || w.Cypress || location.protocol === 'file:') return true
  if (!c.allowLocalhost && /^(localhost|127(\.\d+){0,2}\.\d+|\[::1?\]|.*\.local)$/.test(location.hostname)) return true
  return excluded(c, urlPath(c, location.href))
}

/**
 * Path globs match one segment with * and any depth with **. Protect ** with a NUL before
 * expanding single stars.
 */
export function excluded(c: Config, path: string): boolean {
  return c.exclude.some((pattern) => {
    const source =
      '^' +
      pattern
        .replace(/[.+?^${}()|[\]\\]/g, '\\$&')
        .replace(/\*\*/g, '\0')
        .replace(/\*/g, '[^/]*')
        .replace(/\0/g, '.*') +
      '$'
    return new RegExp(source).test(path) // nosemgrep: detect-non-literal-regexp -- the site owner's data-exclude glob, every metacharacter escaped; * and ** are its only wildcards
  })
}

/** Return an absolute page URL, retaining the fragment only in hash mode. */
export function pageUrl(c: Config): string {
  return c.hash ? location.href : location.href.split('#')[0]!
}

/** What exclusion globs and route changes compare: an absolute URL's pathname, plus hash in hash mode. */
export function urlPath(c: Config, absolute: string): string {
  const u = new URL(absolute)
  return u.pathname + (c.hash ? u.hash : '')
}
