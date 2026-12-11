/**
 * Tests for the one-time `?token=` capture (review finding R2 priority 1):
 * the deep-link token must land in localStorage exactly once, disappear
 * from the address bar, and never clobber a stored token when absent.
 */

import { beforeEach, describe, expect, it } from 'vitest'
import { captureToken } from '@/lib/api'

const TOKEN_KEY = 'mailminder_token'

function setUrl(path: string): void {
  window.history.replaceState({}, '', path)
}

beforeEach(() => {
  localStorage.clear()
  setUrl('/app')
})

describe('captureToken', () => {
  it('stores a ?token= into localStorage and strips it from the URL', () => {
    setUrl('/app?token=sekrit&folder=INBOX')
    captureToken()
    expect(localStorage.getItem(TOKEN_KEY)).toBe('sekrit')
    // The token is gone; unrelated params survive.
    expect(window.location.search).not.toContain('token=')
    expect(window.location.search).toContain('folder=INBOX')
  })

  it('is idempotent: a second call without ?token= changes nothing', () => {
    setUrl('/app?token=sekrit')
    captureToken()
    captureToken()
    expect(localStorage.getItem(TOKEN_KEY)).toBe('sekrit')
    expect(window.location.search).toBe('')
  })

  it('does not touch a stored token when the URL has none', () => {
    localStorage.setItem(TOKEN_KEY, 'existing')
    captureToken()
    expect(localStorage.getItem(TOKEN_KEY)).toBe('existing')
  })

  it('ignores an empty ?token= value', () => {
    setUrl('/app?token=')
    captureToken()
    expect(localStorage.getItem(TOKEN_KEY)).toBeNull()
  })

  it('a new deep link replaces the stored token (re-keyed server)', () => {
    localStorage.setItem(TOKEN_KEY, 'old')
    setUrl('/app?token=new')
    captureToken()
    expect(localStorage.getItem(TOKEN_KEY)).toBe('new')
  })
})
