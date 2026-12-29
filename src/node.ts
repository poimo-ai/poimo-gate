import { retry } from "./plans.ts"
import { createServer } from "node:http"
import { DatabaseSync } from "node:sqlite"
import { Readable } from "node:stream"
import { handle, type Settings } from "./gate.ts"
import { initialize, type Database } from "./store.ts"

export function open(path: string) {
  const file = new DatabaseSync(path)
  const db: Database = {
    query: (sql, ...args) => file.prepare(sql).all(...args) as Record<string, string | number>[],
    atomic(work) {
      file.exec("BEGIN IMMEDIATE")
      try {
        const result = work()
        file.exec("COMMIT")
        return result
      } catch (error) {
        file.exec("ROLLBACK")
        throw error
      }
    },
  }
  initialize(db)
  return { db, close: () => file.close() }
}

export function server(db: Database, settings: Settings) {
  return createServer(async (req, res) => {
    try {
      const options = {
        method: req.method, headers: new Headers(req.headersDistinct as unknown as HeadersInit),
        body: req.method === "POST" ? Readable.toWeb(req) as ReadableStream : undefined,
        duplex: "half",
      }
      const response = await handle(new Request("http://local" + req.url, options), db, settings)
      res.writeHead(response.status, Object.fromEntries(response.headers))
      res.end(new Uint8Array(await response.arrayBuffer()))
    } catch {
      res.writeHead(400).end()
    }
  })
}

if (import.meta.main) {
  process.umask(0o077)
  const { db, close } = open("gate.sqlite")
  const settings: Settings = { GATE_ORIGIN: process.env.GATE_ORIGIN, POIMO_URL: process.env.POIMO_URL,
    GATE_SETUP_CODE: process.env.GATE_SETUP_CODE, GATE_RECOVERY_CODE: process.env.GATE_RECOVERY_CODE }
  setInterval(() => void retry(db, settings), 60000).unref()
  const web = server(db, settings).listen(8787, process.env.GATE_LISTEN ?? "127.0.0.1")
  process.once("SIGTERM", () => {
    web.close(() => { close(); process.exit() })
    setTimeout(() => web.closeAllConnections(), 1000)
  })
}
