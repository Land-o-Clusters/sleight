// Grade only the independent observation. File contents and server submissions
// are checked separately, and a saved failure stays a failure.
export function endGrade(task, evidence) {
  if (task === 'cc-new-tab-safari' || task === 'cc-new-tab-firefox') {
    if (!evidence || evidence === 'unobserved') return 'CC_TABS_UNOBSERVED';
    return evidence.departure === true && evidence.arrival === true || 'CC_TABS_NOT_RETAINED';
  }
  if (task !== 'textedit-edit' && task !== 'finder-rename') return true;
  if (!evidence || evidence === 'unobserved') return 'WORLD_WINDOW_UNOBSERVED';
  if (task === 'finder-rename') return evidence === 'retained' || 'WORLD_WINDOW_NOT_RETAINED';
  return evidence === 'closed' || 'WORLD_DOCUMENT_NOT_CLOSED';
}
