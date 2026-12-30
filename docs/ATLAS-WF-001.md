# ATLAS-WF-001 — System Readiness

## Purpose

`ATLAS-WF-001` is the foundational deterministic readiness workflow for the ATLAS Personal Career Automation System. It queries the ATLAS HTTP controller (`172.18.0.1:8765`), evaluates executor health, resource admission, and execution budget constraints against strict authoritative API contracts, and returns a structured JSON readiness report without consuming any LLM inference.

> **Advisory Only**: A `ready` result is strictly advisory and does **not** reserve an execution slot or invoke `POST /v1/execute`.

---

## Authoritative Controller API Contracts

`Evaluate Readiness` validates exact field names and types. Additional fields are permitted without being treated as authoritative substitutes, and undocumented fallback aliases are rejected.

### `GET /health`
```json
{ "status": "ok" }
```
- `status` (`string`): must equal `"ok"`.

### `GET /v1/status`
```json
{
  "available_memory_mib": 1008,
  "free_storage_mib": 5877,
  "memory_ok": true,
  "storage_ok": true,
  "ready": true
}
```
- `available_memory_mib` (`number`, finite, `>= 0`)
- `free_storage_mib` (`number`, finite, `>= 0`)
- `memory_ok` (`boolean`)
- `storage_ok` (`boolean`)
- `ready` (`boolean`): must be consistent with `memory_ok && storage_ok`.

### `GET /v1/budget`
```json
{
  "hourly_limit": 2,
  "hourly_used": 1,
  "hourly_remaining": 1,
  "daily_limit": 5,
  "daily_used": 1,
  "daily_remaining": 4,
  "active_sessions": 0,
  "max_concurrent_sessions": 1,
  "scheduled_execution": false
}
```
- All numeric counters (`hourly_limit`, `hourly_used`, `hourly_remaining`, `daily_limit`, `daily_used`, `daily_remaining`, `active_sessions`, `max_concurrent_sessions`) must be finite numbers `>= 0`.
- Consistency checks: `hourly_used + hourly_remaining === hourly_limit`, `daily_used + daily_remaining === daily_limit`, `max_concurrent_sessions >= 1`, and `active_sessions <= max_concurrent_sessions`.
- `scheduled_execution` (`boolean`): derived directly from `/v1/budget`. When `/v1/budget` is unavailable or malformed, `scheduled_execution` is reported as `"unknown"` rather than `false`.

---

## HTTP Failure Handling Semantics (n8n 3.7.6)

Each HTTP Request node (`n8n-nodes-base.httpRequest` v4.5) is configured with:
- `options.response.response.fullResponse: true`
- `options.response.response.neverError: true`
- `options.timeout: 5000`
- `onError: "continueRegularOutput"`

### Why `fullResponse: true` is required
In n8n `3.7.6` (`HttpRequestV3.node.js`), when `fullResponse` is `false` and `neverError` is `true`, n8n **deletes `statusCode`** and returns only the response body. Setting `fullResponse: true` preserves `{ statusCode, headers, body, statusMessage }` so `Evaluate Readiness` explicitly rejects non-2xx responses (`401`, `403`, `503`, etc.) even if a non-2xx response contains an `"ok"` body.

### Failure modes handled as explicit `not_ready` output
- **HTTP `401` / `403`**: Emits `controller_auth_failed: <endpoint> (HTTP 401|403)` → `not_ready`.
- **HTTP `503` or other non-2xx**: Emits `controller_http_error: <endpoint> (HTTP <code>)` → `not_ready`.
- **Network / timeout errors (`ECONNREFUSED`, `ETIMEDOUT`)**: Caught by `onError: "continueRegularOutput"`, passing `{ error: { message } }` → `controller_unavailable` → `not_ready`.
- **Malformed JSON / wrong types / missing fields / inconsistent counters**: Caught by strict contract validation → `malformed_*_response` or `inconsistent_*` → `not_ready`.

### Failure modes that terminate workflow execution before `Evaluate Readiness`
- **Missing or deleted credential**: If the `ATLAS Controller API` Header Auth credential does not exist in n8n or cannot be decrypted, n8n throws a credential-resolution error before executing the HTTP Request node.
- **Unrecoverable n8n runtime / node engine errors**: Out-of-memory or internal n8n sandbox crashes terminate the execution before reaching `Evaluate Readiness`.

---

## Deployment Preparation (Raspberry Pi 4)

> **Note**: Perform these steps only during an approved deployment window. Keep the workflow **Inactive** (`active: false`).

1. **Transfer the workflow JSON to the Raspberry Pi**:
   ```bash
   scp workflows/ATLAS-WF-001.json <pi-user>@<pi-host>:/tmp/ATLAS-WF-001.json
   ```
2. **Import into the existing n8n container** (or via n8n UI **Workflows → Import from File**):
   ```bash
   docker cp /tmp/ATLAS-WF-001.json <n8n-container>:/tmp/ATLAS-WF-001.json
   docker exec -u node <n8n-container> n8n import:workflow --input=/tmp/ATLAS-WF-001.json
   ```
3. **Create or select the `ATLAS Controller API` credential** in the n8n UI (**Credentials → Add Credential → Header Auth**):
   - Name: `ATLAS Controller API`
   - Header Name: `Authorization`
   - Header Value: `Bearer <your-atlas-token>`
4. **Bind the credential to all three HTTP Request nodes**:
   - Open `ATLAS-WF-001 — System Readiness` in the n8n UI.
   - Verify `GET Health`, `GET Status`, and `GET Budget` each have **Credential for Header Auth** set to `ATLAS Controller API`.
   - Save the workflow while keeping it **Inactive**.
5. **Execute the workflow manually**:
   - Click **Test workflow** (`Manual Trigger`).
   - Confirm the `Evaluate Readiness` output returns `status: "ready"`, `inference_ready: true`, `inference_consumed: 0`, and `budget.advisory_only: true` (or `not_ready` with accurate `blocking_reasons`).
6. **Verify the SQLite execution ledger remains unchanged**:
   - Confirm `POST /v1/execute` was not called and the execution count/rows in the SQLite execution ledger did not increment after running `ATLAS-WF-001`.
7. **Export the validated workflow without secrets**:
   ```bash
   docker exec -u node <n8n-container> n8n export:workflow --id=<workflow-id> --output=/tmp/ATLAS-WF-001.exported.json
   ```
   - Inspect `/tmp/ATLAS-WF-001.exported.json` to confirm only credential name/ID references exist and no `Authorization` header values or bearer tokens are embedded.

---

## Future MCP Integration Requirements

`ATLAS-WF-001` includes an `Execute Workflow Trigger` (`passthrough`) for future read-only MCP exposure:
- Wrap `ATLAS-WF-001` behind an MCP Server Trigger workflow when governance approves.
- Suggested tool name: `atlas_system_readiness` (empty input schema `{}`).
- Never expose `POST /v1/execute` through this workflow; callers must treat `inference_ready` as advisory only.
