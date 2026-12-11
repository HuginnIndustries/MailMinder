/**
 * MailMinder server entrypoint: loads config, opens the SQLite store, boots
 * the IMAP syncer and the agent spine, then serves the HTTP API.
 *
 * @module @mailminder/server
 */

import { join } from 'node:path'
import { serve } from '@hono/node-server'
import { createApp } from './app.ts'
import type { AppServices } from './app.ts'
import { AgentRuntime } from './agent-runtime.ts'
import { dataPaths, llmRoutesFromSettings, loadConfig } from './config.ts'
import { createMailBackend } from './backend.ts'
import { ImapSyncer } from './imap.ts'
import { LlamaCppManager } from './llamacpp.ts'
import { seedDemoMailbox } from './seed.ts'
import { Store } from './store.ts'

async function main(): Promise<void> {
  const config = loadConfig()
  const paths = dataPaths(config.dataDir)

  if (config.token === '') {
    console.warn('[mailminder] MAILMINDER_TOKEN is not set — the API is open on the loopback interface. Set it before exposing this port.')
  }

  const store = new Store(paths.dbFile)
  const seeded = seedDemoMailbox(store)
  if (seeded > 0) {
    console.log(`[mailminder] seeded demo mailbox with ${seeded} messages`)
  }

  const imap = new ImapSyncer(store)

  // One backend for both the agent and the HTTP API: state actions mirror to
  // the mailbox when a live IMAP connection exists (best-effort — a mirror
  // failure never fails the local operation, and the next sync repairs drift).
  const backend = createMailBackend(store, imap)

  const runtime = new AgentRuntime()
  const routes = llmRoutesFromSettings(config, store.readSettings())

  const llamacpp = new LlamaCppManager({
    modelsDir: join(config.dataDir, 'models'),
    port: config.llamaCppPort,
    ...(config.llamaServerBinary !== undefined ? { binaryPath: config.llamaServerBinary } : {}),
    extraArgs: config.llamaExtraArgs,
  })

  const services: AppServices = {
    config,
    store,
    backend,
    imap,
    runtime,
    llamacpp,
    restartAgentRuntime: async () => {
      await runtime.shutdown()
      await runtime.boot({
        backend,
        routes: llmRoutesFromSettings(config, store.readSettings()),
        sessionLogDir: paths.sessionLogDir,
        dshHome: paths.dshHome,
        dshAgentsHome: paths.dshAgentsHome,
        cwd: process.cwd(),
      })
    },
    reconnectImap: async () => {
      const settings = store.readSettings()
      // Local import to avoid a cycle at module load.
      const { imapConfigFromSettings } = await import('./app.ts')
      const imapConfig = imapConfigFromSettings(settings)
      if (imapConfig === null) {
        await imap.disconnect()
        return { configured: false, connected: false, error: null }
      }
      try {
        await imap.connect(imapConfig)
        return { configured: true, connected: imap.connected, error: null }
      } catch (error) {
        return { configured: true, connected: false, error: error instanceof Error ? error.message : String(error) }
      }
    },
  }

  await runtime.boot({
    backend,
    routes,
    sessionLogDir: paths.sessionLogDir,
    dshHome: paths.dshHome,
    dshAgentsHome: paths.dshAgentsHome,
    cwd: process.cwd(),
  })

  // Attach a live IMAP connection when settings already describe one.
  const { imapConfigFromSettings } = await import('./app.ts')
  const initialImap = imapConfigFromSettings(store.readSettings())
  if (initialImap !== null) {
    try {
      await imap.connect(initialImap)
      console.log(`[mailminder] IMAP connected: ${initialImap.host}:${initialImap.port}`)
    } catch (error) {
      console.warn(`[mailminder] IMAP connect failed: ${error instanceof Error ? error.message : String(error)}`)
    }
  }

  const app = createApp(services)
  const server = serve(
    { fetch: app.fetch, port: config.port, hostname: config.host },
    (info) => {
      console.log(`[mailminder] listening on http://${info.address}:${info.port}`)
    },
  )

  let shuttingDown = false
  const shutdown = async (signal: string): Promise<void> => {
    if (shuttingDown) return
    shuttingDown = true
    console.log(`[mailminder] ${signal} received, shutting down`)
    server.close()
    llamacpp.dispose()
    await runtime.shutdown().catch(() => {})
    await imap.disconnect().catch(() => {})
    store.close()
    process.exit(0)
  }
  process.on('SIGINT', () => void shutdown('SIGINT'))
  process.on('SIGTERM', () => void shutdown('SIGTERM'))
}

main().catch((error) => {
  console.error('[mailminder] fatal boot error:', error)
  process.exit(1)
})
