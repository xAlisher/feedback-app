.pragma library
// Asking the Feedback Desk's own RLN membership allocator for this Basecamp's Messaging membership.
// The Desk host runs membership_allocation_module, gated by the auth vector "feedback-pow": this
// Basecamp's feedback_core (>= 0.2.0) does a short proof of work over the request, the Desk checks it
// at its own price and caps, then pays for the registration on LEZ. The ask goes through
// rln_module.register_membership (delegated, discover off, the Desk's allocator named), the call
// gamekit makes for its players. No Qt APIs in here (tested in test/gift.test.mjs).
//
// Contract notes (G7): the allocator below is pinned, never read from a message or an intent; the
// requester side only chooses what the allocator then checks (G1). register_membership from a UI app
// works on rln_module 0.20.x but the RLN docs route UI apps through the intent rln.membership.ensure
// with a `gifter` once a provider exists; move there then (restriction "deferred to 0.5").

var ALLOCATOR = {
    peerId: "16Uiu2HAm8joneAQcg39oXopPvNpNPDdYdcWTu3YUdmqHKWBMa8xi",
    // Public route: the router must forward TCP 9101 to the Desk host (see the allocator runbook).
    multiaddr: "/dns4/sneg-logos.duckdns.org/tcp/9101",
    authType: "feedback-pow",
    authProvider: "feedback_core",
    bits: 20,          // the Desk's price; asking with fewer bits is refused there
    rateLimit: "100"   // the Desk pays for at most this rate (its maxRateLimit)
}

function _isObj(v) { return v !== null && typeof v === "object" && !Array.isArray(v) }
function _parse(t) { try { var o = JSON.parse(String(t)); return _isObj(o) ? o : null } catch (e) { return null } }

// Provisioning steps during which the node is already getting a membership: never ask on top.
var BUSY_STEPS = ["delegating", "waiting_for_wallet", "registering"]

// Whether to offer the Desk's membership, from get_membership_state's answer (JSON text).
// Only when the answer is readable and says there is no live membership and nothing in flight:
// failed, expired, erased, or unknown with no busy provisioning step. Never on pending, active,
// grace_period, an in-band error or an unreadable answer (G2, G8: no guess shown as a fact).
function canAsk(answer) {
    var o = _parse(answer)
    if (!o || _isObj(o.error)) return false
    var state = typeof o.state === "string" ? o.state : ""
    if (["failed", "expired", "erased"].indexOf(state) >= 0) return true
    if (state !== "unknown") return false
    var p = _isObj(o.provisioning) ? o.provisioning : null
    return !(p && BUSY_STEPS.indexOf(p.step) >= 0)
}

// rln_module.register_membership's options_json: the RegistryOptions array (string values only).
function registerOptions(a) {
    a = a || ALLOCATOR
    var pairs = [
        ["delegated", "true"],
        ["discover", "false"],
        ["allocator_peer_id", a.peerId],
        ["allocator_multiaddr", a.multiaddr],
        ["rate_limit", a.rateLimit],
        ["auth_type", a.authType],
        ["auth_provider", a.authProvider],
        ["auth_args", JSON.stringify({ bits: a.bits, audience: a.peerId })]
    ]
    var out = []
    for (var i = 0; i < pairs.length; i++) out.push({ key: pairs[i][0], value: pairs[i][1] })
    return JSON.stringify(out)
}

// What the ask came to, from register_membership's or a later get_membership_state's answer.
// -> {state: "active"|"pending"|"failed"|"unknown", reason: <the allocator's or module's own words, or "">}
function outcome(answer) {
    var o = _parse(answer)
    if (!o) return { state: "unknown", reason: "" }
    if (_isObj(o.error)) return { state: "failed", reason: String(o.error.message || o.error.kind || "") }
    var s = typeof o.state === "string" ? o.state : ""
    if (s === "active" || s === "grace_period") return { state: "active", reason: "" }
    if (s === "pending") return { state: "pending", reason: "" }
    if (s === "failed") {
        var r = typeof o.failed_reason === "string" ? o.failed_reason : ""
        return { state: "failed", reason: r.replace(/^allocation_failed:\s*/, "") }
    }
    return { state: "unknown", reason: "" }
}
