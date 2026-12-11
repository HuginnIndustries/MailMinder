/**
 * Process-level configuration for the MCP server, resolved from environment
 * variables at boot. MCP clients pass env config in their client setup
 * (Claude Code `--env`, Claude Desktop `env` map), so there is no other
 * configuration surface — deliberately: settings hold secrets and are never
 * exposed over MCP.
 *
 * @module @mailminder/mcp-server/config
 */

/** Config the MCP server reads at boot; nothing else is held in memory. */
export interface McpServerConfig {
  /** MailMinder API base, e.g. http://127.0.0.1:8787 (no trailing slash). */
  baseUrl: string
  /** Bearer token, sent as `Authorization: Bearer` when non-empty. */
  token: string
  /** When true, mutating tools are never registered (absent, not stubbed). */
  readonly: boolean
}

/** Default API base — MailMinder binds loopback by default. */
export const DEFAULT_BASE_URL = 'http://127.0.0.1:8787'

/**
 * Read one config from env. `MAILMINDER_MCP_READONLY` accepts `true` or `1`
 * (any other value, including unset, leaves mutating tools registered).
 */
export function configFromEnv(env: NodeJS.ProcessEnv = process.env): McpServerConfig {
  const url = env.MAILMINDER_URL ?? ''
  return {
    baseUrl: (url === '' ? DEFAULT_BASE_URL : url).replace(/\/+$/, ''),
    token: env.MAILMINDER_TOKEN ?? '',
    readonly: env.MAILMINDER_MCP_READONLY === 'true' || env.MAILMINDER_MCP_READONLY === '1',
  }
}