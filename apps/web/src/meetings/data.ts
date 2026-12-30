// Data of meetings, meeting series, the agenda backlog and decisions in the client (task T-017; spec
// UC5). Meetings are the optional feature `meetings`: every query is off while the feature is off in
// the active workspace, so no request reaches a route that answers `feature-disabled`. Reads go
// through TanStack Query with keys of the active workspace (`workspaceQueryKey`, T-033) and refetch
// on the change events of the meeting entities; writes go through `apiFetch` and then refetch at once.
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  type AgendaOutcome,
  type AgendaTopic,
  ApiErrorBody,
  type Decision,
  DecisionResponse,
  type Meeting,
  MeetingDetailResponse,
  MeetingResponse,
  MeetingsOnDateResponse,
  type MeetingSeries,
  SeriesDetailResponse,
  SeriesListResponse,
  SeriesResponse,
  TopicResponse,
} from '@valmu/schema';
import { useCallback, useMemo } from 'react';
import { apiFetch } from '../api.ts';
import { ApiFailure } from '../containers/data.ts';
import { useLiveRefresh } from '../live-refresh.ts';
import { useActiveWorkspace, useActiveWorkspaceId } from '../workspace/active.ts';
import { workspacePath, workspaceQueryKey } from '../workspace/api.ts';

/** The change-event entities of the meeting screens (a topic's project name and an action item's task show there too). */
export const MEETING_ENTITIES = ['meeting_series', 'meeting', 'agenda_topic', 'agenda_topic_outcome', 'decision', 'container', 'task'] as const;

async function request(method: string, path: string, body?: unknown): Promise<unknown> {
  const init: RequestInit = { method };
  if (body !== undefined) {
    init.body = JSON.stringify(body);
    init.headers = { 'content-type': 'application/json' };
  }
  const res = await apiFetch(path, init);
  const json: unknown = await res.json().catch(() => undefined);
  if (!res.ok) {
    const parsed = ApiErrorBody.safeParse(json);
    throw new ApiFailure(res.status, parsed.success ? parsed.data.error : 'unknown');
  }
  return json;
}

/** Whether the feature `meetings` is on in the active workspace: every meeting control, tab, palette entry and shortcut follows it. */
export function useMeetingsEnabled(): boolean {
  return useActiveWorkspace().settings.features.includes('meetings');
}

function useMeetingQuery<T>(key: readonly unknown[], path: string | null, parse: (json: unknown) => T) {
  const workspaceId = useActiveWorkspaceId();
  const on = useMeetingsEnabled();
  const query = useQuery({
    queryKey: workspaceQueryKey(workspaceId, ...key),
    queryFn: async () => parse(await request('GET', workspacePath(workspaceId, `/meetings${path ?? ''}`))),
    enabled: on && path !== null,
  });
  useLiveRefresh(MEETING_ENTITIES, () => {
    if (on && path !== null) void query.refetch();
  });
  return { data: on ? query.data : undefined, isError: query.isError, enabled: on };
}

/** The live series of the active workspace, by name, with their backlog counts and newest meeting. */
export function useSeriesList() {
  const { data, isError, enabled } = useMeetingQuery(['meeting-series'], '/series', (json) => SeriesListResponse.parse(json).series);
  return { series: data, isError, enabled };
}

/** One series with its backlog and its meetings, newest first. */
export function useSeries(seriesId: string) {
  return useMeetingQuery(['meeting-series', seriesId], `/series/${encodeURIComponent(seriesId)}`, (json) => SeriesDetailResponse.parse(json));
}

/** One meeting with its agenda and decisions (also one in the trash). */
export function useMeeting(meetingId: string) {
  return useMeetingQuery(['meeting', meetingId], `/meetings/${encodeURIComponent(meetingId)}`, (json) => MeetingDetailResponse.parse(json));
}

/** The meetings held on a date (the journal page, UC14). */
export function useMeetingsOn(date: string) {
  return useMeetingQuery(['meetings-on', date], `/on/${encodeURIComponent(date)}`, (json) => MeetingsOnDateResponse.parse(json).meetings);
}

type Row = { id: string; version: number };

