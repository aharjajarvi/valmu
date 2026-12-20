// "One task per line" (spec § 3: "pasting several lines into the capture line offers 'one task per
// line', each line parsed for tokens"; task T-012 C4). The dialog lists every pasted line with its
// chips; one confirmation creates them all in one request and one transaction. A line that the
// chips mark as unresolved, or lines that name different workspaces by their capture prefix,
// create nothing until fixed.
import type { CaptureChoices, Task } from '@valmu/schema';
import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { Button } from '../components/ui/button.tsx';
import { Dialog } from '../components/ui/dialog.tsx';
import { useI18n } from '../i18n/context.tsx';
import { errorMessage } from '../tasks/TaskEditor.tsx';
import { CaptureChips, useProblemText } from './Chips.tsx';
import { type CaptureWorkspace, useCaptureData, useCaptureWorkspaces, useCreateSiteFromCapture, useCreateTagFromCapture, useNow } from './data.ts';
import { chooseFor, resolveLine, targetOf } from './model.ts';
import { useCaptureModel, useSendCapture } from './use-capture.ts';

export function PasteDialog({ lines, onClose, onCreated }: { lines: readonly string[]; onClose(): void; onCreated(count: number): void }) {
  const { t } = useI18n();
  const titleId = useId();
  const workspaces = useCaptureWorkspaces();
  const now = useNow();
  // The page's default project and the instant: the same as a single capture's.
  const base = useCaptureModel('', {}, now);
  const send = useSendCapture();
  const problemText = useProblemText();
  const [choices, setChoices] = useState<CaptureChoices[]>(() => lines.map(() => ({})));
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const targets = useMemo(() => lines.map((line) => targetOf(line, workspaces)), [lines, workspaces]);
  const ids = new Set(targets.map((x) => x.workspace?.id));
  const mixed = ids.size > 1;
  const workspace: CaptureWorkspace = targets[0]?.workspace ?? (workspaces[0] as CaptureWorkspace);
  const data = useCaptureData(workspace.id, workspace.features);
  const defaultContainerId = workspace.active ? base.defaultContainerId : null;
  // T-037 O6: the site of the open site page, like the project of a project page.
  const defaultSiteId = workspace.active && workspace.features.includes('sites') ? base.defaultSiteId : null;
  const createSite = useCreateSiteFromCapture(workspace.id);
  const createTag = useCreateTagFromCapture(workspace.id);
  // T-019: "create tag xyz" of a line's unknown `%xyz`; every line that names it then resolves to it.
  const onCreateTag = (name: string) =>
    void createTag(name).then((failed) => {
      setError(failed ? t(failed) : null);
    });
  // T-012 O7: "create site xyz" of a line's unknown `+xyz`; every line that names it then resolves to it.
  const onCreateSite = (name: string) =>
    void createSite(name).then((failed) => {
      setError(failed ? t(failed) : null);
    });
  const resolved = useMemo(
    () => (data ? targets.map((x, i) => resolveLine(x.rest, workspace, data, now, choices[i] ?? {}, defaultContainerId, defaultSiteId)) : null),
    [data, targets, workspace, now, choices, defaultContainerId, defaultSiteId],
  );
  const blocked = mixed || !resolved || resolved.some((r) => r.problems.length > 0);
  // One confirmation (C4): the create button has the focus as soon as it can be pressed, so Enter confirms.
  const buttonsRef = useRef<HTMLDivElement>(null);
  const focused = useRef(false);
  useEffect(() => {
    if (!blocked && !focused.current) {
      focused.current = true;
      buttonsRef.current?.querySelector<HTMLButtonElement>('[data-testid="paste-create"]')?.focus();
    }
  }, [blocked]);

  const create = async () => {
    if (blocked || busy || !resolved) return;
    setBusy(true);
    setError(null);
    try {
      const tasks: Task[] = await send(
        { workspace, now, defaultContainerId, defaultSiteId },
        targets.map((x, i) => ({ rest: x.rest, choices: choices[i] ?? {}, fields: (resolved[i] as NonNullable<typeof resolved>[number]).fields })),
      );
      onCreated(tasks.length);
      onClose();
    } catch (err) {
      setError(t(errorMessage(err)));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog open onClose={onClose} labelledBy={titleId} testId="paste-dialog">
      <div className="flex flex-col gap-3 p-4">
        <h2 id={titleId} className="text-base font-semibold">
          {t('capture.paste.title', { count: lines.length })}
        </h2>
        <p className="text-[13px] text-muted">{t('capture.paste.body')}</p>
        {mixed ? (
          <p role="alert" data-testid="paste-mixed" className="text-[13px] text-danger">
            {t('capture.paste.mixedWorkspaces')}
          </p>
        ) : null}
        <ol data-testid="paste-lines" className="m-0 flex list-none flex-col gap-2 p-0">
          {targets.map((x, i) => {
            const r = resolved?.[i];
            const problem = r ? problemText(r) : null;
            return (
              // biome-ignore lint/suspicious/noArrayIndexKey: the lines are fixed while the dialog is open; two lines may be equal
              <li key={i} data-testid="paste-line" className="flex flex-col gap-1 rounded-md border border-line bg-surface px-2.5 py-2">
                <span className="break-words text-[13px] text-fg">{lines[i]}</span>
                {r && data ? (
                  <CaptureChips
                    resolved={r}
                    data={data}
                    workspaceName={x.workspace && !x.workspace.active ? x.workspace.name : null}
                    onChoose={(chip, target) => setChoices((all) => all.map((c, j) => (j === i ? chooseFor(c, chip, target) : c)))}
                    onCreateSite={onCreateSite}
                    onCreateTag={onCreateTag}
                    testId="paste-chips"
                  />
                ) : null}
                {problem ? (
                  <p data-testid="paste-problem" className="text-xs text-danger">
                    {problem}
                  </p>
                ) : null}
              </li>
            );
          })}
        </ol>
        {error ? (
          <p role="alert" data-testid="paste-error" className="text-[13px] text-danger">
            {error}
          </p>
        ) : null}
        <div ref={buttonsRef} className="flex justify-end gap-2">
          <Button data-testid="paste-cancel" onClick={onClose}>
            {t('capture.paste.cancel')}
          </Button>
          <Button
            variant="primary"
            data-testid="paste-create"
            disabled={blocked || busy}
            onClick={() => void create()}
          >
            {t('capture.paste.create', { count: lines.length })}
          </Button>
        </div>
      </div>
    </Dialog>
  );
}
