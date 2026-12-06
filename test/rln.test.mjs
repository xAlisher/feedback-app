// node --test test/  : rln.js, ported case for case from the RLN Membership app's parser tests
// (rln_ui tests/rln_status_test.cpp at a9d6a1e), plus the one-line summary Feedback shows.
// Fixtures under test/fixtures are real answers read from a logosctl node on Testnet v0.4
// (delivery_module 0.4.0, rln_module 0.20.0) on 2026-12-06.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const src = readFileSync(new URL('../rln.js', import.meta.url), 'utf8').replace(/^\.pragma library\s*$/m, '');
const box = {};
vm.runInNewContext(src + '\nthis.R = { tokensFromBaseUnits, addDecimal, isHex64, base58FromHex64, stateObject, scopeFor, rowBeforeQuery, rowFromMembership, sharedTopUp, membershipAnswer, unreachableRow, summary, waitNote, holdNoMembership, noneSince, fallbackHint, NONE_GRACE_MS, MESSAGING, MIX };', box);
const R = box.R;
const j = (o) => (o === null || o === undefined ? o : JSON.parse(JSON.stringify(o))); // vm objects have another prototype
const fixture = (n) => readFileSync(new URL('./fixtures/' + n, import.meta.url), 'utf8').trim();
const M = (a, epoch = 600, t = 0) => j(R.rowFromMembership(a, epoch, t));

const PAYER = '5742382a0a0c4e64078f84541e9562110a46fc9ae575daf7fdef9c900d759b0e';
const RELAY = 'logos:testnet:e72240617cdefc92c4f7ec302bbc0127e74ea426ec5680fcea4ba3058071c834';
const MIXREG = 'logos:testnet:2756ac22cb2497e09aed09b7a9ff73d433b70218c9d0226291a1650ac23ea185';
const funding = (extra = '') =>
	`{"state":"unknown","registry_id":"logos:testnet:r","provisioning":{"step":"awaiting_funding","detail":"waiting for ${PAYER} to hold 187800000 native","payer":"${PAYER}","required":"187800000","price":"6000000","fee_reserve":"181800000"${extra}}}`;
const DELEGATING = '{"state":"unknown","provisioning":{"step":"delegating","detail":"asking allocator p at /m"}}';

test('units, sums, addresses', () => {
	assert.equal(R.tokensFromBaseUnits('187800000'), '0.1878');
	assert.equal(R.tokensFromBaseUnits('1000000000'), '1');
	assert.equal(R.tokensFromBaseUnits('1500000000'), '1.5');
	assert.equal(R.tokensFromBaseUnits('0'), '0');
	assert.equal(R.tokensFromBaseUnits('1'), '0.000000001');
	assert.equal(R.tokensFromBaseUnits('000187800000'), '0.1878');
	assert.equal(R.tokensFromBaseUnits('340282366920938463463374607431768211455'), '340282366920938463463374607431.768211455'); // u128 max, exact
	assert.equal(R.tokensFromBaseUnits(''), '');
	assert.equal(R.tokensFromBaseUnits('-5'), '');
	assert.equal(R.tokensFromBaseUnits('1.5'), '');
	assert.equal(R.tokensFromBaseUnits(187800000), ''); // a number on the wire is not a decimal string
	assert.equal(R.addDecimal('187800000', '187800000'), '375600000');
	assert.equal(R.addDecimal('999', '1'), '1000');
	assert.equal(R.addDecimal('340282366920938463463374607431768211455', '1'), '340282366920938463463374607431768211456');
	assert.equal(R.addDecimal('12', 'x'), '');
	assert.ok(R.isHex64(PAYER));
	assert.ok(!R.isHex64(PAYER.slice(0, 63)));
	assert.ok(!R.isHex64(PAYER + '0'));
	assert.ok(!R.isHex64('zz' + PAYER.slice(2)));
	// vectors cross-checked with an independent Python base58 (same as the C++ test)
	assert.equal(R.base58FromHex64(PAYER), '6sd2zxevgjWxdFzsqBQQAcFp9ikktmCQUzCjEcJwcknR');
	assert.equal(R.base58FromHex64('0000' + 'ab'.repeat(30)), '11bQ6PnPGdxf4fnoorSn1WM221zEU4AnUHpS8At39vi');
	assert.equal(R.base58FromHex64('abcd'), '');
});

