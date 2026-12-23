// The agent a client is, by the name it gives when it connects (mcp/agents.ts): the names seen from
// real Grok and Antigravity sessions included.
import assert from 'node:assert/strict';
import test from 'node:test';
import { agentName } from '../src/mcp/agents.ts';

test('clients by the names they give: Claude Code, Codex, Cursor, Grok (grok-shell-<server>) and Antigravity', () => {
  assert.equal(agentName({ name: 'claude-code' }), 'Claude Code');
  assert.equal(agentName({ name: 'codex-mcp-client' }), 'Codex');
  assert.equal(agentName({ name: 'grok-shell-yamori' }), 'Grok');
  assert.equal(agentName({ name: 'antigravity-client' }), 'Antigravity');
  assert.equal(agentName({ name: 'Some Tool' }), 'Some Tool');
  assert.equal(agentName(undefined), 'an agent');
});
