---
"yamori": patch
"yamori-vscode": patch
---

**The local agent works on battery while the battery is at 50% or more.** It used to wait for AC power at any charge, so a laptop at 94% logged "local agent waits: on battery" every minute. Now it waits on battery only below 50%, or when it can't read the charge. It waits in Low Power Mode on battery or on AC (macOS's Low Power Mode, or a low-power profile on Linux). The map's agent settings and canvas-note status say what holds it, such as "Waiting · on battery at 42% (runs from 50%)" or "Waiting · Low Power Mode is on", not always "Waiting for AC power".
