/**
 * MailMinder MCP stdio server entry point: env config → HTTP client →
 * tool registration → JSON-RPC over stdin/stdout. The MCP surface is a thin
 * client over the MailMinder REST API; this process opens no database and
 * imports no server code.
 *
 * Diagnostics go to stderr only — stdout is the MCP protocol channel.
 *
 * @module @mailminder/mcp-server
 */

import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js'
import { MailMinderClient } from './client.ts'
import { configFromEnv } from './config.ts'
import { registerMailTools } from './tools.ts'

/** Build and connect one MCP server from env config. */
export async function main(env: NodeJS.ProcessEnv = process.env): Promise<void> {
  const config = configFromEnv(env)
  const server = new McpServer({ name: 'mailminder-mcp', version: '0.1.0' })
  registerMailTools(server, new MailMinderClient(config), { readonly: config.readonly })
  await server.connect(new StdioServerTransport())
  // stderr only: stdout is the JSON-RPC channel.
  console.error(`mailminder-mcp: serving MailMinder tools from ${config.baseUrl} (readonly=${config.readonly ? 'true' : 'false'})`)
}

// Top-level: this entry point IS the server when executed (via the bin shim
// or `tsx src/index.ts`). Tests import client.ts / tools.ts directly instead.
try {
  await main()
} catch (error) {
  console.error('mailminder-mcp: failed to start:', error instanceof Error ? error.message : error)
  process.exitCode = 1
}