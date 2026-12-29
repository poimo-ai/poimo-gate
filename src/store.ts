import { hash } from "./format.ts"
import { decode, encode, type Passkey } from "./passkey.ts"

type Value = string | number
export interface Database {
  query(sql: string, ...args: Value[]): Record<string, Value>[]
  atomic<T>(work: () => T): T
}

export const random = () => encode(crypto.getRandomValues(new Uint8Array(32)))
export const digest = (text: string) => hash(new TextEncoder().encode(text))

export function initialize(db: Database) {
  for (const table of [
    "gate (singleton INTEGER PRIMARY KEY CHECK(singleton=1), secret TEXT, pub TEXT, kid TEXT)",
    "people (id TEXT PRIMARY KEY, name TEXT NOT NULL, owner INTEGER NOT NULL)",
    "credentials (id TEXT PRIMARY KEY, person TEXT REFERENCES people(id), alg INTEGER, spki TEXT, counter INTEGER, eligible INTEGER)",
    "challenges (nonce TEXT PRIMARY KEY, purpose TEXT, person TEXT, expires INTEGER)",
    "sessions (digest TEXT PRIMARY KEY, person TEXT REFERENCES people(id), expires INTEGER)",
    "attempts (singleton INTEGER PRIMARY KEY, until_ms INTEGER, total INTEGER)",
  ]) db.query("CREATE TABLE IF NOT EXISTS " + table)
  for (const table of ["sessions", "challenges"])
    db.query(`CREATE INDEX IF NOT EXISTS ${table}_expiry ON ${table}(expires)`)
}

export async function publicIdentity(db: Database) {
  const read = () => db.query("SELECT pub,kid FROM gate")[0]
  const existing = read()
  if (existing) return existing
  const keys = await crypto.subtle.generateKey("Ed25519", true, ["sign", "verify"]) as CryptoKeyPair
  const raw = new Uint8Array(await crypto.subtle.exportKey("raw", keys.publicKey))
  const secret = encode(new Uint8Array(await crypto.subtle.exportKey("pkcs8", keys.privateKey)))
  db.query("INSERT OR IGNORE INTO gate VALUES (1,?,?,?)",
    secret, btoa(String.fromCharCode(...raw)), await hash(raw))
  return read()!
}

export function owner(db: Database) {
  return db.query("SELECT id FROM people WHERE owner=1 LIMIT 1")[0]?.id as string | undefined
}

export function attempt(db: Database) {
  return db.atomic(() => {
    const now = Date.now()
    const row = db.query("SELECT total FROM attempts WHERE until_ms>?", now)[0]
    if (!row) db.query("INSERT OR REPLACE INTO attempts VALUES (1,?,1)", now + 60000)
    else if (Number(row.total) >= 5) return false
    else db.query("UPDATE attempts SET total=total+1")
    return true
  })
}

export function issue(db: Database, purpose: string, person: string) {
  const nonce = random()
  const now = Date.now()
  db.query("DELETE FROM challenges WHERE expires<=?", now)
  db.query("INSERT INTO challenges VALUES (?,?,?,?)", nonce, purpose, person, now + 120000)
  return nonce
}

export function credential(db: Database, person: string, id: string): Passkey {
  const row = db.query("SELECT * FROM credentials WHERE person=? AND id=?", person, id)[0]
  if (!row) throw Error("unknown credential")
  return { id, alg: Number(row.alg), publicKey: decode(row.spki), counter: Number(row.counter),
    backupEligible: Boolean(row.eligible) }
}

// No await between checking authorization and committing the session.
export function complete(db: Database, nonce: string, person: string, session: string,
  key: Passkey, action: { setup: string, name: string } | { counter: number }) {
  db.atomic(() => {
    const setup = "setup" in action
    const purpose = setup ? action.setup : "login"
    if (!db.query("DELETE FROM challenges WHERE nonce=? AND purpose=? AND person=? AND expires>? RETURNING nonce",
      nonce, purpose, person, Date.now()).length) throw Error("invalid challenge")
    if (setup) {
      if (owner(db)) throw Error("already set up")
      db.query("INSERT INTO people VALUES (?,?,1)", person, action.name)
      db.query("INSERT INTO credentials VALUES (?,?,?,?,?,?)",
        key.id, person, key.alg, encode(key.publicKey), key.counter, Number(key.backupEligible))
    } else {
      if (!db.query(`UPDATE credentials SET counter=? WHERE person=? AND id=? AND spki=?
        AND alg=? AND eligible=? AND counter=? RETURNING id`,
        action.counter, person, key.id, encode(key.publicKey), key.alg, Number(key.backupEligible), key.counter).length)
        throw Error("credential changed")
    }
    db.query("DELETE FROM sessions WHERE expires<=?", Date.now())
    db.query("INSERT INTO sessions VALUES (?,?,?)", session, person, Date.now() + 8 * 3600000)
  })
}
