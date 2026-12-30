'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT_DIR = path.resolve(__dirname, '..');
const WORKFLOW_PATH = path.join(ROOT_DIR, 'workflows', 'ATLAS-WF-001.json');
const FIXTURES_DIR = path.join(ROOT_DIR, 'tests', 'fixtures', 'WF-001');

const REQUIRED_OUTPUT_FIELDS = [
  'system',
  'workflow_id',
  'schema_version',
  'timestamp',
  'status',
  'inference_ready',
  'executor_healthy',
  'resources',
  'budget',
  'scheduled_execution',
  'blocking_reasons',
  'inference_consumed'
];

function loadWorkflow() {
  const raw = fs.readFileSync(WORKFLOW_PATH, 'utf8');
  return { raw, workflow: JSON.parse(raw) };
}

function runEvaluateReadiness(workflow, mockResponses) {
  const evalNode = workflow.nodes.find((n) => n.name === 'Evaluate Readiness');
  assert.ok(evalNode, 'Evaluate Readiness node must exist');
  assert.equal(evalNode.type, 'n8n-nodes-base.code');
  assert.equal(evalNode.typeVersion, 2);

  const jsCode = evalNode.parameters && evalNode.parameters.jsCode;
  assert.equal(typeof jsCode, 'string', 'Evaluate Readiness must have jsCode');

  const mockDollar = (nodeName) => ({
    all: () => {
      if (!(nodeName in mockResponses)) return [];
      return [{ json: mockResponses[nodeName] }];
    }
  });

  const fn = new Function('$', jsCode);
  const result = fn(mockDollar);
  assert.ok(Array.isArray(result) && result.length === 1, 'Code node must return 1 item');
  return result[0].json;
}

test('ATLAS-WF-001 workflow structure and governance compliance', () => {
  const { raw, workflow } = loadWorkflow();

  assert.equal(workflow.active, false, 'Workflow must remain inactive');
  assert.ok(Array.isArray(workflow.nodes) && workflow.nodes.length === 6);

  // No embedded secrets or tokens
  assert.doesNotMatch(raw, /Bearer\s+[A-Za-z0-9\-_.]+/i, 'Must not contain Bearer tokens');
  assert.doesNotMatch(raw, /"Authorization"\s*:/i, 'Must not embed Authorization headers');

  // No scheduled triggers, no POST /v1/execute, no MCP trigger enabled
  const nodeTypes = workflow.nodes.map((n) => n.type);
  assert.ok(nodeTypes.includes('n8n-nodes-base.manualTrigger'));
  assert.ok(nodeTypes.includes('n8n-nodes-base.executeWorkflowTrigger'));
  assert.ok(!nodeTypes.some((t) => /schedule|cron|interval/i.test(t)), 'No scheduled triggers allowed');
  assert.ok(!nodeTypes.some((t) => /mcp|langchain|openai|anthropic/i.test(t)), 'No LLM or MCP nodes enabled');
  assert.doesNotMatch(raw, /\/v1\/execute/, 'Must never reference POST /v1/execute');

  // Verify HTTP Request nodes
  const httpNodes = workflow.nodes.filter((n) => n.type === 'n8n-nodes-base.httpRequest');
  assert.equal(httpNodes.length, 3);
  for (const node of httpNodes) {
    assert.equal(node.typeVersion, 4.5);
    assert.equal(node.parameters.method, 'GET');
    assert.equal(node.parameters.authentication, 'genericCredentialType');
    assert.equal(node.parameters.genericAuthType, 'httpHeaderAuth');
    assert.equal(node.credentials?.httpHeaderAuth?.name, 'ATLAS Controller API');
    assert.equal(node.parameters.options?.response?.response?.fullResponse, true, 'fullResponse must be true to preserve HTTP statusCode');
    assert.equal(node.parameters.options?.response?.response?.neverError, true, 'neverError must be true for non-2xx handling');
    assert.equal(node.onError, 'continueRegularOutput');
  }
});

const fixtureFiles = fs.readdirSync(FIXTURES_DIR)
  .filter((f) => f.endsWith('.json'))
  .sort();

assert.ok(fixtureFiles.length >= 20, 'Expected at least 20 test fixtures');

for (const file of fixtureFiles) {
  const fixturePath = path.join(FIXTURES_DIR, file);
  const fixture = JSON.parse(fs.readFileSync(fixturePath, 'utf8'));

  test(`Scenario: ${fixture.name} (${file})`, () => {
    const { workflow } = loadWorkflow();
    const out = runEvaluateReadiness(workflow, {
      'GET Health': fixture.health,
      'GET Status': fixture.status,
      'GET Budget': fixture.budget
    });

    for (const field of REQUIRED_OUTPUT_FIELDS) {
      assert.ok(Object.prototype.hasOwnProperty.call(out, field), `Missing required field: ${field}`);
    }

    assert.equal(out.system, 'ATLAS');
    assert.equal(out.workflow_id, 'ATLAS-WF-001');
    assert.equal(out.schema_version, '1.0.0');
    assert.ok(!Number.isNaN(Date.parse(out.timestamp)), 'timestamp must be valid ISO-8601');
    assert.equal(out.status, fixture.expected.status);
    assert.equal(out.inference_ready, fixture.expected.inference_ready);
    assert.equal(out.executor_healthy, fixture.expected.executor_healthy);
    assert.equal(out.scheduled_execution, fixture.expected.scheduled_execution);
    assert.equal(out.inference_consumed, 0);
    assert.equal(out.budget.advisory_only, true);

    if (fixture.expected.blocking_reasons) {
      assert.deepEqual(out.blocking_reasons, fixture.expected.blocking_reasons);
    }
    if (fixture.expected.blocking_reasons_prefix) {
      assert.equal(out.blocking_reasons.length, fixture.expected.blocking_reasons_prefix.length);
      fixture.expected.blocking_reasons_prefix.forEach((prefix, idx) => {
        assert.ok(
          out.blocking_reasons[idx].startsWith(prefix),
          `Expected blocking_reasons[${idx}] ("${out.blocking_reasons[idx]}") to start with "${prefix}"`
        );
      });
    }
  });
}
