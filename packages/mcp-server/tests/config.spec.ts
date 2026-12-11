/**
 * Tests for the env→config mapping: defaults, URL normalization, token
 * passthrough, and the read-only switch.
 */

import { describe, expect, it } from 'vitest'
import { DEFAULT_BASE_URL, configFromEnv } from '../src/config.ts'

describe('configFromEnv', () => {
  it('uses the loopback default when MAILMINDER_URL is unset or empty', () => {
    expect(configFromEnv({}).baseUrl).toBe('http://127.0.0.1:8787')
    expect(configFromEnv({ MAILMINDER_URL: '' }).baseUrl).toBe('http://127.0.0.1:8787')
  })

  it('normalizes a trailing slash off the base URL', () => {
    expect(configFromEnv({ MAILMINDER_URL: 'http://localhost:9000/' }).baseUrl).toBe('http://localhost:9000')
    expect(configFromEnv({ MAILMINDER_URL: 'http://localhost:9000///' }).baseUrl).toBe('http://localhost:9000')
  })

  it('passes the token through and defaults it to empty', () => {
    expect(configFromEnv({ MAILMINDER_TOKEN: 'secret' }).token).toBe('secret')
    expect(configFromEnv({}).token).toBe('')
  })

  it('enables read-only mode only for true/1', () => {
    expect(configFromEnv({ MAILMINDER_MCP_READONLY: 'true' }).readonly).toBe(true)
    expect(configFromEnv({ MAILMINDER_MCP_READONLY: '1' }).readonly).toBe(true)
    expect(configFromEnv({ MAILMINDER_MCP_READONLY: 'false' }).readonly).toBe(false)
    expect(configFromEnv({}).readonly).toBe(false)
  })

  it('exposes the documented default base URL', () => {
    expect(DEFAULT_BASE_URL).toBe('http://127.0.0.1:8787')
  })
})