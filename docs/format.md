# Signed documents, version 1

The inputs are byte strings. Always keep the original bytes for hashing and signature verification. Text mode file reads can change line endings.

## Encoding

A document begins with the ASCII bytes `poimo-gate/`, the type below and `/1`, followed by LF (0x0a). Reject unknown types and versions, including a document of the wrong type for its slot. Reject a BOM before the header.

Each field consists of these bytes in order.

1. The exact ASCII field name, one ASCII space and a decimal byte length, followed by LF.
2. Exactly that many bytes of strict UTF-8 text, followed by LF, including after the final field.

Lengths and counts use only ASCII digits, from 0 through 9007199254740991, without leading zeros except the single digit 0. Check bounds before reading or allocating. An absent value uses length 0 and still has its terminating LF. Values may contain LF, CRLF, NUL or a leading U+FEFF. Preserve all of them, including the BOM at the start of a value. Never normalize Unicode, trim, fold case or replace invalid input. Reject invalid UTF-8, including encoded surrogates. Structural line breaks must be LF alone.

Every field is mandatory, exactly once in the order shown, apart from the indicated repetitions. Refuse missing, repeated, reordered or unknown fields, malformed lengths or counts, truncated values, wrong separators and any trailing bytes.

| Type | Fields in wire order |
| --- | --- |
| goal | title, description, criteria |
| plan | text |
| task | id, title, description, checks, kind, repository, environment |
| signing-request | gate, source, project, goal, version, goal_hash, plan_hash, tasks, person_id, nonce, expires_at |
| receipt | gate, key_id, source, project, goal, version, goal_hash, plan_hash, tasks, person_id, person_name, signed_at |
| example-receipt | Same fields as receipt, with its own type line |

The fields `criteria`, `checks` and `tasks` contain decimal item counts encoded as ordinary field values. Immediately follow each count with that many items. Each criterion is one `criterion` field, each check one `check` field and each task reference two consecutive fields `id` and `hash`. A zero count has value `0` of length 1. For example, a single two-byte check is

```text
checks 1
1
check 2
OK
```

All hashes are SHA-256 expressed as 64 lowercase hexadecimal characters. Hash the complete goal, plan or individual task document, from its type through its final LF. For `key_id`, hash the 32 raw bytes of the gate public key.

Gate and source are the gate address and the address of the poimo serving the plan. Project, goal, version, task IDs and person IDs are opaque text. The signing request identifies the person and binds a random nonce and expiry to the document hashes. The fixtures use base64 for the nonce and UTC ISO 8601 text for times. The codec treats those values as text. The gate is responsible for nonce freshness and expiry enforcement.

## Verification

1. Start with an independently trusted Ed25519 public key (32 raw bytes in base64) and independently expected nonempty source, project, goal and version strings.
2. Read the envelope as a UTF-8 JSON object with exactly two different members, `receipt` and `signature`, in either order. Use literal names and string values without JSON escapes. Allow ordinary JSON whitespace only between tokens. Reject duplicate or additional members. All base64 here uses the standard RFC 4648 alphabet, canonical padding and no whitespace. Decode and re-encode to check canonical form.
3. Verify the 64-byte Ed25519 signature over the decoded receipt bytes directly, before parsing any receipt field. Refuse a failed verification. A real checker accepts only `poimo-gate/receipt/1`. Even a correctly signed example must fail.
4. Compare key_id to the trusted key digest. Require exact equality of all four references, including source URL spelling.
5. Strictly parse the supplied goal and plan and compare their original byte hashes with goal_hash and plan_hash. Strictly parse each supplied task. Require a one-to-one match of nonempty task IDs and their hashes. Reject duplicates on either side, missing tasks and extra tasks. Files can arrive in any order.

The signature covers every receipt byte, including the gate, signer's ID and name, signing time and serialized task list. Task execution order and status are outside the format. The receipt attests to the gate's statement. It cannot independently prove a passkey ceremony, current approval rights, freshness or that this is the latest plan. The JSON wrapper, signing request and any instructions, attachments or metadata outside the listed documents are outside the receipt signature. Put any additional instructions in the signed description or define a new version before relying on them.

## Interoperability fixtures

[The manifest](../vectors/cases.json) gives defaults and one override object per case. Replace each specified default wholesale, resolve filenames relative to the manifest and compare the checker output with `result`. Only `valid` accepts. The two public keys are test keys. The private keys were ephemeral. The [signing request](../vectors/request) accompanies the complete case. The plan value starts with U+FEFF and includes CRLF. The CRLF refusal case instead changes structural separators. Malformed signed receipts carry valid signatures except the deliberately damaged signature cases, so a parser that accepts malformed bytes cannot hide behind a signature error.

Run every entry in the `cases` array, including entries with the same display name. Compare the exact result string for each fixture. These labels describe the test cases and are outside the signed format.

The `key` filename points to a single line of base64 followed by LF. Remove that one file terminator before decoding the key. The `receipt` filename points to the JSON envelope. Read `goalFile`, `planFile` and each filename in `tasks` as raw documents, retaining the final LF. The separate `request` file uses the defaults' references and document hashes. Check it separately from receipt verification.

To run the independent Go checker against the entire directory, use `cd go-checker && go test -count=1 -v ./...` with Go 1.23 or later. To check the complete example from that directory, run

```sh
go run . "$(cat ../vectors/TEST.pub)" https://source.invalid demo 7 3 \
  ../vectors/valid.json ../vectors/goal ../vectors/plan ../vectors/A ../vectors/B
```