test('rlnState: the registries come from the node (Testnet v0.4 relay + Mix)', () => {
	const ready = j(R.stateObject(fixture('miner-rlnState.json')));
	const m = j(R.scopeFor(ready, R.MESSAGING));
	assert.equal(m.registryId, RELAY);
	assert.equal(m.rlnIdentifier, '5e269b6a19fce081f5808b13442dcbc3522197638dd38df5a28bc4e55236b977');
	assert.equal(m.epochSizeSec, 600);
	const x = j(R.scopeFor(ready, R.MIX));
	assert.equal(x.registryId, MIXREG);
	assert.equal(x.epochSizeSec, 10);
	assert.equal(R.rowBeforeQuery(ready, R.MESSAGING, true), null);
	assert.equal(R.rowBeforeQuery(ready, R.MIX, true), null);
	// rlnState as the host hands it: an object, or JSON text; junk is {}
	assert.deepEqual(j(R.stateObject(ready)), ready);
	assert.deepEqual(j(R.stateObject('not json')), {});
	assert.deepEqual(j(R.stateObject(null)), {});
});

test('rlnState not Ready: say why, do not query', () => {
	const ready = j(R.stateObject(fixture('miner-rlnState.json')));
	const noNode = j(R.rowBeforeQuery({}, R.MESSAGING, false));
	assert.equal(noNode.kind, 'notStarted');
	assert.equal(noNode.detail, "Messaging isn't running yet. Open an app that uses it (Feedback, Booth, Chat).");
	assert.equal(j(R.rowBeforeQuery(ready, R.MESSAGING, false)).kind, 'notStarted'); // stale state doesn't override "no node"
	const init = j(R.rowBeforeQuery({ state: 'Initializing', message: '' }, R.MESSAGING, true));
	assert.equal(init.kind, 'notStarted');
	assert.equal(init.detail, 'RLN is starting up.');
	assert.ok(j(R.rowBeforeQuery({ state: 'Failed', message: 'no lez sequencer' }, R.MIX, true)).detail.includes('no lez sequencer'));
	const off = j(R.rowBeforeQuery({ state: 'Disabled', message: '' }, R.MESSAGING, true));
	assert.ok(off.detail.includes('without RLN'));
	assert.equal(off.rlnOff, true);
	assert.equal(j(R.rowBeforeQuery({ state: 'Sideways' }, R.MESSAGING, true)).kind, 'unknown');
	const noMix = { ...ready };
	delete noMix.mixRegistryId;
	delete noMix.mixRlnIdentifier;
	assert.equal(R.rowBeforeQuery(noMix, R.MESSAGING, true), null);
	const nm = j(R.rowBeforeQuery(noMix, R.MIX, true));
	assert.equal(nm.detail, "This node doesn't use Mix.");
	assert.equal(nm.noRegistry, true);
});

test('active (real answers)', () => {
	const r = M(fixture('miner-messaging-active.json'), 600);
	assert.equal(r.kind, 'active');
	assert.equal(r.leafIndex, 41);
	assert.equal(r.rateLimit, 600);
	assert.equal(r.detail, 'Leaf 41, up to 600 messages per epoch (10 min).');
	assert.equal(M(fixture('miner-mix-active.json'), 10).detail, 'Leaf 17, up to 100 messages per epoch (10 s).');
	assert.equal(M('{"state":"active","leaf_index":0,"rate_limit":5}', 0).detail, 'Leaf 0, up to 5 messages per epoch.'); // leaf 0 is a real leaf
});

