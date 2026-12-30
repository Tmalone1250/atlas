# ATLAS n8n Workflows

Reusable deterministic workflows for the **ATLAS Personal Career Automation System**.

## Design Principles

- **Deterministic first**: Use built-in n8n nodes (`HTTP Request`, `Code`, `Execute Workflow Trigger`) for health, resource, and budget checks—zero LLM inference consumed.
- **Fail closed**: Missing, malformed, or unreachable controller responses always evaluate to `inference_ready: false` with explicit `blocking_reasons`.
- **No embedded secrets**: All authenticated controller calls reference the n8n Header Auth credential **`ATLAS Controller API`**.
- **Inactive by default**: Automated scheduling and MCP exposure remain disabled until explicitly approved.

## Workflow Inventory

| Workflow ID | Name | File | Status | Purpose |
| :--- | :--- | :--- | :--- | :--- |
| `ATLAS-WF-001` | System Readiness | [ATLAS-WF-001.json](./ATLAS-WF-001.json) | Ready for review | Queries `/health`, `/v1/status`, and `/v1/budget` to produce a deterministic, advisory readiness report. |

## Running Tests

Tests use the built-in Node.js test runner (Node v26+ verified, zero external dependencies):

```bash
node --test tests/test_wf001_readiness.js
```

## Documentation

- [ATLAS-WF-001 Architecture & Import Guide](../docs/ATLAS-WF-001.md)
