# Blockers and review notes

## 1. Local execution cannot yet reserve the native Roam run queue

**Reproduced:** the CLI can wait for its first prompt to create a native Roam session, then run its turn locally. In the queue probe, submitting a user message as a Durable `write` committed it and made it visible in `AgentConversation.view`, but did not make the conversation busy. Even after the conversation parked a Durable task on a signal, a normal follow-up from a second client started a Roam model run. The signal was still deliverable after Roam answered, proving that the parked task had not finished first.

This is not a storage or live-view problem. Durable's input admission checks the active generation in `pi.live.run`, not whether the conversation owns an arbitrary task. The public submission variants inspected were `input` (native generation), `write` (no generation), and `continue` (native generation without a new prompt). `Conversation.commit()` and task signals are useful primitives, but the tested calls do not give stock `pi` ownership of a native run. Generation hooks inspected operate within an existing generation; none of those hooks is a verified way to claim a run from outside.

**Feature request for Durable/Roam:** [Start a native Durable turn with an external executor](DURABLE-FEATURE-REQUEST.md). Durable would admit the turn in its existing queue; Roam would expose the operation over Chord. If a supported delegation API already exists, use or document it instead.

Do not treat access roles, fake assistant replies, raw writes to `pi.live.run`, or a second queue/lock as implementation substitutes. The sequential pilot uses a separate worker facet. Its import ownership checks restrict transcript writes; they do not reserve the native generation slot. The CLI can stop its agent when it detects a competing Roam run, but local tools may already have run before the notification arrives.

## 2. Reconnect and non-owner sign-in are not supported

The pilot signs in as the Pi owner over an SSH tunnel to Roam's loopback listener. The public HTTPS proxy remains private. The launcher does not use browser credentials or offer HTTPS client sign-in for other participants.

**Review gate:** drop the link during a commit and determine what Chord reports and what the native conversation shows after reconnect. Do not equate loss of the response with a rolled-back commit, or add an acknowledgment protocol. Successful writes already return the ordinary Chord method result after the Durable commit.

## Verification

- The isolated parked-task probe reproduced blocker 1 against Pi Roam 1.10.0. The first-prompt and passive-write tests ran against npm Pi Roam 1.11.0.
- A live-server smoke test ran stock Pi through the launcher over SSH. The CLI reported a committed save and created no local transcript. The server's existing web access controls were unchanged.