test('delegating: looking for an allocator', () => {
	const r = M(DELEGATING);
	assert.equal(r.kind, 'automatic');
	assert.equal(r.title, 'Getting one automatically');
	assert.equal(r.step, 'delegating');
	assert.equal(r.detail, 'Looking for an allocator that grants one for free.');
	assert.equal(M(DELEGATING, 600, 200).detail, 'Looking for an allocator that grants one for free. Trying for at least 3 min.');
	assert.equal(M(DELEGATING, 600, 59).detail, 'Looking for an allocator that grants one for free.');
	assert.equal(M(DELEGATING, 600, 3 * 3600 + 120).detail, 'Looking for an allocator that grants one for free. Trying for at least 3 h 2 min.');
	assert.equal(M(DELEGATING, 600, 200).note, undefined);
	// the detail sentence ("asking allocator p at /m") is never shown or parsed
	assert.ok(!JSON.stringify(M(DELEGATING)).includes('asking allocator'));
	const withWhy = '{"state":"unknown","provisioning":{"step":"delegating","fallback_reason":"discovery: no allocator yet (50 peers)"}}';
	assert.equal(M(withWhy).note, 'Last try: discovery: no allocator yet (50 peers)');
	for (const step of ['waiting_for_wallet', 'registering', 'done']) {
		const s = M(`{"state":"unknown","provisioning":{"step":"${step}"}}`);
		assert.equal(s.kind, 'automatic');
		assert.equal(s.step, step);
	}
	assert.equal(M('{"state":"pending","leaf_index":3}').kind, 'automatic');
});

test('awaiting_funding: the top-up, from the fields only', () => {
	const r = M(funding());
	assert.equal(r.kind, 'topup');
	assert.equal(r.payer, PAYER);
	assert.equal(r.payerAddress, '6sd2zxevgjWxdFzsqBQQAcFp9ikktmCQUzCjEcJwcknR');
	assert.equal(r.required, '187800000');
	assert.equal(r.requiredTokens, '0.1878');
	assert.equal(r.detail, 'Send 0.1878 TestToken to this account to register.');
	assert.equal(r.breakdown, '0.006 TestToken for the membership plus 0.1818 TestToken kept for fees.');
	assert.equal(r.balanceTokens, undefined); // no balance read yet: say nothing, don't say 0
	const b = M(funding(',"balance":"0","fallback_reason":"allocation_failed: timeout"'));
	assert.equal(b.balanceTokens, '0');
	assert.equal(b.note, 'Why not free: allocation_failed: timeout');
	assert.equal(M(funding(',"balance":"50000000"')).balanceTokens, '0.05');
	assert.equal(M(funding().replace(PAYER, PAYER.toUpperCase())).payer, PAYER); // uppercase hex = same account
});

test('a top-up we cannot read shows no address and no amount', () => {
	const bad = M(funding().replaceAll(PAYER, 'not-an-account'));
	assert.equal(bad.kind, 'unknown');
	assert.equal(bad.payer, undefined);
	assert.equal(bad.payerAddress, undefined);
	assert.equal(M(`{"state":"unknown","provisioning":{"step":"awaiting_funding","payer":"${PAYER}"}}`).kind, 'unknown');
	assert.equal(M(`{"state":"unknown","provisioning":{"step":"awaiting_funding","payer":"${PAYER}","required":187800000}}`).kind, 'unknown');
	assert.equal(M(funding(',"balance":"-1"')).kind, 'unknown');
	// detail alone is never parsed for numbers
	assert.equal(M(`{"state":"unknown","provisioning":{"step":"awaiting_funding","detail":"waiting for ${PAYER} to hold 187800000 native"}}`).kind, 'unknown');
});

