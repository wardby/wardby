---
id: errors/input-thread-target-unsupported
title: Input comments can't go to a design (input_thread_target_unsupported)
summary: Comments from a document's inputs are brought in as text threads, which only a text document takes; a design refuses them.
audience: operator
tags: [error, documents, designs, input comments, inputThreadIds, input_thread_target_unsupported]
appliesTo: ">=0.12.0"
---

# Input comments can't go to a design

`input_thread_target_unsupported` (HTTP 400). Sending a comment from one of a document's inputs starts a new thread on that document, anchored on text. A design's threads are pins on board elements, so a design takes no thread brought in from an input. Nothing was created.

Comment on the design directly (pin the element the input's comment is about), or send the comment from a text document built on the same input. See [Comments on a document's inputs](../input-comments.md).
