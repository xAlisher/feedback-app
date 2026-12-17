// node --test test/  : gift.js, asking the Feedback Desk's allocator for a Messaging membership.
// sneg-alloc-* fixtures are real get_membership_state answers from rln_module 0.20.3 against the
// Desk allocator (membership_allocation_module 0.1.3 + feedback_core 0.2.0) on 2026-12-17.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const src = readFileSync(new URL('../gift.js', import.meta.url), 'utf8').replace(/^\.pragma library\s*$/m, '');
const box = {};
vm.runInNewContext(src + '\nthis.G = { ALLOCATOR, canAsk, registerOptions, outcome };', box);
const G = box.G;
const j = (o) => JSON.parse(JSON.stringify(o));
const fixture = (n) => readFileSync(new URL('./fixtures/' + n, import.meta.url), 'utf8').trim();

test('ask only when there is no live membership and nothing in flight', () => {
	assert.equal(G.canAsk(fixture('miner-messaging-active.json')), false);
	assert.equal(G.canAsk(fixture('sneg-alloc-refused-bad-pow.json')), true); // failed: ask again
	assert.equal(G.canAsk('{"registry_id":"r","state":"unknown"}'), true);
	assert.equal(G.canAsk('{"state":"expired"}'), true);
	assert.equal(G.canAsk('{"state":"pending"}'), false);
	assert.equal(G.canAsk('{"state":"grace_period"}'), false);
	for (const step of ['delegating', 'waiting_for_wallet', 'registering'])
		assert.equal(G.canAsk(JSON.stringify({ state: 'unknown', provisioning: { step } })), false, step);
	assert.equal(G.canAsk('{"state":"unknown","provisioning":{"step":"awaiting_funding"}}'), true);
});

test('never guess: unreadable answers and in-band errors do not ask', () => {
	assert.equal(G.canAsk(''), false);
	assert.equal(G.canAsk('not json'), false);
	assert.equal(G.canAsk('"active"'), false);
	assert.equal(G.canAsk('{"error":{"kind":"internal","message":"x"}}'), false);
	assert.equal(G.canAsk('{"state":"something-new"}'), false);
});

test('register options: the pinned allocator, delegated, discovery off, the Desk price', () => {
	const opts = JSON.parse(G.registerOptions());
	const m = Object.fromEntries(opts.map((o) => [o.key, o.value]));
	for (const o of opts) assert.equal(typeof o.value, 'string', o.key); // RegistryOptions: strings only
	assert.equal(m.delegated, 'true');
	assert.equal(m.discover, 'false');
	assert.equal(m.allocator_peer_id, G.ALLOCATOR.peerId);
	assert.equal(m.allocator_multiaddr, G.ALLOCATOR.multiaddr);
	assert.equal(m.auth_type, 'feedback-pow');
	assert.equal(m.auth_provider, 'feedback_core');
	assert.equal(m.rate_limit, '100');
	assert.deepEqual(JSON.parse(m.auth_args), { bits: 20, audience: G.ALLOCATOR.peerId });
	assert.equal(m.auth_payload, undefined);
	assert.equal(new Set(opts.map((o) => o.key)).size, opts.length); // duplicate keys are invalid_argument
});

test('outcome: the allocator and module words are passed on, not invented', () => {
	assert.deepEqual(j(G.outcome(fixture('sneg-alloc-refused-bad-pow.json'))), {
		state: 'failed', reason: "proof of work below this allocator's price: 0 of 20 bits" });
	const unfunded = j(G.outcome(fixture('sneg-alloc-gate-passed-unfunded.json')));
	assert.equal(unfunded.state, 'failed');
	assert.match(unfunded.reason, /^register_member refused: insufficient_balance/);
	assert.deepEqual(j(G.outcome(fixture('miner-messaging-active.json'))), { state: 'active', reason: '' });
	assert.deepEqual(j(G.outcome('{"state":"pending"}')), { state: 'pending', reason: '' });
	assert.deepEqual(j(G.outcome('{"error":{"kind":"invalid_argument","message":"bad"}}')), { state: 'failed', reason: 'bad' });
	assert.deepEqual(j(G.outcome('junk')), { state: 'unknown', reason: '' });
});
