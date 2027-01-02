import { useEffect, useRef, useState } from 'react';
import { Maximize2 } from 'lucide-react';
import {
  CandlestickSeries,
  ColorType,
  createChart,
  CrosshairMode,
  HistogramSeries,
  LineStyle,
  type IChartApi,
  type IPriceLine,
  type ISeriesApi,
  type UTCTimestamp,
} from 'lightweight-charts';
import { TIMEFRAMES, type CandleBar } from '../adapters/types';
import { THEMES } from '../config/themes';
import {
  calcUnrealizedPnl,
  formatPct,
  formatPrice,
  formatUsd,
  getPricePrecision,
} from '../engine/perpMath';
import { usePaperStore } from '../engine/paperStore';
import { useBrandStore } from '../store/brandStore';
import { useMarketStore } from '../store/marketStore';

interface CrosshairOhlcv {
  open: number;
  high: number;
  low: number;
  close: number;
  volume?: number;
}

export function ChartPanel() {
  const feedSession = useMarketStore(s => s.feedSession);
  const candleError = useMarketStore(s => s.candleError);
  const activeCoin = useMarketStore((s) => s.activeCoin);
  const activeTimeframe = useMarketStore((s) => s.activeTimeframe);
  const setActiveTimeframe = useMarketStore((s) => s.setActiveTimeframe);
  const candles = useMarketStore((s) => s.candles);
  const latestCandle = useMarketStore((s) => s.latestCandle);
  const candleVersion = useMarketStore((s) => s.candleVersion);
  const market = useMarketStore((s) => s.markets[s.activeCoin]);
  const markPrice = market?.markPrice ?? 0;
  const szDecimals = market?.szDecimals;

  const themeId = useBrandStore((s) => s.themeId);
  const accentColor = useBrandStore((s) => s.accentColor);
  const position = usePaperStore((s) => s.positions[activeCoin] ?? null);

  const [hoveredBar, setHoveredBar] = useState<CrosshairOhlcv | null>(null);

  const containerRef = useRef<HTMLDivElement | null>(null);
  const chartRef = useRef<IChartApi | null>(null);
  const candleSeriesRef = useRef<ISeriesApi<'Candlestick'> | null>(null);
  const volumeSeriesRef = useRef<ISeriesApi<'Histogram'> | null>(null);
  const priceLinesRef = useRef<IPriceLine[]>([]);
  const plottedBars = useRef(new Map<number, CandleBar>());
  const lastCandleTimeRef = useRef<number>(0);
  const lastCrosshairTimeRef = useRef<number | null>(null);

  useEffect(() => {
    setHoveredBar(null);
    lastCrosshairTimeRef.current = null;
  }, [feedSession, activeCoin, activeTimeframe]);

  // Initialize chart once
  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;

    const theme = THEMES[useBrandStore.getState().themeId];
    const chart = createChart(el, {
      width: Math.max(el.clientWidth, 240),
      height: Math.max(el.clientHeight, 200),
      layout: {
        background: { type: ColorType.Solid, color: theme.colors.chartBg },
        textColor: theme.colors.chartText,
        fontFamily: "'JetBrains Mono', ui-monospace, monospace",
        fontSize: 11,
      },
      grid: {
        vertLines: { color: theme.colors.chartGrid },
        horzLines: { color: theme.colors.chartGrid },
      },
      crosshair: {
        mode: CrosshairMode.Normal,
        vertLine: { color: theme.colors.chartCrosshair, style: LineStyle.Dashed },
        horzLine: { color: theme.colors.chartCrosshair, style: LineStyle.Dashed },
      },
      rightPriceScale: {
        borderColor: theme.colors.borderHairline,
        scaleMargins: { top: 0.1, bottom: 0.2 },
      },
      timeScale: {
        borderColor: theme.colors.borderHairline,
        timeVisible: true,
        secondsVisible: false,
      },
    });

    const candleSeries = chart.addSeries(CandlestickSeries, {
      upColor: theme.colors.candleUp,
      downColor: theme.colors.candleDown,
      wickUpColor: theme.colors.candleUp,
      wickDownColor: theme.colors.candleDown,
      borderVisible: false,
    });

    const volumeSeries = chart.addSeries(HistogramSeries, {
      priceFormat: { type: 'volume' },
      priceScaleId: 'volume',
      lastValueVisible: false,
      priceLineVisible: false,
    });

    chart.priceScale('volume').applyOptions({
      scaleMargins: { top: 0.84, bottom: 0 },
    });

    // Live crosshair OHLCV overlay (throttled to timestamp changes)
    chart.subscribeCrosshairMove((param) => {
      if (!param.time || !param.seriesData) {
        if (lastCrosshairTimeRef.current !== null) {
          lastCrosshairTimeRef.current = null;
          setHoveredBar(null);
        }
        return;
      }
      const t = typeof param.time === 'number' ? param.time : null;
      if (t !== null && t === lastCrosshairTimeRef.current) return;
      lastCrosshairTimeRef.current = t;

      const candlePoint = param.seriesData.get(candleSeries) as
        | { open?: number; high?: number; low?: number; close?: number }
        | undefined;
      const volPoint = param.seriesData.get(volumeSeries) as { value?: number } | undefined;

      if (
        candlePoint &&
        typeof candlePoint.open === 'number' &&
        typeof candlePoint.high === 'number' &&
        typeof candlePoint.low === 'number' &&
        typeof candlePoint.close === 'number'
      ) {
        setHoveredBar({
          open: candlePoint.open,
          high: candlePoint.high,
          low: candlePoint.low,
          close: candlePoint.close,
          volume: typeof volPoint?.value === 'number' ? volPoint.value : undefined,
        });
      }
    });

    chartRef.current = chart;
    candleSeriesRef.current = candleSeries;
    volumeSeriesRef.current = volumeSeries;

    const observer = new ResizeObserver((entries) => {
      for (const entry of entries) {
        const { width, height } = entry.contentRect;
        if (width > 10 && height > 10) {
          chart.applyOptions({ width: Math.floor(width), height: Math.floor(height) });
        }
      }
    });
    observer.observe(el);

    return () => {
      observer.disconnect();
      priceLinesRef.current = [];
      chart.remove();
      chartRef.current = null;
      candleSeriesRef.current = null;
      volumeSeriesRef.current = null;
    };
  }, []);

  // Dynamically set per-instrument price precision & minMove (P2-02)
  const refPriceForPrecision = markPrice || latestCandle?.close || candles[candles.length - 1]?.close || 0;
  const pricePrecision = market?.rules?.priceDecimals ?? (refPriceForPrecision > 0 ? getPricePrecision(refPriceForPrecision, szDecimals) : 2);
  const priceMinMove = 10 ** -pricePrecision;

  useEffect(() => {
    const candleSeries = candleSeriesRef.current;
    if (!candleSeries) return;
    candleSeries.applyOptions({
      priceFormat: {
        type: 'price',
        precision: pricePrecision,
        minMove: priceMinMove,
      },
    });
  }, [pricePrecision, priceMinMove]);

  // Re-apply chart theme when themeId changes
  useEffect(() => {
    const chart = chartRef.current;
    const candleSeries = candleSeriesRef.current;
    if (!chart || !candleSeries) return;

    const theme = THEMES[themeId];
    chart.applyOptions({
      layout: {
        background: { type: ColorType.Solid, color: theme.colors.chartBg },
        textColor: theme.colors.chartText,
      },
      grid: {
        vertLines: { color: theme.colors.chartGrid },
        horzLines: { color: theme.colors.chartGrid },
      },
      crosshair: {
        vertLine: { color: theme.colors.chartCrosshair },
        horzLine: { color: theme.colors.chartCrosshair },
      },
      rightPriceScale: { borderColor: theme.colors.borderHairline },
      timeScale: { borderColor: theme.colors.borderHairline },
    });

    candleSeries.applyOptions({
      upColor: theme.colors.candleUp,
      downColor: theme.colors.candleDown,
      wickUpColor: theme.colors.candleUp,
      wickDownColor: theme.colors.candleDown,
    });
  }, [themeId]);

  // Apply full candle buffer snapshot on mount or symbol/timeframe snapshot change (P2-07)
  useEffect(() => {
    const candleSeries = candleSeriesRef.current;
    const volumeSeries = volumeSeriesRef.current;
    const chart = chartRef.current;
    if (!candleSeries || !volumeSeries || !chart) return;

    const theme = THEMES[useBrandStore.getState().themeId];
    const currentBars = useMarketStore.getState().candles;

    if (currentBars.length === 0) {
      candleSeries.setData([]);
      volumeSeries.setData([]);
      plottedBars.current.clear();
      lastCandleTimeRef.current = 0;
      return;
    }

    const deduped: CandleBar[] = [];
    for (const c of currentBars) {
      const prev = deduped[deduped.length - 1];
      if (prev && prev.time === c.time) {
        deduped[deduped.length - 1] = c;
      } else if (!prev || c.time > prev.time) {
        deduped.push(c);
      }
    }

    candleSeries.setData(
      deduped.map((c) => ({
        time: c.time as UTCTimestamp,
        open: c.open,
        high: c.high,
        low: c.low,
        close: c.close,
      })),
    );
    volumeSeries.setData(
      deduped.map((c) => ({
        time: c.time as UTCTimestamp,
        value: c.volume,
        color: c.close >= c.open ? theme.colors.volumeUp : theme.colors.volumeDown,
      })),
    );
    plottedBars.current = new Map(deduped.map(bar => [bar.time, bar]));
    lastCandleTimeRef.current = deduped[deduped.length - 1]?.time ?? 0;
    chart.timeScale().fitContent();
  }, [candleVersion, activeCoin, activeTimeframe]);

  // Apply incremental live candle updates
  useEffect(() => {
    const candleSeries = candleSeriesRef.current;
    const volumeSeries = volumeSeriesRef.current;
    if (!candleSeries || !volumeSeries || !latestCandle) return;
    if (lastCandleTimeRef.current > 0 && latestCandle.time < lastCandleTimeRef.current) return;

    const theme = THEMES[useBrandStore.getState().themeId];
    try {
      // React may batch a final update to the previous bar with the opening of the next.
      for (const bar of candles) {
        if (plottedBars.current.get(bar.time) === bar) continue;
        const historical = bar.time < lastCandleTimeRef.current;
        candleSeries.update({ time: bar.time as UTCTimestamp, open: bar.open, high: bar.high, low: bar.low, close: bar.close }, historical);
        volumeSeries.update({ time: bar.time as UTCTimestamp, value: bar.volume,
          color: bar.close >= bar.open ? theme.colors.volumeUp : theme.colors.volumeDown }, historical);
        plottedBars.current.set(bar.time, bar);
        lastCandleTimeRef.current = Math.max(lastCandleTimeRef.current, bar.time);
      }
      const first = candles[0]?.time ?? 0;
      for (const time of plottedBars.current.keys()) {
        if (time >= first) break;
        plottedBars.current.delete(time);
      }
    } catch {
      // ignore out-of-order candle update during rapid symbol switch
    }
  }, [candles, latestCandle]);

  // Sync horizontal position lines (Entry, Est. Liq, TP, SL)
  useEffect(() => {
    const candleSeries = candleSeriesRef.current;
    if (!candleSeries) return;

    for (const line of priceLinesRef.current) {
      try {
        candleSeries.removePriceLine(line);
      } catch {
        // ignore already removed
      }
    }
    priceLinesRef.current = [];

    if (!position) return;

    const theme = THEMES[themeId];
    const entryColor = position.side === 'long' ? theme.colors.long : theme.colors.short;

    priceLinesRef.current.push(
      candleSeries.createPriceLine({
        price: position.entryPrice,
        color: entryColor,
        lineWidth: 2,
        lineStyle: LineStyle.Solid,
        axisLabelVisible: true,
        title: `${position.side.toUpperCase()} ENTRY`,
      }),
    );

    if (position.liqPrice > 0) {
      priceLinesRef.current.push(
        candleSeries.createPriceLine({
          price: position.liqPrice,
          color: theme.colors.warning,
          lineWidth: 1,
          lineStyle: LineStyle.Dashed,
          axisLabelVisible: true,
          title: 'EST. LIQ',
        }),
      );
    }

    if (position.tpPrice !== null && position.tpPrice > 0) {
      priceLinesRef.current.push(
        candleSeries.createPriceLine({
          price: position.tpPrice,
          color: theme.colors.long,
          lineWidth: 1,
          lineStyle: LineStyle.Dotted,
          axisLabelVisible: true,
          title: 'TP',
        }),
      );
    }

    if (position.slPrice !== null && position.slPrice > 0) {
      priceLinesRef.current.push(
        candleSeries.createPriceLine({
          price: position.slPrice,
          color: theme.colors.short,
          lineWidth: 1,
          lineStyle: LineStyle.Dotted,
          axisLabelVisible: true,
          title: 'SL',
        }),
      );
    }
  }, [position, themeId, accentColor, candleVersion]);

  const activeBar = hoveredBar ?? latestCandle ?? candles[candles.length - 1] ?? null;
  const barDeltaPct =
    activeBar && activeBar.open > 0
      ? ((activeBar.close - activeBar.open) / activeBar.open) * 100
      : 0;
  const uPnl =
    position && markPrice > 0
      ? calcUnrealizedPnl(position.side, position.sizeCoins, position.entryPrice, markPrice)
      : null;

  return (
    <div
      data-testid="chart-panel"
      className="flex h-full w-full flex-col overflow-hidden"
      style={{ backgroundColor: 'var(--bg-well)' }}
    >
      {/* Ultra-slim 30px Timeframe Toolbar */}
      <div
        className="flex h-[30px] shrink-0 items-center justify-between gap-2 px-2.5"
        style={{
          backgroundColor: 'var(--bg-chrome)',
          borderBottom: '1px solid var(--border-hairline)',
        }}
      >
        <div className="flex items-center gap-0.5">
          {TIMEFRAMES.map((tf) => {
            const active = tf === activeTimeframe;
            return (
              <button
                key={tf}
                type="button"
                data-testid={`tf-btn-${tf}`}
                onClick={() => setActiveTimeframe(tf)}
                className="rounded-md px-2 py-0.5 font-mono-num text-[11px] font-medium transition-colors"
                style={{
                  backgroundColor: active ? 'var(--accent-soft)' : 'transparent',
                  color: active ? 'var(--accent)' : 'var(--text-secondary)',
                }}
              >
                {tf}
              </button>
            );
          })}
        </div>

        <div className="flex items-center gap-2">
          {position && uPnl !== null && (
            <span
              data-testid="chart-position-pill"
              className="font-mono-num rounded-md px-1.5 py-0.5 text-[10px] font-semibold"
              style={{
                backgroundColor: position.side === 'long' ? 'var(--long-bg)' : 'var(--short-bg)',
                color: position.side === 'long' ? 'var(--long)' : 'var(--short)',
              }}
            >
              {position.side.toUpperCase()} @ {formatPrice(position.entryPrice, szDecimals, market?.rules?.priceDecimals)} · {formatUsd(uPnl, true)}
            </span>
          )}
          <button
            type="button"
            title="Fit chart content"
            onClick={() => chartRef.current?.timeScale().fitContent()}
            className="ph-ghost-btn flex h-6 w-6 items-center justify-center rounded-md"
          >
            <Maximize2 className="h-3 w-3" />
          </button>
        </div>
      </div>

      {/* Canvas Container + Floating Top-Left Live OHLCV Overlay */}
      <div className="relative min-h-[200px] flex-1 w-full">
        {candleError && <p role="status" className="absolute bottom-1 left-2 z-10 text-xs" style={{ color: 'var(--warning)' }}>{candleError}</p>}
        {activeBar && (
          <div
            data-testid="chart-ohlcv-overlay"
            className="pointer-events-none absolute left-2 top-1.5 z-10 flex max-w-[calc(100%-64px)] flex-wrap items-center gap-x-2 gap-y-0.5 rounded-md px-2 py-0.5 font-mono-num text-[10px] sm:left-2.5 sm:top-2 sm:gap-x-2.5 sm:text-[11px]"
            style={{
              backgroundColor: 'color-mix(in srgb, var(--bg-well) 82%, transparent)',
            }}
          >
            <span style={{ color: 'var(--text-muted)' }}>
              O <span style={{ color: 'var(--text-primary)' }}>{formatPrice(activeBar.open, szDecimals, market?.rules?.priceDecimals)}</span>
            </span>
            <span style={{ color: 'var(--text-muted)' }}>
              H <span style={{ color: 'var(--long)' }}>{formatPrice(activeBar.high, szDecimals, market?.rules?.priceDecimals)}</span>
            </span>
            <span style={{ color: 'var(--text-muted)' }}>
              L <span style={{ color: 'var(--short)' }}>{formatPrice(activeBar.low, szDecimals, market?.rules?.priceDecimals)}</span>
            </span>
            <span style={{ color: 'var(--text-muted)' }}>
              C <span style={{ color: 'var(--text-primary)' }}>{formatPrice(activeBar.close, szDecimals, market?.rules?.priceDecimals)}</span>
            </span>
            <span
              data-testid="chart-ohlcv-delta"
              style={{ color: barDeltaPct >= 0 ? 'var(--long)' : 'var(--short)' }}
            >
              {formatPct(barDeltaPct)}
            </span>
            {activeBar.volume !== undefined && (
              <span data-testid="chart-ohlcv-volume" style={{ color: 'var(--text-muted)' }}>
                V{' '}
                <span style={{ color: 'var(--text-secondary)' }}>
                  {activeBar.volume >= 1000
                    ? `${(activeBar.volume / 1000).toFixed(1)}K`
                    : activeBar.volume.toLocaleString('en-US', { maximumFractionDigits: 12, minimumFractionDigits: 1 })}
                </span>
              </span>
            )}
          </div>
        )}
        <div ref={containerRef} className="h-full w-full" />
      </div>
    </div>
  );
}
