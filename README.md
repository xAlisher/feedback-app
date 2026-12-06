# feedback_ui

The Basecamp **Feedback app**: send feedback on Basecamp from inside Basecamp. Two forms, a quick
report (title, topic, message) and a short questionnaire. Built with the Logos design system;
responsive at 390 / 700 / 1280.

Each response is sealed by **feedback_core** (anonymous `crypto_box_seal` to the Feedback Desk) and
published over **Logos Messaging**. The sender stays anonymous; only the Desk can open a response.

## Privacy

No contact details are collected. Asking for them would make anyone who mentions their feedback a
target for a fake "support desk" scam, so the field was removed end to end (feedback-bc#21). Both
forms carry:

- a privacy + anti-scam note: *"Your feedback goes to our private Discord channel, visible to the
  Logos team. If you're reporting a bug, include your OS, Basecamp and app/module versions. Please
  don't include any personal data. We'll never DM you about your feedback."*
- an opt-in checkbox, **unchecked by default** ("I'm OK if this feedback is discussed in a public
  channel") — a flag for the team only; every response still goes to the same private Discord channel
  either way, and nothing is sent anywhere else automatically.

No environment is auto-attached: the user types any OS / Basecamp / app / module versions into the
message when they're reporting a bug (the note asks for it). Nothing identifying is ever collected:
no hostname, username, IP, node ID, keys, wallet addresses or file paths. The only field the app adds
is its own version, so feedback ties to a release.

After a submit the confirmation shows a short random **reference code** (e.g. `FB-7K3Q`), included in
the Desk's channel message so the team can quote it when reposting — never asked for, not derived from
any user, device or node identifier, and the anti-scam note on the confirmation says the team will
never ask for it.

Part of a pair:
- **feedback-app** (this repo): the QML UI (`feedback_ui`).
- **feedback_core**: the C++ crypto core it depends on.

The always-on collector (Feedback Desk) and the design spec live in `xAlisher/feedback-bc`.

## Network

The app publishes on the **Logos Messaging testnet** (logos.test, cluster 2). It picks the node config
for the installed `delivery_module` (`net.js`, #24):

- **delivery_module 0.4 and later** (Testnet v0.4, Basecamp 0.4.x): the plain `logos.test` preset,
  which carries the redeployed v0.4 fleet. RLN stays on: `rln_module` gets the node a membership from
  the network's allocator by itself (no wallet; usually a few minutes, sometimes much longer, the first time). Until then a send is
  refused or fails; the app says so in plain words, keeps the feedback saved and retries it.
- **delivery_module 0.3.x**: the preset name left empty and the network spelled out, since 0.3 turns
  its RLN send gate on for the preset *name* `logos.test`.

A pure-QML app can't read `delivery_module/manifest.json` under the 0.4 sandbox, so the app asks the
module instead: `getLocalMixPeerRecord` exists only from 0.4 on and answers "Context not initialized"
before `createNode`, while a 0.3 host has no such method. After `createNode` the node info ids confirm
it (0.4 renamed `MyENR`/`MyPeerId` to `ENR`/`PeerId`).

Basecamp shares one delivery node between apps, and the first app to create it sets its config. If
another app already started it, Feedback reads the node's cluster (from its ENR) and tells the user to
restart Basecamp and open Feedback first when that node is on another network (and, on delivery 0.3,
when it is RLN-gated without a membership). A response counts as sent only when delivery confirms it
(`messagePropagated` / `messageSent`); anything unconfirmed stays queued or is shown as unconfirmed.

If the user restarts and another app still starts messaging first (for example once Basecamp
starts delivery at launch, logos-co/logos-basecamp#275), Feedback notices: each Basecamp run creates a
node with a fresh peer id, so being blocked again on a *different* node means the restart didn't help.
The banner then stops advising a restart and says what would let Feedback send. (#6)

### RLN status by the send area (0.2.3)

On delivery_module 0.4 a send needs this Basecamp's RLN memberships (the Messaging/relay registry and
the Mix registry). The node gets them by itself: it looks for an allocator that grants one for free
(usually a few minutes, sometimes much longer), and if none does, it registers one itself once its own LEZ
account holds the funds. Above Send, a line shows where that stands, with the same rules and words
as the RLN Membership app (`rln_ui`):

| Badge | Means |
|---|---|
| RLN ✓ | Both memberships are active (or the node runs no Mix and the relay one is). |
| Finding an allocator (N min) | The node is asking the network for a free membership; N is how long this app has seen it trying. |
| Getting a membership | Registering, or waiting for the chain to confirm. |
| Needs funds | No allocator granted one: the amount in TestToken and the account to fund (copyable, as the LEZ wallet takes it). |
| RLN refused / No membership / RLN starting / Can't check RLN | The node gave up, has none and isn't getting one, is starting RLN, or couldn't be asked. |

Under the badge, one line per registry gives the node's reason ("Messaging: …", "Mix: …"). The node
provisions its registries one after another, so right after the relay membership lands Mix reads "no
membership" for a poll or two; the line says "Checking RLN…" until "No membership" has held for 60 s.
When the free route failed (needs funds, or still looking after a failed try), a short hint follows
the node's reason, picked from that reason: free membership already used, the allocator didn't answer
in time, still looking for one, or anything else. Same wording as `rln_ui` and `receiver_ui`. A
response that can't go yet says the same thing (the wait note follows the badge); sending itself is
unchanged: delivery decides, the response stays saved and retries.

Strictly read-only: it calls `delivery_module.rlnState` (already polled) and
`rln_module.get_membership_state(registry, identifier)` with the registries the node names, never
`register`/`ensure_membership`, never a wallet. It reads only on delivery 0.4 once Feedback's node is
up, so it never brings up messaging or loads `rln_module` by itself (delivery 0.4 depends on it,
which is why `rln_module` isn't a dependency of this app). It never parses the free-text `detail`;
a top-up is shown only from the `payer`/`required` fields. The parser is `rln.js`, a port of
`rln_ui`'s `RlnStatus.cpp` (a9d6a1e).

The call is `logos.callModuleAsync` (95 s deadline; `get_membership_state` may take 90 s), every 10 s,
one at a time, so the view never blocks. This is an interim that keeps the app's current shape (QML
calling core modules). The proper home for it, and for the connect/seal/send flow, is a
`"backend": "module"` backend (see Notes).

### Release check

On a Basecamp release that mentions autostart, restoring open apps, or delivery bring-up: launch with
Chat installed, open nothing, and call `delivery_module.getConnectionStatus`. "Module not connected" or
"Context not initialized" means nobody owns the node at launch, so "open Feedback first" still works.
If a node already exists at launch, the loop guard above shows the fallback; consider changing the
first-time text too.

## Tests

`node --test test/` checks the network logic in `net.js` against values captured from live probes, and
the RLN parser in `rln.js` (`test/rln.test.mjs`: every case of `rln_ui`'s parser tests, real Testnet v0.4
answers in `test/fixtures/`, plus the badge summary and the wait note).

## Dependencies

- `feedback_core` (sealing)
- `delivery_module` (Logos Messaging)

## Deep link

Opens via the `feedback.open` intent carrying `{ topic }`, so the home "Share Feedback" tile (and
other apps) can open the app with a topic preselected.

## Files

- `Main.qml` — the view
- `net.js` — network config, node detection and send state (no Qt APIs; tested in `test/`)
- `rln.js`: RLN membership status: the two answers into rows, the badge and the wait note (no Qt APIs; tested in `test/`)
- `metadata.json` / `manifest.json` — the `ui_qml` module descriptor (`pluginType: qml`)
- `feedback.png` — tile icon

## Notes

Today the UI talks to core modules directly from QML (`logos.callModule`, and `logos.callModuleAsync`
for the RLN read). Basecamp 0.4 is moving apps to a `"backend": "module"` backend (a view with that
backend gets no `callModule` at all). A planned follow-up moves
the connect/seal/send orchestration into `feedback_core` and exposes a single `submitFeedback()` to
QML, so the UI only calls its own backend. Tracked with the rest of the Feedback work in
logos-co/ecosystem#273.