test('both rows wait on one payer: the total once', () => {
	const m = M(funding(',"balance":"0"'), 600);
	const x = M(funding(',"balance":"0"'), 10);
	const s = j(R.sharedTopUp(m, x));
	assert.equal(s.totalTokens, '0.3756');
	assert.equal(s.payerAddress, '6sd2zxevgjWxdFzsqBQQAcFp9ikktmCQUzCjEcJwcknR');
	assert.equal(s.balanceTokens, '0');
	const y = M(funding().replaceAll(PAYER, 'ab'.repeat(32)), 10);
	assert.equal(R.sharedTopUp(m, y), null); // different payers: each on its own
	assert.equal(R.sharedTopUp(m, M(fixture('miner-mix-active.json'), 10)), null);
});

test('refused and failed: the reason from the fields', () => {
	const r = M('{"state":"unknown","provisioning":{"step":"refused","detail":"registry full"}}');
	assert.equal(r.kind, 'refused');
	assert.equal(r.detail, 'registry full');
	assert.equal(M('{"state":"unknown","provisioning":{"step":"refused","fallback_reason":"allocation_failed: denied"}}').detail, 'allocation_failed: denied');
	assert.equal(M('{"state":"unknown","provisioning":{"step":"refused"}}').detail, 'The node stopped trying and gave no reason.');
	const f = M('{"state":"failed","failed_reason":"nonce too low","retryable":true}');
	assert.equal(f.kind, 'refused');
	assert.equal(f.title, 'Registration failed');
	assert.equal(f.detail, 'nonce too low');
	assert.equal(M('{"state":"expired"}').kind, 'refused');
	assert.equal(M('{"state":"erased"}').kind, 'refused');
	assert.equal(M('{"state":"erased","leaf_index":22,"failed_reason":"removed_from_registry"}', 10).detail, 'This membership was removed. Reason: removed_from_registry');
});

test('unknown shapes', () => {
	for (const a of ['', 'not json', '[1,2]', '{"state":"sideways"}', '{"state":"unknown","provisioning":{"step":"teleporting"}}'])
		assert.equal(M(a).kind, 'unknown', a);
	const n = M('{"state":"unknown","registry_id":"logos:testnet:m"}', 10);
	assert.equal(n.kind, 'notStarted');
	assert.equal(n.title, 'No membership');
	assert.equal(M('{"error":{"class":"not_ready","kind":"locked"}}').kind, 'notStarted');
	const e = M('{"error":{"class":"permanent","kind":"ambiguous_selection"}}');
	assert.equal(e.kind, 'unknown');
	assert.ok(e.detail.includes('ambiguous_selection'));
});

test('the bridge answer: a string, an error payload, or a wrapper', () => {
	const active = fixture('miner-messaging-active.json');
	// get_membership_state returns a string: the bridge serialises it as a JSON string literal
	assert.equal(j(R.membershipAnswer(JSON.stringify(active))).answer, active);
	// a call that failed: timeout, module not reachable
	assert.equal(j(R.membershipAnswer('{"error":"timeout","method":"get_membership_state","module":"rln_module"}')).error, 'timeout');
	assert.equal(j(R.membershipAnswer('{"error":"Module not reachable yet","message":"still not reachable"}')).error, 'Module not reachable yet (still not reachable)');
	assert.equal(j(R.membershipAnswer('{"success":true,"value":"{\\"state\\":\\"active\\"}","error":null}')).answer, '{"state":"active"}');
	assert.equal(j(R.membershipAnswer('{"success":false,"value":null,"error":"boom"}')).error, 'boom');
	assert.equal(j(R.membershipAnswer('garbage')).error, 'unreadable answer');
	// the in-band rln error object is an answer, not a call failure
	assert.equal(M(j(R.membershipAnswer('{"error":{"class":"not_ready","kind":"locked"}}')).answer).kind, 'notStarted');
	const u = j(R.unreachableRow('timeout'));
	assert.equal(u.kind, 'unknown');
	assert.equal(u.detail, "Couldn't reach the RLN module: timeout");
});

