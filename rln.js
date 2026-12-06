.pragma library
// RLN membership status for feedback_ui: what the send area's RLN line shows, worked out from the
// two answers the node gives. No Qt APIs in here (tested in test/rln.test.mjs).
//  - delivery_module.rlnState(): the node's RLN bring-up and the registries it uses;
//  - rln_module.get_membership_state(registry, identifier): the membership, or the provisioning
//    step while the node is still getting one (logos-rln-module docs/wire-binding.md).
//
// A port of the RLN Membership app's parser (xAlisher rln_ui 0.4.0, src/RlnStatus.cpp at a9d6a1e),
// same rules and the same words, so both apps say the same thing. Read-only: nothing here sends,
// registers or funds. A top-up is read only from the step's own fields (payer, required, price,
// fee_reserve, balance), never from the free-text `detail` sentence.

// Row kinds.
var ACTIVE = "active"            // a live membership
var AUTOMATIC = "automatic"      // the node is getting one by itself
var TOPUP = "topup"              // waiting for the payer to be funded
var REFUSED = "refused"          // the node gave up, or it failed
var NOT_STARTED = "notStarted"   // RLN isn't up (or no node yet)
var UNKNOWN = "unknown"          // an answer this app can't read

var MESSAGING = "messaging"      // the relay registry (rlnState registryId / rlnIdentifier)
var MIX = "mix"                  // the Mix registry (mixRegistryId / mixRlnIdentifier)

var TOKEN_DECIMALS = 9           // 1 TestToken = 10^9 base units (the LEZ wallet app's scale)

function _isDigits(s) { return typeof s === "string" && /^[0-9]+$/.test(s) }
function _stripLeadingZeros(s) { var i = 0; while (i < s.length - 1 && s.charAt(i) === "0") i++; return s.slice(i) }
function _str(o, k) { var v = o ? o[k] : undefined; return typeof v === "string" ? v : "" }
function _int(o, k, dflt) { var v = o ? o[k] : undefined; return typeof v === "number" && isFinite(v) ? Math.trunc(v) : dflt }
function _isObj(v) { return v !== null && typeof v === "object" && !Array.isArray(v) }
function row(kind, title, detail) { return { kind: kind, title: title, detail: detail } }

function epochLabel(sec) {
    if (sec <= 0) return ""
    return sec % 60 === 0 ? (sec / 60) + " min" : sec + " s"
}
// Whole minutes and hours; callers only ask for a minute or more.
function durationLabel(sec) {
    if (sec < 3600) return Math.floor(sec / 60) + " min"
    return Math.floor(sec / 3600) + " h " + Math.floor((sec % 3600) / 60) + " min"
}

// ---- units, sums, addresses (exact string arithmetic: amounts go past 2^53) ----
function tokensFromBaseUnits(baseUnits) {
    if (!_isDigits(baseUnits)) return ""
    var digits = _stripLeadingZeros(baseUnits)
    while (digits.length <= TOKEN_DECIMALS) digits = "0" + digits
    var whole = digits.slice(0, digits.length - TOKEN_DECIMALS)
    var frac = digits.slice(digits.length - TOKEN_DECIMALS).replace(/0+$/, "")
    return frac ? whole + "." + frac : whole
}
function addDecimal(a, b) {
    if (!_isDigits(a) || !_isDigits(b)) return ""
    var out = "", carry = 0
    for (var i = a.length - 1, j = b.length - 1; i >= 0 || j >= 0 || carry; i--, j--) {
        var sum = (i >= 0 ? a.charCodeAt(i) - 48 : 0) + (j >= 0 ? b.charCodeAt(j) - 48 : 0) + carry
        out = String(sum % 10) + out
        carry = Math.floor(sum / 10)
    }
    return _stripLeadingZeros(out)
}
function isHex64(s) { return typeof s === "string" && /^[0-9a-fA-F]{64}$/.test(s) }
// Base58 (Bitcoin alphabet) of the 32 bytes: how the LEZ wallet shows and takes account ids.
function base58FromHex64(hex) {
    if (!isHex64(hex)) return ""
    var A = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz"
    var bytes = []
    for (var k = 0; k < 64; k += 2) bytes.push(parseInt(hex.substr(k, 2), 16))
    var zeros = 0
    while (zeros < bytes.length && bytes[zeros] === 0) zeros++
    var b58 = []   // little-endian base-58 digits
    for (var i = zeros; i < bytes.length; i++) {
        var carry = bytes[i]
        for (var j = 0; j < b58.length; j++) {
            carry += 256 * b58[j]
            b58[j] = carry % 58
            carry = Math.floor(carry / 58)
        }
        while (carry > 0) { b58.push(carry % 58); carry = Math.floor(carry / 58) }
    }
    var out = ""
    for (var z = 0; z < zeros; z++) out += "1"
    for (var d = b58.length - 1; d >= 0; d--) out += A.charAt(b58[d])
    return out
}

