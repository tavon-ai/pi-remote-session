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

## Acceptance checks

- A first CLI prompt can create a native Roam session and start an externally executed turn without invoking a Roam model or tool for that turn.
- While the CLI is running a local tool, a second user can send a normal browser follow-up. It stays queued, then runs against the committed transcript when the CLI finishes.
- If the browser already has an active turn, the CLI prompt waits in the same queue and does not start local execution early.
- If the CLI disconnects, recovery lets the queue proceed, rejects late writes from the abandoned turn, and does not rerun its local tools.
