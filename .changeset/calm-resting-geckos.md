---
"yamori-vscode": patch
---

**Lighter on the battery.** While every gecko on the map is resting, the map draws them 10 times a second instead of 60: they look the same, and VS Code and the browser map use far less CPU. A gecko at work is drawn every frame again at once, and a hidden map draws nothing.
