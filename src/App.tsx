import React, { useState, useEffect, useRef, useMemo, useCallback } from 'react';
import {
  Activity,
  AlertTriangle,
  BarChart3,
  CheckCircle2,
  Clock,
  Layers,
  Play,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
  SlidersHorizontal,
  Square,
  Target,
  TrendingDown,
  TrendingUp,
  Wifi,
  WifiOff,
  X,
} from 'lucide-react';

// =============================================================================
// TYPES & CONSTANTS
// =============================================================================

type Asset = 'BTC' | 'GOLD';
type Timeframe = 'M5' | 'M15' | 'H1';
type Direction = 'BUY' | 'SELL';
type SignalType = 'Pullback' | 'DIRECT' | 'RSS';
type ZoneSource = 'Wick' | 'Body';
type HTFResolution = '1 hour' | '4 hours' | '1 day';
type TradeStatus = 'TP HIT' | 'SL HIT' | 'CUT MANUAL' | 'BE EXIT' | 'PROFIT LOCK';
type AIAdvice = 'BIAR DULU' | 'BERSEDIA CUT' | 'CUT SEKARANG';

interface PricePoint {
  price: number;
  high: number;
  low: number;
  open: number;
  close: number;
  time: number;
}

interface FeedState {
  price: number | null;
  prevPrice: number | null;
  source: string;
  status: 'INIT' | 'LIVE' | 'OFFLINE';
  lastUpdated: number | null;
  errorMsg: string;
  history: PricePoint[];
}

interface BankOBConfig {
  // Horizontal Levels Configuration
  displayHorizontalLevels: boolean;
  maxKeptLevels: number;
  bullishLevelAccent: string;
  bearishLevelAccent: string;
  testedLevelGray: string;
  // Symmetric Zones Configuration
  displayStructuralZones: boolean;
  zoneImbalanceSource: ZoneSource;
  zoneProjectionBoundary: ZoneSource;
  maxActiveZonesPerTrend: number;
  demandZoneFill: string;
  supplyZoneFill: string;
  testedZoneFill: string;
  showZoneMidpoint: boolean;
  eraseZoneOnMidpointViolation: boolean;
  eraseZoneOnCloseViolation: boolean;
  // Higher Resolution Timeframe
  enableMTFProjections: boolean;
  htfResolution: HTFResolution;
  htfDemandFill: string;
  htfSupplyFill: string;
}

interface OBLevel {
  id: string;
  price: number;
  kind: 'BULLISH' | 'BEARISH';
  tested: boolean;
  createdAt: number;
}

interface OBZone {
  id: string;
  kind: 'BUY' | 'SELL'; // BUY = Demand, SELL = Supply
  top: number;
  bottom: number;
  midpoint: number;
  tested: boolean;
  violatedMidpoint: boolean;
  violatedClose: boolean;
  strength: number; // 1 - 100
  createdAt: number;
  isHTF?: boolean;
}

interface OBAnalysis {
  levels: OBLevel[];
  zones: OBZone[];
  htfZones: OBZone[];
  nearestBuyZone: OBZone | null;
  nearestSellZone: OBZone | null;
  htfBias: 'BULLISH' | 'BEARISH' | 'NEUTRAL';
}

interface SBRRBSFlip {
  type: 'SBR_FLIP' | 'RBS_FLIP' | 'NONE';
  level: number | null;
  retested: boolean;
  rejected: boolean;
  label: string;
}

interface TrendlineRetest {
  type: 'BEARISH_TL_RETEST' | 'BULLISH_TL_RETEST' | 'NONE';
  idx1: number;
  price1: number;
  idx2: number;
  price2: number;
  endPrice: number;
  label: string;
}

interface EngulfingPattern {
  type: 'BEARISH_ENGULFING' | 'BULLISH_ENGULFING' | 'NONE';
  label: string;
}

interface PriceActionAnalysis {
  sbrRbs: SBRRBSFlip;
  trendline: TrendlineRetest;
  engulfing: EngulfingPattern;
  bias: 'BULLISH' | 'BEARISH' | 'NEUTRAL';
}

interface Signal {
  id: string;
  asset: Asset;
  tf: Timeframe;
  direction: Direction;
  score: number; // 85 - 95
  signalType: SignalType;
  confirmedLabel: 'CONFIRMED 2X';
  entry: number;
  slBase: number;
  tpBase: number;
  slActive: number;
  tp1: number; // 50% target (TP1)
  tpActive: number; // Full TP (TP2)
  beTriggerPrice: number; // 50% daripada TP1 → aktifkan BE (SL = Entry)
  rrRatio: number;
  breakEvenActive: boolean;
  profitLockActive?: boolean;
  setupTags: string[]; // SBR Flip / RBS Flip / TL Break & Retest / Bearish Engulfing / Bullish Engulfing
  obContext: string;
  obZoneMidpoint: number | null;
  obZoneTop: number | null;
  obZoneBottom: number | null;
  obInvalidated: boolean;
  obMidpointBreached: boolean;
  obMidpointTicks: number;
  obCloseTicks: number;
  htfAligned: boolean;
  createdAt: number;
  holdAcknowledged: boolean;
}

interface JournalEntry {
  id: string;
  asset: Asset;
  tf: Timeframe;
  direction: Direction;
  signalType: SignalType;
  score: number;
  entry: number;
  close: number;
  sl: number;
  tp: number;
  pnlPts: number;
  status: TradeStatus;
  obContext: string;
  openedAt: number;
  closedAt: number;
}

interface PendingConfirm {
  direction: Direction;
  count: number;
  lastScanAt: number;
  reason?: string;
}

interface CircuitState {
  consecutiveSL: Record<Asset, number>;
  lockedUntil: Record<Asset, number>;
}

const MAX_HISTORY_POINTS = 30;
const MIN_HISTORY_FOR_SIGNAL = 8;
const MAX_ACTIVE_SIGNALS = 6;
const POLL_INTERVAL_MS = 3000;
const AUTO_SCAN_INTERVAL_MS = 20000; // Imbas setiap 20s (elak signal bertukar setiap minit)
const OB_BREACH_CONFIRM_TICKS = 3; // Perlu 3 tick berturut-turut sebelum dianggap pecah zon OB
const CIRCUIT_BREAKER_SL_LIMIT = 2; // 2 rugi berturut-turut (SL / CUT rugi) → kunci auto-scan aset 30 minit
const CIRCUIT_BREAKER_LOCK_MS = 30 * 60 * 1000;
const BE_TP1_HALF_RATIO = 0.5; // Bila harga capai separuh (50%) TP1 → alih SL ke Entry (Risiko 0)
const AI_LEARN_MIN_TRADES = 4; // Minimum trade sebelum AI mula belajar/tapis kombinasi
const AI_LEARN_BLOCK_WINRATE = 45; // Sekat kombinasi jika win rate < 45%

// LocalStorage keys (data kekal walaupun refresh / tutup tab phone)
const LS_KEYS = {
  journal: 'ai_trading_journal_v2',
  signals: 'ai_trading_signals_v3',
  cooldowns: 'ai_trading_cooldowns_v2',
  circuit: 'ai_trading_circuit_v2',
  rr: 'ai_trading_rr_v2',
  h1Gate: 'ai_trading_h1gate_v2',
  macro: 'ai_trading_macro_v1',
};

// Minimum momentum untuk tapis pasaran mendatar (chop)
const MIN_MOMENTUM_BY_TF: Record<Timeframe, number> = {
  M5: 0.22,
  M15: 0.26,
  H1: 0.3,
};

// Tempoh bertenang selepas entry supaya AI tidak terus suruh CUT pada noise awal
const GRACE_PERIOD_MS: Record<Timeframe, number> = {
  M5: 90 * 1000, // 1.5 minit
  M15: 180 * 1000, // 3 minit
  H1: 300 * 1000, // 5 minit
};

// Cooldown selepas signal ditutup supaya tidak terus keluar signal baru setiap minit
const COOLDOWN_AFTER_CLOSE_MS: Record<Timeframe, number> = {
  M5: 3 * 60 * 1000, // 3 minit
  M15: 6 * 60 * 1000, // 6 minit
  H1: 12 * 60 * 1000, // 12 minit
};

const SL_DISTANCES: Record<Asset, Record<Timeframe, number>> = {
  BTC: { M5: 350, M15: 560, H1: 1050 },
  GOLD: { M5: 5, M15: 8, H1: 15 },
};

const TIMEFRAMES: Timeframe[] = ['M5', 'M15', 'H1'];

const RR_OPTIONS: number[] = [1, 1.5, 2];

function loadLS<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return fallback;
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

function saveLS(key: string, value: unknown): void {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // abaikan jika storage penuh
  }
}

function getTradingSession(ts: number): { label: string; quality: 'TINGGI' | 'SEDERHANA' | 'RENDAH' } {
  // Waktu Malaysia (UTC+8)
  const mytHour = (new Date(ts).getUTCHours() + 8) % 24;
  if (mytHour >= 20 || mytHour < 1) return { label: 'London / NY Overlap', quality: 'TINGGI' };
  if (mytHour >= 15 && mytHour < 20) return { label: 'Sesi London', quality: 'TINGGI' };
  if (mytHour >= 1 && mytHour < 5) return { label: 'Lewat NY', quality: 'SEDERHANA' };
  if (mytHour >= 5 && mytHour < 8) return { label: 'Rollover / Spread Lebar', quality: 'RENDAH' };
  return { label: 'Sesi Asia', quality: 'SEDERHANA' };
}

function exportJournalCSV(entries: JournalEntry[]): void {
  const header = ['ID', 'Asset', 'TF', 'Direction', 'SignalType', 'Score', 'Entry', 'Close', 'SL', 'TP', 'PnL', 'Status', 'OBContext', 'OpenedAt', 'ClosedAt'];
  const rows = entries.map((e) => [
    e.id,
    e.asset,
    e.tf,
    e.direction,
    e.signalType,
    `${e.score}%`,
    e.entry.toFixed(2),
    e.close.toFixed(2),
    e.sl.toFixed(2),
    e.tp.toFixed(2),
    e.pnlPts.toFixed(2),
    e.status,
    `"${(e.obContext || '').replace(/"/g, '""')}"`,
    new Date(e.openedAt).toISOString(),
    new Date(e.closedAt).toISOString(),
  ]);
  const csv = [header.join(','), ...rows.map((r) => r.join(','))].join('\n');
  const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `jurnal-ai-trading-${new Date().toISOString().slice(0, 10)}.csv`;
  a.click();
  URL.revokeObjectURL(url);
}

const DEFAULT_OB_CONFIG: BankOBConfig = {
  displayHorizontalLevels: true,
  maxKeptLevels: 20,
  bullishLevelAccent: '#3b82f6',
  bearishLevelAccent: '#ef4444',
  testedLevelGray: '#64748b',
  displayStructuralZones: true,
  zoneImbalanceSource: 'Wick',
  zoneProjectionBoundary: 'Wick',
  maxActiveZonesPerTrend: 5,
  demandZoneFill: '#0ea5e9',
  supplyZoneFill: '#f43f5e',
  testedZoneFill: '#64748b',
  showZoneMidpoint: true,
  eraseZoneOnMidpointViolation: true,
  eraseZoneOnCloseViolation: true,
  enableMTFProjections: true,
  htfResolution: '4 hours',
  htfDemandFill: '#0284c7',
  htfSupplyFill: '#be123c',
};

// =============================================================================
// FORMATTING HELPERS
// =============================================================================

function fmtPrice(_asset: Asset, val: number | null | undefined): string {
  if (val === null || val === undefined || Number.isNaN(val)) return '—';
  return val.toLocaleString('en-US', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
}

function fmtPts(asset: Asset, val: number): string {
  const sign = val > 0 ? '+' : '';
  return `${sign}${val.toFixed(asset === 'BTC' ? 1 : 2)}`;
}

function fmtTime(ts: number | null): string {
  if (!ts) return '—';
  return new Date(ts).toLocaleTimeString('ms-MY', {
    hour12: false,
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });
}

function fmtCountdown(expiresAt: number, nowTs: number): string {
  const diff = Math.max(0, expiresAt - nowTs);
  const totalSec = Math.floor(diff / 1000);
  const h = Math.floor(totalSec / 3600);
  const m = Math.floor((totalSec % 3600) / 60);
  const s = totalSec % 60;
  if (h > 0) return `${h}j ${String(m).padStart(2, '0')}m`;
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

function hexToRgba(hex: string, alpha: number): string {
  const clean = hex.replace('#', '');
  if (clean.length !== 6) return `rgba(100,116,139,${alpha})`;
  const r = parseInt(clean.slice(0, 2), 16);
  const g = parseInt(clean.slice(2, 4), 16);
  const b = parseInt(clean.slice(4, 6), 16);
  return `rgba(${r},${g},${b},${alpha})`;
}

// =============================================================================
// LIVE PRICE FETCHERS (NO PAXG, NO STATIC FALLBACK)
// =============================================================================

async function fetchWithTimeout(url: string, timeoutMs = 4500): Promise<Response> {
  const controller = new AbortController();
  const id = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { signal: controller.signal, cache: 'no-store' });
  } finally {
    clearTimeout(id);
  }
}

async function fetchLiveBTC(): Promise<{ price: number; source: string }> {
  // Primary: Coinbase
  try {
    const res = await fetchWithTimeout('https://api.coinbase.com/v2/prices/BTC-USD/spot');
    if (res.ok) {
      const json = await res.json();
      const p = parseFloat(json?.data?.amount);
      if (Number.isFinite(p) && p > 0) return { price: p, source: 'Coinbase' };
    }
  } catch {
    // proceed to backup
  }

  // Backup: Kraken
  const res = await fetchWithTimeout('https://api.kraken.com/0/public/Ticker?pair=XBTUSD');
  if (res.ok) {
    const json = await res.json();
    const result = json?.result;
    if (result && typeof result === 'object') {
      const firstKey = Object.keys(result)[0];
      const p = parseFloat(result[firstKey]?.c?.[0]);
      if (Number.isFinite(p) && p > 0) return { price: p, source: 'Kraken' };
    }
  }

  throw new Error('Semua feed BTC gagal');
}

async function fetchLiveGOLD(): Promise<{ price: number; source: string }> {
  // Primary: gold-api.com (XAU)
  try {
    const res = await fetchWithTimeout('https://api.gold-api.com/price/XAU');
    if (res.ok) {
      const json = await res.json();
      const p = Number(json?.price);
      if (Number.isFinite(p) && p > 0) return { price: p, source: 'Gold-API' };
    }
  } catch {
    // proceed to backup
  }

  // Backup: data-asg.goldprice.org (XAU/USD)
  const res = await fetchWithTimeout('https://data-asg.goldprice.org/dbXRates/USD');
  if (res.ok) {
    const json = await res.json();
    const p = Number(json?.items?.[0]?.xauPrice);
    if (Number.isFinite(p) && p > 0) return { price: p, source: 'GoldPrice.org' };
  }

  throw new Error('Semua feed GOLD XAU gagal');
}

// =============================================================================
// BANK OB BY ARIFFIN ENGINE
// Computes Horizontal Levels, Symmetric Structural Zones, Midpoints,
// Tested/Violation rules, and Higher Timeframe (MTF) projections on live data.
// =============================================================================

