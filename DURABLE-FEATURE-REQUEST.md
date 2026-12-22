# Feature request: start a native Durable turn with an external executor

## Problem

A terminal user wants stock Pi to run its model and tools on their machine, in their working directory, while a browser user participates in the same native Roam conversation. Local execution is a hard requirement. Roam should accept both users' prompts but run only one turn at a time in that conversation.

Today, a normal input starts Durable's built-in generation. A passive write can put the CLI's prompt in the transcript, but it does not mark the conversation busy. In the [isolated probe](test/native-session.test.ts), a browser follow-up started a Roam model turn while the CLI's simulated work was still pending. By the time the server rejects an out-of-date transcript write, local tools may already have run.

## Requested behavior

Let a caller submit a prompt to Durable's **existing conversation queue** and specify that an external client will execute the turn. If an existing supported API can do this, use or document that API instead of adding another one.

1. **Admit.** Queue the prompt using normal conversation admission. When the prompt is placed, mark the turn active in the same commit and identify it to the external executor. The CLI must not start its model or tools before that point.
2. **Execute and record.** The CLI runs stock Pi locally and writes progress and final transcript entries under the admitted turn's identity. Durable accepts writes only from the current executor for that turn. Roam displays them through its native transcript.
3. **Finish or recover.** Completion commits the final entries and lets Durable advance its normal queue. An abort or disconnect must have a defined recovery path so queued work is not stranded and late writes from the old executor are rejected. Losing the response to a commit must not be interpreted as a rollback or trigger automatic replay of local tools.

Durable owns admission, run identity, transcript commits, and queue advancement. Roam should expose the operation over Chord and use ordinary Chord method results for commits. This does not require a separate Chord queue, a UI-only lock, or a new acknowledgment protocol. API names and the mechanics of executor ownership and recovery are open for review.

The proposed first scheduling policy is to let the active turn finish on its current runtime, then run each queued prompt where it originated: CLI prompts run locally, and browser prompts run on Roam. Verify that supported APIs can express this before committing to it. Start with follow-ups at turn boundaries. Steering or stopping a turn from the other runtime is out of scope until there is a control path that targets the right turn.

## Acceptance checks

- A first CLI prompt can create a native Roam session and start an externally executed turn without invoking a Roam model or tool for that turn.
- Test with two identities. While the CLI user runs a gated local tool, a browser participant can watch the output and send human chat without starting another agent turn. Their browser prompt stays queued, then runs on Roam against the committed transcript when the CLI finishes. Verify correct author attribution, queue order, at most one active turn, and that each runtime uses only its own tools. Verify that a Viewer cannot prompt and that disconnecting a reader does not interrupt the active turn.
- If the browser already has an active turn, the CLI prompt waits in the same queue and does not start local execution early.
- If the CLI disconnects, recovery lets the queue proceed, rejects late writes from the abandoned turn, and does not rerun its local tools.
