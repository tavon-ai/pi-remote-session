# Blockers and review notes

## 1. Local execution cannot yet reserve the native Roam run queue

**Reproduced:** a signed-in client publishes an entry to a native conversation through Chord, and a second client sees it in `AgentConversation.view`. Even when the same conversation owns a native Durable task sleeping on a signal, a second client's normal follow-up starts a Roam model run. The signal was still deliverable after Roam answered, proving that the local-work task had not finished first.

This is not a storage or live-view problem. Durable's input admission checks the active generation in `pi.live.run`, not whether the conversation owns an arbitrary task. The public submission variants inspected were `input` (native generation), `write` (no generation), and `continue` (native generation without a new prompt). `Conversation.commit()` and task signals are useful primitives, but the tested calls do not give stock `pi` ownership of a native run. Generation hooks inspected operate within an existing generation; none of those hooks is a verified way to claim a run from outside.

**Review question for Roam/Durable:** Is there a supported external execution slot or a way for a plugin to supply the executor for a particular input in the native queue? If not, the minimum missing behavior is one atomic native admission that reserves the conversation for an external run, followed by progress/final writes owned by that run and normal queue draining once it ends. An interrupted or superseded run must not accept stale writes. Review what happens to queued input after a disconnect before defining the API.

Do not treat access roles, fake assistant replies, raw writes to `pi.live.run`, or a second queue/lock as implementation substitutes. The sequential pilot uses a separate worker facet. Its import ownership checks restrict transcript writes; they do not reserve the native generation slot.

## 2. Reconnect and non-owner sign-in are not supported

The pilot signs in as the Pi owner over an SSH tunnel to Roam's loopback listener. The public HTTPS proxy remains private. The launcher does not use browser credentials or offer HTTPS client sign-in for other participants.

**Review gate:** drop the link during a commit and determine what Chord reports and what the native conversation shows after reconnect. Do not equate loss of the response with a rolled-back commit, or add an acknowledgment protocol. Successful writes already return the ordinary Chord method result after the Durable commit.

## Evidence on exe.dev

- VM build: Pi Roam 1.10.0, installed build `202612211633`, bundled Node 26.15.1. The repository also tests locally against npm Pi Roam 1.11.0.
- Ran `test/native-session.test.ts` on the VM against the installed package in an isolated `testServer` using its fake provider. It reproduced blocker 1. The temporary source was removed afterwards.
- The default Roam service and its health timer remained active; the default loopback endpoint returned HTTP 200 after the probe. That isolated probe did not change the default Pi. The later pilot installed `tavon.remote-session` on the default Pi and ran stock Pi from a local pseudo-terminal over SSH. The CLI reported a committed save and created no local transcript. Unauthenticated public HTTPS still returned 401.
