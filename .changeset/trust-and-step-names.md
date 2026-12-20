---
"yamori": patch
"yamori-vscode": patch
---

The map's boxes no longer say "fresh", "mixed" or "stale". A box whose code changed after the map last read it says "code changed" and when (the time today, "yesterday", or the day), and a box the map has read shows nothing. A change mark now goes once the map reads that version of the file, even if the file changed again while no local agent was watching, so old marks no longer stay on the map for days. The local agent no longer copies an example sentence from its instructions when it names a step. Steps already named that way are named again, and a move question quoting those words is withdrawn.