function analyzeBankOB(history: PricePoint[], config: BankOBConfig): OBAnalysis {
  if (history.length < 4) {
    return {
      levels: [],
      zones: [],
      htfZones: [],
      nearestBuyZone: null,
      nearestSellZone: null,
      htfBias: 'NEUTRAL',
    };
  }

  const latest = history[history.length - 1];
  const currentPrice = latest.price;
  const levels: OBLevel[] = [];
  const zones: OBZone[] = [];

  const getHigh = (p: PricePoint) =>
    config.zoneImbalanceSource === 'Wick' ? p.high : Math.max(p.open, p.close);
  const getLow = (p: PricePoint) =>
    config.zoneImbalanceSource === 'Wick' ? p.low : Math.min(p.open, p.close);
  const getProjHigh = (p: PricePoint) =>
    config.zoneProjectionBoundary === 'Wick' ? p.high : Math.max(p.open, p.close);
  const getProjLow = (p: PricePoint) =>
    config.zoneProjectionBoundary === 'Wick' ? p.low : Math.min(p.open, p.close);

  // Average micro-range for symmetric zone padding
  const ranges = history.map((p) => Math.max(p.high - p.low, p.price * 0.00018));
  const avgRange = ranges.reduce((a, b) => a + b, 0) / ranges.length;
  const minZoneHeight = Math.max(avgRange * 0.85, currentPrice * 0.00022);

  // Detect swing pivots for Horizontal Levels & Structural Order Block Zones
  for (let i = 1; i < history.length - 1; i++) {
    const prev = history[i - 1];
    const curr = history[i];
    const next = history[i + 1];

    const cHigh = getHigh(curr);
    const cLow = getLow(curr);
    const isSwingHigh = cHigh >= getHigh(prev) && cHigh >= getHigh(next);
    const isSwingLow = cLow <= getLow(prev) && cLow <= getLow(next);

    if (isSwingHigh) {
      const levelPrice = getProjHigh(curr);
      const tested = history.slice(i + 1).some((p) => p.high >= levelPrice * 0.9999);
      levels.push({
        id: `lvl-s-${i}-${curr.time}`,
        price: levelPrice,
        kind: 'BEARISH',
        tested,
        createdAt: curr.time,
      });

      const top = getProjHigh(curr);
      const rawBottom = Math.min(curr.open, curr.close, top - minZoneHeight);
      const bottom = Math.min(rawBottom, top - minZoneHeight * 0.65);
      const midpoint = (top + bottom) / 2;

      const subsequent = history.slice(i + 1);
      const wasTested = subsequent.some((p) => p.high >= bottom);
      const violatedMidpoint = subsequent.some((p) => p.close > midpoint && p.price > midpoint);
      const violatedClose = subsequent.some((p) => p.close > top);

      if (
        !(config.eraseZoneOnMidpointViolation && violatedMidpoint) &&
        !(config.eraseZoneOnCloseViolation && violatedClose)
      ) {
        zones.push({
          id: `zn-s-${i}-${curr.time}`,
          kind: 'SELL',
          top,
          bottom,
          midpoint,
          tested: wasTested,
          violatedMidpoint,
          violatedClose,
          strength: wasTested ? 65 : 92,
          createdAt: curr.time,
        });
      }
    }

    if (isSwingLow) {
      const levelPrice = getProjLow(curr);
      const tested = history.slice(i + 1).some((p) => p.low <= levelPrice * 1.0001);
      levels.push({
        id: `lvl-b-${i}-${curr.time}`,
        price: levelPrice,
        kind: 'BULLISH',
        tested,
        createdAt: curr.time,
      });

      const bottom = getProjLow(curr);
      const rawTop = Math.max(curr.open, curr.close, bottom + minZoneHeight);
      const top = Math.max(rawTop, bottom + minZoneHeight * 0.65);
      const midpoint = (top + bottom) / 2;

      const subsequent = history.slice(i + 1);
      const wasTested = subsequent.some((p) => p.low <= top);
      const violatedMidpoint = subsequent.some((p) => p.close < midpoint && p.price < midpoint);
      const violatedClose = subsequent.some((p) => p.close < bottom);

      if (
        !(config.eraseZoneOnMidpointViolation && violatedMidpoint) &&
        !(config.eraseZoneOnCloseViolation && violatedClose)
      ) {
        zones.push({
          id: `zn-b-${i}-${curr.time}`,
          kind: 'BUY',
          top,
          bottom,
          midpoint,
          tested: wasTested,
          violatedMidpoint,
          violatedClose,
          strength: wasTested ? 65 : 92,
          createdAt: curr.time,
        });
      }
    }
  }

  // Fallback structural anchor if live series is very smooth
  const allHigh = Math.max(...history.map((h) => h.high));
  const allLow = Math.min(...history.map((h) => h.low));
  const span = Math.max(allHigh - allLow, minZoneHeight * 2);

  if (zones.filter((z) => z.kind === 'BUY').length === 0) {
    const bottom = allLow;
    const top = allLow + Math.max(span * 0.14, minZoneHeight);
    zones.push({
      id: 'zn-b-anchor',
      kind: 'BUY',
      top,
      bottom,
      midpoint: (top + bottom) / 2,
      tested: currentPrice <= top,
      violatedMidpoint: false,
      violatedClose: false,
      strength: 80,
      createdAt: history[0].time,
    });
  }
  if (zones.filter((z) => z.kind === 'SELL').length === 0) {
    const top = allHigh;
    const bottom = allHigh - Math.max(span * 0.14, minZoneHeight);
    zones.push({
      id: 'zn-s-anchor',
      kind: 'SELL',
      top,
      bottom,
      midpoint: (top + bottom) / 2,
      tested: currentPrice >= bottom,
      violatedMidpoint: false,
      violatedClose: false,
      strength: 80,
      createdAt: history[0].time,
    });
  }

  // Cap Horizontal Levels to config.maxKeptLevels (most recent)
  const keptLevels = levels.slice(-Math.max(1, config.maxKeptLevels));

  // Cap Active Zones per trend to config.maxActiveZonesPerTrend
  const buyZones = zones
    .filter((z) => z.kind === 'BUY')
    .sort((a, b) => b.createdAt - a.createdAt)
    .slice(0, Math.max(1, config.maxActiveZonesPerTrend));
  const sellZones = zones
    .filter((z) => z.kind === 'SELL')
    .sort((a, b) => b.createdAt - a.createdAt)
    .slice(0, Math.max(1, config.maxActiveZonesPerTrend));

  const keptZones = [...buyZones, ...sellZones];

  // Higher Timeframe (MTF) Projection Zones derived from live session range
  const htfZones: OBZone[] = [];
  if (config.enableMTFProjections) {
    const bandMult =
      config.htfResolution === '1 day' ? 0.2 : config.htfResolution === '4 hours' ? 0.15 : 0.11;
    const htfHeight = Math.max(span * bandMult, minZoneHeight * 1.15);

    htfZones.push({
      id: 'htf-demand',
      kind: 'BUY',
      top: allLow + htfHeight,
      bottom: allLow,
      midpoint: allLow + htfHeight / 2,
      tested: currentPrice <= allLow + htfHeight,
      violatedMidpoint: false,
      violatedClose: false,
      strength: 95,
      createdAt: history[0].time,
      isHTF: true,
    });
    htfZones.push({
      id: 'htf-supply',
      kind: 'SELL',
      top: allHigh,
      bottom: allHigh - htfHeight,
      midpoint: allHigh - htfHeight / 2,
      tested: currentPrice >= allHigh - htfHeight,
      violatedMidpoint: false,
      violatedClose: false,
      strength: 95,
      createdAt: history[0].time,
      isHTF: true,
    });
  }

  // Nearest zones relative to current price
  const nearestBuyZone =
    [...buyZones].sort((a, b) => Math.abs(currentPrice - a.top) - Math.abs(currentPrice - b.top))[0] ??
    null;
  const nearestSellZone =
    [...sellZones].sort(
      (a, b) => Math.abs(a.bottom - currentPrice) - Math.abs(b.bottom - currentPrice)
    )[0] ?? null;

  const midSession = (allHigh + allLow) / 2;
  const htfBias: 'BULLISH' | 'BEARISH' | 'NEUTRAL' =
    currentPrice > midSession + span * 0.08
      ? 'BULLISH'
      : currentPrice < midSession - span * 0.08
        ? 'BEARISH'
        : 'NEUTRAL';

  return {
    levels: keptLevels,
    zones: keptZones,
    htfZones,
    nearestBuyZone,
    nearestSellZone,
    htfBias,
  };
}

// =============================================================================
// TREND & SIGNAL SCORING
// =============================================================================

// =============================================================================
// PRICE ACTION ENGINE: SBR/RBS FLIP + TRENDLINE BREAK & RETEST + ENGULFING
// =============================================================================

function buildMicroCandles(history: PricePoint[], groupSize = 3): PricePoint[] {
  if (history.length < 4) return history;
  const out: PricePoint[] = [];
  for (let i = 0; i < history.length; i += groupSize) {
    const chunk = history.slice(i, i + groupSize);
    if (chunk.length === 0) continue;
    const open = chunk[0].open;
    const close = chunk[chunk.length - 1].close;
    const high = Math.max(...chunk.map((c) => c.high));
    const low = Math.min(...chunk.map((c) => c.low));
    out.push({ open, high, low, close, price: close, time: chunk[chunk.length - 1].time });
  }
  return out;
}

function detectEngulfing(history: PricePoint[], asset: Asset): EngulfingPattern {
  const candles = buildMicroCandles(history, 3);
  if (candles.length < 2) return { type: 'NONE', label: 'Tiada Engulfing' };

  const prev = candles[candles.length - 2];
  const curr = candles[candles.length - 1];
  const minBody = asset === 'GOLD' ? 0.15 : curr.close * 0.00004;

  const prevBull = prev.close > prev.open;
  const prevBear = prev.close < prev.open;
  const currBear = curr.close < curr.open;
  const currBull = curr.close > curr.open;

  const prevBody = Math.abs(prev.close - prev.open);
  const currBody = Math.abs(curr.close - curr.open);

  // Bearish Engulfing: candle merah telan candle hijau
  if (
    prevBull &&
    currBear &&
    currBody >= minBody &&
    currBody > prevBody * 0.9 &&
    curr.open >= prev.close - minBody * 0.3 &&
    curr.close <= prev.open + minBody * 0.3
  ) {
    return { type: 'BEARISH_ENGULFING', label: 'Bearish Engulfing' };
  }

  // Bullish Engulfing: candle hijau telan candle merah
  if (
    prevBear &&
    currBull &&
    currBody >= minBody &&
    currBody > prevBody * 0.9 &&
    curr.open <= prev.close + minBody * 0.3 &&
    curr.close >= prev.open - minBody * 0.3
  ) {
    return { type: 'BULLISH_ENGULFING', label: 'Bullish Engulfing' };
  }

  return { type: 'NONE', label: 'Tiada Engulfing' };
}

function detectSBRRBSFlip(history: PricePoint[], asset: Asset): SBRRBSFlip {
  if (history.length < 10) {
    return { type: 'NONE', level: null, retested: false, rejected: false, label: 'Tiada Flip' };
  }
  const latest = history[history.length - 1].close;
  const allHigh = Math.max(...history.map((h) => h.high));
  const allLow = Math.min(...history.map((h) => h.low));
  const span = Math.max(allHigh - allLow, asset === 'GOLD' ? 0.8 : latest * 0.0003);
  const tol = Math.max(span * 0.12, asset === 'GOLD' ? 0.25 : latest * 0.00012);

  // Cari swing awal (separuh pertama-dua pertiga sejarah) — zon yang DAH wujud sebelum ini
  const splitIdx = Math.max(3, Math.floor(history.length * 0.65));
  const early = history.slice(0, splitIdx);
  const later = history.slice(splitIdx);

  // 1) Semak SBR Flip: Support lama pecah ke bawah → naik test balik → reject ke bawah (SELL)
  const earlyLow = Math.min(...early.map((h) => h.low));
  const brokeBelow = later.some((h) => h.close < earlyLow - tol * 0.6);
  const retestedFromBelow = later.some((h) => h.high >= earlyLow - tol && h.high <= earlyLow + tol);
  const rejectedDown = latest <= earlyLow;
  if (brokeBelow && retestedFromBelow && rejectedDown) {
    return {
      type: 'SBR_FLIP',
      level: earlyLow,
      retested: true,
      rejected: true,
      label: `SBR Flip @ ${fmtPrice(asset, earlyLow)}`,
    };
  }

  // 2) Semak RBS Flip: Resistance lama pecah ke atas → turun test balik → hold ke atas (BUY)
  const earlyHigh = Math.max(...early.map((h) => h.high));
  const brokeAbove = later.some((h) => h.close > earlyHigh + tol * 0.6);
  const retestedFromAbove = later.some((h) => h.low <= earlyHigh + tol && h.low >= earlyHigh - tol);
  const heldUp = latest >= earlyHigh;
  if (brokeAbove && retestedFromAbove && heldUp) {
    return {
      type: 'RBS_FLIP',
      level: earlyHigh,
      retested: true,
      rejected: true,
      label: `RBS Flip @ ${fmtPrice(asset, earlyHigh)}`,
    };
  }

  return { type: 'NONE', level: null, retested: false, rejected: false, label: 'Tiada SBR/RBS Flip' };
}

function detectTrendlineBreakRetest(history: PricePoint[], asset: Asset): TrendlineRetest {
  const empty: TrendlineRetest = {
    type: 'NONE',
    idx1: 0,
    price1: 0,
    idx2: 0,
    price2: 0,
    endPrice: 0,
    label: 'Tiada TL Retest',
  };
  if (history.length < 10) return empty;

  const n = history.length;
  const allHigh = Math.max(...history.map((h) => h.high));
  const allLow = Math.min(...history.map((h) => h.low));
  const span = Math.max(allHigh - allLow, asset === 'GOLD' ? 0.8 : history[n - 1].price * 0.0003);
  const tol = Math.max(span * 0.14, asset === 'GOLD' ? 0.25 : history[n - 1].price * 0.00012);

  // Cari 2 swing low awal (untuk ascending support TL → Bearish TL Break & Retest)
  const mid = Math.floor(n * 0.55);
  let low1Idx = 0;
  for (let i = 1; i < Math.floor(mid * 0.6); i++) {
    if (history[i].low < history[low1Idx].low) low1Idx = i;
  }
  let low2Idx = Math.floor(mid * 0.6);
  for (let i = low2Idx; i < mid; i++) {
    if (history[i].low < history[low2Idx].low) low2Idx = i;
  }
  if (low2Idx > low1Idx && history[low2Idx].low > history[low1Idx].low) {
    const p1 = history[low1Idx].low;
    const p2 = history[low2Idx].low;
    const slope = (p2 - p1) / (low2Idx - low1Idx);
    const tlAt = (idx: number) => p1 + slope * (idx - low1Idx);

    const after = history.slice(low2Idx + 1);
    const brokeDown = after.some((h, j) => h.close < tlAt(low2Idx + 1 + j) - tol * 0.5);
    const retestedTL = after.some((h, j) => {
      const tl = tlAt(low2Idx + 1 + j);
      return h.high >= tl - tol && h.high <= tl + tol;
    });
    const endTL = tlAt(n - 1);
    if (brokeDown && retestedTL && history[n - 1].close < endTL) {
      return {
        type: 'BEARISH_TL_RETEST',
        idx1: low1Idx,
        price1: p1,
        idx2: low2Idx,
        price2: p2,
        endPrice: endTL,
        label: 'TL Break & Retest (SELL)',
      };
    }
  }

  // Cari 2 swing high awal (untuk descending resistance TL → Bullish TL Break & Retest)
  let high1Idx = 0;
  for (let i = 1; i < Math.floor(mid * 0.6); i++) {
    if (history[i].high > history[high1Idx].high) high1Idx = i;
  }
  let high2Idx = Math.floor(mid * 0.6);
  for (let i = high2Idx; i < mid; i++) {
    if (history[i].high > history[high2Idx].high) high2Idx = i;
  }
  if (high2Idx > high1Idx && history[high2Idx].high < history[high1Idx].high) {
    const p1 = history[high1Idx].high;
    const p2 = history[high2Idx].high;
    const slope = (p2 - p1) / (high2Idx - high1Idx);
    const tlAt = (idx: number) => p1 + slope * (idx - high1Idx);

    const after = history.slice(high2Idx + 1);
    const brokeUp = after.some((h, j) => h.close > tlAt(high2Idx + 1 + j) + tol * 0.5);
    const retestedTL = after.some((h, j) => {
      const tl = tlAt(high2Idx + 1 + j);
      return h.low <= tl + tol && h.low >= tl - tol;
    });
    const endTL = tlAt(n - 1);
    if (brokeUp && retestedTL && history[n - 1].close > endTL) {
      return {
        type: 'BULLISH_TL_RETEST',
        idx1: high1Idx,
        price1: p1,
        idx2: high2Idx,
        price2: p2,
        endPrice: endTL,
        label: 'TL Break & Retest (BUY)',
      };
    }
  }

  return empty;
}

function analyzePriceAction(history: PricePoint[], asset: Asset): PriceActionAnalysis {
  const sbrRbs = detectSBRRBSFlip(history, asset);
  const trendline = detectTrendlineBreakRetest(history, asset);
  const engulfing = detectEngulfing(history, asset);

  let bullScore = 0;
  let bearScore = 0;
  if (sbrRbs.type === 'RBS_FLIP') bullScore += 2;
  if (sbrRbs.type === 'SBR_FLIP') bearScore += 2;
  if (trendline.type === 'BULLISH_TL_RETEST') bullScore += 2;
  if (trendline.type === 'BEARISH_TL_RETEST') bearScore += 2;
  if (engulfing.type === 'BULLISH_ENGULFING') bullScore += 1;
  if (engulfing.type === 'BEARISH_ENGULFING') bearScore += 1;

  const bias: 'BULLISH' | 'BEARISH' | 'NEUTRAL' =
    bullScore > bearScore ? 'BULLISH' : bearScore > bullScore ? 'BEARISH' : 'NEUTRAL';

  return { sbrRbs, trendline, engulfing, bias };
}

function calcEMA(values: number[], period: number): number {
  if (values.length === 0) return 0;
  const k = 2 / (Math.max(2, period) + 1);
  let ema = values[0];
  for (let i = 1; i < values.length; i++) {
    ema = values[i] * k + ema * (1 - k);
  }
  return ema;
}

function computeMacroTrend(
  macroPrices: number[],
  fallbackHistory: PricePoint[],
  asset: Asset
): { bias: 'BULLISH' | 'BEARISH' | 'NEUTRAL'; emaFast: number; emaSlow: number; strength: number } {
  const src = macroPrices.length >= 12 ? macroPrices : fallbackHistory.map((h) => h.price);
  if (src.length < 8) {
    return { bias: 'NEUTRAL', emaFast: 0, emaSlow: 0, strength: 0 };
  }
  const latest = src[src.length - 1];
  const fastPeriod = Math.min(12, Math.max(4, Math.floor(src.length * 0.3)));
  const slowPeriod = Math.min(26, Math.max(8, Math.floor(src.length * 0.7)));
  const emaFast = calcEMA(src, fastPeriod);
  const emaSlow = calcEMA(src, slowPeriod);
  const slopeStart = src[Math.max(0, src.length - slowPeriod)];
  const slopeDiff = latest - slopeStart;

  const minDiff = asset === 'GOLD' ? 0.5 : latest * 0.00018;
  const hi = Math.max(...src);
  const lo = Math.min(...src);
  const range = Math.max(hi - lo, minDiff * 2);
  const strength = Math.min(1, Math.abs(emaFast - emaSlow) / range);

  // Kunci arah makro hanya bila EMA12, EMA26, harga semasa & slope SEMUA searah
  if (emaFast < emaSlow - minDiff * 0.2 && latest < emaSlow && slopeDiff < -minDiff) {
    return { bias: 'BEARISH', emaFast, emaSlow, strength };
  }
  if (emaFast > emaSlow + minDiff * 0.2 && latest > emaSlow && slopeDiff > minDiff) {
    return { bias: 'BULLISH', emaFast, emaSlow, strength };
  }
  return { bias: 'NEUTRAL', emaFast, emaSlow, strength };
}

