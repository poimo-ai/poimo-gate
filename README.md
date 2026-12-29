# poimo-gate

poimo-gate is an open-source project for teams that want to review plans and sign them with a passkey on their own gate.

**Machines do not check receipts yet.** Enforcement will come in a later version of poimo-agent. This first release of the format includes an offline checker. The gate now supports first-owner setup and passkey sign-in.

## Run with Docker

Choose the permanent hostname **before anyone enrolls**. Passkeys belong to that hostname. Changing it can lock out everyone. For a local trial use http://localhost. For a team, use a dedicated HTTPS origin and a reverse proxy on the host. Terminate TLS there, forward to the loopback port and preserve the browser's Origin header. Replace the localhost origin below with your exact HTTPS origin without a trailing slash. If the proxy on that host needs port 80, publish another loopback port, such as `127.0.0.1:8787:8787`, and forward to it. Do not expose the plain HTTP port on the network.

Export a random `GATE_SETUP_CODE` from a password manager (at least 24 characters). Optionally export `POIMO_URL` for a connected gate. With Docker running, use

```sh
docker run --detach --name poimo-gate --restart unless-stopped --publish 127.0.0.1:80:8787 --volume poimo-gate-data:/data --env GATE_ORIGIN=http://localhost --env GATE_SETUP_CODE --env GATE_RECOVERY_CODE --env POIMO_URL ghcr.io/poimo-ai/poimo-gate:0.1.0
```

Open the gate, register the owner and sign the short example. Remove the setup code from the environment and recreate the container. The example does not require a connection to poimo. Keep Docker access private because it exposes the environment and storage.

### Update or recover

Back up first. Stop and remove the container with `docker stop poimo-gate` and `docker rm poimo-gate`. Repeat the run command with the desired published version, keeping the same volume and origin. For an owner who has lost every passkey, export a fresh random `GATE_RECOVERY_CODE` before recreating the container, visit `/recover`, then unset the code and recreate the container again.

### Back up and restore

The archive contains the private signing key, tokens and sessions. Use protected encrypted storage. Stop the gate for a consistent copy. Choose a new archive filename for each backup.

```sh
umask 077
docker stop poimo-gate
docker run --rm --volume poimo-gate-data:/data:ro ghcr.io/poimo-ai/poimo-gate:0.1.0 tar -C /data -cf - . > gate-backup.tar
docker start poimo-gate
```

Restore to a fresh volume only. Use the same image version as the backup.

```sh
docker volume create poimo-gate-restored
docker run --rm -i --volume poimo-gate-restored:/data ghcr.io/poimo-ai/poimo-gate:0.1.0 tar -C /data -xf - < gate-backup.tar
```

**Restoring an old backup can revive removed passkeys, sessions and approval rights.** Keep the restored gate isolated. Stop and remove the previous container, run the restored one with the original origin and `poimo-gate-restored` in place of `poimo-gate-data`, verify the public key, and review and revoke obsolete access before reconnecting it.

## Try the checker

Use Node.js 24. From the repository root, run

```sh
npm ci --ignore-scripts
npm test
npm run check -- vectors/TEST.pub vectors/valid.json https://source.invalid demo 7 3 vectors/goal vectors/plan vectors/A vectors/B
```

Expect `valid`. Replace `vectors/plan` with `vectors/changed-plan` to see `plan hash mismatch`. All keys in the vectors directory are for tests only.

For your own receipt, obtain the public key directly from the gate operator and supply the expected references independently.

```text
node check.ts KEY RECEIPT SOURCE PROJECT GOAL VERSION GOAL_FILE PLAN_FILE [TASK_FILE ...]
```

The key file holds base64 text with an optional final LF or CRLF. Supply the receipt JSON and the original binary documents. The checker exits with 0 for success, 1 for refusal or file errors, and 2 for missing arguments. See the [v1 format](docs/format.md) for coverage and [test cases](vectors/cases.json) for expected results.

## Try first-owner setup locally

Use Node.js 24. The tests also need Chrome installed. They use a virtual authenticator and a local SQLite Durable Object.

Run `node src/node.ts` with `GATE_ORIGIN=http://localhost:8787` and `GATE_SETUP_CODE` set privately to a fresh random value of at least 24 characters. Open that exact address. Enter your name and code and create a discoverable passkey with user verification. Compare the public key and key ID after signing out and back in. Remove the setup setting after enrollment. Protect the local `gate.sqlite` file like a signing key. Use a separate device for a backup passkey.

The gate accepts a canonical HTTPS origin without a path or trailing slash, with HTTP allowed for localhost development. The configured hostname is the passkey relying party ID. It allows five setup attempts per minute across the whole gate. Challenges last two minutes and sessions last eight hours.

## Manage access

Sign in as the owner to invite people, register project references and their poimo tokens, and grant signing rights per person and project. The owner starts with no signing rights. Treat the database as private because it holds the tokens. The gate never displays a saved token. Every change requires passkey confirmation. The owner can review activity on the same page.

Send invitation and replacement links privately. They work once for one hour. A replacement invalidates all the recipient’s previous passkeys and sessions when used. To recover the existing owner, set a fresh random `GATE_RECOVERY_CODE` of at least 24 characters privately, visit `/recover` and register a new passkey. Remove the setting afterwards. Each recovery code works once.

Anyone signed in can add a backup passkey or remove a passkey if another remains. Removing a passkey ends the sessions opened with it.

## Review and sign

Open the short or large example from the owner's home page. They run locally, even without a poimo connection. Signing an example produces a distinct example receipt which the real checker refuses.

For a connected project, set `POIMO_URL` to the canonical HTTPS origin of the poimo installation. The [gate API](docs/api.md) describes the two calls the source must implement. Open `/plans/PROJECT/GOAL/VERSION` as an explicit approver. The gate saves the original documents and displays all fields as source. It marks unusual characters by code point, counts long runs of spaces and line breaks, and shows both the label and the destination of Markdown links. Sign becomes available after all sections load. Reading has no deadline. If your session ends, sign back in to the same snapshot.

The gate accepts up to **204,800 bytes** across the original documents. The large example contains 204,158 bytes. In local workerd testing, saving a snapshot took a median 1.11 ms of process CPU and rendering a section took 0.12 ms. Deployed limits and cold starts can differ. Chrome tests write desktop and mobile screenshots to `review-1280.png` and `review-375.png`.

Download the receipt and use the checker above with the original documents. Failed delivery leaves the receipt available and schedules another attempt. Keep the database private. It retains snapshots and receipts, including their source text.