// ---- the line by the send area ----
const S = (messaging, mix, t = 0) => j(R.summary(messaging === undefined ? null : { messaging, mix }, t));
const ACT = () => M(fixture('miner-messaging-active.json'), 600);
const ACTX = () => M(fixture('miner-mix-active.json'), 10);

test('summary: checking, active, off', () => {
	const c = j(R.summary(null, 0));
	assert.equal(c.kind, 'checking');
	assert.equal(c.text, 'Checking RLN…');
	const a = S(ACT(), ACTX());
	assert.equal(a.kind, 'active');
	assert.equal(a.text, 'RLN ✓');
	assert.equal(a.tone, 'success');
	assert.deepEqual(a.lines, []);
	// a node without Mix: the Messaging row decides
	const ready = j(R.stateObject(fixture('miner-rlnState.json')));
	delete ready.mixRegistryId;
	assert.equal(S(ACT(), R.rowBeforeQuery(ready, R.MIX, true)).text, 'RLN ✓');
	// RLN off on this network (delivery 0.3, or a preset without it): nothing to show
	const off = j(R.rowBeforeQuery({ state: 'Disabled' }, R.MESSAGING, true));
	assert.equal(S(off, off).kind, 'off');
});

test('summary: finding an allocator, with the time this app has seen it', () => {
	const s = S(M(DELEGATING), ACTX(), 30);
	assert.equal(s.kind, 'automatic');
	assert.equal(s.text, 'Finding an allocator');
	assert.equal(s.tone, 'warning');
	assert.deepEqual(s.lines, ['Messaging: Looking for an allocator that grants one for free.']);
	const later = S(M(DELEGATING, 600, 420), M(DELEGATING, 10, 420), 420);
	assert.equal(later.text, 'Finding an allocator (7 min)');
	assert.equal(later.lines.length, 2);
	assert.equal(later.lines[1], 'Mix: Looking for an allocator that grants one for free. Trying for at least 7 min.');
	assert.equal(S(M(DELEGATING), M(DELEGATING), 3 * 3600 + 60).text, 'Finding an allocator (3 h 1 min)');
	const why = M('{"state":"unknown","provisioning":{"step":"delegating","fallback_reason":"discovery: no allocator yet (50 peers)"}}');
	assert.deepEqual(S(why, ACTX()).lines, ['Messaging: Looking for an allocator that grants one for free. Last try: discovery: no allocator yet (50 peers). Still looking for an allocator. It retries every minute. You can also top up to register now.']);
	// delegating with no failed try yet: no hint
	assert.deepEqual(S(M(DELEGATING), ACTX()).lines, ['Messaging: Looking for an allocator that grants one for free.']);
	assert.equal(S(M('{"state":"unknown","provisioning":{"step":"registering"}}'), ACTX()).text, 'Getting a membership');
	assert.equal(S(M('{"state":"pending"}'), ACTX()).text, 'Getting a membership');
});

test('summary: needs funds, amount and account from the fields', () => {
	const one = S(M(funding(',"fallback_reason":"allocation_failed: timeout"')), ACTX());
	assert.equal(one.kind, 'topup');
	assert.equal(one.text, 'Needs funds');
	assert.equal(one.tone, 'error');
	assert.deepEqual(one.topUps, [{ amountTokens: '0.1878', payerAddress: '6sd2zxevgjWxdFzsqBQQAcFp9ikktmCQUzCjEcJwcknR', payer: PAYER }]);
	assert.deepEqual(one.lines, ["Messaging: Why not free: allocation_failed: timeout. The allocator didn't answer in time, and it may have used up this node's free membership already. Top up to register now."]);
	// no reason at all: still the "other" hint
	assert.deepEqual(S(M(funding()), ACTX()).lines, ['Messaging: Top up to register now. Restarting Basecamp and opening an app that sends messages tries the allocator again.']);
	const both = S(M(funding(',"balance":"0"')), M(funding(',"balance":"0"'), 10));
	assert.equal(both.topUps.length, 1);
	assert.equal(both.topUps[0].amountTokens, '0.3756');
	assert.equal(both.topUps[0].balanceTokens, '0');
	// a top-up outranks an allocator search on the other row
	assert.equal(S(M(DELEGATING), M(funding(), 10)).kind, 'topup');
	// an unreadable top-up is "Can't check RLN", with no account and no amount
	const bad = S(M(funding().replaceAll(PAYER, 'nope')), ACTX());
	assert.equal(bad.text, "Can't check RLN");
	assert.deepEqual(bad.topUps, []);
});

