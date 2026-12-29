import { test } from "node:test"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { open } from "../src/node.ts"
import { exercise } from "./exercise.ts"

test("gate on a SQLite file", async t => {
  const dir = mkdtempSync(join(tmpdir(), "gate-"))
  const file = open(join(dir, "test.sqlite"))
  t.after(() => { file.close(); rmSync(dir, { recursive: true }) })
  t.mock.timers.enable({ apis: ["Date"], now: Date.now() })
  await exercise(file.db, () => t.mock.timers.tick(3600000))
})
