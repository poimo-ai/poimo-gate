# poimo-gate

poimo-gate is an open-source project for teams that want to review plans and sign them with a passkey on their own gate.

**Machines do not check receipts yet.** Enforcement will come in a later version of poimo-agent. This first release of the format includes an offline checker. The gate app and passkey flow are still to come.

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
