import { describe, expect, it } from 'vitest';
import { dockPosition, presetLayout, readSavedLayout } from '../components/workspaceLayout';
import { useLayoutStore } from '../store/layoutStore';

describe('workspace restore', () => {
  it.each(['standard', 'left-ticket', 'compact'] as const)('preserves a healthy %s layout', (preset) => {
    const saved = presetLayout(preset, 1906, 851);
    expect(readSavedLayout(JSON.stringify(saved))).toEqual(saved);
  });

  it.each(['stacked', 'hidden', 'duplicated', 'missing'] as const)('rejects a %s Chart in old storage', (damage) => {
    const saved = presetLayout('standard', 1906, 851);
    const top = { type: 'leaf' as const, size: 1250, data: { id: 'group1', activeView: 'ticket', views: ['ticket'] } };
    const chart = { type: 'leaf' as const, size: 340, visible: true, data: { id: 'group2', activeView: 'chart', views: ['chart'] } };
    const lower = { type: 'leaf' as const, size: 290, data: { id: 'group3', activeView: 'dock', views: ['dock', 'orderbook'] } };
    saved.grid.root.data = [top, chart, lower];
    if (damage === 'stacked') {
      top.data.views.push('chart');
      saved.grid.root.data = [top, lower];
    }
    if (damage === 'hidden') chart.visible = false;
    if (damage === 'duplicated') saved.grid.root.data.push({ ...chart, data: { ...chart.data, id: 'another' } });
    if (damage === 'missing') saved.grid.root.data = [top, lower];
    expect(readSavedLayout(JSON.stringify(saved))).toBeNull();
  });

  it.each([null, '{', 'null', '{}'])('recovers from absent or malformed storage (%s)', (raw) => {
    expect(readSavedLayout(raw)).toBeNull();
  });

  it('resets the selected preset without unlocking a locked layout', () => {
    useLayoutStore.getState().selectPreset('left-ticket');
    useLayoutStore.getState().toggleLocked();
    const before = useLayoutStore.getState();
    before.resetLayout();
    expect(useLayoutStore.getState()).toMatchObject({
      preset: 'left-ticket', locked: true, layoutActionNonce: before.layoutActionNonce + 1,
    });
  });
});

describe('Chart drop guard', () => {
  it.each([false, true])('redirects center drops in both directions (header = %s)', (header) => {
    expect(dockPosition('center', header, true, false)).toBe('left');
    expect(dockPosition('center', header, false, true)).toBe('right');
    expect(dockPosition('center', header, false, false)).toBe('center');
  });

  it('treats a tab insertion indicator as a header merge', () => {
    expect(dockPosition('left', true, false, true)).toBe('right');
  });

  it.each(['left', 'right', 'top', 'bottom'] as const)('preserves the explicit %s edge', (edge) => {
    expect(dockPosition(edge, false, true, false)).toBe(edge);
    expect(dockPosition(edge, false, false, true)).toBe(edge);
  });
});
