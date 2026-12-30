import assert from "node:assert/strict"
import { handle } from "../src/gate.ts"
import { test } from "node:test"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { open } from "../src/node.ts"
import { DatabaseSync } from "node:sqlite"
import { exercise } from "./exercise.ts"
import { check020 } from "./migrate.ts"
import type { Database } from "../src/store.ts"

test("0.2.0 database keeps earlier rows and reads passkey dates from the log", async t => {
  const dir = mkdtempSync(join(tmpdir(), "gate-020-"))
  const file = new DatabaseSync(join(dir, "gate.sqlite"))
  t.after(() => { file.close(); rmSync(dir, { recursive: true }) })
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
  await check020(db)
})

test("gate on a SQLite file", async t => {
  const dir = mkdtempSync(join(tmpdir(), "gate-"))
  const file = open(join(dir, "test.sqlite"))
  t.after(() => { file.close(); rmSync(dir, { recursive: true }) })
  t.mock.timers.enable({ apis: ["Date"], now: Date.now() })
  await exercise(file.db, () => t.mock.timers.tick(3600000))
})

test("ten rejected receipts cannot starve a later retry", async t => {
  const { retry } = await import("../src/plans.ts")
  const file = open(":memory:")
  t.after(file.close)
  const { db } = file
  const source = "https://demo.invalid"
  db.query("INSERT INTO projects VALUES ('demo','test')")
  for (let i = 0; i < 11; i++) {
    const ref = JSON.stringify({ source, project: "demo", goal: String(i), version: "1" })
    db.query("INSERT INTO receipts VALUES (?, 'snapshot', ?, '{}', '{}', 0)", String(i), ref)
  }
  const env = { POIMO_URL: source, remote: async (request: Request) =>
    new Response(null, { status: request.url.includes("/goals/10/") ? 204 : 403 }) }
  await retry(db, env)
  await retry(db, env)
  const delivered = db.query("SELECT id FROM receipts WHERE delivered=1")
  if (delivered.length !== 1 || delivered[0]!.id !== "10") throw Error("later retry starved")
})

test("distinguish missing and short setup codes before enrollment", async t => {
  const file = open(":memory:")
  t.after(file.close)
  const origin = "https://gate.test"
  for (const [language, missing, short] of [
    ["en", "Set GATE_SETUP_CODE to a random code of at least 24 characters.",
      "GATE_SETUP_CODE is set but too short. Use at least 24 characters."],
    ["es", "Configurá GATE_SETUP_CODE con un código aleatorio de al menos 24 caracteres.",
      "GATE_SETUP_CODE ya está configurado, pero es demasiado corto. Usá al menos 24 caracteres."],
  ] as const) {
    async function page(code?: string) {
      const request = new Request(origin, { headers: { "accept-language": language } })
      return (await handle(request, file.db, { GATE_ORIGIN: origin, GATE_SETUP_CODE: code })).text()
    }
    const unset = await page()
    assert.ok(unset.includes(missing))
    assert.doesNotMatch(unset, /<form/)
    assert.equal(await page(""), unset)
    assert.equal(await page("   "), unset)

    const one = await page("🦉")
    assert.equal(one.match(/<h1>(.*?)<\/h1>/)?.[1], short)
    assert.doesNotMatch(one, /<form|🦉/)
    const boundary = " " + "x".repeat(22) + "🦉 "
    assert.equal(await page(boundary), one)
    assert.match(await page(boundary.trim() + "x"), /<form [^>]*action="\/setup"/)
  }
})
