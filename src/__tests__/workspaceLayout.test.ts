import { describe, expect, it } from 'vitest';
import { dockPosition, includeSashGaps, presetLayout, readSavedLayout, sideColumnTargets } from '../components/workspaceLayout';
import { useLayoutStore } from '../store/layoutStore';

describe('workspace restore', () => {
  it.each(['standard', 'left-ticket', 'compact'] as const)('preserves a healthy %s layout', (preset) => {
    const saved = presetLayout(preset, 1906, 851);
    expect(readSavedLayout(JSON.stringify(saved))).toEqual(saved);
  });

  it('restores split gaps on both axes without shifting a 400px Ticket on reload', () => {
    const { grid } = presetLayout('compact', 1906, 851);
    const top = { type: 'branch' as const, size: 619, data: [
      { type: 'leaf' as const, size: 1502, data: { id: 'chart', views: ['chart'] } },
      { type: 'leaf' as const, size: 400, data: { id: 'ticket', views: ['ticket', 'orderbook'] } },
    ] };
    const bottom = { type: 'leaf' as const, size: 228, data: { id: 'dock', views: ['dock'] } };
    grid.root.data = [top, bottom];
    includeSashGaps(grid.root);
    expect([top.size, bottom.size]).toEqual([621, 230]);
    expect(top.data.map((pane) => pane.size)).toEqual([1504, 402]);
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

describe('side column sizing', () => {
  const ticket = { current: 400, preferred: 340 };
  const book = { current: 255, preferred: 290 };

  it('keeps in-range custom widths on restore or resize', () => {
    expect(sideColumnTargets([book, ticket], 1200, 'preserve')).toEqual([255, 400]);
  });

  it('recovers oversized and undersized columns without resetting a healthy neighbor', () => {
    expect(sideColumnTargets([book, { ...ticket, current: 960 }], 300, 'preserve')).toEqual([255, 340]);
    expect(sideColumnTargets([{ ...book, current: 140 }, ticket], 1000, 'preserve')).toEqual([290, 400]);
  });

  it('reclaims space for a squeezed Chart without widening an already compact neighbor', () => {
    expect(sideColumnTargets([book, ticket], 350, 'preserve')).toEqual([255, 340]);
  });

  it('snaps Ticket to its preset after Book leaves the row, even when Ticket was manually resized', () => {
    expect(sideColumnTargets([ticket], 1500, 'preset')).toEqual([340]);
    expect(sideColumnTargets([{ ...ticket, current: 960 }], 940, 'preset')).toEqual([340]);
  });
});
