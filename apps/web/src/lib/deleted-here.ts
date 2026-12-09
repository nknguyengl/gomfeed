// Workspaces this tab is deleting. The hub sends `workspace.deleted` on commit, before the delete
// call answers, so the tab that asked must not also announce it as news from someone else.
const deletingHere = new Set<string>();

export function markDeletingHere(ws: string): void {
  deletingHere.add(ws);
}

export function unmarkDeletingHere(ws: string): void {
  deletingHere.delete(ws);
}

export function isDeletingHere(ws: string): boolean {
  return deletingHere.has(ws);
}
