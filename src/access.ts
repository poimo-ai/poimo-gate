import { advance, attempt, credential, current, digest, enroll, event, issue, owner, passkeyLabel, random,
  retire, signIn, spend, type Database } from "./store.ts"
import { verifyAssertion, verifyRegistration, type Assertion, type Registration } from "./passkey.ts"

type Site = { origin: string, rpId: string }
type Change = { action: string, target: string, project: string, token: string }
type Confirmation = Assertion & { change: Change, challenge: string, userHandle?: string }
type Redemption = Registration & { grant: string, kind: string, challenge: string, passkey?: unknown }

function required<T>(value: T | null | undefined): T {
  if (!value) throw Error("access denied")
  return value
}

function validToken(token: unknown) {
  required(typeof token === "string" && token.trim() && !/[\r\n]/.test(token))
}

function validate(db: Database, session: string, change: Change) {
  const user = required(current(db, session))
  const { action, target, project, token } = change
  if (action === "add") return user
  required(typeof target === "string" && target.trim() && target.length <= 1400)
  if (action === "remove") {
    required(db.query("SELECT id FROM credentials WHERE person=? AND id=?", user.id, target)[0])
    required(db.query("SELECT id FROM credentials WHERE person=? AND id<>?", user.id, target)[0])
    return user
  }
  required(user.owner)
  switch (action) {
    case "invite":
      required(target.length <= 80)
      break
    case "project":
      required(/^[a-zA-Z0-9_-]{1,100}$/.test(target) && !target.toLowerCase().startsWith("example"))
      validToken(token)
      break
    case "replace-token":
      required(db.query("SELECT ref FROM projects WHERE ref=?", target)[0])
      validToken(token)
      break
    case "approve":
    case "revoke":
      required(db.query("SELECT ref FROM projects WHERE ref=?", project)[0])
      required(db.query("SELECT id FROM people WHERE id=?", target)[0])
      break
    case "replace":
      required(db.query("SELECT id FROM people WHERE id=? AND owner=0", target)[0])
      break
    default: throw Error("unknown change")
  }
  return user
}

// The server commits to every field, including the secret project token, without
// putting the fields in the challenge table or returning them to the client.
export async function changeAccess(db: Database, site: Site, session: string, body: Confirmation, begin: boolean) {
  const { change, challenge, userHandle } = body
  const user = validate(db, session, change)
  const purpose = "change:" + await digest(JSON.stringify([session, change]))
  if (begin) return Response.json({ challenge: issue(db, purpose, user.id), rpId: site.rpId,
    ids: db.query("SELECT id FROM credentials WHERE person=?", user.id).map(row => row.id) })
  const { action, target, project, token } = change
  if (userHandle != null) required(userHandle === user.id)
  const key = credential(db, user.id, body.id)
  const counter = await verifyAssertion(body, key, challenge, site)
  const grant = random()
  const hash = await digest(grant)
  const link = db.atomic(() => {
    required(validate(db, session, change).id === user.id)
    spend(db, challenge, purpose, user.id)
    advance(db, user.id, key, counter)
    const subject = action === "approve" || action === "revoke"
      ? project + " / " + db.query("SELECT name FROM people WHERE id=?", target)[0]!.name + " · " + target.slice(0, 10)
      : action === "add" ? user.id : target
    event(db, user.id, action, subject)
    switch (action) {
      case "project": db.query("INSERT INTO projects VALUES (?,?)", target, token); break
      case "replace-token": db.query("UPDATE projects SET token=? WHERE ref=?", token, target); break
      case "approve": db.query("INSERT INTO approvers VALUES (?,?)", project, target); break
      case "revoke": db.query("DELETE FROM approvers WHERE project=? AND person=?", project, target); break
      case "remove": retire(db, user.id, target); break
      case "invite":
      case "replace":
      case "add": {
        const person = action === "invite" ? random() : action === "add" ? user.id : target
        const name = action === "invite" ? target : String(db.query("SELECT name FROM people WHERE id=?", person)[0]!.name)
        db.query("DELETE FROM grants WHERE expires<=? OR (person=? AND kind=?)", Date.now(), person, action)
        db.query("INSERT INTO grants VALUES (?,?,?,?,?,?)", hash, action, person, name,
          Date.now() + (action === "add" ? 120000 : 3600000), key.id)
        return site.origin + "/join#" + grant
      }
    }
  })
  return Response.json({ link })
}

export async function redeem(db: Database, site: Site, session: string, body: Redemption,
  recovery: string | undefined, begin: boolean) {
  const recovering = body.kind === "recover"
  required(typeof body.grant === "string" && body.grant)
  if (recovering && !attempt(db)) return new Response(null, { status: 429 })
  const hash = await digest(body.grant)
  const purpose = (recovering ? "recovery:" : "grant:") + hash
  const configured = recovering && recovery && [...recovery.trim()].length >= 24 && await digest(recovery)
  function resolve() {
    if (recovering) {
      required(configured === hash && !db.query("SELECT digest FROM recovered WHERE digest=?", hash).length)
      const person = required(owner(db))
      return { person, kind: "recover", name: String(db.query("SELECT name FROM people WHERE id=?", person)[0]!.name) }
    }
    const row = required(db.query("SELECT * FROM grants WHERE digest=? AND expires>?", hash, Date.now())[0])
    return { person: String(row.person), kind: String(row.kind), name: String(row.name) }
  }
  const { person, name, kind } = resolve()
  if (begin) {
    const exclude = kind === "add" ? db.query("SELECT id FROM credentials WHERE person=?", person).map(row => row.id) : undefined
    return Response.json({ person, name, kind, challenge: issue(db, purpose, person), rpId: site.rpId, exclude })
  }
  const key = await verifyRegistration(body, body.challenge, site)
  const label = passkeyLabel(body.passkey)
  db.atomic(() => {
    resolve()
    spend(db, body.challenge, purpose, person)
    if (recovering) db.query("INSERT INTO recovered VALUES (?)", hash)
    else db.query("DELETE FROM grants WHERE digest=?", hash)
    if (kind === "invite") db.query("INSERT INTO people VALUES (?,?,0)", person, name)
    if (kind === "replace" || recovering) {
      for (const row of db.query("SELECT id FROM credentials WHERE person=?", person))
        retire(db, person, String(row.id))
      db.query("DELETE FROM grants WHERE person=?", person)
    }
    enroll(db, person, key, label)
    event(db, person, "enroll-" + kind, key.id)
    signIn(db, session, person, key.id)
  })
}

export async function peekGrant(db: Database, grant: unknown) {
  required(typeof grant === "string" && grant)
  const hash = await digest(String(grant))
  const row = required(db.query("SELECT kind, name FROM grants WHERE digest=? AND expires>?", hash, Date.now())[0])
  return Response.json({ kind: String(row.kind), name: String(row.name) })
}