test('summary: refused, no membership, starting, cannot check', () => {
	assert.equal(S(M('{"state":"failed","failed_reason":"nonce too low"}'), ACTX()).text, 'RLN refused');
	const none = S(ACT(), M('{"state":"unknown","registry_id":"m"}', 10));
	assert.equal(none.text, 'No membership');
	assert.equal(none.tone, 'error');
	assert.deepEqual(none.lines, ["Mix: The node has none for this registry and isn't getting one."]);
	const init = j(R.rowBeforeQuery({ state: 'Initializing' }, R.MESSAGING, true));
	assert.equal(S(init, init).text, 'RLN starting');
	const u = j(R.unreachableRow('timeout'));
	const cant = S(ACT(), u);
	assert.equal(cant.text, "Can't check RLN");
	assert.equal(cant.tone, 'neutral');
	assert.deepEqual(cant.lines, ["Mix: Couldn't reach the RLN module: timeout"]);
});

test('no membership: held as "checking" while the node may still start the next registry', () => {
	// relay just landed, Mix not started yet (a poll or two on 2026-12-06)
	const none = S(ACT(), M('{"state":"unknown","registry_id":"m"}', 10));
	assert.equal(none.text, 'No membership');
	const held = j(R.holdNoMembership(none, 1000, 1000 + 20000, R.NONE_GRACE_MS));
	assert.equal(held.kind, 'checking');
	assert.equal(held.text, 'Checking RLN…');
	assert.equal(held.tone, 'neutral');
	assert.deepEqual(held.lines, ['Mix: Waiting to see whether the node starts getting one.']);
	assert.equal(R.waitNote(held), null); // no RLN claim while checking
	// still missing after the grace: say so
	assert.equal(j(R.holdNoMembership(none, 1000, 1000 + R.NONE_GRACE_MS, R.NONE_GRACE_MS)).text, 'No membership');
	// every other state passes through untouched
	const finding = S(M(DELEGATING), ACTX());
	assert.deepEqual(j(R.holdNoMembership(finding, 1000, 1001, R.NONE_GRACE_MS)), finding);
	assert.equal(R.NONE_GRACE_MS, 60000);
});

test('fallback hint: one class per reason, matched in order', () => {
	const H = {
		credential_used: 'This node already used its free membership. Top up to register.',
		timeout: "The allocator didn't answer in time, and it may have used up this node's free membership already. Top up to register now.",
		not_found: 'Still looking for an allocator. It retries every minute. You can also top up to register now.',
		other: 'Top up to register now. Restarting Basecamp and opening an app that sends messages tries the allocator again.',
	};
	const cases = [
		['allocation_failed: 12D3KooWAbc: protocolRequest: protocolRequest: read failed: Failed to read LP from stream: timeout', 'timeout'],
		['allocation_failed: no allocator granted and none is configured: 12D3KooWAbc: credential already used: e7224061cdef:peer-any:0025', 'credential_used'],
		['discovery: no allocator yet (50 peers)', 'not_found'],
		['discovery not joined (0 peers)', 'not_found'],
		['', 'other'],
		['allocation_failed: 12D3KooWAbc: credential already used after timeout', 'credential_used'], // both: order decides
		['allocator timed out', 'timeout'],
		['no answer within 90 s', 'timeout'],
		['no allocator found', 'not_found'],
		['FAILED TO LOOKUP peer', 'not_found'], // case-insensitive
		['dial failed: connection refused', 'not_found'],
		['nonce too low', 'other'],
	];
	for (const [reason, cls] of cases) {
		const h = j(R.fallbackHint(reason));
		assert.equal(h.cls, cls, reason);
		assert.equal(h.text, H[cls], reason);
	}
	assert.equal(j(R.fallbackHint(undefined)).cls, 'other');
	// only "other" mentions a restart (G8: never promised to work)
	for (const k of ['credential_used', 'timeout', 'not_found']) assert.ok(!/restart/i.test(H[k]));
	// on the rows: needs funds always, delegating only after a failed try; "Last try" stays before it
	const why = (r) => `{"state":"unknown","provisioning":{"step":"delegating","fallback_reason":"${r}"}}`;
	assert.equal(M(why('discovery not joined (0 peers)')).hint, H.not_found);
	assert.equal(M(why('discovery not joined (0 peers)')).note, 'Last try: discovery not joined (0 peers)');
	assert.equal(M(DELEGATING).hint, undefined);
	assert.equal(M(funding(',"fallback_reason":"credential already used: e7"')).hint, H.credential_used);
	assert.equal(M(funding()).hint, H.other);
});

