import { handle, type Settings } from "./gate.ts"
import { initialize, type Database } from "./store.ts"

type Storage = {
  sql: { exec(sql: string, ...values: (string | number)[]): Iterable<Record<string, string | number>> }
  transactionSync: Database["atomic"]
}

export class Gate {
  db: Database
  settings: Settings

  constructor({ storage }: { storage: Storage }, env: Settings) {
    this.settings = env
    this.db = {
      query: (sql, ...args) => Array.from(storage.sql.exec(sql, ...args)),
      atomic: work => storage.transactionSync(work),
    }
    initialize(this.db)
  }

  fetch(request: Request) {
    return handle(request, this.db, this.settings)
  }
}

type Namespace = { getByName(name: string): { fetch(request: Request): Promise<Response> } }
export default {
  fetch(request: Request, env: { GATE: Namespace }) {
    return env.GATE.getByName("gate").fetch(request)
  },
}
