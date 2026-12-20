---
"yamori": patch
"yamori-vscode": patch
---

**Changes that came in with commits no longer wait for your review.** After a pull, a merge or a branch switch, the map's update used to put every stage whose behaviour changed into the review queue, so teammates' merged work showed as "21 changes pending" with Approve all and Reject all. Only edits not committed yet wait for a decision now. A change whose code was already committed when the map read it shows as **came in**: a quiet ⎇ mark on its part and stage, a sheet in the stage with what it does, who made the commits and the pull requests merged with them ("Came in with 13 commits by Dana Reyes 12, Sam Ortiz 1 · #39, #40"), and one line on top, "2 parts changed since you last looked", with **Mark all seen**. Changes already waiting from an earlier pull move there when the map opens. Edits committed after they were recorded are still kept for you ("Committed in abc1234"). Git reads only, no AI; agents' tools count only real pending changes.