function computeTrendForTF(
  history: PricePoint[],
  tf: Timeframe,
  prevDirection?: Direction,
  asset?: Asset
): { direction: Direction; signalType: SignalType; momentum: number; volatility: number; isSpike: boolean } | null {
  if (history.length < MIN_HISTORY_FOR_SIGNAL) return null;

  const prices = history.map((h) => h.price);
  const len = prices.length;
  const shortWin = tf === 'M5' ? 4 : tf === 'M15' ? 6 : 8;
  const longWin = Math.min(len, tf === 'M5' ? 10 : tf === 'M15' ? 14 : 20);

  const shortAvg = prices.slice(-shortWin).reduce((a, b) => a + b, 0) / shortWin;
  const longAvg = prices.slice(-longWin).reduce((a, b) => a + b, 0) / longWin;
  const latest = prices[len - 1];
  const prev = prices[len - 2];
  const delta = latest - prev;
  const diff = shortAvg - longAvg;

  const maxP = Math.max(...prices.slice(-longWin));
  const minP = Math.min(...prices.slice(-longWin));
  const range = Math.max(maxP - minP, latest * 0.0001);
  const momentum = Math.min(1, Math.abs(diff) / range);
  const volatility = range / latest;

  // Anti-chase: kesan jika tick terakhir melonjak tidak normal (> 65% daripada julat sejarah)
  const isSpike = Math.abs(delta) > range * 0.65;

  // Determine direction purely from live momentum structure
  const direction: Direction = diff > 0 ? 'BUY' : 'SELL';

  // Hysteresis Buffer: jika mahu tukar arah dari sebelum ini, perlukan momentum 1.25x lebih kuat
  const baseMinMom = MIN_MOMENTUM_BY_TF[tf];
  const requiredMom = prevDirection && prevDirection !== direction ? baseMinMom * 1.25 : baseMinMom;

  // Minimum pergerakan bersih supaya GOLD tak trigger pada noise $0.10-$0.30
  const minNoiseDiff = asset === 'GOLD' ? 0.35 : latest * 0.00005;

  // Tapis pasaran mendatar / flat (anti-chop)
  if (momentum < requiredMom || Math.abs(diff) < minNoiseDiff) {
    return null;
  }

  // Buang tick harga yang berulang sama (flat ticks — kerap berlaku pada Gold-API)
  const uniqueRecent: number[] = [];
  for (let i = Math.max(0, len - 10); i < len; i++) {
    if (uniqueRecent.length === 0 || uniqueRecent[uniqueRecent.length - 1] !== prices[i]) {
      uniqueRecent.push(prices[i]);
    }
  }
  if (uniqueRecent.length < 3) {
    return null;
  }

  // Wajib pergerakan SEBENAR (> / <), bukan mendatar (>= / <=)
  const recentMoves = uniqueRecent.slice(-4);
  let agreedMoves = 0;
  for (let i = 1; i < recentMoves.length; i++) {
    if (direction === 'BUY' && recentMoves[i] > recentMoves[i - 1]) agreedMoves++;
    if (direction === 'SELL' && recentMoves[i] < recentMoves[i - 1]) agreedMoves++;
  }
  if (agreedMoves < 2) {
    return null;
  }

  // Classify Pullback / DIRECT / RSS
  const posInRange = (latest - minP) / range;
  let signalType: SignalType = 'DIRECT';
  if ((direction === 'BUY' && delta < 0 && posInRange < 0.68) || (direction === 'SELL' && delta > 0 && posInRange > 0.32)) {
    signalType = 'Pullback';
  } else if ((direction === 'BUY' && posInRange < 0.35) || (direction === 'SELL' && posInRange > 0.65)) {
    signalType = 'RSS';
  } else {
    signalType = 'DIRECT';
  }

  return { direction, signalType, momentum, volatility, isSpike };
}

function buildSignalCandidate(
  asset: Asset,
  tf: Timeframe,
  direction: Direction,
  signalType: SignalType,
  momentum: number,
  entry: number,
  ob: OBAnalysis,
  pa: PriceActionAnalysis,
  rrRatio: number,
  learnBoost: number,
  nowTs: number
): Signal {
  const baseDist = SL_DISTANCES[asset][tf];
  const tpDist = baseDist * rrRatio;
  const tp1Dist = tpDist * 0.5;
  const beTriggerDist = tp1Dist * BE_TP1_HALF_RATIO; // Separuh daripada TP1!

  const slBase = direction === 'BUY' ? entry - baseDist : entry + baseDist;
  const tpBase = direction === 'BUY' ? entry + tpDist : entry - tpDist;
  const tp1 = direction === 'BUY' ? entry + tp1Dist : entry - tp1Dist;
  const beTriggerPrice = direction === 'BUY' ? entry + beTriggerDist : entry - beTriggerDist;

  // Kumpul tag pengesahan Price Action (SBR/RBS Flip + TL Break & Retest + Engulfing)
  const setupTags: string[] = [];
  if (direction === 'SELL') {
    if (pa.sbrRbs.type === 'SBR_FLIP') setupTags.push('SBR Flip');
    if (pa.trendline.type === 'BEARISH_TL_RETEST') setupTags.push('TL Break & Retest');
    if (pa.engulfing.type === 'BEARISH_ENGULFING') setupTags.push('Bearish Engulfing');
  } else {
    if (pa.sbrRbs.type === 'RBS_FLIP') setupTags.push('RBS Flip');
    if (pa.trendline.type === 'BULLISH_TL_RETEST') setupTags.push('TL Break & Retest');
    if (pa.engulfing.type === 'BULLISH_ENGULFING') setupTags.push('Bullish Engulfing');
  }

  // Semak konteks Bank OB & HTF sebagai rujukan confluence sahaja (SL kekal standard)
  const matchedZone = direction === 'BUY' ? ob.nearestBuyZone : ob.nearestSellZone;
  const htfAligned =
    (direction === 'BUY' && ob.htfBias === 'BULLISH') ||
    (direction === 'SELL' && ob.htfBias === 'BEARISH');

  let obContext = 'Tiada OB Segar';
  if (matchedZone) {
    obContext =
      direction === 'BUY'
        ? matchedZone.tested
          ? 'Tested Buy Zone'
          : 'Fresh Buy Zone'
        : matchedZone.tested
          ? 'Tested Sell Zone'
          : 'Fresh Sell Zone';
    if (htfAligned) obContext += ' + HTF';
  }
  if (setupTags.length > 0) {
    obContext = `${setupTags.join(' + ')} • ${obContext}`;
  }

  // Score strictly in 85 - 95%, termasuk bonus daripada pembelajaran Jurnal AI & Price Action
  let rawScore = 85 + Math.round(momentum * 4) + learnBoost + setupTags.length;
  if (matchedZone && !matchedZone.tested) rawScore += 2;
  else if (matchedZone) rawScore += 1;
  if (htfAligned) rawScore += 2;
  const score = Math.max(85, Math.min(95, rawScore));

  return {
    id: `${asset}-${tf}-${nowTs}-${Math.random().toString(36).slice(2, 6)}`,
    asset,
    tf,
    direction,
    score,
    signalType,
    confirmedLabel: 'CONFIRMED 2X',
    entry,
    slBase,
    tpBase,
    slActive: slBase,
    tp1,
    tpActive: tpBase,
    beTriggerPrice,
    rrRatio,
    breakEvenActive: false,
    setupTags,
    obContext,
    obZoneMidpoint: matchedZone ? matchedZone.midpoint : null,
    obZoneTop: matchedZone ? matchedZone.top : null,
    obZoneBottom: matchedZone ? matchedZone.bottom : null,
    obInvalidated: false,
    obMidpointBreached: false,
    obMidpointTicks: 0,
    obCloseTicks: 0,
    htfAligned,
    createdAt: nowTs,
    holdAcknowledged: false,
  };
}

// =============================================================================
// LIVE SVG CHART COMPONENT WITH BANK OB OVERLAYS
// =============================================================================

interface LiveOBChartProps {
  asset: Asset;
  feed: FeedState;
  ob: OBAnalysis;
  pa: PriceActionAnalysis;
  config: BankOBConfig;
  activeSignals: Signal[];
}