// ---- rlnState ----
// rlnState's value as an object (it may come as JSON text). {} when unreadable.
function stateObject(v) {
    if (typeof v === "string") { try { v = JSON.parse(v) } catch (e) { return {} } }
    return _isObj(v) ? v : {}
}
// The registry/identifier pair for `which`, from rlnState. Empty registryId when the node names none.
function scopeFor(rlnState, which) {
    var mix = which === MIX
    return {
        registryId: _str(rlnState, mix ? "mixRegistryId" : "registryId"),
        rlnIdentifier: _str(rlnState, mix ? "mixRlnIdentifier" : "rlnIdentifier"),
        epochSizeSec: _int(rlnState, mix ? "mixEpochSizeSec" : "epochSizeSec", 0)
    }
}

// The row when the membership can't be asked for yet; null when it should be asked for.
// nodeCreated: false when there is no delivery node yet. This app reads only; it never creates one
// to read RLN (Feedback's own bring-up creates its node, as it always has).
function rowBeforeQuery(rlnState, which, nodeCreated) {
    var notStarted = "Not started"
    if (!nodeCreated)
        return row(NOT_STARTED, notStarted, "Messaging isn't running yet. Open an app that uses it (Feedback, Booth, Chat).")
    var state = _str(rlnState, "state"), message = _str(rlnState, "message")
    if (state === "Disabled") {
        var off = row(NOT_STARTED, notStarted, "The messaging node runs without RLN on this network, so there is no membership to get.")
        off.rlnOff = true
        return off
    }
    if (state === "Initializing")
        return row(NOT_STARTED, notStarted, "RLN is starting up.")
    if (state === "Failed")
        return row(NOT_STARTED, notStarted, message ? "RLN failed to start: " + message : "RLN failed to start.")
    if (state !== "Ready")
        return row(UNKNOWN, "Unknown", "The node reports an RLN state this app doesn't know: \"" + state + "\".")
    var s = scopeFor(rlnState, which)
    if (!s.registryId || !s.rlnIdentifier) {
        var r = row(NOT_STARTED, notStarted, which === MIX ? "This node doesn't use Mix." : "The node names no registry to join.")
        r.noRegistry = true
        return r
    }
    return null
}

// ---- the hint under a fallback reason ----
// provisioning.fallback_reason is free text (rln_module has no reason code yet: logos-rln-module#7),
// so it is matched case-insensitively, in this order (a reason can contain more than one of them).
// Shared wording with rln_ui and receiver_ui; only "other" mentions a restart, and never as a promise.
var HINTS = [
    { cls: "credential_used", any: ["credential already used"],
      text: "This node already used its free membership. Top up to register." },
    { cls: "timeout", any: ["timeout", "timed out", "no answer within"],
      text: "The allocator didn't answer in time, and it may have used up this node's free membership already. Top up to register now." },
    { cls: "not_found", any: ["no allocator yet", "not joined", "no allocator found", "failed to lookup", "dial failed"],
      text: "Still looking for an allocator. It retries every minute. You can also top up to register now." }
]
var HINT_OTHER = { cls: "other", text: "Top up to register now. Restarting Basecamp and opening an app that sends messages tries the allocator again." }
// "<text> <hint>", with a full stop between them when the node's reason doesn't end a sentence.
function _withHint(text, hint) {
    if (!hint) return text
    if (!text) return hint
    return text + (/[.!?]$/.test(text) ? " " : ". ") + hint
}
function fallbackHint(reason) {
    var r = (typeof reason === "string" ? reason : "").toLowerCase()
    for (var i = 0; i < HINTS.length; i++)
        for (var k = 0; k < HINTS[i].any.length; k++)
            if (r.indexOf(HINTS[i].any[k]) >= 0) return { cls: HINTS[i].cls, text: HINTS[i].text }
    return { cls: HINT_OTHER.cls, text: HINT_OTHER.text }
}

