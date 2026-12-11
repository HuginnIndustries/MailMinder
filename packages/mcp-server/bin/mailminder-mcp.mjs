#!/usr/bin/env node
/**
 * Launcher for the MailMinder MCP stdio server (`mailminder-mcp` bin).
 *
 * Sources in this repo stay .ts and run through tsx (repo-wide convention,
 * same as the API server package), and MCP clients spawn this bin directly —
 * so this plain .mjs shim registers the tsx loader in-process and imports the
 * TypeScript entry point.
 */

import { register } from 'tsx/esm/api'

register()

await import('../src/index.ts')