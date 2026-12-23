import { addNote } from './add-note.ts';
import { explainFile } from './explain-file.ts';
import { find } from './find.ts';
import { getStage } from './get-stage.ts';
import { listStages } from './list-stages.ts';
import { pastSessions } from './past-sessions.ts';
import { proposeChange } from './propose-change.ts';
import { reviewWorktree } from './review-worktree.ts';
import { taskBrief } from './task-brief.ts';
import { whatChanged } from './what-changed.ts';

// The lean profile, in the order tools/list shows them.
export const LEAN = [
  explainFile,
  find,
  listStages,
  getStage,
  whatChanged,
  addNote,
  proposeChange,
  pastSessions,
  taskBrief,
  reviewWorktree,
];