function _topUpRow(p) {
    var payer = _str(p, "payer").toLowerCase()
    var required = _str(p, "required"), price = _str(p, "price"), feeReserve = _str(p, "fee_reserve")
    var hasBalance = p.hasOwnProperty("balance")
    var balance = _str(p, "balance")
    // An address and an amount only when both are exactly what the step promises: a 32-byte account
    // and a whole number of base units. Anything else would put a guess where someone sends money.
    if (!isHex64(payer) || !_isDigits(required) || (hasBalance && !_isDigits(balance)))
        return row(UNKNOWN, "Can't read the top-up request",
                   "The node asked for funds, but its answer is missing the account or the amount. Nothing to send yet.")
    var requiredTokens = tokensFromBaseUnits(required)
    var r = row(TOPUP, "Needs a top-up", "Send " + requiredTokens + " TestToken to this account to register.")
    r.payer = payer
    r.payerAddress = base58FromHex64(payer)
    r.required = required
    r.requiredTokens = requiredTokens
    if (_isDigits(price) && _isDigits(feeReserve))
        r.breakdown = tokensFromBaseUnits(price) + " TestToken for the membership plus " + tokensFromBaseUnits(feeReserve) + " TestToken kept for fees."
    if (hasBalance) r.balanceTokens = tokensFromBaseUnits(balance)
    var why = _str(p, "fallback_reason")
    if (why) r.note = "Why not free: " + why
    r.hint = fallbackHint(why).text   // an empty reason still gets the "other" hint
    return r
}

function _provisioningRow(p, tryingForSec) {
    var step = _str(p, "step"), detail = _str(p, "detail"), why = _str(p, "fallback_reason")
    var title = "Getting one automatically"
    if (step === "awaiting_funding") return _topUpRow(p)
    var r
    if (step === "delegating") {
        var d = "Looking for an allocator that grants one for free."
        if (tryingForSec >= 60) d += " Trying for at least " + durationLabel(tryingForSec) + "."
        r = row(AUTOMATIC, title, d)
    } else if (step === "waiting_for_wallet") {
        r = row(AUTOMATIC, title, "Setting up the account that pays for it.")
    } else if (step === "registering") {
        r = row(AUTOMATIC, title, "Registering it on the chain.")
    } else if (step === "done") {
        r = row(AUTOMATIC, title, "Registered. Waiting for the chain to confirm it.")
    } else if (step === "refused") {
        // shown as the node's reason, never parsed
        var reason = detail || why
        return row(REFUSED, "Refused", reason || "The node stopped trying and gave no reason.")
    } else {
        return row(UNKNOWN, "Unknown step", "The node reports a step this app doesn't know: \"" + step + "\".")
    }
    r.step = step
    if (why) r.note = "Last try: " + why
    // still delegating after a failed try: say what that try means (no reason yet: no hint)
    if (why && step === "delegating") r.hint = fallbackHint(why).text
    return r
}

// The row for a get_membership_state answer (its JSON text). epochSizeSec (from rlnState) labels the
// rate; tryingForSec is how long this app has seen the node looking for an allocator (0 = unknown).
function rowFromMembership(answer, epochSizeSec, tryingForSec) {
    var o
    try { o = JSON.parse(String(answer)) } catch (e) { o = null }
    if (!_isObj(o)) return row(UNKNOWN, "Unknown", "Couldn't read the node's answer.")
    // tstr methods carry errors in-band: {"error":{"class","kind",…}}; switch on class.
    if (_isObj(o.error)) {
        if (_str(o.error, "class") === "not_ready") return row(NOT_STARTED, "Not started", "RLN is starting up.")
        var kind = _str(o.error, "kind")
        return row(UNKNOWN, "Unknown", "Couldn't read the membership (" + (kind || _str(o.error, "class")) + ").")
    }
    var state = _str(o, "state")
    if (state === "active") {
        var leaf = _int(o, "leaf_index", -1), rate = _int(o, "rate_limit", 0)
        var parts = []
        if (leaf >= 0) parts.push("Leaf " + leaf)
        if (rate > 0) {
            var epoch = epochLabel(epochSizeSec)
            parts.push(epoch ? "up to " + rate + " messages per epoch (" + epoch + ")" : "up to " + rate + " messages per epoch")
        }
        var a = row(ACTIVE, "Active", parts.length ? parts.join(", ") + "." : "This node can send.")
        if (leaf >= 0) a.leafIndex = leaf
        if (rate > 0) a.rateLimit = rate
        return a
    }
    if (state === "pending") {
        var pr = row(AUTOMATIC, "Getting one automatically", "Registration sent. Waiting for the chain to confirm it.")
        pr.step = "pending"
        return pr
    }
    if (state === "failed") {
        var fr = _str(o, "failed_reason")
        return row(REFUSED, "Registration failed", fr || "The node gave no reason.")
    }
    if (state === "expired" || state === "erased") {
        var expired = state === "expired", why = _str(o, "failed_reason")
        var d = expired ? "This membership has expired." : "This membership was removed."
        if (why) d += " Reason: " + why
        return row(REFUSED, expired ? "Expired" : "Removed", d)
    }
    if (state === "unknown") {
        if (_isObj(o.provisioning)) return _provisioningRow(o.provisioning, tryingForSec)
        return row(NOT_STARTED, "No membership", "The node has none for this registry and isn't getting one.")
    }
    return row(UNKNOWN, "Unknown", "The node reports a membership state this app doesn't know: \"" + state + "\".")
}

