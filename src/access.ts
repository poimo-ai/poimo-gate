import { advance, attempt, credential, current, digest, enroll, event, issue, owner, passkeyLabel, random,
  retire, signIn, spend, type Database } from "./store.ts"
import { verifyAssertion, verifyRegistration, type Assertion, type Registration } from "./passkey.ts"

type Site = { origin: string, rpId: string }
type Change = {
  action: string, target: string, project: string, token: string,
  signers?: unknown, seen?: unknown
}
type Confirmation = Assertion & { change: Change, challenge: string, userHandle?: string }
type Redemption = Registration & { grant: string, kind: string, challenge: string, passkey?: unknown }

function required<T>(value: T | null | undefined): T {
  if (!value) throw Error("access denied")
  return value
}

function validToken(token: unknown) {
  required(typeof token === "string" && token.trim() && !/[\r\n]/.test(token))
}

function ids(value: unknown) {
  required(Array.isArray(value) && value.every(id => typeof id === "string" && id))
  const list = [...new Set(value as string[])].sort()
  required(list.length === (value as string[]).length)
  return list
}

function peopleIds(db: Database) {
  return db.query("SELECT id FROM people").map(row => String(row.id))
}

function currentSigners(db: Database, project: string) {
  return db.query("SELECT person FROM approvers WHERE project=? ORDER BY person", project).map(row => String(row.person))
}

function same(a: string[], b: string[]) {
  return a.length === b.length && a.every((id, i) => id === b[i])
}

function checkSigners(db: Database, signers: string[]) {
  const known = peopleIds(db)
  if (signers.length > known.length) throw Error("too long")
  for (const id of signers) required(known.includes(id))
}

function validate(db: Database, session: string, change: Change) {
  const user = required(current(db, session))
  const { action, target, project, token } = change
  if (action === "add") return user
  if (action === "save-signers") {
    required(user.owner)
    required(typeof project === "string" && db.query("SELECT ref FROM projects WHERE ref=?", project)[0])
    const signers = ids(change.signers)
    const seen = ids(change.seen)
    checkSigners(db, signers)
    checkSigners(db, seen)
    change.signers = signers
    change.seen = seen
    return user
  }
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
      {
        const signers = ids(change.signers ?? [])
        checkSigners(db, signers)
        change.signers = signers
      }
      break
    case "replace-token":
      required(db.query("SELECT ref FROM projects WHERE ref=?", target)[0])
      validToken(token)
      break
    case "replace":
      required(db.query("SELECT id FROM people WHERE id=? AND owner=0", target)[0])
      break
    default: throw Error("unknown change")
  }
  return user
}

function changed(db: Database, project: string) {
  return Response.json({ error: "changed", signers: currentSigners(db, project) }, { status: 409 })
}

function stale(db: Database, change: Change) {
  if (change.action !== "save-signers") return
  if (!same(currentSigners(db, change.project), change.seen as string[]))
    return changed(db, change.project)
}

function signerLabel(db: Database, project: string, person: string) {
  return project + " / " + db.query("SELECT name FROM people WHERE id=?", person)[0]!.name + " · " + person.slice(0, 10)
}

function writeSigners(db: Database, actor: string, project: string, wanted: string[]) {
  const before = currentSigners(db, project)
  for (const person of wanted) if (!before.includes(person)) {
    db.query("INSERT INTO approvers VALUES (?,?)", project, person)
    event(db, actor, "approve", signerLabel(db, project, person))
  }
  for (const person of before) if (!wanted.includes(person)) {
    db.query("DELETE FROM approvers WHERE project=? AND person=?", project, person)
    event(db, actor, "revoke", signerLabel(db, project, person))
  }
}

// The server commits to every field, including the secret project token, without
// putting the fields in the challenge table or returning them to the client.
export async function changeAccess(db: Database, site: Site, session: string, body: Confirmation, begin: boolean) {
  const { change, challenge, userHandle } = body
  const user = validate(db, session, change)
  const conflict = stale(db, change)
  if (conflict) return conflict
  if (change.action === "save-signers" && same(change.seen as string[], change.signers as string[]))
    return Response.json({ unchanged: true })
  const purpose = "change:" + await digest(JSON.stringify([session, change]))
  if (begin) return Response.json({ challenge: issue(db, purpose, user.id), rpId: site.rpId,
    ids: db.query("SELECT id FROM credentials WHERE person=?", user.id).map(row => row.id) })
  const { action, target, project, token } = change
  if (userHandle != null) required(userHandle === user.id)
  const key = credential(db, user.id, body.id)
  const counter = await verifyAssertion(body, key, challenge, site)
  const grant = random()
  const hash = await digest(grant)
  const outcome = db.atomic(() => {
    required(validate(db, session, change).id === user.id)
    if (change.action === "save-signers" && !same(currentSigners(db, change.project), change.seen as string[]))
      return { changed: true as const }
    spend(db, challenge, purpose, user.id)
    advance(db, user.id, key, counter)
    if (action === "save-signers") {
      writeSigners(db, user.id, project, change.signers as string[])
      return { changed: false as const }
    }
    if (action === "project") {
      db.query("INSERT INTO projects VALUES (?,?)", target, token)
      event(db, user.id, action, target)
      writeSigners(db, user.id, target, change.signers as string[])
      return { changed: false as const }
    }
    const subject = action === "add" ? user.id : target
    event(db, user.id, action, subject)
    switch (action) {
      case "replace-token": db.query("UPDATE projects SET token=? WHERE ref=?", token, target); break
      case "remove": retire(db, user.id, target); break
      case "invite":
      case "replace":
      case "add": {
        const person = action === "invite" ? random() : action === "add" ? user.id : target
        const name = action === "invite" ? target : String(db.query("SELECT name FROM people WHERE id=?", person)[0]!.name)
        db.query("DELETE FROM grants WHERE expires<=? OR (person=? AND kind=?)", Date.now(), person, action)
        db.query("INSERT INTO grants VALUES (?,?,?,?,?,?)", hash, action, person, name,
          Date.now() + (action === "add" ? 120000 : 3600000), key.id)
        return { changed: false as const, link: site.origin + "/join#" + grant }
      }
    }
    return { changed: false as const }
  })
  if (outcome.changed) return changed(db, change.project)
  return Response.json({ link: "link" in outcome ? outcome.link : undefined })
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
