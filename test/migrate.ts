import assert from "node:assert/strict"
import { handle } from "../src/gate.ts"
import { digest, initialize, random, type Database } from "../src/store.ts"

const tables = [
  "gate", "people", "credentials", "challenges", "sessions", "snapshots", "parts",
  "retry_cursor", "receipts", "projects", "approvers", "grants", "recovered",
  "events", "retired", "attempts",
]

export function schema020(db: Database) {
  for (const table of [
    "gate (singleton INTEGER PRIMARY KEY CHECK(singleton=1), secret TEXT, pub TEXT, kid TEXT)",
    "people (id TEXT PRIMARY KEY, name TEXT NOT NULL, owner INTEGER NOT NULL)",
    "credentials (id TEXT PRIMARY KEY, person TEXT REFERENCES people(id), alg INTEGER, spki TEXT, counter INTEGER, eligible INTEGER)",
    "challenges (nonce TEXT PRIMARY KEY, purpose TEXT, person TEXT, expires INTEGER)",
    "sessions (digest TEXT PRIMARY KEY, person TEXT REFERENCES people(id), expires INTEGER)",
    "snapshots (id TEXT PRIMARY KEY, person TEXT, ref TEXT, hashes TEXT, originals TEXT, count INTEGER, latest TEXT, proof TEXT)",
    "parts (snapshot TEXT, ordinal INTEGER, content TEXT, PRIMARY KEY(snapshot,ordinal))",
    "retry_cursor (singleton INTEGER PRIMARY KEY, position INTEGER)",
    "receipts (id TEXT PRIMARY KEY, snapshot TEXT, ref TEXT, hashes TEXT, envelope TEXT, delivered INTEGER)",
    "projects (ref TEXT PRIMARY KEY, token TEXT NOT NULL)",
    "approvers (project TEXT REFERENCES projects(ref), person TEXT REFERENCES people(id), PRIMARY KEY(project,person))",
    "grants (digest TEXT PRIMARY KEY, kind TEXT, person TEXT, name TEXT, expires INTEGER)",
    "recovered (digest TEXT PRIMARY KEY)",
    "events (id INTEGER PRIMARY KEY, timestamp TEXT, actor TEXT, action TEXT, target TEXT)",
    "retired (id TEXT PRIMARY KEY)",
    "attempts (singleton INTEGER PRIMARY KEY, until_ms INTEGER, total INTEGER)",
  ]) db.query("CREATE TABLE IF NOT EXISTS " + table)
  db.query("ALTER TABLE grants ADD COLUMN issuer TEXT")
  db.query("ALTER TABLE sessions ADD COLUMN credential TEXT")
  db.query("CREATE INDEX IF NOT EXISTS receipt_version ON receipts(ref)")
  db.query("CREATE INDEX IF NOT EXISTS receipt_pending ON receipts(delivered)")
  db.query("CREATE INDEX IF NOT EXISTS sessions_expiry ON sessions(expires)")
  db.query("CREATE INDEX IF NOT EXISTS challenges_expiry ON challenges(expires)")
}

function dump(db: Database) {
  return JSON.stringify(tables.map(table => db.query(`SELECT * FROM ${table} ORDER BY rowid`)))
}

export async function check020(db: Database) {
  schema020(db)
  const person = random()
  const logged = random()
  const silent = random()
  const token = random()
  db.query("INSERT INTO gate VALUES (1,?,?,?)", "secret", "pub", "kid")
  db.query("INSERT INTO people VALUES (?,?,1)", person, "Owner")
  db.query("INSERT INTO credentials VALUES (?,?,?,?,?,?)", logged, person, -257, "logged", 0, 1)
  db.query("INSERT INTO credentials VALUES (?,?,?,?,?,?)", silent, person, -257, "silent", 0, 1)
  db.query("INSERT INTO events(timestamp,actor,action,target) VALUES (?,?,?,?)",
    "2024-01-15T12:00:00.000Z", person, "setup", logged)
  db.query("INSERT INTO projects VALUES (?,?)", "demo", "secret-token")
  db.query("INSERT INTO sessions VALUES (?,?,?,?)", await digest(token), person, Date.now() + 3600000, logged)
  const before = dump(db)
  initialize(db)
  initialize(db)
  assert.equal(dump(db), before)
  assert.equal(db.query("SELECT * FROM credential_meta").length, 0)
  const kept = dump(db)
  const cookie = "__Host-gate=" + token
  const page = await (await handle(new Request("https://gate.test/account", {
    headers: { cookie, "accept-language": "en" },
  }), db, { GATE_ORIGIN: "https://gate.test" })).text()
  assert.match(page, /datetime="2024-01-15T12:00:00.000Z"/)
  assert.match(page, /Date unknown/)
  assert.match(page, new RegExp(logged.slice(0, 10)))
  assert.match(page, new RegExp(silent.slice(0, 10)))
  assert.doesNotMatch(page, /logged|silent/)
  const spanish = await (await handle(new Request("https://gate.test/account", {
    headers: { cookie, "accept-language": "es" },
  }), db, { GATE_ORIGIN: "https://gate.test" })).text()
  assert.match(spanish, /Fecha desconocida/)
  assert.equal(dump(db), kept)
}