// Both rows wait for funds from the same payer: {payer, payerAddress, totalTokens, balanceTokens?}; null otherwise.
function sharedTopUp(messaging, mix) {
    if (!messaging || !mix || messaging.kind !== TOPUP || mix.kind !== TOPUP) return null
    if (messaging.payer !== mix.payer) return null
    var total = addDecimal(messaging.required, mix.required)
    if (!total) return null
    var s = { payer: messaging.payer, payerAddress: messaging.payerAddress, totalTokens: tokensFromBaseUnits(total) }
    if (messaging.balanceTokens !== undefined) s.balanceTokens = messaging.balanceTokens
    return s
}

// The bridge's answer to callModuleAsync("rln_module", "get_membership_state", …), as JSON text.
// -> {answer: <membership JSON text>} or {error: <why the call failed>}.
// get_membership_state returns a string, which the bridge serialises as a JSON string literal; a call
// that failed comes back as {"error": "<text>", …} (timeout, module not reachable, refused).
function membershipAnswer(payload) {
    var v
    try { v = JSON.parse(String(payload)) } catch (e) { return { error: "unreadable answer" } }
    if (typeof v === "string") return { answer: v }
    if (_isObj(v)) {
        if (typeof v.error === "string" && v.error) return { error: v.error + (typeof v.message === "string" && v.message ? " (" + v.message + ")" : "") }
        // a LogosResult-style wrapper
        if ("success" in v || "value" in v) {
            if (v.success === false) return { error: String(v.error || "call failed") }
            if (typeof v.value === "string") return { answer: v.value }
            if (_isObj(v.value)) return { answer: JSON.stringify(v.value) }
        }
        return { answer: JSON.stringify(v) }   // a bare membership object
    }
    return { error: "unreadable answer" }
}
function unreachableRow(why) {
    return row(UNKNOWN, "Can't check", "Couldn't reach the RLN module: " + why)
}

