# Pi Remote Session

The launcher uses stock Roam to create the session. This worker facet supplies the missing client operation: import a turn that stock Pi already ran locally, without starting Roam's model or replaying its tools. It checks access and rejects stale writes, then returns the normal Chord result after the native Durable commit.

The plugin does not reserve a place in Roam's turn queue. Wait until the CLI exits before prompting in Roam. If Roam starts a competing turn or advances the conversation, an append returns a conflict without saving the batch. The CLI also watches Roam's existing conversation feed to abort an overlapping local turn before it tries to save. See the [launcher README](../README.md#why-roam-needs-a-plugin) for the distinction between transcript import and turn coordination.
