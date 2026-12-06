---
id: errors/comment-thread-already-sent
title: Comment thread already sent (comment_thread_already_sent)
summary: The thread is part of a run that has not finished.
audience: operator
tags: [error, documents, comment_thread_already_sent]
appliesTo: ">=0.10.0"
---

# Comment thread already sent

`comment_thread_already_sent` (HTTP 409). A thread is sent to an agent once at a time. Wait for the run to end (the agent replies on the thread), or stop the run with `stop_run` and send again. Find the run with `list_runs` (trigger `comment`).

A thread on one of a document's inputs that was already brought into that document (`inputThreadIds`) is refused with this code too: it is a thread of the document now, so send that thread instead. See the help article `input-comments` (Comments on a document's inputs).

See [Documents](../documents.md).