// ---- the one line Feedback shows by the send area ----
// rows: {messaging, mix} (null until the first read finished). tryingForSec: how long this app has
// seen either row looking for an allocator. -> {kind, text, tone, lines[], topUps[]}
//   kind  : the row kind that decides it ("checking" before the first read; "off" = nothing to show)
//   text  : the badge: "RLN ✓" | "Finding an allocator (N min)" | "Getting a membership" | "Needs funds"
//           | "RLN refused" | "No membership" | "RLN starting" | "Can't check RLN" | "Checking RLN…"
//   tone  : "success" | "warning" | "error" | "neutral"
//   lines : what to say under it, per registry ("Messaging: …", "Mix: …"), with the reference wording
//   topUps: [{amountTokens, payerAddress, payer, balanceTokens?}] to show with a copy button
var NAMES = { messaging: "Messaging", mix: "Mix" }
var RANK = { topup: 0, refused: 1, automatic: 2, notStarted: 3, unknown: 4, active: 5 }
function summary(rows, tryingForSec) {
    if (!rows || !rows.messaging || !rows.mix) return { kind: "checking", text: "Checking RLN…", tone: "neutral", lines: [], topUps: [] }
    var all = [{ key: MESSAGING, r: rows.messaging }, { key: MIX, r: rows.mix }]
    // Network without RLN (delivery 0.3, or a preset that turns it off): nothing to show.
    if (all.every(function (x) { return x.r.rlnOff === true })) return { kind: "off", text: "", tone: "neutral", lines: [], topUps: [] }
    // A node that doesn't run Mix: the Messaging row alone decides.
    var used = all.filter(function (x) { return !x.r.noRegistry })
    if (used.length === 0) used = all
    var worst = used[0]
    for (var i = 1; i < used.length; i++) if (RANK[used[i].r.kind] < RANK[worst.r.kind]) worst = used[i]
    var kind = worst.r.kind
    var hit = used.filter(function (x) { return x.r.kind === kind })
    var lines = hit.map(function (x) { return NAMES[x.key] + ": " + _withHint(x.r.detail + (x.r.note ? " " + x.r.note : ""), x.r.hint) })
    var s = { kind: kind, text: "", tone: "neutral", lines: lines, topUps: [] }
    if (kind === ACTIVE) { s.text = "RLN ✓"; s.tone = "success"; s.lines = [] }
    else if (kind === AUTOMATIC) {
        var delegating = hit.some(function (x) { return x.r.step === "delegating" })
        s.tone = "warning"
        if (delegating && tryingForSec >= 60) s.elapsed = durationLabel(tryingForSec)
        s.text = delegating ? "Finding an allocator" + (s.elapsed ? " (" + s.elapsed + ")" : "") : "Getting a membership"
        s.step = delegating ? "delegating" : (hit[0].r.step || "")
    } else if (kind === TOPUP) {
        s.text = "Needs funds"; s.tone = "error"
        var shared = sharedTopUp(rows.messaging, rows.mix)
        if (shared) s.topUps = [{ amountTokens: shared.totalTokens, payerAddress: shared.payerAddress, payer: shared.payer, balanceTokens: shared.balanceTokens }]
        else s.topUps = hit.map(function (x) { return { amountTokens: x.r.requiredTokens, payerAddress: x.r.payerAddress, payer: x.r.payer, balanceTokens: x.r.balanceTokens } })
        // the amount and account are shown with a copy button; keep the "why not free" notes, hint after
        s.lines = hit.map(function (x) { return NAMES[x.key] + ": " + _withHint(x.r.note || "", x.r.hint) })
    } else if (kind === REFUSED) { s.text = "RLN refused"; s.tone = "error" }
    else if (kind === NOT_STARTED) {
        var none = hit.some(function (x) { return x.r.title === "No membership" })
        s.text = none ? "No membership" : "RLN starting"
        s.tone = none ? "error" : "warning"
    } else { s.text = "Can't check RLN"; s.tone = "neutral" }
    return s
}

// The node provisions its registries one after another: right after the relay membership lands,
// Mix reads "unknown" with no provisioning for a poll or two before its own allocator search starts
// (seen 2026-12-06, Basecamp 0.4.1 + rln_module 0.20.0). So a summary that would newly say
// "No membership" says "Checking RLN…" until it has held for graceMs (from sinceMs, when this app
// first got it); a membership that stays missing then shows as such.
var NONE_GRACE_MS = 60000
// When the line first would have said "No membership": kept while it still would, reset (0) as soon
// as the state changes, so a later "No membership" gets a fresh grace.
function noneSince(s, prevSinceMs, nowMs) {
    if (!s || s.text !== "No membership") return 0
    return prevSinceMs > 0 ? prevSinceMs : nowMs
}
function holdNoMembership(s, sinceMs, nowMs, graceMs) {
    if (!s || s.text !== "No membership" || nowMs - sinceMs >= graceMs) return s
    return { kind: "checking", text: "Checking RLN…", tone: "neutral", topUps: [],
             lines: s.lines.map(function (l) { return l.split(":")[0] + ": Waiting to see whether the node starts getting one." }) }
}

// What a saved, unsent response says while RLN isn't ready (null = RLN doesn't explain the wait;
// fall back to delivery's own refusal). Matches the line above, so Send and the badge agree.
function waitNote(s) {
    if (!s) return null
    var saved = " Your feedback is saved and will send by itself."
    if (s.kind === AUTOMATIC && s.step === "delegating")
        return "Messaging is finding an allocator to grant this Basecamp a free RLN membership" + (s.elapsed ? " (" + s.elapsed + " so far)" : "") + ", usually a few minutes, sometimes much longer." + saved
    if (s.kind === AUTOMATIC) return "Messaging is getting this Basecamp its RLN membership." + saved
    if (s.kind === TOPUP) return "No allocator granted a free RLN membership, so this Basecamp registers one itself once the account below holds the funds. Your feedback is saved and will send after that."
    if (s.kind === REFUSED) return "Messaging couldn't get an RLN membership, so it can't send yet. Your feedback is saved."
    if (s.kind === NOT_STARTED) return s.text === "No membership" ? "This Basecamp has no RLN membership, so messaging can't send yet. Your feedback is saved." : "RLN is starting up." + saved
    return null
}
