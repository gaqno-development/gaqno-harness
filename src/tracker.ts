export interface TrackerIssue {
  key: string;
  summary: string;
  status: string;
  type: string;
  category: string;
  created?: string;
  updated?: string;
  duedate?: string;
}

export interface Tracker {
  id: string;
  configured(): { ok: boolean; detail: string };
  getIssue(key: string): Promise<TrackerIssue>;
  listEpicChildren(epicKey: string): Promise<TrackerIssue[]>;
  listMyInProgressEpics(): Promise<TrackerIssue[]>;
  transition(issueKey: string, statusName: string): Promise<void>;
  comment(issueKey: string, text: string): Promise<void>;
}
