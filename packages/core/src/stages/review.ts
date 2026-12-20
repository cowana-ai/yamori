// Stage-level review: the founder's queue of behavior changes. Reading the
// queue is pure SQLite; deciding moves the review baseline forward so the next
// change of the same step is shown against what the founder last accepted.

const MAX_WHY = 2000;

function reviewQueue(db: any, workflowId: any) {
  const names = new Map(db.stages(workflowId).map((stage: any) => [stage.id, stage.name]));
  return db.changes(workflowId, { status: 'pending' }).map((change: any) => ({ ...change, stage_name: names.get(change.stage_id) || change.stage_id }));
}

// What changed since the founder last looked: every change detected after
// reviewed_at (or everything, if never reviewed), newest last.
function whatChanged(db: any, workflowId: any, { sinceReview = true }: any = {}) {
  const workflow = db.workflow(workflowId);
  if (!workflow) throw new Error(`No workflow "${workflowId}".`);
  const since = sinceReview ? workflow.reviewed_at || undefined : undefined;
  const names = new Map(db.stages(workflowId).map((stage: any) => [stage.id, stage.name]));
  const changes = db.changes(workflowId, since ? { since } : {});
  return {
    workflow: workflowId, reviewedAt: workflow.reviewed_at || null, baseSha: workflow.base_sha || null,
    pending: changes.filter((change: any) => change.status === 'pending').length,
    // Came in with commits and not marked seen yet: nothing to decide.
    landed: changes.filter((change: any) => change.status === 'landed').length,
    staleStages: db.staleStages(workflowId).map((row: any) => names.get(row.id) || row.id),
    changes: changes.map((change: any) => ({ id: change.id, stage: change.stage_id, stageName: names.get(change.stage_id) || change.stage_id, at: change.at, summary: change.summary, status: change.status, ...(change.why ? { why: change.why } : {}), files: change.detail?.files || [], range: [change.base_sha, change.head_sha] }))
  };
}

function decide(db: any, changeId: any, status: any, why = '', { headSha }: any = {}) {
  return db.transaction(() => {
    const change = db.change(changeId);
    if (!change) throw new Error('That change is no longer in the review queue.');
    if (change.status !== 'pending') throw new Error('That change was already ' + change.status + '.');
    const decided = db.decideChange(changeId, status, String(why || '').trim().slice(0, MAX_WHY));
    // The code is what it is either way: the next comparison starts here.
    for (const step of change.detail?.steps || []) db.setSnapshot(change.workflow_id, step.file, step.symbol, step.after || null);
    let reviewed = false;
    if (!db.pendingCount(change.workflow_id)) { markReviewed(db, change.workflow_id, headSha); reviewed = true; }
    return { ...decided, reviewed };
  });
}

// A change that came in with commits (landed.ts): it leaves the queue with who made it.
// The code is what it is: the next comparison starts here, as after a decision. With
// nothing left pending, the part's baseline moves to the commit checked out.
function land(db: any, changeId: any, commits: any, { headSha, why = '' }: any = {}) {
  return db.transaction(() => {
    const change = db.change(changeId);
    if (!change || change.status !== 'pending') return undefined;
    const landed = db.landChange(changeId, { why, commits });
    for (const step of change.detail?.steps || []) db.setSnapshot(change.workflow_id, step.file, step.symbol, step.after || null);
    if (!db.pendingCount(change.workflow_id) && headSha) db.run('UPDATE workflows SET base_sha = ? WHERE id = ?', headSha, change.workflow_id);
    return landed;
  });
}

// You have seen what came in: with nothing pending either, the part counts as reviewed.
function markSeen(db: any, workflowId?: any, stageId?: any) {
  return db.transaction(() => {
    const parts = workflowId ? [workflowId] : db.workflows().map((workflow: any) => workflow.id);
    let count = 0;
    for (const part of parts) {
      const seen = db.markSeen(part, stageId);
      count += seen;
      if (seen && !db.pendingCount(part) && !db.landedCount(part)) db.markReviewed(part);
    }
    return count;
  });
}

function markReviewed(db: any, workflowId: any, headSha: any) {
  db.markReviewed(workflowId);
  if (headSha) db.run('UPDATE workflows SET base_sha = ? WHERE id = ?', headSha, workflowId);
}

export { reviewQueue, whatChanged, decide, land, markSeen, markReviewed, MAX_WHY };