export interface MeetingWrites {
  createSeries(body: { name: string; cadence?: string | null; defaultAttendeeIds?: string[] }): Promise<MeetingSeries>;
  updateSeries(series: Row, patch: { name?: string; cadence?: string | null; defaultLocation?: string | null; defaultAttendeeIds?: string[] }): Promise<MeetingSeries>;
  deleteSeries(series: Row): Promise<MeetingSeries>;
  createTopic(body: { seriesId: string; text: string; containerId?: string | null }): Promise<AgendaTopic>;
  updateTopic(topic: Row, patch: { text?: string; containerId?: string | null }): Promise<AgendaTopic>;
  moveTopic(topic: Row, afterId: string | null): Promise<AgendaTopic>;
  deleteTopic(topic: Row): Promise<AgendaTopic>;
  /** T-020: without `seriesId`, a single meeting with a title, linked (`containerId`) or standalone (`folderId`). */
  createMeeting(body: { seriesId?: string; date?: string; title?: string; containerId?: string | null; folderId?: string | null }): Promise<Meeting>;
  updateMeeting(
    meeting: Row,
    patch: { title?: string; date?: string; containerId?: string | null; folderId?: string | null; attendeeIds?: string[]; guestNames?: string[]; location?: string | null; bodyMd?: string },
    merge?: boolean,
  ): Promise<Meeting>;
  /** T-066 "Add to People": the free-text attendee becomes a new person, in one action. */
  guestToPerson(meeting: Row, name: string): Promise<Meeting>;
  deleteMeeting(meeting: Row): Promise<Meeting>;
  fetchMeeting(meetingId: string): Promise<Meeting>;
  setOutcome(meetingId: string, topicId: string, outcome: AgendaOutcome | null): Promise<MeetingDetailResponse>;
  createDecision(body: { meetingId: string; text: string; containerId?: string | null }): Promise<Decision>;
  deleteDecision(decision: Row): Promise<Decision>;
}

/** The writes of the meeting screens, against the active workspace. Each refetches the meeting queries after it. */
export function useMeetingWrites(): MeetingWrites {
  const workspaceId = useActiveWorkspaceId();
  const client = useQueryClient();
  const write = useCallback(
    async (method: string, path: string, body?: unknown): Promise<unknown> => {
      try {
        return await request(method, workspacePath(workspaceId, `/meetings${path}`), body);
      } finally {
        await Promise.all(['meeting-series', 'meeting', 'meetings-on', 'backlinks', 'entries'].map((key) => client.invalidateQueries({ queryKey: workspaceQueryKey(workspaceId, key) })));
      }
    },
    [workspaceId, client],
  );
  return useMemo(() => {
    const series = async (p: Promise<unknown>) => SeriesResponse.parse(await p).series;
    const topic = async (p: Promise<unknown>) => TopicResponse.parse(await p).topic;
    const meeting = async (p: Promise<unknown>) => MeetingResponse.parse(await p).meeting;
    const decision = async (p: Promise<unknown>) => DecisionResponse.parse(await p).decision;
    return {
      createSeries: (body) => series(write('POST', '/series', body)),
      updateSeries: (s, patch) => series(write('PATCH', `/series/${s.id}`, { expectedVersion: s.version, ...patch })),
      deleteSeries: (s) => series(write('DELETE', `/series/${s.id}`, { expectedVersion: s.version })),
      createTopic: (body) => topic(write('POST', '/topics', body)),
      updateTopic: (t, patch) => topic(write('PATCH', `/topics/${t.id}`, { expectedVersion: t.version, ...patch })),
      moveTopic: (t, afterId) => topic(write('POST', `/topics/${t.id}/move`, { expectedVersion: t.version, afterId })),
      deleteTopic: (t) => topic(write('DELETE', `/topics/${t.id}`, { expectedVersion: t.version })),
      createMeeting: (body) => meeting(write('POST', '/meetings', body)),
      updateMeeting: (m, patch, merge) => meeting(write('PATCH', `/meetings/${m.id}`, { expectedVersion: m.version, ...patch, ...(merge === undefined ? {} : { merge }) })),
      guestToPerson: (m, name) => meeting(write('POST', `/meetings/${m.id}/guest-to-person`, { expectedVersion: m.version, name })),
      deleteMeeting: (m) => meeting(write('DELETE', `/meetings/${m.id}`, { expectedVersion: m.version })),
      fetchMeeting: async (id) => MeetingDetailResponse.parse(await request('GET', workspacePath(workspaceId, `/meetings/meetings/${encodeURIComponent(id)}`))).meeting,
      setOutcome: async (meetingId, topicId, outcome) => MeetingDetailResponse.parse(await write('PUT', `/meetings/${meetingId}/outcomes/${topicId}`, { outcome })),
      createDecision: (body) => decision(write('POST', '/decisions', body)),
      deleteDecision: (d) => decision(write('DELETE', `/decisions/${d.id}`, { expectedVersion: d.version })),
    };
  }, [write, workspaceId]);
}
