import { useEffect, useRef } from 'react';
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
  formatPrice,
  formatUsd,
  getPricePrecision,
  getPriceTickSize,
} from '../engine/perpMath';
import { usePaperStore } from '../engine/paperStore';
import { useBrandStore } from '../store/brandStore';
import { useMarketStore } from '../store/marketStore';

export function ChartPanel() {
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

  const containerRef = useRef<HTMLDivElement | null>(null);
  const chartRef = useRef<IChartApi | null>(null);
  const candleSeriesRef = useRef<ISeriesApi<'Candlestick'> | null>(null);
  const volumeSeriesRef = useRef<ISeriesApi<'Histogram'> | null>(null);
  const priceLinesRef = useRef<IPriceLine[]>([]);
  const lastCandleTimeRef = useRef<number>(0);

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
        borderColor: theme.colors.borderSubtle,
        scaleMargins: { top: 0.08, bottom: 0.22 },
      },
      timeScale: {
        borderColor: theme.colors.borderSubtle,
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
      scaleMargins: { top: 0.82, bottom: 0 },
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

  // Dynamically set per-instrument price precision & minMove (P2-02: e.g. DOGE 0.04669 / 0.15)
  const refPriceForPrecision = markPrice || latestCandle?.close || candles[candles.length - 1]?.close || 0;
  const pricePrecision = refPriceForPrecision > 0 ? getPricePrecision(refPriceForPrecision, szDecimals) : 2;
  const priceMinMove = refPriceForPrecision > 0 ? getPriceTickSize(refPriceForPrecision, szDecimals) : 0.01;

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
      rightPriceScale: { borderColor: theme.colors.borderSubtle },
      timeScale: { borderColor: theme.colors.borderSubtle },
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
      candleSeries.update({
        time: latestCandle.time as UTCTimestamp,
        open: latestCandle.open,
        high: latestCandle.high,
        low: latestCandle.low,
        close: latestCandle.close,
      });
      volumeSeries.update({
        time: latestCandle.time as UTCTimestamp,
        value: latestCandle.volume,
        color: latestCandle.close >= latestCandle.open ? theme.colors.volumeUp : theme.colors.volumeDown,
      });
      lastCandleTimeRef.current = latestCandle.time;
    } catch {
      // ignore out-of-order candle update during rapid symbol switch
    }
  }, [latestCandle]);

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

  const activeBar = latestCandle ?? candles[candles.length - 1] ?? null;
  const uPnl =
    position && markPrice > 0
      ? calcUnrealizedPnl(position.side, position.sizeCoins, position.entryPrice, markPrice)
      : null;

  return (
    <div
      data-testid="chart-panel"
      className="flex h-full w-full flex-col overflow-hidden"
      style={{ backgroundColor: 'var(--bg-panel)' }}
    >
      {/* Toolbar */}
      <div
        className="flex flex-wrap items-center justify-between gap-2 px-2.5 py-1.5"
        style={{ borderBottom: '1px solid var(--border-subtle)' }}
      >
        <div className="flex items-center gap-1">
          {TIMEFRAMES.map((tf) => {
            const active = tf === activeTimeframe;
            return (
              <button
                key={tf}
                type="button"
                data-testid={`tf-btn-${tf}`}
                onClick={() => setActiveTimeframe(tf)}
                className="rounded px-2 py-0.5 font-mono-num text-[11px] font-semibold transition-colors"
                style={{
                  backgroundColor: active ? 'var(--bg-hover)' : 'transparent',
                  color: active ? 'var(--accent)' : 'var(--text-secondary)',
                }}
              >
                {tf}
              </button>
            );
          })}
        </div>

        {/* OHLCV Compact Strip */}
        <div className="hidden items-center gap-2.5 font-mono-num text-[11px] sm:flex">
          {activeBar && (
            <>
              <span style={{ color: 'var(--text-muted)' }}>
                O <span style={{ color: 'var(--text-primary)' }}>{formatPrice(activeBar.open, szDecimals)}</span>
              </span>
              <span style={{ color: 'var(--text-muted)' }}>
                H <span style={{ color: 'var(--long)' }}>{formatPrice(activeBar.high, szDecimals)}</span>
              </span>
              <span style={{ color: 'var(--text-muted)' }}>
                L <span style={{ color: 'var(--short)' }}>{formatPrice(activeBar.low, szDecimals)}</span>
              </span>
              <span style={{ color: 'var(--text-muted)' }}>
                C <span style={{ color: 'var(--text-primary)' }}>{formatPrice(activeBar.close, szDecimals)}</span>
              </span>
            </>
          )}
          {position && uPnl !== null && (
            <span
              data-testid="chart-position-pill"
              className="rounded px-1.5 py-0.5 text-[10px] font-semibold"
              style={{
                backgroundColor: position.side === 'long' ? 'var(--long-bg)' : 'var(--short-bg)',
                color: position.side === 'long' ? 'var(--long)' : 'var(--short)',
              }}
            >
              {position.side.toUpperCase()} @ {formatPrice(position.entryPrice, szDecimals)} · {formatUsd(uPnl, true)}
            </span>
          )}
        </div>
      </div>

      {/* Canvas Container */}
      <div ref={containerRef} className="relative min-h-[240px] flex-1 w-full" />
    </div>
  );
}
