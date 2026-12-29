import { retry } from "./plans.ts"
import { handle, type Settings } from "./gate.ts"
import { initialize, type Database } from "./store.ts"

type Storage = {
  getAlarm(): Promise<number | null>
  setAlarm(ms: number): Promise<void>
  sql: { exec(sql: string, ...values: (string | number)[]): Iterable<Record<string, string | number>> }
  transactionSync: Database["atomic"]
}

export class Gate {
  db: Database
  settings: Settings

  constructor({ storage }: { storage: Storage }, env: Settings) {
    this.settings = { ...env, schedule: async () => {
      if (await storage.getAlarm() === null) await storage.setAlarm(Date.now() + 60000)
    } }
    this.db = {
      query: (sql, ...args) => Array.from(storage.sql.exec(sql, ...args)),
      atomic: work => storage.transactionSync(work),
    }
    initialize(this.db)
  }

  alarm() {
    return retry(this.db, this.settings)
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
