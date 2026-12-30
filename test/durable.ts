import worker, { Gate } from "../src/worker.ts"
import type { Database } from "../src/store.ts"
import { exercise } from "./exercise.ts"
import { check020 } from "./migrate.ts"

type Storage = {
  getAlarm(): Promise<number | null>
  setAlarm(ms: number): Promise<void>
  sql: { exec(sql: string, ...values: (string | number)[]): Iterable<Record<string, string | number>> }
  transactionSync: Database["atomic"]
}

function database(storage: Storage): Database {
  return {
    query: (sql, ...args) => Array.from(storage.sql.exec(sql, ...args)),
    atomic: work => storage.transactionSync(work),
  }
}

export class TestGate extends Gate {
  override async fetch() {
    await exercise(this.db)
    return new Response("ok")
  }
}

export class MigrateGate {
  db: Database
  constructor({ storage }: { storage: Storage }) {
    this.db = database(storage)
  }
  async fetch() {
    await check020(this.db)
    return new Response("ok")
  }
}

export default {
  async test(_: unknown, env: { GATE: { getByName(name: string): { fetch(request: Request): Promise<Response> } },
    MIGRATE: { getByName(name: string): { fetch(request: Request): Promise<Response> } } }) {
    const response = await worker.fetch(new Request("https://gate.test"), env)
    if (await response.text() !== "ok") throw Error("storage test failed")
    const migrated = await env.MIGRATE.getByName("migrate").fetch(new Request("https://gate.test"))
    if (await migrated.text() !== "ok") throw Error("migration test failed")
  },
}
