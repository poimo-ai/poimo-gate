# Gate API v1

The gate initiates both HTTPS calls with an eight-second timeout, no redirects, and an Authorization header using Bearer and the saved project token. The configured source is an origin without a trailing slash. Project, goal, version and latest are nonempty ASCII strings of at most 100 letters, digits, hyphens or underscores. Project names beginning with example (case insensitive) are reserved.

## Read

GET `{source}/gate/v1/projects/{project}/goals/{goal}/plans/{version}`

Return HTTP 200 with a JSON object. A refused or unknown token, including an unknown project, answers 401. A missing goal or version answers 404.

| Member | Value |
| --- | --- |
| source | Exact source origin |
| project, goal, version | Requested references as strings |
| latest | Current version for that goal as a string |
| documents.goal | Standard padded base64 of the [goal document](format.md) |
| documents.plan | Standard padded base64 of the plan document |
| documents.tasks | Array of individually base64-encoded task documents |

Send at most 524,288 bytes of JSON, 204,800 bytes of decoded documents and 256 tasks. Task IDs must be unique, nonempty and at most 128 UTF-16 code units. Keep the documents and task order stable for a version. The gate reads them again before and after signing to check freshness. A different latest version warns the reader. A change to the documents of the requested version prevents signing.

## Deliver

POST `{source}/gate/v1/projects/{project}/goals/{goal}/plans/{version}/receipts`

The body is the exact [receipt envelope](format.md) with Content-Type application/json. Accept a verified receipt with a 2xx response. Accept an identical retry without repeating its effects. A timeout can occur after acceptance. The gate retries the stored envelope without another signature.

The in-process stand-in in [src/source.ts](../src/source.ts) implements both routes for tests and supplies example documents. Examples never contact the configured source or post receipts.
