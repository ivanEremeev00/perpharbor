import { Orientation, type DockviewApi, type Position, type SerializedDockview } from 'dockview';
import type { LayoutPresetId } from '../store/layoutStore';

export const LAYOUT_STORAGE_KEY = 'perpharbor.dockview.layout.v2';

const titles = {
  chart: 'Chart',
  orderbook: 'Order Book',
  ticket: 'Order Ticket',
  dock: 'Positions & Orders',
};
type PanelId = keyof typeof titles;
type GridNode = SerializedDockview['grid']['root'];

function sideWidths(workspaceWidth: number) {
  return {
    ticket: Math.min(340, Math.max(260, Math.round(workspaceWidth * 0.235))),
    orderbook: Math.min(290, Math.max(210, Math.round(workspaceWidth * 0.2))),
  };
}

export function presetLayout(preset: LayoutPresetId, width: number, height: number): SerializedDockview {
  const side = sideWidths(width);
  const dockHeight = Math.round(height * 0.27);
  const chartWidth = width - side.ticket - (preset === 'compact' ? 0 : side.orderbook);
  const leaf = (size: number, activeView: PanelId, ...tabs: PanelId[]): GridNode => ({
    type: 'leaf', size, data: { id: activeView, activeView, views: [activeView, ...tabs] },
  });
  const chart = leaf(chartWidth, 'chart');
  const book = leaf(side.orderbook, 'orderbook');
  const ticket = leaf(side.ticket, 'ticket');
  const top = preset === 'compact' ? [chart, leaf(side.ticket, 'ticket', 'orderbook')]
    : preset === 'left-ticket' ? [ticket, chart, book] : [chart, book, ticket];

  return {
    grid: {
      orientation: Orientation.VERTICAL, width, height,
      root: {
        type: 'branch', size: width,
        data: [{ type: 'branch', size: height - dockHeight, data: top }, leaf(dockHeight, 'dock')],
      },
    },
    panels: Object.fromEntries(Object.entries(titles).map(([id, title]) =>
      [id, { id, title, contentComponent: id }])),
    activeGroup: 'chart',
  };
}

// Read the v2 grid before passing it to Dockview. Healthy arrangements survive the
// upgrade; a hidden, missing, duplicated or stacked Chart falls back to the preset.
export function readSavedLayout(raw: string | null): SerializedDockview | null {
  if (!raw) return null;
  try {
    const saved: SerializedDockview = JSON.parse(raw);
    const { grid, panels } = saved;
    if (!grid || grid.root.type !== 'branch' || !Object.values(Orientation).includes(grid.orientation)
      || !(grid.width > 0 && grid.height > 0) || saved.floatingGroups?.length
      || saved.popoutGroups?.length || saved.edgeGroups || 'maximizedNode' in grid) return null;

    const seen = new Set<string>();
    const groups = new Set<string>();
    function valid(node: GridNode): boolean {
      if (node.visible === false || !Number.isFinite(node.size) || (node.size ?? 0) <= 0) return false;
      if (node.type === 'branch') return Array.isArray(node.data) && node.data.length > 0 && node.data.every(valid);
      if (node.type !== 'leaf' || Array.isArray(node.data)) return false;
      const { id, activeView, views } = node.data;
      if (!id || groups.has(id) || !Array.isArray(views) || !views.length
        || (activeView && !views.includes(activeView)) || (views.includes('chart') && views.length !== 1)) return false;
      groups.add(id);
      return views.every((view) => {
        if (!Object.hasOwn(titles, view) || seen.has(view)
          || panels[view]?.id !== view || panels[view]?.contentComponent !== view) return false;
        seen.add(view);
        return true;
      });
    }
    return valid(grid.root) && seen.size === Object.keys(titles).length
      && Object.keys(panels).length === seen.size ? saved : null;
  } catch {
    return null;
  }
}

// A void-header drag carries an entire group, with no panelId. Both it and a
// single tab must pass the same Chart guard, including drops on another tab.
export function dockPosition(position: Position, onHeader: boolean, sourceHasChart: boolean, targetHasChart: boolean): Position {
  if (!onHeader && position !== 'center') return position;
  if (sourceHasChart) return 'left';
  if (targetHasChart) return 'right';
  return 'center';
}

export function rebalanceSideColumns(api: DockviewApi): void {
  const panel = api.getPanel('chart');
  if (!panel || !api.width) return;
  if (panel.group.panels.length > 1) {
    panel.api.moveTo({ group: panel.group, position: 'left' });
  }
  const chart = panel.group;
  const chartBox = chart.element.getBoundingClientRect();
  const widths = sideWidths(api.width);
  const columns = new Map<number, { group: typeof chart; width: number }>();

  for (const id of ['orderbook', 'ticket'] as const) {
    const group = api.getPanel(id)?.group;
    if (!group || group === chart) continue;
    const rect = group.element.getBoundingClientRect();
    if (rect.bottom <= chartBox.top || rect.top >= chartBox.bottom) continue;
    // Groups above/below one another can occupy one side column. Ticket is wider.
    columns.set(rect.left, { group, width: widths[id] });
  }

  // A setSize on one sibling can grow another. Temporarily constrain all side
  // columns together so the grid gives the spare width to Chart in any order.
  const sides = [...columns.values()];
  if (sides.every(({ group, width }) => Math.abs(group.width - width) <= 1)) return;
  const previous = sides.map(({ group }) => ({
    minimumWidth: group.minimumWidth,
    maximumWidth: group.maximumWidth,
  }));
  try {
    for (const { group, width } of sides) {
      group.api.setConstraints({ minimumWidth: width, maximumWidth: width });
    }
  } finally {
    sides.forEach(({ group }, index) => group.api.setConstraints(previous[index]!));
  }
}
