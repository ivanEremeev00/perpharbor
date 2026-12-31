import type { DockviewApi, DockviewWillDropEvent, DockviewWillShowOverlayLocationEvent, Position } from 'dockview';
import { useLayoutStore } from '../store/layoutStore';
import { dockPosition } from './workspaceLayout';

type DropEvent = DockviewWillDropEvent | DockviewWillShowOverlayLocationEvent;
const labels: Record<Position, string> = {
  left: '← Dock Left', right: 'Dock Right →', top: '↑ Dock Top', bottom: '↓ Dock Bottom', center: '⊞ Stack as Tab',
};

function resolveDrop(api: DockviewApi, event: DropEvent) {
  const data = event.getData();
  if (!data || data.viewId !== api.id || useLayoutStore.getState().locked) return null;
  const source = api.getGroup(data.groupId);
  if (!source) return null;
  const onHeader = event.kind === 'tab' || event.kind === 'header_space';
  const position = onHeader ? 'center' : event.position;
  const sameGroup = source.id === event.group?.id;
  if (sameGroup && (!data.panelId || source.panels.length === 1 || (!onHeader && position === 'center'))) {
    return null;
  }
  const hasChart = data.panelId ? data.panelId === 'chart' : source.panels.some((p) => p.id === 'chart');
  const targetHasChart = event.group?.panels.some((p) => p.id === 'chart') ?? false;
  const action = dockPosition(position, onHeader, hasChart, targetHasChart);
  return {
    action,
    redirect: action !== position,
    source,
    panelId: data.panelId,
    reorder: sameGroup && onHeader,
  };
}

export function bindWorkspaceDrag(api: DockviewApi, root: HTMLElement, hud: HTMLElement) {
  const listeners = new AbortController();
  const opts = { capture: true, signal: listeners.signal };
  let nativeDrag = false;
  const clearPreview = () => { if (!hud.hidden) hud.hidden = true; };
  const endDrag = () => {
    document.documentElement.classList.remove('perpharbor-dragging');
    clearPreview();
  };
  const startDrag = (event: Event) => {
    if (!(event.target instanceof Element) || !event.target.closest('.dv-tabs-and-actions-container')
      || useLayoutStore.getState().locked) return;
    if (event instanceof PointerEvent && event.button !== 0) return;
    nativeDrag = event.type === 'dragstart';
    document.documentElement.classList.add('perpharbor-dragging');
    window.getSelection()?.removeAllRanges();
  };
  root.addEventListener('pointerdown', startDrag, opts);
  root.addEventListener('dragstart', startDrag, opts);
  // An HTML5 drag emits pointercancel at startup. Its dragstart keeps ownership
  // until drop/dragend, including when the pointer leaves the tab strip.
  window.addEventListener('pointercancel', () => { if (!nativeDrag) endDrag(); }, opts);
  const finish = () => { nativeDrag = false; endDrag(); };
  for (const event of ['pointerup', 'drop', 'dragend']) window.addEventListener(event, finish, opts);
  window.addEventListener('blur', finish, { signal: listeners.signal });
  window.addEventListener('dragover', clearPreview, opts);
  window.addEventListener('pointermove', clearPreview, opts);
  root.addEventListener('dragleave', (e) => {
    if (!(e.relatedTarget instanceof Node) || !root.contains(e.relatedTarget)) clearPreview();
  }, opts);

  const overlay = api.onWillShowOverlay((e) => {
    const drop = resolveDrop(api, e);
    if (!drop) {
      e.preventDefault();
      return;
    }
    const rect = (e.group?.element ?? root).getBoundingClientRect();
    const { action } = drop;
    const width = action === 'left' || action === 'right' ? rect.width / 2 : rect.width;
    const height = action === 'top' || action === 'bottom' ? rect.height / 2 : rect.height;
    Object.assign(hud.style, {
      left: `${rect.left + (action === 'right' ? width : 0)}px`,
      top: `${rect.top + (action === 'bottom' ? height : 0)}px`,
      width: `${width}px`, height: `${height}px`,
    });
    hud.dataset.label = drop.reorder ? 'Reorder Tabs' : labels[action];
    hud.hidden = false;
  });
  const willDrop = api.onWillDrop((e) => {
    const drop = resolveDrop(api, e);
    if (!drop) {
      e.preventDefault();
      return;
    }
    if (!drop.redirect || !e.group) return;
    e.preventDefault();
    const moved = drop.panelId ? api.getPanel(drop.panelId) : drop.source;
    moved?.api.moveTo({ group: e.group, position: drop.action });
  });

  return () => {
    listeners.abort();
    overlay.dispose();
    willDrop.dispose();
    endDrag();
  };
}
