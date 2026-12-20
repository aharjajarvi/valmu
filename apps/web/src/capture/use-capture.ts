// The state of one capture text, shared by the capture line and the command palette (spec § 6
// "Command palette": quick capture shares the line; task T-012). It finds the target workspace
// from the capture prefix, reads that workspace's data, and resolves the line with the shared core
// at one instant; `send` posts the same text, choices and instant with the chips as `expect`, so
// the server saves exactly what the chips show or refuses (C3).
import { useRouterState } from '@tanstack/react-router';
import type { CaptureChoices, CaptureData, CaptureFields, ResolvedCapture, Task } from '@valmu/schema';
import { useCallback, useMemo } from 'react';
import { type CaptureWorkspace, useCaptureData, useCaptureSubmit, useCaptureWorkspaces } from './data.ts';
import { containerOfPath, resolveLine, siteOfPath, targetOf } from './model.ts';

export interface CaptureModel {
  /** The workspace the capture goes to. */
  workspace: CaptureWorkspace;
  /** The capture prefix of another workspace at the start of the text, or null. */
  prefix: string | null;
  /** The text without the prefix: what the parser reads and the server receives. */
  rest: string;
  data: CaptureData | undefined;
  /** Null while the text is empty or the data is loading. */
  resolved: ResolvedCapture | null;
  now: Date;
  /** The project or area of the open page, when the capture stays in the active workspace. */
  defaultContainerId: string | null;
  /**
   * T-037 O6: the site of the open site page, when the capture stays in the active workspace and
   * the feature `sites` is on there; null otherwise.
   */
  defaultSiteId: string | null;
}

export function useCaptureModel(text: string, choices: CaptureChoices, now: Date): CaptureModel {
  const workspaces = useCaptureWorkspaces();
  const pathname = useRouterState({ select: (s) => s.location.pathname });
  const target = targetOf(text, workspaces);
  const workspace = target.workspace ?? (workspaces[0] as CaptureWorkspace);
  const data = useCaptureData(workspace.id, workspace.features);
  const defaultContainerId = workspace.active ? containerOfPath(pathname) : null;
  const defaultSiteId = workspace.active && workspace.features.includes('sites') ? siteOfPath(pathname) : null;
  const resolved = useMemo(
    () => (data && target.rest.trim() !== '' ? resolveLine(target.rest, workspace, data, now, choices, defaultContainerId, defaultSiteId) : null),
    [data, target.rest, workspace, now, choices, defaultContainerId, defaultSiteId],
  );
  return { workspace, prefix: target.prefix, rest: target.rest, data, resolved, now, defaultContainerId, defaultSiteId };
}

export interface SendLine {
  rest: string;
  choices: CaptureChoices;
  fields: CaptureFields;
}

/** Posts lines to the model's workspace, with the model's instant, default container and (T-037 O6) default site. */
export function useSendCapture(): (model: Pick<CaptureModel, 'workspace' | 'now' | 'defaultContainerId' | 'defaultSiteId'>, lines: readonly SendLine[]) => Promise<Task[]> {
  const submit = useCaptureSubmit();
  return useCallback(
    (model, lines) =>
      submit(model.workspace.id, {
        now: model.now.toISOString(),
        defaultContainerId: model.defaultContainerId,
        defaultSiteId: model.defaultSiteId,
        lines: lines.map((l) => ({ text: l.rest, choices: l.choices, expect: l.fields })),
      }),
    [submit],
  );
}
