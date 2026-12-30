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
    "credential_meta (id TEXT PRIMARY KEY, name TEXT, added TEXT)",
  ]) db.query("CREATE TABLE IF NOT EXISTS " + table)
  if (!db.query("PRAGMA table_info(grants)").some(row => row.name === "issuer")) {
    db.query("ALTER TABLE grants ADD COLUMN issuer TEXT")
    db.query("DELETE FROM grants WHERE issuer IS NULL")
  }
  db.query("CREATE INDEX IF NOT EXISTS receipt_version ON receipts(ref)")
  db.query("CREATE INDEX IF NOT EXISTS receipt_pending ON receipts(delivered)")
  if (!db.query("PRAGMA table_info(sessions)").some(row => row.name === "credential")) {
    db.query("ALTER TABLE sessions ADD COLUMN credential TEXT")
    db.query("DELETE FROM sessions WHERE credential IS NULL")
  }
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

export function spend(db: Database, nonce: string, purpose: string, person: string) {
  if (!db.query("DELETE FROM challenges WHERE nonce=? AND purpose=? AND person=? AND expires>? RETURNING nonce",
    nonce, purpose, person, Date.now()).length) throw Error("invalid challenge")
}

export function advance(db: Database, person: string, key: Passkey, counter: number) {
  if (!db.query(`UPDATE credentials SET counter=? WHERE person=? AND id=? AND spki=?
    AND alg=? AND eligible=? AND counter=? RETURNING id`,
    counter, person, key.id, encode(key.publicKey), key.alg, Number(key.backupEligible), key.counter).length)
    throw Error("credential changed")
}

export function event(db: Database, actor: string, action: string, target: string) {
  db.query("INSERT INTO events(timestamp,actor,action,target) VALUES (?,?,?,?)",
    new Date().toISOString(), actor, action, target)
}

export function retire(db: Database, person: string, id: string) {
  if (!db.query("DELETE FROM credentials WHERE person=? AND id=? RETURNING id", person, id).length)
    throw Error("unknown credential")
  db.query("INSERT INTO retired VALUES (?)", id)
  db.query("DELETE FROM sessions WHERE credential=?", id)
  db.query("DELETE FROM grants WHERE issuer=? OR (person=? AND kind='add')", id, person)
}

export function passkeyLabel(value: unknown) {
  if (value == null || value === "") return ""
  if (typeof value !== "string") throw Error("invalid passkey name")
  const name = value.trim()
  if (name.length > 80) throw Error("invalid passkey name")
  return name
}

export function enroll(db: Database, person: string, key: Passkey, label: unknown = "") {
  if (db.query("SELECT id FROM retired WHERE id=?", key.id).length) throw Error("retired credential")
  const name = passkeyLabel(label)
  db.query("INSERT INTO credentials VALUES (?,?,?,?,?,?)",
    key.id, person, key.alg, encode(key.publicKey), key.counter, Number(key.backupEligible))
  db.query("INSERT INTO credential_meta VALUES (?,?,?)", key.id, name, new Date().toISOString())
}

export function passkeyAdded(db: Database, person: string, id: string) {
  const meta = db.query("SELECT name, added FROM credential_meta WHERE id=?", id)[0]
  const name = meta?.name ? String(meta.name) : ""
  if (meta?.added) return { name, added: String(meta.added) }
  const logged = db.query(`SELECT timestamp FROM events WHERE actor=? AND target=?
    AND action IN ('setup','enroll-add','enroll-invite','enroll-replace','enroll-recover')
    ORDER BY id LIMIT 1`, person, id)[0]
  return { name, added: logged ? String(logged.timestamp) : "" }
}

export function signIn(db: Database, session: string, person: string, id: string) {
  db.query("DELETE FROM sessions WHERE expires<=?", Date.now())
  db.query("INSERT INTO sessions VALUES (?,?,?,?)", session, person, Date.now() + 8 * 3600000, id)
}

export function current(db: Database, session: string) {
  return db.query(`SELECT people.id, name, owner, credential FROM people JOIN sessions ON people.id=sessions.person
    JOIN credentials ON credentials.id=sessions.credential AND credentials.person=people.id
    WHERE digest=? AND expires>?`, session, Date.now())[0] as
    { id: string, name: string, owner: number, credential: string } | undefined
}