test('no membership hold: the timer starts on the first read and resets when the state changes', () => {
	const none = S(ACT(), M('{"state":"unknown","registry_id":"m"}', 10));
	const finding = S(M(DELEGATING), ACTX());
	let since = R.noneSince(none, 0, 5000);
	assert.equal(since, 5000);
	assert.equal(R.noneSince(none, since, 30000), 5000); // kept while it still reads none
	assert.equal(j(R.holdNoMembership(none, since, 30000, R.NONE_GRACE_MS)).text, 'Checking RLN…');
	assert.equal(j(R.holdNoMembership(none, since, 5000 + 60000, R.NONE_GRACE_MS)).text, 'No membership');
	since = R.noneSince(finding, since, 40000); // state changed: reset
	assert.equal(since, 0);
	since = R.noneSince(none, since, 90000); // reads none again: a fresh 60 s
	assert.equal(since, 90000);
	assert.equal(j(R.holdNoMembership(none, since, 100000, R.NONE_GRACE_MS)).text, 'Checking RLN…');
});

test('one timing line for the free membership', () => {
	const note = R.waitNote(S(M(DELEGATING), ACTX(), 420));
	assert.ok(note.includes('usually a few minutes, sometimes much longer'));
	for (const f of ['../rln.js', '../net.js', '../Main.qml']) {
		const t = readFileSync(new URL(f, import.meta.url), 'utf8');
		assert.ok(!/about (5|15) minutes/.test(t), f);
	}
});

test('wait note: Send says what the badge says', () => {
	assert.equal(R.waitNote(S(ACT(), ACTX())), null); // active: delivery's own reason, if any
	assert.equal(R.waitNote(S(ACT(), j(R.unreachableRow('timeout')))), null); // unknown: don't guess
	assert.equal(R.waitNote(j(R.summary(null, 0))), null);
	assert.ok(R.waitNote(S(M(DELEGATING), ACTX(), 420)).includes('finding an allocator'));
	assert.ok(R.waitNote(S(M(DELEGATING), ACTX(), 420)).includes('(7 min so far)'));
	assert.ok(R.waitNote(S(M(DELEGATING), ACTX(), 420)).includes('saved'));
	assert.ok(R.waitNote(S(M(funding()), ACTX())).includes('account below'));
	assert.ok(R.waitNote(S(ACT(), M('{"state":"unknown"}', 10))).includes('no RLN membership'));
	assert.ok(R.waitNote(S(M('{"state":"failed"}'), ACTX())).includes("couldn't get"));
});

test('no em dashes in anything shown', () => {
	const shown = readFileSync(new URL('../rln.js', import.meta.url), 'utf8').split('\n').filter((l) => !l.trim().startsWith('//'));
	assert.ok(!shown.join('\n').includes('—'));
});
