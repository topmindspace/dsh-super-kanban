// Promote one lesson, never a generic memory hit. The receipt is checked
// again at copy time, even if a restore preserved every revision stamp.
function suggestHandoffLesson(project, rows, scoped, task) {
  if (task.status === "done") return null;
  const allowed = handoffLineGuard(task);
  const memories = rows.filter(row => {
    if (row.kind !== "lesson" || !row.source || row.source.taskId === task.id) return false;
    const source = scoped.get(row.source.taskId);
    if (!source || !lessonReceipt(source)?.at || !projectContextTitle(source)) return false;
    return lessonFieldSafe(source.title, handoffLineGuard(source)) && lessonFieldSafe(source.title, allowed);
  });
  if (!memories.length) return null;
  // Filter before ranking so same-card notes and unrelated decisions
  // cannot use up all the places in the short list.
  const [match] = projectMemoryRecommendations({ ...project, memories }, [...scoped.values()], [task]);
  if (!match) return null;
  const source = scoped.get(match.row.source.taskId);
  return { row: match.row, reason: match.reason, source: source.title, acceptedAt: lessonReceipt(source).at };
}

// The editable draft can suppress a duplicate but never supply a match.
// A decision with the same wording is still a separate manual choice.
function handoffLessonChoices({ rows, suggestion }, draft, picked) {
  if (!suggestion) return { rows };
  const key = lessonFingerprint(suggestion.row.text);
  const same = row => row.kind === "lesson" && lessonFingerprint(row.text) === key;
  if (!picked?.lesson && (lessonFingerprint(draft).includes(key) || picked?.items.some(same))) return { rows };
  return { suggestion, rows: rows.filter(row => !same(row)) };
}
