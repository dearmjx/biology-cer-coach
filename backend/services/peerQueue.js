/**
 * Atomic SQLite Rolling FIFO Peer-Matching Queue with Deadlock Prevention:
 * - Timeout Release: unlock 'locked' items older than 180s (3 min)
 * - Pull Lock: oldest 'waiting' where author_id != currentStudentId
 * - Idempotent Lock: if reviewer already holds an active lock for this question, return it
 * - Last Finisher (15s): fallback to review_count = 1 (never self-review)
 * - Serves Draft 2 (falling back to Draft 1 if kept_as_is) for clean sequential peer review
 */
export function createPeerQueueService(db, { staleLockMs = 180_000 } = {}) {
  const releaseStaleLocks = db.prepare(`
    UPDATE peer_queue
    SET status = 'waiting', reviewer_id = NULL, locked_at = NULL
    WHERE status = 'locked' AND (? - locked_at) > ?
  `);

  const enqueueStmt = db.prepare(`
    INSERT OR IGNORE INTO peer_queue (session_id, author_id, question_id, status, enqueued_at, review_count)
    VALUES (?, ?, ?, 'waiting', ?, 0)
  `);

  const findExistingLockStmt = db.prepare(`
    SELECT pq.*, s.draft_1, s.draft_2, s.draft2_action
    FROM peer_queue pq
    JOIN sessions s ON pq.session_id = s.session_id
    WHERE pq.question_id = ? AND pq.status = 'locked' AND pq.reviewer_id = ?
    LIMIT 1
  `);

  const findWaitingStmt = db.prepare(`
    SELECT pq.*, s.draft_1, s.draft_2, s.draft2_action
    FROM peer_queue pq
    JOIN sessions s ON pq.session_id = s.session_id
    WHERE pq.question_id = ? AND pq.status = 'waiting' AND pq.author_id != ?
    ORDER BY pq.enqueued_at ASC LIMIT 1
  `);

  const findFallbackStmt = db.prepare(`
    SELECT pq.*, s.draft_1, s.draft_2, s.draft2_action
    FROM peer_queue pq
    JOIN sessions s ON pq.session_id = s.session_id
    WHERE pq.question_id = ? AND pq.status = 'completed' AND pq.review_count = 1
      AND pq.author_id != ? AND (pq.reviewer_id IS NULL OR pq.reviewer_id != ?)
    ORDER BY pq.enqueued_at ASC LIMIT 1
  `);

  const lockStmt = db.prepare(`
    UPDATE peer_queue SET status = 'locked', reviewer_id = ?, locked_at = ?
    WHERE queue_id = ?
  `);

  const getQueueByIdStmt = db.prepare(`
    SELECT * FROM peer_queue WHERE queue_id = ?
  `);

  const completeQueueStmt = db.prepare(`
    UPDATE peer_queue
    SET status = 'completed', review_count = review_count + 1, locked_at = NULL
    WHERE queue_id = ?
  `);

  const updateAuthorSessionStmt = db.prepare(`
    UPDATE sessions
    SET critique_received = ?, critique_source = 'peer_human', updated_at = CURRENT_TIMESTAMP
    WHERE session_id = ? AND (critique_source = 'pending' OR critique_source = 'ai_peer_sim')
  `);

  const updateReviewerSessionStmt = db.prepare(`
    UPDATE sessions
    SET peer_target_session_id = ?, critique_given = ?, current_step = CASE WHEN current_step < 3 THEN 3 ELSE current_step END,
        updated_at = CURRENT_TIMESTAMP
    WHERE session_id = ?
  `);

  const statsStmt = db.prepare(`
    SELECT status, COUNT(*) AS count FROM peer_queue WHERE question_id = ? GROUP BY status
  `);

  function formatItem(row, isFallback) {
    const reviewDraft = (row.draft_2 && row.draft_2.trim().length > 0) ? row.draft_2 : row.draft_1;
    return {
      queue_id: row.queue_id,
      session_id: row.session_id,
      draft_1: row.draft_1,
      draft_2: reviewDraft,
      draft2_action: row.draft2_action || 'kept_as_is',
      is_fallback: isFallback,
      anonymous_alias: `เพื่อนนิรนาม #${String(row.queue_id).padStart(2, '0')}`,
    };
  }

  return {
    enqueue(sessionId, authorId, questionId, now = Date.now()) {
      enqueueStmt.run(sessionId, authorId, questionId, now);
    },

    releaseStale(now = Date.now()) {
      return releaseStaleLocks.run(now, staleLockMs).changes;
    },

    pullAndLock: db.transaction((questionId, reviewerId, allowFallback = false, now = Date.now()) => {
      releaseStaleLocks.run(now, staleLockMs);

      const existing = findExistingLockStmt.get(questionId, reviewerId);
      if (existing) {
        return formatItem(existing, existing.review_count >= 1);
      }

      let row = findWaitingStmt.get(questionId, reviewerId);
      let isFallback = false;
      if (!row && allowFallback) {
        row = findFallbackStmt.get(questionId, reviewerId, reviewerId);
        isFallback = Boolean(row);
      }
      if (!row) return null;

      lockStmt.run(reviewerId, now, row.queue_id);
      return formatItem(row, isFallback);
    }),

    completeReview: db.transaction((queueId, reviewerId, reviewerSessionId, critiquePayload) => {
      const row = getQueueByIdStmt.get(queueId);
      if (!row) throw new Error('QUEUE_ITEM_NOT_FOUND');
      if (row.author_id === reviewerId) throw new Error('SELF_REVIEW_FORBIDDEN');
      if (row.status === 'locked' && row.reviewer_id !== reviewerId) {
        throw new Error('LOCK_HELD_BY_ANOTHER_REVIEWER');
      }

      const serialized = JSON.stringify({
        ...critiquePayload,
        source: 'peer_human',
        submitted_at: new Date().toISOString(),
      });

      completeQueueStmt.run(queueId);
      updateAuthorSessionStmt.run(serialized, row.session_id);
      updateReviewerSessionStmt.run(row.session_id, serialized, reviewerSessionId);

      return { targetSessionId: row.session_id, reviewCount: row.review_count + 1 };
    }),

    getStats(questionId) {
      const rows = statsStmt.all(questionId);
      const summary = { waiting: 0, locked: 0, completed: 0 };
      for (const r of rows) summary[r.status] = r.count;
      return summary;
    },
  };
}
