/**
 * Tests for the pure presentation helpers (first slice of the web test
 * layer — review finding R2).
 */

import { describe, expect, it } from 'vitest'
import { MAIL_CATEGORIES } from '@mailminder/shared'
import { CATEGORY_BADGE_CLASS, capitalize, formatBytes, formatDate, shortDate, timeAgo } from '@/lib/format'

describe('formatBytes', () => {
  it('formats across unit boundaries', () => {
    expect(formatBytes(0)).toBe('0 B')
    expect(formatBytes(512)).toBe('512 B')
    expect(formatBytes(1024)).toBe('1.0 KB')
    expect(formatBytes(1_117_320_736)).toBe('1.0 GB')
    expect(formatBytes(150 * 1024)).toBe('150 KB')
  })

  it('degrades safely on garbage', () => {
    expect(formatBytes(Number.NaN)).toBe('0 B')
    expect(formatBytes(-5)).toBe('0 B')
    expect(formatBytes(Number.POSITIVE_INFINITY)).toBe('0 B')
  })
})

describe('date helpers', () => {
  it('returns the raw value when unparseable instead of throwing', () => {
    expect(timeAgo('not-a-date')).toBe('not-a-date')
    expect(formatDate('not-a-date')).toBe('not-a-date')
    expect(shortDate('not-a-date')).toBe('not-a-date')
  })

  it('renders a parseable ISO date', () => {
    expect(shortDate('2026-06-04T14:03:00Z')).toMatch(/Jun 4/)
    expect(formatDate('2026-06-04T14:03:00Z')).toMatch(/Jun 4, 2026/)
    expect(timeAgo(new Date().toISOString())).toMatch(/ago|in /)
  })
})

describe('capitalize', () => {
  it('uppercases only the first character', () => {
    expect(capitalize('newsletters')).toBe('Newsletters')
    expect(capitalize('')).toBe('')
    expect(capitalize('a')).toBe('A')
  })
})

describe('CATEGORY_BADGE_CLASS', () => {
  it('covers every mail category with a non-empty class', () => {
    for (const category of MAIL_CATEGORIES) {
      expect(CATEGORY_BADGE_CLASS[category], category).toBeTruthy()
    }
  })
})