const LiveOBChart: React.FC<LiveOBChartProps> = ({
  asset,
  feed,
  ob,
  pa,
  config,
  activeSignals,
}) => {
  const isBTC = asset === 'BTC';
  const accentColor = isBTC ? '#f97316' : '#eab308';
  const accentSoft = isBTC ? 'rgba(249,115,22,0.18)' : 'rgba(234,179,8,0.18)';

  const width = 620;
  const height = 240;
  const padL = 10;
  const padR = 76;
  const padT = 16;
  const padB = 22;
  const plotW = width - padL - padR;
  const plotH = height - padT - padB;

  const history = feed.history;

  const { minP, maxP } = useMemo(() => {
    const vals: number[] = [];
    history.forEach((h) => {
      vals.push(h.low, h.high);
    });
    if (config.displayStructuralZones) {
      ob.zones.slice(0, 6).forEach((z) => {
        vals.push(z.top, z.bottom);
      });
    }
    activeSignals.forEach((s) => {
      vals.push(s.entry, s.slActive);
    });
    if (vals.length === 0) return { minP: 0, maxP: 1 };
    const lo = Math.min(...vals);
    const hi = Math.max(...vals);
    const pad = Math.max((hi - lo) * 0.12, (hi || 1) * 0.00025);
    return { minP: lo - pad, maxP: hi + pad };
  }, [history, ob.zones, config.displayStructuralZones, activeSignals]);

  const toY = (p: number) => {
    const ratio = (p - minP) / Math.max(maxP - minP, 0.0001);
    return padT + plotH - ratio * plotH;
  };

  const toX = (i: number) => {
    if (history.length <= 1) return padL + plotW / 2;
    return padL + (i / Math.max(MAX_HISTORY_POINTS - 1, history.length - 1)) * plotW;
  };

  const linePath = history
    .map((h, i) => `${i === 0 ? 'M' : 'L'} ${toX(i).toFixed(1)} ${toY(h.price).toFixed(1)}`)
    .join(' ');

  const areaPath =
    history.length > 1
      ? `${linePath} L ${toX(history.length - 1).toFixed(1)} ${(padT + plotH).toFixed(1)} L ${toX(0).toFixed(1)} ${(padT + plotH).toFixed(1)} Z`
      : '';

  const gradId = `grad-${asset}`;

  // Y-axis ticks (5 ticks)
  const yTicks = [0, 0.25, 0.5, 0.75, 1].map((t) => minP + t * (maxP - minP));

  const lastPoint = history[history.length - 1];

  return (
    <div className="rounded-xl bg-[#0e1526] border border-slate-800/90 p-3.5 sm:p-4 flex flex-col gap-3">
      {/* Chart Header */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2.5">
          <div
            className={`w-2.5 h-2.5 rounded-full ${
              feed.status === 'LIVE'
                ? isBTC
                  ? 'bg-orange-400 animate-pulse'
                  : 'bg-yellow-400 animate-pulse'
                : 'bg-rose-500'
            }`}
          />
          <div>
            <h2 className="text-sm sm:text-base font-bold tracking-tight flex items-center gap-2">
              <span className={isBTC ? 'text-orange-400' : 'text-yellow-400'}>
                {isBTC ? 'BTC / USD' : 'GOLD XAU / USD'}
              </span>
              <span className="text-[11px] font-medium text-slate-400 px-1.5 py-0.5 rounded bg-slate-800/80">
                {history.length}/{MAX_HISTORY_POINTS} titik
              </span>
            </h2>
          </div>
        </div>

        <div className="flex items-center gap-2 text-[11px] text-slate-400">
          <span
            className={`px-2 py-0.5 rounded font-semibold ${
              ob.htfBias === 'BULLISH'
                ? 'bg-sky-500/15 text-sky-300'
                : ob.htfBias === 'BEARISH'
                  ? 'bg-rose-500/15 text-rose-300'
                  : 'bg-slate-800 text-slate-300'
            }`}
          >
            HTF {config.htfResolution === '4 hours' ? '4H' : config.htfResolution === '1 hour' ? '1H' : '1D'}:{' '}
            {ob.htfBias}
          </span>
          <span className="hidden sm:inline text-slate-500">
            Bank OB • {ob.zones.length} Zon
          </span>
        </div>
      </div>

      {/* Chart Canvas */}
      <div className="relative w-full overflow-hidden rounded-lg bg-[#090f1d] border border-slate-800/70">
        {history.length === 0 ? (
          <div className="h-[220px] flex flex-col items-center justify-center text-slate-500 gap-2 text-xs">
            <RefreshCw className="w-5 h-5 animate-spin text-slate-600" />
            <span>Menunggu feed live {asset}... (Tiada harga rekaan)</span>
          </div>
        ) : (
          <svg
            viewBox={`0 0 ${width} ${height}`}
            className="w-full h-[215px] sm:h-[235px] block"
            preserveAspectRatio="none"
          >
            <defs>
              <linearGradient id={gradId} x1="0" y1="0" x2="0" y2="1">
                <stop offset="0%" stopColor={accentColor} stopOpacity="0.28" />
                <stop offset="100%" stopColor={accentColor} stopOpacity="0.01" />
              </linearGradient>
            </defs>

            {/* Horizontal subtle grid lines */}
            {yTicks.map((val, idx) => {
              const y = toY(val);
              return (
                <g key={idx}>
                  <line
                    x1={padL}
                    x2={width - padR}
                    y1={y}
                    y2={y}
                    stroke="#1e293b"
                    strokeDasharray="2 4"
                    strokeWidth="0.8"
                  />
                  <text
                    x={width - padR + 6}
                    y={y + 3.5}
                    fill="#64748b"
                    fontSize="9.5"
                    fontFamily="JetBrains Mono, monospace"
                  >
                    {fmtPrice(asset, val)}
                  </text>
                </g>
              );
            })}

            {/* HTF MTF Projection Zones */}
            {config.enableMTFProjections &&
              ob.htfZones.map((z) => {
                const yTop = toY(z.top);
                const yBot = toY(z.bottom);
                const h = Math.max(2, yBot - yTop);
                const fill =
                  z.kind === 'BUY'
                    ? hexToRgba(config.htfDemandFill, 0.1)
                    : hexToRgba(config.htfSupplyFill, 0.1);
                const stroke =
                  z.kind === 'BUY'
                    ? hexToRgba(config.htfDemandFill, 0.45)
                    : hexToRgba(config.htfSupplyFill, 0.45);
                return (
                  <g key={z.id}>
                    <rect
                      x={padL}
                      y={yTop}
                      width={plotW}
                      height={h}
                      fill={fill}
                      stroke={stroke}
                      strokeWidth="0.7"
                      strokeDasharray="5 3"
                    />
                    <text
                      x={padL + 4}
                      y={z.kind === 'BUY' ? yBot - 3 : yTop + 9}
                      fill={z.kind === 'BUY' ? '#7dd3fc' : '#fda4af'}
                      fontSize="8.5"
                      fontFamily="Inter, sans-serif"
                      fontWeight="600"
                    >
                      HTF {z.kind === 'BUY' ? 'Demand' : 'Supply'}
                    </text>
                  </g>
                );
              })}

            {/* Bank OB Symmetric Structural Zones */}
            {config.displayStructuralZones &&
              ob.zones.map((z) => {
                const yTop = toY(z.top);
                const yBot = toY(z.bottom);
                const yMid = toY(z.midpoint);
                const h = Math.max(3, yBot - yTop);
                const fillHex = z.tested
                  ? config.testedZoneFill
                  : z.kind === 'BUY'
                    ? config.demandZoneFill
                    : config.supplyZoneFill;
                const fill = hexToRgba(fillHex, z.tested ? 0.14 : 0.22);
                const stroke = hexToRgba(fillHex, z.tested ? 0.45 : 0.8);
                return (
                  <g key={z.id}>
                    <rect
                      x={padL}
                      y={yTop}
                      width={plotW}
                      height={h}
                      fill={fill}
                      stroke={stroke}
                      strokeWidth="0.9"
                    />
                    {config.showZoneMidpoint && (
                      <line
                        x1={padL}
                        x2={width - padR}
                        y1={yMid}
                        y2={yMid}
                        stroke={stroke}
                        strokeWidth="0.8"
                        strokeDasharray="4 3"
                      />
                    )}
                    <text
                      x={width - padR - 4}
                      y={yTop + Math.min(10, h - 1)}
                      textAnchor="end"
                      fill={z.tested ? '#cbd5e1' : z.kind === 'BUY' ? '#38bdf8' : '#fb7185'}
                      fontSize="8.2"
                      fontWeight="600"
                    >
                      {z.tested
                        ? `Tested ${z.kind === 'BUY' ? 'Buy' : 'Sell'}`
                        : `${z.kind === 'BUY' ? 'Buy' : 'Sell'} Zone`}
                    </text>
                  </g>
                );
              })}

            {/* Bank OB Horizontal Levels */}
            {config.displayHorizontalLevels &&
              ob.levels.map((lvl) => {
                const y = toY(lvl.price);
                const color = lvl.tested
                  ? config.testedLevelGray
                  : lvl.kind === 'BULLISH'
                    ? config.bullishLevelAccent
                    : config.bearishLevelAccent;
                return (
                  <line
                    key={lvl.id}
                    x1={padL + plotW * 0.12}
                    x2={width - padR}
                    y1={y}
                    y2={y}
                    stroke={color}
                    strokeOpacity={lvl.tested ? 0.38 : 0.65}
                    strokeWidth={lvl.tested ? '0.8' : '1.1'}
                  />
                );
              })}

            {/* Price Action: SBR / RBS Flip Level */}
            {pa.sbrRbs.level !== null && (
              <g>
                <line
                  x1={padL}
                  x2={width - padR}
                  y1={toY(pa.sbrRbs.level)}
                  y2={toY(pa.sbrRbs.level)}
                  stroke={pa.sbrRbs.type === 'SBR_FLIP' ? '#f43f5e' : '#22c55e'}
                  strokeWidth="1.4"
                  strokeDasharray="6 3"
                />
                <text
                  x={padL + 6}
                  y={toY(pa.sbrRbs.level) - 4}
                  fill={pa.sbrRbs.type === 'SBR_FLIP' ? '#fb7185' : '#4ade80'}
                  fontSize="8.8"
                  fontWeight="700"
                >
                  {pa.sbrRbs.type === 'SBR_FLIP' ? 'SBR FLIP (SELL)' : 'RBS FLIP (BUY)'}
                </text>
              </g>
            )}

            {/* Price Action: Trendline Break & Retest */}
            {pa.trendline.type !== 'NONE' && (
              <g>
                <line
                  x1={toX(pa.trendline.idx1)}
                  y1={toY(pa.trendline.price1)}
                  x2={toX(history.length - 1)}
                  y2={toY(pa.trendline.endPrice)}
                  stroke={pa.trendline.type === 'BEARISH_TL_RETEST' ? '#fb7185' : '#38bdf8'}
                  strokeWidth="1.5"
                  strokeDasharray="4 2"
                />
                <text
                  x={toX(pa.trendline.idx2)}
                  y={toY(pa.trendline.price2) - 5}
                  fill={pa.trendline.type === 'BEARISH_TL_RETEST' ? '#fda4af' : '#7dd3fc'}
                  fontSize="8.2"
                  fontWeight="700"
                >
                  {pa.trendline.label}
                </text>
              </g>
            )}

            {/* Active Signal Entry & SL Lines */}
            {activeSignals.map((sig) => (
              <g key={sig.id}>
                <line
                  x1={padL}
                  x2={width - padR}
                  y1={toY(sig.entry)}
                  y2={toY(sig.entry)}
                  stroke={sig.direction === 'BUY' ? '#22c55e' : '#ef4444'}
                  strokeWidth="1"
                  strokeDasharray="2 2"
                />
                <line
                  x1={padL}
                  x2={width - padR}
                  y1={toY(sig.slActive)}
                  y2={toY(sig.slActive)}
                  stroke="#f43f5e"
                  strokeWidth="0.9"
                  strokeDasharray="3 3"
                  strokeOpacity="0.7"
                />
              </g>
            ))}

            {/* Area & Price Line */}
            {areaPath && <path d={areaPath} fill={`url(#${gradId})`} />}
            {linePath && (
              <path
                d={linePath}
                fill="none"
                stroke={accentColor}
                strokeWidth="2.1"
                strokeLinejoin="round"
                strokeLinecap="round"
              />
            )}

            {/* Micro High/Low Wicks (visual clue for Wick vs Body OB) */}
            {history.map((h, i) => {
              const x = toX(i);
              return (
                <g key={h.time}>
                  <line
                    x1={x}
                    x2={x}
                    y1={toY(h.high)}
                    y2={toY(h.low)}
                    stroke={accentColor}
                    strokeOpacity="0.35"
                    strokeWidth="1.2"
                  />
                  <circle cx={x} cy={toY(h.price)} r="1.9" fill={accentColor} />
                </g>
              );
            })}

            {/* Live Price Tag */}
            {lastPoint && (
              <g>
                <line
                  x1={padL}
                  x2={width - padR}
                  y1={toY(lastPoint.price)}
                  y2={toY(lastPoint.price)}
                  stroke={accentColor}
                  strokeWidth="0.9"
                  strokeDasharray="2 2"
                  strokeOpacity="0.75"
                />
                <rect
                  x={width - padR + 2}
                  y={toY(lastPoint.price) - 9}
                  width={padR - 4}
                  height={18}
                  rx="4"
                  fill={feed.status === 'LIVE' ? accentColor : '#e11d48'}
                />
                <text
                  x={width - padR + 6}
                  y={toY(lastPoint.price) + 3.5}
                  fill="#090d16"
                  fontSize="9.5"
                  fontWeight="700"
                  fontFamily="JetBrains Mono, monospace"
                >
                  {fmtPrice(asset, lastPoint.price)}
                </text>
              </g>
            )}

            {/* Bottom note */}
            <text x={padL + 2} y={height - 6} fill="#475569" fontSize="9">
              {feed.status === 'OFFLINE'
                ? 'OFFLINE - HARGA BEKU'
                : `Bank OB: ${config.zoneImbalanceSource} • Midpoint ${config.showZoneMidpoint ? 'ON' : 'OFF'}`}
            </text>
          </svg>
        )}
      </div>

      {/* Bank OB Zone Telemetry Strip */}
      <div className="grid grid-cols-2 sm:grid-cols-3 gap-2 text-[11px]">
        <div
          className="rounded-lg px-2.5 py-1.5 border border-sky-500/25"
          style={{ backgroundColor: accentSoft.replace('0.18', '0.03') }}
        >
          <div className="text-sky-400 font-semibold">Buy Zone (Demand)</div>
          <div className="font-mono-num text-slate-200 mt-0.5 truncate">
            {ob.nearestBuyZone
              ? `${fmtPrice(asset, ob.nearestBuyZone.bottom)} – ${fmtPrice(asset, ob.nearestBuyZone.top)}`
              : '—'}
          </div>
          {ob.nearestBuyZone && config.showZoneMidpoint && (
            <div className="text-[10px] text-slate-400 font-mono-num">
              Mid: {fmtPrice(asset, ob.nearestBuyZone.midpoint)}
            </div>
          )}
        </div>

        <div className="rounded-lg px-2.5 py-1.5 bg-rose-500/5 border border-rose-500/25">
          <div className="text-rose-400 font-semibold">Sell Zone (Supply)</div>
          <div className="font-mono-num text-slate-200 mt-0.5 truncate">
            {ob.nearestSellZone
              ? `${fmtPrice(asset, ob.nearestSellZone.bottom)} – ${fmtPrice(asset, ob.nearestSellZone.top)}`
              : '—'}
          </div>
          {ob.nearestSellZone && config.showZoneMidpoint && (
            <div className="text-[10px] text-slate-400 font-mono-num">
              Mid: {fmtPrice(asset, ob.nearestSellZone.midpoint)}
            </div>
          )}
        </div>

        <div className="col-span-2 sm:col-span-1 rounded-lg px-2.5 py-1.5 bg-slate-900/80 border border-slate-800">
          <div className="text-slate-400 font-semibold">Tahap Mendatar</div>
          <div className="text-slate-200 mt-0.5 flex items-center justify-between">
            <span className="font-mono-num">
              {ob.levels.length}/{config.maxKeptLevels}
            </span>
            <span className="text-[10px] text-emerald-400 font-semibold">
              {ob.zones.filter((z) => !z.tested).length} Fresh OB
            </span>
          </div>
          <div className="text-[10px] text-slate-500">
            Erase Midpoint: {config.eraseZoneOnMidpointViolation ? 'ON' : 'OFF'}
          </div>
        </div>
      </div>
    </div>
  );
};

// =============================================================================
// MAIN APP
// =============================================================================

export default function App() {
  const [btcFeed, setBtcFeed] = useState<FeedState>({
    price: null,
    prevPrice: null,
    source: '—',
    status: 'INIT',
    lastUpdated: null,
    errorMsg: '',
    history: [],
  });

  const [goldFeed, setGoldFeed] = useState<FeedState>({
    price: null,
    prevPrice: null,
    source: '—',
    status: 'INIT',
    lastUpdated: null,
    errorMsg: '',
    history: [],
  });

  const [obConfig, setObConfig] = useState<BankOBConfig>(DEFAULT_OB_CONFIG);
  const [showOBModal, setShowOBModal] = useState(false);

  const [signals, setSignals] = useState<Signal[]>(() => loadLS<Signal[]>(LS_KEYS.signals, []));
  const [journal, setJournal] = useState<JournalEntry[]>(() => loadLS<JournalEntry[]>(LS_KEYS.journal, []));
  const [rrRatio, setRrRatio] = useState<number>(() => loadLS<number>(LS_KEYS.rr, 1.5));
  const [h1GateEnabled, setH1GateEnabled] = useState<boolean>(() => loadLS<boolean>(LS_KEYS.h1Gate, true));
  const [circuit, setCircuit] = useState<CircuitState>(() =>
    loadLS<CircuitState>(LS_KEYS.circuit, {
      consecutiveSL: { BTC: 0, GOLD: 0 },
      lockedUntil: { BTC: 0, GOLD: 0 },
    })
  );

  const [autoScan, setAutoScan] = useState<boolean>(true);
  const [lastScanTime, setLastScanTime] = useState<number | null>(null);
  const [scanNote, setScanNote] = useState<string>('Menunggu sekurang-kurangnya 8 titik harga live...');
  const [nowTick, setNowTick] = useState<number>(Date.now());
  const [perfFilter, setPerfFilter] = useState<string>('Semua');

  // Pending 2x confirmation tracker per asset-TF
  const confirmRef = useRef<Record<string, PendingConfirm>>({});
  // Hysteresis tracker arah terakhir setiap asset-TF (elak signal berkelip)
  const lastBiasRef = useRef<Record<string, Direction>>({});
  // Cooldown tracker selepas signal ditutup (persist ke localStorage)
  const cooldownRef = useRef<Record<string, number>>(loadLS<Record<string, number>>(LS_KEYS.cooldowns, {}));
  // Sejarah makro (hingga 180 perubahan harga unik setiap aset) untuk kekal ingat arah besar GOLD/BTC
  const macroHistoryRef = useRef<Record<Asset, number[]>>(
    loadLS<Record<Asset, number[]>>(LS_KEYS.macro, { BTC: [], GOLD: [] })
  );
  // Mesej status setiap slot TF untuk ketelusan kenapa AI belum letak signal
  const slotStatusRef = useRef<Record<string, string>>({});
  // Latest refs for polling/timer without re-creating intervals
  const btcFeedRef = useRef(btcFeed);
  const goldFeedRef = useRef(goldFeed);
  const obConfigRef = useRef(obConfig);
  const signalsRef = useRef(signals);
  const journalRef = useRef(journal);
  const rrRatioRef = useRef(rrRatio);
  const h1GateRef = useRef(h1GateEnabled);
  const circuitRef = useRef(circuit);

  useEffect(() => {
    btcFeedRef.current = btcFeed;
  }, [btcFeed]);
  useEffect(() => {
    goldFeedRef.current = goldFeed;
  }, [goldFeed]);
  useEffect(() => {
    obConfigRef.current = obConfig;
  }, [obConfig]);
  useEffect(() => {
    signalsRef.current = signals;
    saveLS(LS_KEYS.signals, signals);
  }, [signals]);
  useEffect(() => {
    journalRef.current = journal;
    saveLS(LS_KEYS.journal, journal);
  }, [journal]);
  useEffect(() => {
    rrRatioRef.current = rrRatio;
    saveLS(LS_KEYS.rr, rrRatio);
  }, [rrRatio]);
  useEffect(() => {
    h1GateRef.current = h1GateEnabled;
    saveLS(LS_KEYS.h1Gate, h1GateEnabled);
  }, [h1GateEnabled]);
  useEffect(() => {
    circuitRef.current = circuit;
    saveLS(LS_KEYS.circuit, circuit);
  }, [circuit]);

  // Bank OB & Price Action live analysis for both assets
  const btcOB = useMemo(() => analyzeBankOB(btcFeed.history, obConfig), [btcFeed.history, obConfig]);
  const goldOB = useMemo(() => analyzeBankOB(goldFeed.history, obConfig), [goldFeed.history, obConfig]);
  const btcPA = useMemo(() => analyzePriceAction(btcFeed.history, 'BTC'), [btcFeed.history]);
  const goldPA = useMemo(() => analyzePriceAction(goldFeed.history, 'GOLD'), [goldFeed.history]);

  // Enjin Pembelajaran AI berasaskan rekod Jurnal sebenar
  const aiLearning = useMemo(() => {
    const comboStats: Record<string, { total: number; wins: number; winRate: number }> = {};
    for (const j of journal) {
      const k = `${j.asset}-${j.tf}-${j.direction}`;
      if (!comboStats[k]) comboStats[k] = { total: 0, wins: 0, winRate: 0 };
      comboStats[k].total += 1;
      if (j.pnlPts > 0) comboStats[k].wins += 1;
    }
    Object.values(comboStats).forEach((s) => {
      s.winRate = s.total > 0 ? Math.round((s.wins / s.total) * 100) : 0;
    });
    const blockedCombos = Object.entries(comboStats)
      .filter(([, s]) => s.total >= AI_LEARN_MIN_TRADES && s.winRate < AI_LEARN_BLOCK_WINRATE)
      .map(([k, s]) => `${k} (${s.winRate}%)`);
    return { comboStats, blockedCombos };
  }, [journal]);
  const aiLearningRef = useRef(aiLearning);
  useEffect(() => {
    aiLearningRef.current = aiLearning;
  }, [aiLearning]);

  // 1-second UI clock for expiry countdowns
  useEffect(() => {
    const id = setInterval(() => setNowTick(Date.now()), 1000);
    return () => clearInterval(id);
  }, []);

  // Poll live prices every 3 seconds
  useEffect(() => {
    let mounted = true;

    const appendPoint = (prev: FeedState, price: number, now: number): PricePoint[] => {
      const open = prev.price ?? price;
      const microSpread = Math.abs(price - open);
      const pad = Math.max(microSpread * 0.25, price * 0.00008);
      const point: PricePoint = {
        price,
        open,
        close: price,
        high: Math.max(open, price) + pad,
        low: Math.min(open, price) - pad,
        time: now,
      };
      return [...prev.history, point].slice(-MAX_HISTORY_POINTS);
    };

    const recordMacroPrice = (asset: Asset, price: number) => {
      const arr = macroHistoryRef.current[asset];
      const last = arr[arr.length - 1];
      const minStep = asset === 'GOLD' ? 0.25 : price * 0.00005;
      if (last === undefined || Math.abs(price - last) >= minStep) {
        const next = [...arr, price].slice(-180);
        macroHistoryRef.current[asset] = next;
        saveLS(LS_KEYS.macro, macroHistoryRef.current);
      }
    };

    const pollOnce = async () => {
      const now = Date.now();

      // Fetch BTC
      try {
        const res = await fetchLiveBTC();
        if (!mounted) return;
        recordMacroPrice('BTC', res.price);
        setBtcFeed((prev) => ({
          price: res.price,
          prevPrice: prev.price,
          source: res.source,
          status: 'LIVE',
          lastUpdated: now,
          errorMsg: '',
          history: appendPoint(prev, res.price, now),
        }));
      } catch (err) {
        if (!mounted) return;
        setBtcFeed((prev) => ({
          ...prev,
          status: 'OFFLINE',
          errorMsg: err instanceof Error ? err.message : 'Feed BTC gagal',
        }));
      }

      // Fetch GOLD XAU
      try {
        const res = await fetchLiveGOLD();
        if (!mounted) return;
        recordMacroPrice('GOLD', res.price);
        setGoldFeed((prev) => ({
          price: res.price,
          prevPrice: prev.price,
          source: res.source,
          status: 'LIVE',
          lastUpdated: now,
          errorMsg: '',
          history: appendPoint(prev, res.price, now),
        }));
      } catch (err) {
        if (!mounted) return;
        setGoldFeed((prev) => ({
          ...prev,
          status: 'OFFLINE',
          errorMsg: err instanceof Error ? err.message : 'Feed GOLD gagal',
        }));
      }
    };

    pollOnce();
    const interval = setInterval(pollOnce, POLL_INTERVAL_MS);
    return () => {
      mounted = false;
      clearInterval(interval);
    };
  }, []);

  // Helper tunggal untuk rekod trade tutup → Jurnal + Cooldown + Circuit Breaker
  const recordClosedTrades = useCallback((entries: JournalEntry[]) => {
    if (entries.length === 0) return;

    setJournal((prev) => {
      const existingIds = new Set(prev.map((e) => e.id));
      const fresh = entries.filter((e) => !existingIds.has(e.id));
      if (fresh.length === 0) return prev;
      return [...fresh, ...prev];
    });

    // Update cooldown (persist) & circuit breaker
    let cdChanged = false;
    for (const e of entries) {
      const key = `${e.asset}-${e.tf}`;
      cooldownRef.current[key] = e.closedAt + COOLDOWN_AFTER_CLOSE_MS[e.tf];
      delete confirmRef.current[key];
      cdChanged = true;
    }
    if (cdChanged) saveLS(LS_KEYS.cooldowns, cooldownRef.current);

    setCircuit((prev) => {
      const nextSL = { ...prev.consecutiveSL };
      const nextLock = { ...prev.lockedUntil };
      let changed = false;
      for (const e of entries) {
        if (e.pnlPts < 0 || e.status === 'SL HIT') {
          nextSL[e.asset] = (nextSL[e.asset] ?? 0) + 1;
          changed = true;
          if (nextSL[e.asset] >= CIRCUIT_BREAKER_SL_LIMIT) {
            nextLock[e.asset] = e.closedAt + CIRCUIT_BREAKER_LOCK_MS;
            nextSL[e.asset] = 0;
          }
        } else if (e.status === 'TP HIT' || e.status === 'PROFIT LOCK') {
          if (nextSL[e.asset] !== 0) {
            nextSL[e.asset] = 0;
            changed = true;
          }
        }
      }
      return changed ? { consecutiveSL: nextSL, lockedUntil: nextLock } : prev;
    });
  }, []);

  // Monitor active signals pada setiap tick harga live (TP HIT, SL HIT, AUTO BE @ 50% TP1, PROFIT LOCK @ TP1)
  useEffect(() => {
    const currentSignals = signalsRef.current;
    if (currentSignals.length === 0) return;

    const now = Date.now();
    const remaining: Signal[] = [];
    const closedEntries: JournalEntry[] = [];
    let anyChanged = false;

    for (const sig of currentSignals) {
      const feed = sig.asset === 'BTC' ? btcFeed : goldFeed;
      const currentPrice = feed.price;

      // Jika feed OFFLINE, kekalkan signal (tiada close palsu & tiada expired entry)
      if (feed.status !== 'LIVE' || currentPrice === null) {
        remaining.push(sig);
        continue;
      }

      // Stage 1 Auto Break-Even (BE): bila TP1 dah capai separuh (50% TP1), alih SL ke Entry (Risiko 0!)
      // Stage 2 Auto Profit Lock: bila TP1 penuh kena, kunci untung +25% TP1 supaya untung tak hilang jadi 0!
      let slActive = sig.slActive;
      let breakEvenActive = sig.breakEvenActive ?? false;
      let profitLockActive = sig.profitLockActive ?? false;
      const tp1Val = sig.tp1 ?? (sig.entry + sig.tpActive) / 2;
      const tp1Dist = Math.max(Math.abs(tp1Val - sig.entry), 0.0001);
      const favMove = sig.direction === 'BUY' ? currentPrice - sig.entry : sig.entry - currentPrice;
      if (!breakEvenActive && favMove >= tp1Dist * BE_TP1_HALF_RATIO) {
        breakEvenActive = true;
        slActive = sig.entry;
        anyChanged = true;
      }
      if (breakEvenActive && !profitLockActive && favMove >= tp1Dist) {
        profitLockActive = true;
        const lockDist = tp1Dist * 0.25;
        slActive = sig.direction === 'BUY' ? sig.entry + lockDist : sig.entry - lockDist;
        anyChanged = true;
      }

      const hitTP = sig.direction === 'BUY' ? currentPrice >= sig.tpActive : currentPrice <= sig.tpActive;
      const hitSL = sig.direction === 'BUY' ? currentPrice <= slActive : currentPrice >= slActive;

      // Bank OB midpoint / close violation check: perlukan 3 tick berturut-turut (elak CUT palsu!)
      let midpointTicks = sig.obMidpointTicks ?? 0;
      let closeTicks = sig.obCloseTicks ?? 0;
      if (sig.obZoneMidpoint !== null) {
        const isMidBreach =
          sig.direction === 'BUY'
            ? currentPrice < sig.obZoneMidpoint
            : currentPrice > sig.obZoneMidpoint;
        midpointTicks = isMidBreach ? Math.min(OB_BREACH_CONFIRM_TICKS, midpointTicks + 1) : 0;
      }
      if (sig.obZoneBottom !== null && sig.obZoneTop !== null) {
        const isCloseBreach =
          sig.direction === 'BUY'
            ? currentPrice < sig.obZoneBottom
            : currentPrice > sig.obZoneTop;
        closeTicks = isCloseBreach ? Math.min(OB_BREACH_CONFIRM_TICKS, closeTicks + 1) : 0;
      }
      const midpointBreached = midpointTicks >= OB_BREACH_CONFIRM_TICKS;
      const invalidated = closeTicks >= OB_BREACH_CONFIRM_TICKS;

      if (hitTP || hitSL) {
        anyChanged = true;
        const status: TradeStatus = hitTP
          ? 'TP HIT'
          : profitLockActive
            ? 'PROFIT LOCK'
            : breakEvenActive
              ? 'BE EXIT'
              : 'SL HIT';
        const closePrice = hitTP ? sig.tpActive : slActive;
        const pnlPts = sig.direction === 'BUY' ? closePrice - sig.entry : sig.entry - closePrice;
        closedEntries.push({
          id: `jrn-${sig.id}`,
          asset: sig.asset,
          tf: sig.tf,
          direction: sig.direction,
          signalType: sig.signalType,
          score: sig.score,
          entry: sig.entry,
          close: closePrice,
          sl: slActive,
          tp: sig.tpActive,
          pnlPts,
          status,
          obContext:
            profitLockActive && hitSL
              ? `${sig.obContext} (Profit Lock)`
              : breakEvenActive && hitSL
                ? `${sig.obContext} (BE Exit)`
                : sig.obContext,
          openedAt: sig.createdAt,
          closedAt: now,
        });
      } else {
        if (
          midpointTicks !== sig.obMidpointTicks ||
          closeTicks !== sig.obCloseTicks ||
          midpointBreached !== sig.obMidpointBreached ||
          invalidated !== sig.obInvalidated ||
          profitLockActive !== (sig.profitLockActive ?? false)
        ) {
          anyChanged = true;
        }
        remaining.push({
          ...sig,
          slActive,
          breakEvenActive,
          profitLockActive,
          obMidpointBreached: midpointBreached,
          obInvalidated: invalidated,
          obMidpointTicks: midpointTicks,
          obCloseTicks: closeTicks,
        });
      }
    }

    if (anyChanged) {
      setSignals(remaining);
    }
    if (closedEntries.length > 0) {
      recordClosedTrades(closedEntries);
    }
  }, [btcFeed.lastUpdated, btcFeed.price, btcFeed.status, goldFeed.lastUpdated, goldFeed.price, goldFeed.status, nowTick, recordClosedTrades]);

  // Manual CUT action (luar updater — 100% pasti masuk Jurnal!)
  const handleManualCut = useCallback(
    (sigId: string) => {
      const target = signalsRef.current.find((s) => s.id === sigId);
      if (!target) return;
      const now = Date.now();
      const feed = target.asset === 'BTC' ? btcFeedRef.current : goldFeedRef.current;
      const closePrice = feed.price ?? target.entry;
      const pnlPts = target.direction === 'BUY' ? closePrice - target.entry : target.entry - closePrice;

      setSignals((prev) => prev.filter((s) => s.id !== sigId));
      recordClosedTrades([
        {
          id: `jrn-${target.id}`,
          asset: target.asset,
          tf: target.tf,
          direction: target.direction,
          signalType: target.signalType,
          score: target.score,
          entry: target.entry,
          close: closePrice,
          sl: target.slActive,
          tp: target.tpActive,
          pnlPts,
          status: 'CUT MANUAL',
          obContext: target.obContext,
          openedAt: target.createdAt,
          closedAt: now,
        },
      ]);
    },
    [recordClosedTrades]
  );

  // Reset Circuit Breaker manual jika user mahu sambung awal
  const handleResetCircuit = useCallback((asset: Asset) => {
    setCircuit((prev) => ({
      consecutiveSL: { ...prev.consecutiveSL, [asset]: 0 },
      lockedUntil: { ...prev.lockedUntil, [asset]: 0 },
    }));
  }, []);

  // Manual BIAR action (acknowledges holding current position)
  const handleHold = useCallback((sigId: string) => {
    setSignals((prev) =>
      prev.map((s) => (s.id === sigId ? { ...s, holdAcknowledged: true } : s))
    );
  }, []);

  // SCAN SEMUA TF (BTC + GOLD x M5, M15, H1) — tapis ketat sebelum keluar signal
  const runScanAllTF = useCallback(() => {
    const now = Date.now();
    setLastScanTime(now);

    const bFeed = btcFeedRef.current;
    const gFeed = goldFeedRef.current;
    const cfg = obConfigRef.current;
    const currentRR = rrRatioRef.current;
    const h1Gate = h1GateRef.current;
    const circ = circuitRef.current;
    const learning = aiLearningRef.current;

    if (bFeed.status !== 'LIVE' && gFeed.status !== 'LIVE') {
      setScanNote('OFFLINE - HARGA BEKU: Scan dihentikan, tiada signal baru dijana.');
      return;
    }

    const candidates: Signal[] = [];
    const assets: Array<{ asset: Asset; feed: FeedState }> = [
      { asset: 'BTC', feed: bFeed },
      { asset: 'GOLD', feed: gFeed },
    ];

    let waitingHistory = 0;
    let confirming = 0;
    let filteredChop = 0;
    let filteredHTF = 0;
    let filteredLearn = 0;
    let filteredCircuit = 0;
    let coolingDown = 0;

    for (const { asset, feed } of assets) {
      // Never emit signals if asset feed is offline
      if (feed.status !== 'LIVE' || feed.price === null) continue;

      // Circuit Breaker check (3 SL berturut-turut → kunci 30 minit)
      const lockUntil = circ.lockedUntil[asset] ?? 0;
      if (now < lockUntil) {
        filteredCircuit += 3;
        for (const tf of TIMEFRAMES) {
          slotStatusRef.current[`${asset}-${tf}`] = `Circuit Breaker aktif (${fmtCountdown(lockUntil, now)}) — rehat selepas ${CIRCUIT_BREAKER_SL_LIMIT} SL berturut-turut`;
        }
        continue;
      }

      // History requirement: minimum 8 points
      if (feed.history.length < MIN_HISTORY_FOR_SIGNAL) {
        waitingHistory += 1;
        continue;
      }

      const ob = analyzeBankOB(feed.history, cfg);
      const pa = analyzePriceAction(feed.history, asset);
      // Macro EMA Gate (menggunakan sejarah panjang unik dalam localStorage supaya GOLD tak lawan trend besar!)
      const macro = computeMacroTrend(macroHistoryRef.current[asset], feed.history, asset);
      // H1 MTF Gate: kira arah H1 terlebih dahulu sebagai penapis utama M5/M15
      const h1Trend = computeTrendForTF(feed.history, 'H1', lastBiasRef.current[`${asset}-H1`], asset);
      // H1 AKTIF ANCHOR: jika H1 sedang berjalan (cth: H1 SELL), M5/M15 DILARANG buka arah lawan (BUY)!
      const activeH1 = signalsRef.current.find((s) => s.asset === asset && s.tf === 'H1');
      const activeAssetSignals = signalsRef.current.filter((s) => s.asset === asset);
      const minStackDist = SL_DISTANCES[asset].H1 * 0.15;

      for (const tf of TIMEFRAMES) {
        const key = `${asset}-${tf}`;

        // 1) Cooldown selepas tutup trade (elak signal baru keluar setiap minit)
        const cdUntil = cooldownRef.current[key] ?? 0;
        if (now < cdUntil) {
          coolingDown += 1;
          slotStatusRef.current[key] = `Cooldown ${fmtCountdown(cdUntil, now)} selepas trade terakhir`;
          continue;
        }

        // 2) Tapis pasaran mendatar / chop + hysteresis buffer + buang flat ticks
        const trend = computeTrendForTF(feed.history, tf, lastBiasRef.current[key], asset);
        if (!trend) {
          filteredChop += 1;
          delete confirmRef.current[key];
          slotStatusRef.current[key] = 'Pasaran mendatar / chop — AI tunggu trend jelas';
          continue;
        }

        // 2b) Anti-chase spike filter: elak entry semasa lonjakan tick abnormal
        if (trend.isSpike) {
          filteredChop += 1;
          delete confirmRef.current[key];
          slotStatusRef.current[key] = 'Lonjakan spike dikesan — tunggu retest/pullback stabil';
          continue;
        }

        // 2c) HARD-LOCK: jangan sekali-kali buka M5/M15 lawan signal H1 yang sedang AKTIF!
        if (tf !== 'H1' && activeH1 && activeH1.direction !== trend.direction) {
          filteredHTF += 1;
          delete confirmRef.current[key];
          slotStatusRef.current[key] = `Dikunci H1 Aktif: ${trend.direction} disekat sebab H1 ${activeH1.direction} sedang jalan`;
          continue;
        }

        // 2d) Anti-Stacking: jangan buka entry baru terlalu dekat dengan entry aktif lain pada aset sama
        const tooCloseToActive = activeAssetSignals.some(
          (s) => s.tf !== tf && Math.abs(feed.price! - s.entry) < minStackDist
        );
        if (tooCloseToActive) {
          filteredChop += 1;
          delete confirmRef.current[key];
          slotStatusRef.current[key] = `Anti-Stacking: harga terlalu dekat entry ${asset} lain yang aktif`;
          continue;
        }

        // 2e) Wajib pengesahan Price Action sebenar untuk M5 & M15 (buang entry lemah tanpa tag!)
        const hasBullPA =
          pa.sbrRbs.type === 'RBS_FLIP' ||
          pa.trendline.type === 'BULLISH_TL_RETEST' ||
          pa.engulfing.type === 'BULLISH_ENGULFING';
        const hasBearPA =
          pa.sbrRbs.type === 'SBR_FLIP' ||
          pa.trendline.type === 'BEARISH_TL_RETEST' ||
          pa.engulfing.type === 'BEARISH_ENGULFING';
        const hasMatchingPA = trend.direction === 'BUY' ? hasBullPA : hasBearPA;
        if (tf !== 'H1' && !hasMatchingPA) {
          filteredChop += 1;
          delete confirmRef.current[key];
          slotStatusRef.current[key] = `Tunggu konfirmasi ${trend.direction === 'BUY' ? 'RBS Flip / TL Retest / Bull Engulf' : 'SBR Flip / TL Retest / Bear Engulf'}`;
          continue;
        }

        // 2f) Macro EMA Trend Gate: halang BUY bila SELL masih kuat (dan sebaliknya)
        const againstMacro =
          (trend.direction === 'BUY' && macro.bias === 'BEARISH') ||
          (trend.direction === 'SELL' && macro.bias === 'BULLISH');
        if (againstMacro) {
          filteredHTF += 1;
          delete confirmRef.current[key];
          slotStatusRef.current[key] = `Ditapis Macro EMA: ${trend.direction} disekat sebab ${macro.bias === 'BEARISH' ? 'SELL' : 'BUY'} masih kuat`;
          continue;
        }

        // 3) H1 MTF Gate: M5 & M15 mesti searah dengan H1 (jika aktif)
        if (h1Gate && tf !== 'H1' && h1Trend && h1Trend.direction !== trend.direction) {
          filteredHTF += 1;
          delete confirmRef.current[key];
          slotStatusRef.current[key] = `Ditapis H1 Gate: ${tf} ${trend.direction} lawan H1 ${h1Trend.direction}`;
          continue;
        }

        // 3b) Jangan lawan arah Bank OB HTF Bias
        const againstHTF =
          (trend.direction === 'BUY' && ob.htfBias === 'BEARISH') ||
          (trend.direction === 'SELL' && ob.htfBias === 'BULLISH');
        if (againstHTF) {
          filteredHTF += 1;
          delete confirmRef.current[key];
          slotStatusRef.current[key] = `Ditapis: ${trend.direction} lawan arah HTF (${ob.htfBias})`;
          continue;
        }

        // 4) Elak entry betul-betul berhampiran zon OB lawan yang masih segar
        const nearOpposingFreshOB =
          trend.direction === 'BUY'
            ? ob.nearestSellZone &&
              !ob.nearestSellZone.tested &&
              Math.abs(ob.nearestSellZone.bottom - feed.price) < SL_DISTANCES[asset][tf] * 0.35
            : ob.nearestBuyZone &&
              !ob.nearestBuyZone.tested &&
              Math.abs(feed.price - ob.nearestBuyZone.top) < SL_DISTANCES[asset][tf] * 0.35;
        if (nearOpposingFreshOB) {
          filteredHTF += 1;
          delete confirmRef.current[key];
          slotStatusRef.current[key] = `Ditapis: terlalu dekat zon ${trend.direction === 'BUY' ? 'Sell' : 'Buy'} OB segar`;
          continue;
        }

        // 4b) Pembelajaran AI daripada Jurnal: sekat kombinasi jika win rate rendah (<45% selepas >=4 trade)
        const comboKey = `${asset}-${tf}-${trend.direction}`;
        const comboStat = learning.comboStats[comboKey];
        if (comboStat && comboStat.total >= AI_LEARN_MIN_TRADES && comboStat.winRate < AI_LEARN_BLOCK_WINRATE) {
          filteredLearn += 1;
          delete confirmRef.current[key];
          slotStatusRef.current[key] = `Disekat AI Learning: win rate ${comboStat.winRate}% (${comboStat.wins}/${comboStat.total})`;
          continue;
        }
        const learnBoost =
          comboStat && comboStat.total >= AI_LEARN_MIN_TRADES && comboStat.winRate >= 65 ? 2 : 0;

        // 5) Pengesahan 2X berturut-turut
        const prevConf = confirmRef.current[key];
        let newCount = 1;
        if (prevConf && prevConf.direction === trend.direction) {
          newCount = Math.min(2, prevConf.count + 1);
        }
        confirmRef.current[key] = {
          direction: trend.direction,
          count: newCount,
          lastScanAt: now,
        };

        if (newCount >= 2) {
          lastBiasRef.current[key] = trend.direction;
          slotStatusRef.current[key] = 'CONFIRMED 2X • Setup kukuh disahkan';
          candidates.push(
            buildSignalCandidate(
              asset,
              tf,
              trend.direction,
              trend.signalType,
              trend.momentum,
              feed.price,
              ob,
              pa,
              currentRR,
              learnBoost,
              now
            )
          );
        } else {
          confirming += 1;
          slotStatusRef.current[key] = `Confirm 1/2 (${trend.direction}) — menunggu pengesahan ke-2`;
        }
      }
    }

    let addedCount = 0;
    setSignals((prev) => {
      const next = [...prev];
      const existingKeys = new Set(prev.map((s) => `${s.asset}-${s.tf}`));

      // Highest score first, max 6 active, 1 best per asset+TF, no duplicates
      const sorted = candidates.sort((a, b) => b.score - a.score);
      for (const cand of sorted) {
        if (next.length >= MAX_ACTIVE_SIGNALS) break;
        const key = `${cand.asset}-${cand.tf}`;
        if (existingKeys.has(key)) continue;
        next.push(cand);
        existingKeys.add(key);
        addedCount += 1;
      }
      return next;
    });

    if (addedCount > 0) {
      setScanNote(`Sah! ${addedCount} signal CONFIRMED 2X (R:R 1:${currentRR} • H1 Gate ${h1Gate ? 'ON' : 'OFF'}).`);
    } else if (waitingHistory > 0 && confirming === 0 && filteredChop === 0) {
      setScanNote(
        `Mengumpul sejarah live (${Math.min(bFeed.history.length, gFeed.history.length)}/${MIN_HISTORY_FOR_SIGNAL} titik minimum)...`
      );
    } else if (confirming > 0) {
      setScanNote(`Sedang mengesahkan ${confirming} TF (1/2) — AI tunggu Confirm 2X sebelum papar.`);
    } else if (filteredCircuit > 0 || filteredLearn > 0 || coolingDown > 0 || filteredChop > 0 || filteredHTF > 0) {
      setScanNote(
        `Tapisan: ${filteredChop} chop/spike, ${filteredHTF} HTF/OB, ${filteredLearn} AI-Learn, ${coolingDown} cooldown${filteredCircuit > 0 ? ', Circuit Breaker ON' : ''}.`
      );
    } else {
      setScanNote('Semua slot aktif telah dipenuhi atau tiada setup baharu yang betul-betul confirm.');
    }
  }, []);

  // Auto-scan setiap 20 saat (lebih stabil — elak signal bertukar setiap minit)
  useEffect(() => {
    if (!autoScan) return;
    const id = setInterval(() => {
      runScanAllTF();
    }, AUTO_SCAN_INTERVAL_MS);
    return () => clearInterval(id);
  }, [autoScan, runScanAllTF]);

  // Compute CADANGAN AI — tenang & tidak terus suruh CUT selepas entry
  const getAIAdvice = (sig: Signal, currentPrice: number | null): {
    label: AIAdvice;
    lossPct: number;
    pnlPts: number;
    reason: string;
    inGrace: boolean;
  } => {
    if (currentPrice === null) {
      return { label: 'BIAR DULU', lossPct: 0, pnlPts: 0, reason: 'Harga beku', inGrace: false };
    }
    const pnlPts = sig.direction === 'BUY' ? currentPrice - sig.entry : sig.entry - currentPrice;

    // Jika Profit Lock atau Auto Break-Even aktif, SL sudah selamat → risiko 0 / untung dikunci!
    if (sig.profitLockActive) {
      return {
        label: 'BIAR DULU',
        lossPct: 0,
        pnlPts,
        reason: 'PROFIT LOCK AKTIF — untung +25% TP1 sudah dikunci',
        inGrace: false,
      };
    }
    if (sig.breakEvenActive) {
      return {
        label: 'BIAR DULU',
        lossPct: 0,
        pnlPts,
        reason: 'Auto Break-Even AKTIF — SL di Entry (Risiko 0)',
        inGrace: false,
      };
    }

    const slDistance = Math.max(Math.abs(sig.entry - sig.slActive), 0.0001);
    const lossPct = pnlPts < 0 ? Math.min(100, (Math.abs(pnlPts) / slDistance) * 100) : 0;

    const elapsedMs = Date.now() - sig.createdAt;
    const graceMs = GRACE_PERIOD_MS[sig.tf];
    const inGrace = elapsedMs < graceMs;

    // Tempoh bertenang selepas entry: elak panik CUT pada noise awal (kecuali hampir kena SL >= 85%)
    if (inGrace && lossPct < 85) {
      const remainSec = Math.max(0, Math.ceil((graceMs - elapsedMs) / 1000));
      return {
        label: 'BIAR DULU',
        lossPct,
        pnlPts,
        reason:
          pnlPts >= 0
            ? 'Entry baru & dalam untung — biar setup jalan'
            : `Tempoh bertenang (${remainSec}s) — rugi terkawal ${lossPct.toFixed(0)}%`,
        inGrace: true,
      };
    }

    // Bank OB Violation hanya diambil kira selepas 3 tick berturut-turut + rugi signifikan
    if (sig.obInvalidated && obConfig.eraseZoneOnCloseViolation && lossPct >= 60) {
      return {
        label: 'CUT SEKARANG',
        lossPct,
        pnlPts,
        reason: `OB Close Violation (${OB_BREACH_CONFIRM_TICKS} tick) + rugi ${lossPct.toFixed(0)}%`,
        inGrace: false,
      };
    }
    if (sig.obMidpointBreached && obConfig.eraseZoneOnMidpointViolation && lossPct >= 45) {
      return {
        label: 'BERSEDIA CUT',
        lossPct,
        pnlPts,
        reason: `Midpoint OB pecah (${OB_BREACH_CONFIRM_TICKS} tick) — pantau rapat`,
        inGrace: false,
      };
    }

    if (lossPct >= 82) {
      return {
        label: 'CUT SEKARANG',
        lossPct,
        pnlPts,
        reason: `Rugi ${lossPct.toFixed(0)}% hampir sentuh SL`,
        inGrace: false,
      };
    }
    if (lossPct >= 55) {
      return {
        label: 'BERSEDIA CUT',
        lossPct,
        pnlPts,
        reason: `Rugi ${lossPct.toFixed(0)}% menghampiri SL`,
        inGrace: false,
      };
    }
    return {
      label: 'BIAR DULU',
      lossPct,
      pnlPts,
      reason: pnlPts >= 0 ? 'Dalam zon untung — hold ikut TP' : `Rugi terkawal (${lossPct.toFixed(0)}%) — beri ruang bernafas`,
      inGrace: false,
    };
  };

  // Performance metrics grouped by filter
  const perfTabs = ['Semua', 'BTC', 'GOLD', 'M5', 'M15', 'H1', 'Pullback', 'DIRECT', 'RSS'];
  const filteredJournal = useMemo(() => {
    if (perfFilter === 'Semua') return journal;
    if (perfFilter === 'BTC' || perfFilter === 'GOLD') {
      return journal.filter((j) => j.asset === perfFilter);
    }
    if (perfFilter === 'M5' || perfFilter === 'M15' || perfFilter === 'H1') {
      return journal.filter((j) => j.tf === perfFilter);
    }
    return journal.filter((j) => j.signalType === perfFilter);
  }, [journal, perfFilter]);

  const perfStats = useMemo(() => {
    const total = filteredJournal.length;
    const wins = filteredJournal.filter((j) => j.pnlPts > 0).length;
    const losses = filteredJournal.filter((j) => j.pnlPts < 0).length;
    const tpHits = filteredJournal.filter((j) => j.status === 'TP HIT').length;
    const slHits = filteredJournal.filter((j) => j.status === 'SL HIT').length;
    const cuts = filteredJournal.filter((j) => j.status === 'CUT MANUAL').length;
    const totalPnl = filteredJournal.reduce((sum, j) => sum + j.pnlPts, 0);
    const winRate = total > 0 ? Math.round((wins / total) * 100) : 0;
    return { total, wins, losses, tpHits, slHits, cuts, totalPnl, winRate };
  }, [filteredJournal]);

  const anyOffline = btcFeed.status === 'OFFLINE' || goldFeed.status === 'OFFLINE';
  const allLive = btcFeed.status === 'LIVE' && goldFeed.status === 'LIVE';

  const renderSignalCard = (asset: Asset, tf: Timeframe) => {
    const isBTC = asset === 'BTC';
    const feed = isBTC ? btcFeed : goldFeed;
    const ob = isBTC ? btcOB : goldOB;
    const sig = signals.find((s) => s.asset === asset && s.tf === tf);
    const confirmState = confirmRef.current[`${asset}-${tf}`];

    if (!sig) {
      return (
        <div
          key={`${asset}-${tf}`}
          className={`rounded-xl border border-dashed p-3.5 bg-[#0c1322]/70 flex flex-col gap-2 ${
            isBTC ? 'border-orange-500/25' : 'border-yellow-500/25'
          }`}
        >
          <div className="flex items-center justify-between">
            <span
              className={`text-xs font-extrabold px-2 py-0.5 rounded ${
                isBTC
                  ? 'bg-orange-500/15 text-orange-300'
                  : 'bg-yellow-500/15 text-yellow-300'
              }`}
            >
              {tf}
            </span>
            <span className="text-[11px] text-slate-400 font-medium">
              SL Asas: {SL_DISTANCES[asset][tf]} • Rujukan H1
            </span>
          </div>
          <div className="text-xs text-slate-400 flex items-center justify-between gap-2 pt-1">
            <span>
              {feed.status === 'OFFLINE'
                ? 'OFFLINE - HARGA BEKU'
                : feed.history.length < MIN_HISTORY_FOR_SIGNAL
                  ? `Kumpul sejarah live (${feed.history.length}/${MIN_HISTORY_FOR_SIGNAL})`
                  : slotStatusRef.current[`${asset}-${tf}`]
                    ? slotStatusRef.current[`${asset}-${tf}`]
                    : confirmState
                      ? `Menunggu Confirm 2X (${confirmState.count}/2 • ${confirmState.direction})`
                      : 'AI tunggu setup betul-betul confirm...'}
            </span>
            <span className="text-[10px] px-1.5 py-0.5 rounded bg-slate-800 text-slate-400 shrink-0">
              {ob.zones.filter((z) => !z.tested).length} Fresh OB
            </span>
          </div>
        </div>
      );
    }

    const advice = getAIAdvice(sig, feed.price);
    const isBuy = sig.direction === 'BUY';

    const adviceColor =
      advice.label === 'CUT SEKARANG'
        ? 'bg-rose-600/25 border-rose-500 text-rose-300'
        : advice.label === 'BERSEDIA CUT'
          ? 'bg-amber-500/20 border-amber-400 text-amber-300'
          : 'bg-emerald-500/15 border-emerald-500/60 text-emerald-300';

    return (
      <div
        key={sig.id}
        className={`rounded-xl border p-3.5 sm:p-4 bg-[#0f1729] flex flex-col gap-3 shadow-lg transition-all ${
          isBTC ? 'border-orange-500/45' : 'border-yellow-500/45'
        }`}
      >
        {/* Top Row */}
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-1.5 flex-wrap">
            <span
              className={`text-xs font-extrabold px-2 py-0.5 rounded ${
                isBTC ? 'bg-orange-500 text-slate-950' : 'bg-yellow-400 text-slate-950'
              }`}
            >
              {sig.tf}
            </span>
            <span
              className={`text-xs font-extrabold px-2 py-0.5 rounded flex items-center gap-1 ${
                isBuy ? 'bg-emerald-500/20 text-emerald-300' : 'bg-rose-500/20 text-rose-300'
              }`}
            >
              {isBuy ? <TrendingUp className="w-3.5 h-3.5" /> : <TrendingDown className="w-3.5 h-3.5" />}
              {sig.direction}
            </span>
            <span className="text-xs font-bold px-2 py-0.5 rounded bg-slate-800 text-slate-100 font-mono-num">
              {sig.score}%
            </span>
            <span className="text-[11px] font-semibold px-2 py-0.5 rounded bg-sky-500/15 text-sky-300">
              {sig.signalType}
            </span>
            <span className="text-[10px] font-bold px-1.5 py-0.5 rounded bg-slate-800/90 text-slate-300 font-mono-num">
              1:{sig.rrRatio ?? 1}
            </span>
          </div>
          <div className="flex items-center gap-1.5">
            {sig.breakEvenActive && (
              <span
                className={`text-[10px] font-bold px-2 py-0.5 rounded-full border ${
                  sig.profitLockActive
                    ? 'bg-emerald-500/20 text-emerald-300 border-emerald-400/50'
                    : 'bg-amber-500/20 text-amber-300 border-amber-400/50'
                }`}
              >
                {sig.profitLockActive ? 'PROFIT LOCK' : 'BE AKTIF'}
              </span>
            )}
            <span className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-emerald-500/20 text-emerald-300 flex items-center gap-1">
              <CheckCircle2 className="w-3 h-3" />
              CONFIRMED 2X
            </span>
          </div>
        </div>

        {/* Price Action Tags (SBR/RBS Flip + TL Break & Retest + Engulfing) */}
        {sig.setupTags && sig.setupTags.length > 0 && (
          <div className="flex flex-wrap gap-1.5">
            {sig.setupTags.map((tag) => (
              <span
                key={tag}
                className="text-[10px] font-bold px-2 py-0.5 rounded-md bg-violet-500/15 border border-violet-400/35 text-violet-200"
              >
                {tag}
              </span>
            ))}
          </div>
        )}

        {/* Prices Grid */}
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-xs">
          <div className="rounded-lg bg-slate-900/90 border border-slate-800 p-2">
            <div className="text-[10px] text-slate-400 uppercase font-semibold">Entry</div>
            <div className="font-mono-num font-bold text-slate-100 mt-0.5">
              {fmtPrice(asset, sig.entry)}
            </div>
          </div>
          <div className={`rounded-lg bg-slate-900/90 p-2 border ${sig.breakEvenActive ? 'border-amber-400/50' : 'border-rose-500/30'}`}>
            <div className={`text-[10px] uppercase font-semibold ${sig.breakEvenActive ? 'text-amber-300' : 'text-rose-400'}`}>
              {sig.breakEvenActive ? 'SL (BE)' : 'SL'}
            </div>
            <div className={`font-mono-num font-bold mt-0.5 ${sig.breakEvenActive ? 'text-amber-200' : 'text-rose-300'}`}>
              {fmtPrice(asset, sig.slActive)}
            </div>
          </div>
          <div className="rounded-lg bg-slate-900/90 border border-emerald-500/30 p-2">
            <div className="text-[10px] text-emerald-400 uppercase font-semibold">TP</div>
            <div className="font-mono-num font-bold text-emerald-300 mt-0.5">
              {fmtPrice(asset, sig.tpActive)}
            </div>
          </div>
          <div className="rounded-lg bg-slate-900/90 border border-slate-700 p-2">
            <div className="text-[10px] text-slate-400 uppercase font-semibold">Now</div>
            <div
              className={`font-mono-num font-bold mt-0.5 ${
                advice.pnlPts >= 0 ? 'text-emerald-300' : 'text-rose-300'
              }`}
            >
              {fmtPrice(asset, feed.price)}
            </div>
          </div>
        </div>

        {/* TP1 & Auto Break-Even Trigger Strip */}
        <div className="grid grid-cols-2 gap-2 text-[11px] font-mono-num">
          <div className="rounded-lg bg-slate-900/70 border border-emerald-500/20 px-2.5 py-1.5 flex items-center justify-between">
            <span className="text-slate-400 font-sans text-[10px] font-semibold">TP1 (50%)</span>
            <span className="text-emerald-300 font-bold">
              {fmtPrice(asset, sig.tp1 ?? (sig.entry + sig.tpActive) / 2)}
            </span>
          </div>
          <div className={`rounded-lg px-2.5 py-1.5 border flex items-center justify-between ${sig.breakEvenActive ? 'bg-amber-500/15 border-amber-400/40' : 'bg-slate-900/70 border-slate-800'}`}>
            <span className="text-slate-400 font-sans text-[10px] font-semibold">BE @ 50% TP1</span>
            <span className={`font-bold ${sig.breakEvenActive ? 'text-amber-300' : 'text-sky-300'}`}>
              {sig.breakEvenActive
                ? 'AKTIF'
                : fmtPrice(asset, sig.beTriggerPrice ?? sig.entry + (sig.tpActive - sig.entry) * 0.25)}
            </span>
          </div>
        </div>

        {/* Bank OB by Ariffin Confluence Strip */}
        <div className="rounded-lg bg-slate-900/80 border border-slate-800 px-2.5 py-2 text-[11px] flex flex-col gap-1">
          <div className="flex flex-wrap items-center justify-between gap-1">
            <span className="font-semibold text-sky-300 flex items-center gap-1">
              <Layers className="w-3.5 h-3.5" />
              {sig.obContext}
            </span>
            {sig.obZoneMidpoint !== null && (
              <span className={`font-mono-num text-[10px] ${sig.obMidpointBreached ? 'text-rose-400 font-bold' : 'text-slate-300'}`}>
                Mid OB: {fmtPrice(asset, sig.obZoneMidpoint)}
                {sig.obMidpointBreached ? ' (PECAH)' : ''}
              </span>
            )}
          </div>
        </div>

        {/* PnL & Active Status Row (Tiada Expired Entry) */}
        <div className="flex items-center justify-between text-xs px-0.5">
          <div className="flex items-center gap-2">
            <span className="text-slate-400">PnL Semasa:</span>
            <span
              className={`font-mono-num font-bold ${
                advice.pnlPts >= 0 ? 'text-emerald-400' : 'text-rose-400'
              }`}
            >
              {fmtPts(asset, advice.pnlPts)} pts
            </span>
          </div>
          <div className="flex items-center gap-1 text-slate-400 font-mono-num text-[11px]">
            <Clock className="w-3.5 h-3.5 text-slate-500" />
            <span>Masuk: {fmtTime(sig.createdAt)}</span>
          </div>
        </div>

        {/* Big CADANGAN AI Box */}
        <div className={`rounded-xl border-2 p-2.5 text-center ${adviceColor}`}>
          <div className="text-[10px] font-bold tracking-widest uppercase opacity-80">
            CADANGAN AI
          </div>
          <div className="text-lg sm:text-xl font-black tracking-tight mt-0.5 flex items-center justify-center gap-2">
            {advice.label === 'CUT SEKARANG' ? (
              <ShieldAlert className="w-5 h-5" />
            ) : advice.label === 'BERSEDIA CUT' ? (
              <AlertTriangle className="w-5 h-5" />
            ) : (
              <ShieldCheck className="w-5 h-5" />
            )}
            {advice.label}
          </div>
          <div className="text-[11px] opacity-90 mt-0.5 font-medium">{advice.reason}</div>
          {advice.lossPct > 0 && (
            <div className="w-full h-1.5 bg-slate-900/70 rounded-full overflow-hidden mt-2">
              <div
                className={`h-full transition-all duration-300 ${
                  advice.lossPct >= 70
                    ? 'bg-rose-500'
                    : advice.lossPct >= 40
                      ? 'bg-amber-400'
                      : 'bg-emerald-400'
                }`}
                style={{ width: `${Math.min(100, advice.lossPct)}%` }}
              />
            </div>
          )}
        </div>

        {/* Action Buttons */}
        <div className="grid grid-cols-2 gap-2">
          <button
            onClick={() => handleManualCut(sig.id)}
            className="py-2 px-3 rounded-lg bg-rose-600 hover:bg-rose-500 active:scale-[0.98] text-white font-bold text-xs transition flex items-center justify-center gap-1.5 cursor-pointer"
          >
            <Square className="w-3.5 h-3.5 fill-current" />
            CUT
          </button>
          <button
            onClick={() => handleHold(sig.id)}
            className={`py-2 px-3 rounded-lg font-bold text-xs transition flex items-center justify-center gap-1.5 cursor-pointer ${
              sig.holdAcknowledged
                ? 'bg-emerald-600/30 border border-emerald-500/60 text-emerald-200'
                : 'bg-slate-800 hover:bg-slate-700 text-slate-100 border border-slate-700'
            }`}
          >
            <Play className="w-3.5 h-3.5" />
            {sig.holdAcknowledged ? 'BIAR (DITANDA)' : 'BIAR'}
          </button>
        </div>
      </div>
    );
  };

  return (
    <div className="min-h-screen bg-[#090d16] text-slate-100 pb-12">
      <div className="max-w-7xl mx-auto px-3 sm:px-5 pt-4 flex flex-col gap-5">
        {/* ================================================================ */}
        {/* TOP BAR: FEED STATUS + LIVE PRICES BTC & GOLD                    */}
        {/* ================================================================ */}
        <header className="rounded-2xl bg-[#0e1526] border border-slate-800 p-4 flex flex-col gap-4 shadow-xl">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-3">
              <div className="w-10 h-10 rounded-xl bg-gradient-to-br from-orange-500 to-yellow-500 flex items-center justify-center shadow-lg">
                <Activity className="w-5 h-5 text-slate-950 stroke-[2.5]" />
              </div>
              <div>
                <h1 className="text-lg sm:text-xl font-extrabold tracking-tight text-white">
                  AI TRADING ASSISTANT
                </h1>
                <p className="text-[11px] sm:text-xs text-slate-400">
                  Live BTC &amp; GOLD XAU • Integrasi <span className="text-sky-400 font-semibold">Bank OB by Ariffin</span> (SL/TP Standard)
                </p>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <span
                className={`px-3 py-1.5 rounded-full text-xs font-extrabold flex items-center gap-1.5 border ${
                  anyOffline
                    ? 'bg-rose-500/20 border-rose-500 text-rose-300'
                    : allLive
                      ? 'bg-emerald-500/15 border-emerald-500/60 text-emerald-300'
                      : 'bg-amber-500/15 border-amber-500/50 text-amber-300'
                }`}
              >
                {anyOffline ? (
                  <>
                    <WifiOff className="w-3.5 h-3.5" />
                    OFFLINE - HARGA BEKU
                  </>
                ) : allLive ? (
                  <>
                    <Wifi className="w-3.5 h-3.5" />
                    LIVE • 3s UPDATE
                  </>
                ) : (
                  <>
                    <RefreshCw className="w-3.5 h-3.5 animate-spin" />
                    MENYAMBUNG...
                  </>
                )}
              </span>

              <button
                onClick={() => setShowOBModal(true)}
                className="px-3 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 border border-slate-700 text-slate-100 text-xs font-semibold flex items-center gap-1.5 transition cursor-pointer"
              >
                <SlidersHorizontal className="w-3.5 h-3.5 text-sky-400" />
                Bank OB Setting
              </button>
            </div>
          </div>

          {/* Live Price Ticker Cards */}
          <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
            {/* BTC Live Price */}
            <div className="rounded-xl bg-[#090f1d] border border-orange-500/35 px-4 py-3 flex items-center justify-between gap-3">
              <div>
                <div className="flex items-center gap-2">
                  <span className="text-xs font-extrabold text-orange-400">BTC / USD</span>
                  <span
                    className={`text-[10px] font-bold px-1.5 py-0.5 rounded ${
                      btcFeed.status === 'LIVE'
                        ? 'bg-emerald-500/20 text-emerald-300'
                        : 'bg-rose-500/20 text-rose-300'
                    }`}
                  >
                    {btcFeed.status === 'LIVE' ? 'LIVE' : btcFeed.status === 'OFFLINE' ? 'OFFLINE - HARGA BEKU' : 'INIT'}
                  </span>
                  <span className="text-[11px] text-slate-400">{btcFeed.source}</span>
                </div>
                <div className="text-[11px] text-slate-500 mt-1 font-mono-num">
                  Update: {fmtTime(btcFeed.lastUpdated)} • Sejarah: {btcFeed.history.length}/30
                </div>
              </div>
              <div className="text-right">
                <div className="text-2xl sm:text-3xl font-black font-mono-num text-white">
                  {btcFeed.price !== null ? `$${fmtPrice('BTC', btcFeed.price)}` : '—'}
                </div>
                {btcFeed.price !== null && btcFeed.prevPrice !== null && (
                  <div
                    className={`text-[11px] font-mono-num font-semibold ${
                      btcFeed.price >= btcFeed.prevPrice ? 'text-emerald-400' : 'text-rose-400'
                    }`}
                  >
                    {btcFeed.price >= btcFeed.prevPrice ? '▲' : '▼'}{' '}
                    {Math.abs(btcFeed.price - btcFeed.prevPrice).toFixed(2)}
                  </div>
                )}
              </div>
            </div>

            {/* GOLD Live Price */}
            <div className="rounded-xl bg-[#090f1d] border border-yellow-500/35 px-4 py-3 flex items-center justify-between gap-3">
              <div>
                <div className="flex items-center gap-2">
                  <span className="text-xs font-extrabold text-yellow-400">GOLD XAU / USD</span>
                  <span
                    className={`text-[10px] font-bold px-1.5 py-0.5 rounded ${
                      goldFeed.status === 'LIVE'
                        ? 'bg-emerald-500/20 text-emerald-300'
                        : 'bg-rose-500/20 text-rose-300'
                    }`}
                  >
                    {goldFeed.status === 'LIVE' ? 'LIVE' : goldFeed.status === 'OFFLINE' ? 'OFFLINE - HARGA BEKU' : 'INIT'}
                  </span>
                  <span className="text-[11px] text-slate-400">{goldFeed.source}</span>
                </div>
                <div className="text-[11px] text-slate-500 mt-1 font-mono-num">
                  Update: {fmtTime(goldFeed.lastUpdated)} • Sejarah: {goldFeed.history.length}/30
                </div>
              </div>
              <div className="text-right">
                <div className="text-2xl sm:text-3xl font-black font-mono-num text-white">
                  {goldFeed.price !== null ? `$${fmtPrice('GOLD', goldFeed.price)}` : '—'}
                </div>
                {goldFeed.price !== null && goldFeed.prevPrice !== null && (
                  <div
                    className={`text-[11px] font-mono-num font-semibold ${
                      goldFeed.price >= goldFeed.prevPrice ? 'text-emerald-400' : 'text-rose-400'
                    }`}
                  >
                    {goldFeed.price >= goldFeed.prevPrice ? '▲' : '▼'}{' '}
                    {Math.abs(goldFeed.price - goldFeed.prevPrice).toFixed(2)}
                  </div>
                )}
              </div>
            </div>
          </div>
        </header>

        {/* ================================================================ */}
        {/* MIDDLE: 2 LIVE CHARTS (BTC & GOLD) WITH BANK OB ZONES            */}
        {/* ================================================================ */}
        <section className="grid grid-cols-1 lg:grid-cols-2 gap-4">
          <LiveOBChart
            asset="BTC"
            feed={btcFeed}
            ob={btcOB}
            pa={btcPA}
            config={obConfig}
            activeSignals={signals.filter((s) => s.asset === 'BTC')}
          />
          <LiveOBChart
            asset="GOLD"
            feed={goldFeed}
            ob={goldOB}
            pa={goldPA}
            config={obConfig}
            activeSignals={signals.filter((s) => s.asset === 'GOLD')}
          />
        </section>

        {/* ================================================================ */}
        {/* SCAN CONTROLS, R:R, H1 GATE, SESSION & CIRCUIT BREAKER           */}
        {/* ================================================================ */}
        {(() => {
          const session = getTradingSession(nowTick);
          const btcLocked = nowTick < (circuit.lockedUntil.BTC ?? 0);
          const goldLocked = nowTick < (circuit.lockedUntil.GOLD ?? 0);
          return (
            <section className="rounded-xl bg-[#0e1526] border border-slate-800 p-3.5 flex flex-col gap-2.5">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    onClick={runScanAllTF}
                    className="px-4 py-2 rounded-lg bg-gradient-to-r from-orange-500 to-yellow-500 hover:brightness-110 active:scale-[0.98] text-slate-950 font-extrabold text-xs sm:text-sm flex items-center gap-2 shadow-md transition cursor-pointer"
                  >
                    <Target className="w-4 h-4" />
                    SCAN SEMUA TF
                  </button>

                  <button
                    onClick={() => setAutoScan((v) => !v)}
                    className={`px-3.5 py-2 rounded-lg font-bold text-xs sm:text-sm border transition flex items-center gap-1.5 cursor-pointer ${
                      autoScan
                        ? 'bg-emerald-500/20 border-emerald-500/70 text-emerald-300'
                        : 'bg-slate-800 border-slate-700 text-slate-300 hover:bg-slate-700'
                    }`}
                  >
                    <span
                      className={`w-2 h-2 rounded-full ${autoScan ? 'bg-emerald-400 animate-pulse' : 'bg-slate-500'}`}
                    />
                    AUTO SCAN: {autoScan ? 'ON' : 'OFF'}
                  </button>

                  <div className="flex items-center rounded-lg bg-slate-900 border border-slate-700 p-0.5 text-[11px] font-bold">
                    <span className="px-2 text-slate-400">R:R</span>
                    {RR_OPTIONS.map((r) => (
                      <button
                        key={r}
                        onClick={() => setRrRatio(r)}
                        className={`px-2 py-1 rounded-md transition cursor-pointer ${
                          rrRatio === r
                            ? 'bg-sky-500 text-slate-950'
                            : 'text-slate-300 hover:bg-slate-800'
                        }`}
                      >
                        1:{r}
                      </button>
                    ))}
                  </div>

                  <button
                    onClick={() => setH1GateEnabled((v) => !v)}
                    className={`px-3 py-2 rounded-lg font-bold text-xs border transition cursor-pointer ${
                      h1GateEnabled
                        ? 'bg-sky-500/20 border-sky-400/70 text-sky-300'
                        : 'bg-slate-800 border-slate-700 text-slate-400 hover:bg-slate-700'
                    }`}
                    title="Jika ON, signal M5 dan M15 mesti searah dengan trend H1"
                  >
                    H1 GATE: {h1GateEnabled ? 'ON' : 'OFF'}
                  </button>
                </div>

                <div className="text-[11px] sm:text-xs text-slate-400 flex flex-col sm:items-end gap-0.5">
                  <div className="flex flex-wrap items-center gap-2">
                    <span
                      className={`px-2 py-0.5 rounded-full text-[10px] font-bold border ${
                        session.quality === 'TINGGI'
                          ? 'bg-emerald-500/15 border-emerald-500/50 text-emerald-300'
                          : session.quality === 'RENDAH'
                            ? 'bg-rose-500/15 border-rose-500/50 text-rose-300'
                            : 'bg-amber-500/15 border-amber-500/50 text-amber-300'
                      }`}
                    >
                      {session.label}
                    </span>
                    <span className="font-semibold text-slate-200">
                      Aktif: {signals.length}/{MAX_ACTIVE_SIGNALS} • {fmtTime(lastScanTime)}
                    </span>
                  </div>
                  <span className="text-slate-400">{scanNote}</span>
                </div>
              </div>

              {(btcLocked || goldLocked || aiLearning.blockedCombos.length > 0) && (
                <div className="flex flex-wrap items-center gap-2 pt-2 border-t border-slate-800/80 text-[11px]">
                  {btcLocked && (
                    <div className="flex items-center gap-2 px-2.5 py-1 rounded-lg bg-rose-500/15 border border-rose-500/40 text-rose-300">
                      <span>Circuit Breaker BTC: {fmtCountdown(circuit.lockedUntil.BTC, nowTick)}</span>
                      <button
                        onClick={() => handleResetCircuit('BTC')}
                        className="underline font-bold hover:text-white cursor-pointer"
                      >
                        Reset
                      </button>
                    </div>
                  )}
                  {goldLocked && (
                    <div className="flex items-center gap-2 px-2.5 py-1 rounded-lg bg-rose-500/15 border border-rose-500/40 text-rose-300">
                      <span>Circuit Breaker GOLD: {fmtCountdown(circuit.lockedUntil.GOLD, nowTick)}</span>
                      <button
                        onClick={() => handleResetCircuit('GOLD')}
                        className="underline font-bold hover:text-white cursor-pointer"
                      >
                        Reset
                      </button>
                    </div>
                  )}
                  {aiLearning.blockedCombos.length > 0 && (
                    <span className="px-2.5 py-1 rounded-lg bg-sky-500/10 border border-sky-500/30 text-sky-300">
                      AI Learning sekat: {aiLearning.blockedCombos.join(', ')}
                    </span>
                  )}
                </div>
              )}
            </section>
          );
        })()}

        {/* ================================================================ */}
        {/* SIGNALS: 2 COLUMNS — LEFT BTC (ORANGE), RIGHT GOLD (YELLOW)      */}
        {/* Each column ordered: M5 top, M15 middle, H1 bottom               */}
        {/* ================================================================ */}
        <section className="grid grid-cols-1 lg:grid-cols-2 gap-4">
          {/* Left Column: BTC (Orange) */}
          <div className="rounded-2xl border border-orange-500/35 bg-[#0c1220] p-3.5 sm:p-4 flex flex-col gap-3">
            <div className="flex items-center justify-between border-b border-orange-500/20 pb-2.5">
              <div className="flex items-center gap-2">
                <span className="w-3 h-3 rounded-full bg-orange-500" />
                <h2 className="text-sm sm:text-base font-extrabold text-orange-400">
                  BTC / USD SIGNALS
                </h2>
              </div>
              <span className="text-[11px] text-slate-400 font-mono-num">
                M5 350 • M15 560 • H1 1050
              </span>
            </div>
            <div className="flex flex-col gap-3">
              {TIMEFRAMES.map((tf) => renderSignalCard('BTC', tf))}
            </div>
          </div>

          {/* Right Column: GOLD (Yellow) */}
          <div className="rounded-2xl border border-yellow-500/35 bg-[#0c1220] p-3.5 sm:p-4 flex flex-col gap-3">
            <div className="flex items-center justify-between border-b border-yellow-500/20 pb-2.5">
              <div className="flex items-center gap-2">
                <span className="w-3 h-3 rounded-full bg-yellow-400" />
                <h2 className="text-sm sm:text-base font-extrabold text-yellow-400">
                  GOLD XAU SIGNALS
                </h2>
              </div>
              <span className="text-[11px] text-slate-400 font-mono-num">
                M5 5 • M15 8 • H1 15
              </span>
            </div>
            <div className="flex flex-col gap-3">
              {TIMEFRAMES.map((tf) => renderSignalCard('GOLD', tf))}
            </div>
          </div>
        </section>

        {/* ================================================================ */}
        {/* BOTTOM: PRESTASI AI & JURNAL LENGKAP                             */}
        {/* ================================================================ */}
        <section className="rounded-2xl bg-[#0e1526] border border-slate-800 p-4 flex flex-col gap-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="text-base font-extrabold text-white flex items-center gap-2">
              <BarChart3 className="w-5 h-5 text-sky-400" />
              PRESTASI AI
            </h2>
            <div className="flex flex-wrap gap-1.5">
              {perfTabs.map((tab) => (
                <button
                  key={tab}
                  onClick={() => setPerfFilter(tab)}
                  className={`px-2.5 py-1 rounded-lg text-[11px] font-bold transition cursor-pointer ${
                    perfFilter === tab
                      ? 'bg-sky-500 text-slate-950'
                      : 'bg-slate-800/80 text-slate-300 hover:bg-slate-700'
                  }`}
                >
                  {tab}
                </button>
              ))}
            </div>
          </div>

          {/* Stats Row */}
          <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-2.5">
            <div className="rounded-xl bg-[#090f1d] border border-slate-800 p-3">
              <div className="text-[10px] text-slate-400 uppercase font-semibold">Jumlah Trade</div>
              <div className="text-xl font-black font-mono-num text-white mt-0.5">{perfStats.total}</div>
            </div>
            <div className="rounded-xl bg-[#090f1d] border border-slate-800 p-3">
              <div className="text-[10px] text-slate-400 uppercase font-semibold">Win Rate</div>
              <div className="text-xl font-black font-mono-num text-sky-400 mt-0.5">
                {perfStats.winRate}%
              </div>
            </div>
            <div className="rounded-xl bg-[#090f1d] border border-slate-800 p-3">
              <div className="text-[10px] text-slate-400 uppercase font-semibold">TP / SL</div>
              <div className="text-xl font-black font-mono-num mt-0.5">
                <span className="text-emerald-400">{perfStats.tpHits}</span>
                <span className="text-slate-600 mx-1">/</span>
                <span className="text-rose-400">{perfStats.slHits}</span>
              </div>
            </div>
            <div className="rounded-xl bg-[#090f1d] border border-slate-800 p-3">
              <div className="text-[10px] text-slate-400 uppercase font-semibold">Manual Cut</div>
              <div className="text-xl font-black font-mono-num text-amber-300 mt-0.5">
                {perfStats.cuts}
              </div>
            </div>
            <div className="rounded-xl bg-[#090f1d] border border-slate-800 p-3">
              <div className="text-[10px] text-slate-400 uppercase font-semibold">Menang / Kalah</div>
              <div className="text-xl font-black font-mono-num mt-0.5">
                <span className="text-emerald-400">{perfStats.wins}</span>
                <span className="text-slate-600 mx-1">/</span>
                <span className="text-rose-400">{perfStats.losses}</span>
              </div>
            </div>
            <div className="rounded-xl bg-[#090f1d] border border-slate-800 p-3">
              <div className="text-[10px] text-slate-400 uppercase font-semibold">Jumlah PnL (pts)</div>
              <div
                className={`text-xl font-black font-mono-num mt-0.5 ${
                  perfStats.totalPnl >= 0 ? 'text-emerald-400' : 'text-rose-400'
                }`}
              >
                {perfStats.totalPnl > 0 ? '+' : ''}
                {perfStats.totalPnl.toFixed(2)}
              </div>
            </div>
          </div>

          {/* Complete Journal Table */}
          <div className="mt-2">
            <div className="flex flex-wrap items-center justify-between gap-2 mb-2">
              <div className="flex items-center gap-2">
                <h3 className="text-sm font-bold text-slate-200">
                  Jurnal Lengkap ({filteredJournal.length})
                </h3>
                <span className="text-[10px] px-2 py-0.5 rounded-full bg-emerald-500/15 text-emerald-300 border border-emerald-500/30 font-semibold">
                  Auto-Simpan Kekal
                </span>
              </div>
              {journal.length > 0 && (
                <div className="flex items-center gap-3">
                  <button
                    onClick={() => exportJournalCSV(filteredJournal)}
                    className="text-[11px] font-semibold text-sky-400 hover:text-sky-300 transition cursor-pointer"
                  >
                    Export CSV
                  </button>
                  <button
                    onClick={() => setJournal([])}
                    className="text-[11px] text-slate-400 hover:text-rose-400 transition cursor-pointer"
                  >
                    Kosongkan Jurnal
                  </button>
                </div>
              )}
            </div>

            <div className="overflow-x-auto rounded-xl border border-slate-800 bg-[#090f1d]">
              <table className="w-full text-left border-collapse text-xs min-w-[740px]">
                <thead className="bg-slate-900/90 text-slate-400 text-[11px] uppercase">
                  <tr>
                    <th className="py-2.5 px-3">Asset</th>
                    <th className="py-2.5 px-3">TF</th>
                    <th className="py-2.5 px-3">Arah</th>
                    <th className="py-2.5 px-3">Jenis</th>
                    <th className="py-2.5 px-3">Entry → Close</th>
                    <th className="py-2.5 px-3">PnL</th>
                    <th className="py-2.5 px-3">Status</th>
                    <th className="py-2.5 px-3">Konteks OB</th>
                    <th className="py-2.5 px-3">Masa</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-800/80">
                  {filteredJournal.length === 0 ? (
                    <tr>
                      <td colSpan={9} className="py-8 text-center text-slate-500">
                        Tiada rekod jurnal lagi. Signal yang kena TP, SL, Expired atau Cut Manual akan masuk ke sini secara automatik.
                      </td>
                    </tr>
                  ) : (
                    filteredJournal.map((j) => (
                      <tr key={j.id} className="hover:bg-slate-800/35 transition">
                        <td
                          className={`py-2.5 px-3 font-extrabold ${
                            j.asset === 'BTC' ? 'text-orange-400' : 'text-yellow-400'
                          }`}
                        >
                          {j.asset}
                        </td>
                        <td className="py-2.5 px-3 font-bold text-slate-200">{j.tf}</td>
                        <td
                          className={`py-2.5 px-3 font-bold ${
                            j.direction === 'BUY' ? 'text-emerald-400' : 'text-rose-400'
                          }`}
                        >
                          {j.direction}
                        </td>
                        <td className="py-2.5 px-3 text-sky-300 font-semibold">{j.signalType}</td>
                        <td className="py-2.5 px-3 font-mono-num text-slate-200">
                          {fmtPrice(j.asset, j.entry)} → {fmtPrice(j.asset, j.close)}
                        </td>
                        <td
                          className={`py-2.5 px-3 font-mono-num font-bold ${
                            j.pnlPts >= 0 ? 'text-emerald-400' : 'text-rose-400'
                          }`}
                        >
                          {fmtPts(j.asset, j.pnlPts)}
                        </td>
                        <td className="py-2.5 px-3">
                          <span
                            className={`px-2 py-0.5 rounded text-[10px] font-bold ${
                              j.status === 'TP HIT' || j.status === 'PROFIT LOCK'
                                ? 'bg-emerald-500/20 text-emerald-300'
                                : j.status === 'SL HIT'
                                  ? 'bg-rose-500/20 text-rose-300'
                                  : j.status === 'CUT MANUAL'
                                    ? 'bg-amber-500/20 text-amber-300'
                                    : 'bg-slate-700 text-slate-300'
                            }`}
                          >
                            {j.status}
                          </span>
                        </td>
                        <td className="py-2.5 px-3 text-[11px] text-slate-400">
                          {j.obContext}
                        </td>
                        <td className="py-2.5 px-3 font-mono-num text-slate-400 text-[11px]">
                          {fmtTime(j.closedAt)}
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </section>
      </div>

      {/* ================================================================== */}
      {/* BANK OB BY ARIFFIN SETTINGS MODAL (MATCHING ATTACHED SCREENSHOTS)  */}
      {/* ================================================================== */}
      {showOBModal && (
        <div
          className="fixed inset-0 z-50 bg-black/75 backdrop-blur-sm flex items-center justify-center p-3"
          onClick={() => setShowOBModal(false)}
        >
          <div
            className="w-full max-w-md rounded-2xl bg-[#141416] border border-slate-700/90 shadow-2xl overflow-hidden flex flex-col max-h-[90vh]"
            onClick={(e) => e.stopPropagation()}
          >
            {/* Modal Header */}
            <div className="px-5 py-4 border-b border-slate-800 flex items-center justify-between">
              <div>
                <h2 className="text-base font-bold text-white">Bank OB by Ariffin</h2>
                <p className="text-[11px] text-slate-400">Inputs • Zon Struktur, Tahap Mendatar &amp; MTF</p>
              </div>
              <button
                onClick={() => setShowOBModal(false)}
                className="p-1.5 rounded-lg hover:bg-slate-800 text-slate-400 hover:text-white cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            {/* Modal Body */}
            <div className="p-5 overflow-y-auto flex flex-col gap-5 text-xs">
              {/* Group 1: Horizontal Levels Configuration */}
              <div className="flex flex-col gap-3">
                <div className="text-[10px] font-bold tracking-wider uppercase text-slate-400">
                  Horizontal Levels Configuration
                </div>

                <label className="flex items-center gap-2.5 cursor-pointer text-slate-200">
                  <input
                    type="checkbox"
                    checked={obConfig.displayHorizontalLevels}
                    onChange={(e) =>
                      setObConfig((c) => ({ ...c, displayHorizontalLevels: e.target.checked }))
                    }
                    className="w-4 h-4 accent-white rounded"
                  />
                  <span>Display Horizontal Levels</span>
                </label>

                <div className="flex items-center justify-between gap-3">
                  <span className="text-slate-300">Max Kept Levels</span>
                  <input
                    type="number"
                    min={1}
                    max={50}
                    value={obConfig.maxKeptLevels}
                    onChange={(e) =>
                      setObConfig((c) => ({
                        ...c,
                        maxKeptLevels: Math.max(1, Math.min(50, Number(e.target.value) || 20)),
                      }))
                    }
                    className="w-28 px-2.5 py-1.5 rounded-md bg-[#1f1f23] border border-slate-700 text-slate-100 font-mono-num"
                  />
                </div>

                <div className="flex items-center justify-between">
                  <span className="text-slate-300">Bullish Level Accent</span>
                  <input
                    type="color"
                    value={obConfig.bullishLevelAccent}
                    onChange={(e) =>
                      setObConfig((c) => ({ ...c, bullishLevelAccent: e.target.value }))
                    }
                    className="w-9 h-7 rounded bg-transparent border border-slate-600 cursor-pointer"
                  />
                </div>

                <div className="flex items-center justify-between">
                  <span className="text-slate-300">Bearish Level Accent</span>
                  <input
                    type="color"
                    value={obConfig.bearishLevelAccent}
                    onChange={(e) =>
                      setObConfig((c) => ({ ...c, bearishLevelAccent: e.target.value }))
                    }
                    className="w-9 h-7 rounded bg-transparent border border-slate-600 cursor-pointer"
                  />
                </div>

                <div className="flex items-center justify-between">
                  <span className="text-slate-300">Tested Level Gray</span>
                  <input
                    type="color"
                    value={obConfig.testedLevelGray}
                    onChange={(e) =>
                      setObConfig((c) => ({ ...c, testedLevelGray: e.target.value }))
                    }
                    className="w-9 h-7 rounded bg-transparent border border-slate-600 cursor-pointer"
                  />
                </div>
              </div>

              <div className="border-t border-slate-800" />

              {/* Group 2: Symmetric Zones Configuration */}
              <div className="flex flex-col gap-3">
                <div className="text-[10px] font-bold tracking-wider uppercase text-slate-400">
                  Symmetric Zones Configuration
                </div>

                <label className="flex items-center gap-2.5 cursor-pointer text-slate-200">
                  <input
                    type="checkbox"
                    checked={obConfig.displayStructuralZones}
                    onChange={(e) =>
                      setObConfig((c) => ({ ...c, displayStructuralZones: e.target.checked }))
                    }
                    className="w-4 h-4 accent-white rounded"
                  />
                  <span>Display Structural Zones</span>
                </label>

                <div className="flex items-center justify-between gap-3">
                  <span className="text-slate-300">Zone Imbalance Source</span>
                  <select
                    value={obConfig.zoneImbalanceSource}
                    onChange={(e) =>
                      setObConfig((c) => ({ ...c, zoneImbalanceSource: e.target.value as ZoneSource }))
                    }
                    className="w-28 px-2.5 py-1.5 rounded-md bg-[#1f1f23] border border-slate-700 text-slate-100"
                  >
                    <option value="Wick">Wick</option>
                    <option value="Body">Body</option>
                  </select>
                </div>

                <div className="flex items-center justify-between gap-3">
                  <span className="text-slate-300">Zone Projection Boundary</span>
                  <select
                    value={obConfig.zoneProjectionBoundary}
                    onChange={(e) =>
                      setObConfig((c) => ({
                        ...c,
                        zoneProjectionBoundary: e.target.value as ZoneSource,
                      }))
                    }
                    className="w-28 px-2.5 py-1.5 rounded-md bg-[#1f1f23] border border-slate-700 text-slate-100"
                  >
                    <option value="Wick">Wick</option>
                    <option value="Body">Body</option>
                  </select>
                </div>

                <div className="flex items-center justify-between gap-3">
                  <span className="text-slate-300">Max Active Zones Per Trend</span>
                  <input
                    type="number"
                    min={1}
                    max={15}
                    value={obConfig.maxActiveZonesPerTrend}
                    onChange={(e) =>
                      setObConfig((c) => ({
                        ...c,
                        maxActiveZonesPerTrend: Math.max(1, Math.min(15, Number(e.target.value) || 5)),
                      }))
                    }
                    className="w-28 px-2.5 py-1.5 rounded-md bg-[#1f1f23] border border-slate-700 text-slate-100 font-mono-num"
                  />
                </div>

                <div className="flex items-center justify-between">
                  <span className="text-slate-300">Demand Zone Fill</span>
                  <input
                    type="color"
                    value={obConfig.demandZoneFill}
                    onChange={(e) =>
                      setObConfig((c) => ({ ...c, demandZoneFill: e.target.value }))
                    }
                    className="w-9 h-7 rounded bg-transparent border border-slate-600 cursor-pointer"
                  />
                </div>

                <div className="flex items-center justify-between">
                  <span className="text-slate-300">Supply Zone Fill</span>
                  <input
                    type="color"
                    value={obConfig.supplyZoneFill}
                    onChange={(e) =>
                      setObConfig((c) => ({ ...c, supplyZoneFill: e.target.value }))
                    }
                    className="w-9 h-7 rounded bg-transparent border border-slate-600 cursor-pointer"
                  />
                </div>

                <div className="flex items-center justify-between">
                  <span className="text-slate-300">Tested Zone Fill</span>
                  <input
                    type="color"
                    value={obConfig.testedZoneFill}
                    onChange={(e) =>
                      setObConfig((c) => ({ ...c, testedZoneFill: e.target.value }))
                    }
                    className="w-9 h-7 rounded bg-transparent border border-slate-600 cursor-pointer"
                  />
                </div>

                <label className="flex items-center gap-2.5 cursor-pointer text-slate-200 pt-1">
                  <input
                    type="checkbox"
                    checked={obConfig.showZoneMidpoint}
                    onChange={(e) =>
                      setObConfig((c) => ({ ...c, showZoneMidpoint: e.target.checked }))
                    }
                    className="w-4 h-4 accent-white rounded"
                  />
                  <span>Show Zone Midpoint</span>
                </label>

                <label className="flex items-center gap-2.5 cursor-pointer text-slate-200">
                  <input
                    type="checkbox"
                    checked={obConfig.eraseZoneOnMidpointViolation}
                    onChange={(e) =>
                      setObConfig((c) => ({ ...c, eraseZoneOnMidpointViolation: e.target.checked }))
                    }
                    className="w-4 h-4 accent-white rounded"
                  />
                  <span>Erase Zone on Midpoint Violation</span>
                </label>

                <label className="flex items-center gap-2.5 cursor-pointer text-slate-200">
                  <input
                    type="checkbox"
                    checked={obConfig.eraseZoneOnCloseViolation}
                    onChange={(e) =>
                      setObConfig((c) => ({ ...c, eraseZoneOnCloseViolation: e.target.checked }))
                    }
                    className="w-4 h-4 accent-white rounded"
                  />
                  <span>Erase Zone on Close Violation</span>
                </label>
              </div>

              <div className="border-t border-slate-800" />

              {/* Group 3: Higher Resolution Timeframe */}
              <div className="flex flex-col gap-3">
                <div className="text-[10px] font-bold tracking-wider uppercase text-slate-400">
                  Higher Resolution Timeframe
                </div>

                <label className="flex items-center gap-2.5 cursor-pointer text-slate-200">
                  <input
                    type="checkbox"
                    checked={obConfig.enableMTFProjections}
                    onChange={(e) =>
                      setObConfig((c) => ({ ...c, enableMTFProjections: e.target.checked }))
                    }
                    className="w-4 h-4 accent-white rounded"
                  />
                  <span>Enable MTF Projections</span>
                </label>

                <div className="flex items-center justify-between gap-3">
                  <span className="text-slate-300">HTF Resolution</span>
                  <select
                    value={obConfig.htfResolution}
                    onChange={(e) =>
                      setObConfig((c) => ({ ...c, htfResolution: e.target.value as HTFResolution }))
                    }
                    className="w-28 px-2.5 py-1.5 rounded-md bg-[#1f1f23] border border-slate-700 text-slate-100"
                  >
                    <option value="1 hour">1 hour</option>
                    <option value="4 hours">4 hours</option>
                    <option value="1 day">1 day</option>
                  </select>
                </div>

                <div className="flex items-center justify-between">
                  <span className="text-slate-300">HTF Demand Fill</span>
                  <input
                    type="color"
                    value={obConfig.htfDemandFill}
                    onChange={(e) =>
                      setObConfig((c) => ({ ...c, htfDemandFill: e.target.value }))
                    }
                    className="w-9 h-7 rounded bg-transparent border border-slate-600 cursor-pointer"
                  />
                </div>

                <div className="flex items-center justify-between">
                  <span className="text-slate-300">HTF Supply Fill</span>
                  <input
                    type="color"
                    value={obConfig.htfSupplyFill}
                    onChange={(e) =>
                      setObConfig((c) => ({ ...c, htfSupplyFill: e.target.value }))
                    }
                    className="w-9 h-7 rounded bg-transparent border border-slate-600 cursor-pointer"
                  />
                </div>
              </div>
            </div>

            {/* Modal Footer */}
            <div className="px-5 py-3.5 border-t border-slate-800 flex items-center justify-between gap-2 bg-[#111114]">
              <button
                onClick={() => setObConfig(DEFAULT_OB_CONFIG)}
                className="px-3 py-1.5 rounded-lg border border-slate-700 text-slate-300 hover:bg-slate-800 text-xs font-semibold cursor-pointer"
              >
                Defaults
              </button>
              <div className="flex items-center gap-2">
                <button
                  onClick={() => setShowOBModal(false)}
                  className="px-4 py-1.5 rounded-lg border border-slate-700 text-slate-200 hover:bg-slate-800 text-xs font-semibold cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  onClick={() => setShowOBModal(false)}
                  className="px-5 py-1.5 rounded-lg bg-white text-slate-950 hover:bg-slate-200 text-xs font-bold cursor-pointer"
                >
                  Ok
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
