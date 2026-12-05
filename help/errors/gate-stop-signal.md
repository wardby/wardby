---
id: errors/gate-stop-signal
title: Something stops the close (gate_stop_signal)
summary: doc_accept_gate was refused because the document has a stop signal the gate kind checks for: changed input, a failed run, requested changes or open threads. The cause names which.
audience: operator
tags: [error, gates, agent levels, doc_accept_gate, gate_stop_signal, input changed, run failed]
appliesTo: ">=0.12.0"
---

# gate_stop_signal

`gate_stop_signal` (HTTP 409). A person should look before this gate closes. The cause names the check that found something:

| Cause                  | Meaning                                                                   |
| ---------------------- | ------------------------------------------------------------------------- |
| `no_input_changed`     | The document's inputs were edited after it was published (Input changed). |
| `no_run_failed`        | The set's latest run failed (Run failed).                                 |
| `no_changes_requested` | A reviewer requested changes on the current version.                      |
| `no_open_threads`      | The document has open comment threads.                                    |

Clear the cause (publish a new version, resolve the threads, resume the stage) or let a person decide. A gate kind's `closeRequires` can list fewer checks than the default five.

Related: [Agent levels and gate tiers](../agent-levels-and-gate-tiers.md) · [Flags and Resume stage](../resume-stage.md)
