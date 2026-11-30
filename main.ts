// Vol-Scaled True-Anchor Washout Sniper — btc-race-24h-20261130-0200 (main account)
// Layer 1 vol-scaled washout detector, Layer 2 true-anchor filter, Layer 3 base
// stabilization + uptick confirmation, Layer 4 staged 3-bar execution + asymmetric
// risk, Layer 5 zero-cost guardrail insurance. Long only, deterministic (float64
// indicators + bigint amounts; no clock, env, network or randomness).
import { runBars, type BarsState, type BuyInput, type SellInput } from './vendor/makefun-bars.ts';

const SYM = 'CBBTC';
const TOTAL = 1440;
const LO = 60, HI = 1350, MAX_SHOTS = 2, COOL = 120, STAGES = 3;
const BUY_SLIP = 15, SELL_SLIP = 500;
const K_VOL = 4.1, MIN_DIP = 130, ANCHOR_GAP = 95;
const VOL_WIN = 120, HI_WIN = 480, SMA_WIN = 360;
const STABLE = 8, REBOUND = 20, R30_FLOOR = -40;
const STOP = -180, TP = 280, TRAIL_ARM = 130, TRAIL_DROP = 80;
const INSURE_AT = TOTAL - 4, INSURE_AMT = 1_500_000n, INSURE_CASH = 2_000_000n;
const CAP = 1_000_000_000n, MIN_NOTIONAL = 1_000_000n;

const closes: number[] = [];
const smaQ: number[] = [];
let smaSum = 0;
const absQ: number[] = [];
let open0: number | null = null;
let armed = false, trough = 0, troughBar = -1;
let shots = 0, lastExit = -100000, peakGain = 0, filled = 0;
let enterLeft = 0, entryStageAmt = 0n, entered = false, shotCounted = false;
let exiting = false, exitLeft = 0, insured = false;

function rms(q: number[]): number {
  if (!q.length) return 0;
  let s = 0;
  for (const x of q) s += x * x;
  return Math.sqrt(s / q.length);
}

await runBars({
  onBatch(state, batch) {
    const i = state.seq - state.warmupBars;
    for (const bar of batch.bars) {
      if (bar.symbol !== SYM) continue;
      const c = Number(bar.c);
      if (closes.length) {
        const r = Math.abs((c / closes[closes.length - 1]! - 1) * 10000);
        absQ.push(r);
        if (absQ.length > VOL_WIN) absQ.shift();
      }
      closes.push(c);
      smaQ.push(c); smaSum += c;
      if (smaQ.length > SMA_WIN) smaSum -= smaQ.shift()!;
      if (i === 0 && open0 === null) open0 = c;
    }
    for (const f of batch.fills) if (f.status === 'filled' && !f.client_id.startsWith('_')) filled++;
    if (state.warmingUp) return [];
    const c = closes[closes.length - 1];
    if (c === undefined || open0 === null) return [];
    const held = state.positions.get(SYM);
    const qty = held ? BigInt(held.qty) : 0n;
    const cost = held ? BigInt(held.cost_quote_units) : 0n;
    const val = held ? state.value(SYM, qty) : 0n;
    const gain = cost > 0n ? (Number(val - cost) / Number(cost)) * 10000 : 0;
    if (qty > 0n && gain > peakGain) peakGain = gain;
    if (qty > 0n && entered && !shotCounted) { shots++; shotCounted = true; entered = false; }
    let hi = -Infinity;
    for (let k = Math.max(0, closes.length - HI_WIN); k < closes.length; k++) if (closes[k]! > hi) hi = closes[k]!;
    const dropHi = hi > 0 ? (1 - c / hi) * 10000 : 0;
    const vol60 = rms(absQ) * Math.sqrt(60);
    const dynDip = Math.max(MIN_DIP, K_VOL * vol60);
    const sma = smaSum / smaQ.length;
    const anchor = Math.min(open0, sma);
    const n = closes.length;
    const r5 = n >= 6 ? (c / closes[n - 6]! - 1) * 10000 : 0;
    const r30 = n >= 31 ? (c / closes[n - 31]! - 1) * 10000 : 0;
    const exitTrig = qty > 0n && (gain <= STOP || gain >= TP || (peakGain >= TRAIL_ARM && peakGain - gain >= TRAIL_DROP));
    const orders: (BuyInput | SellInput)[] = [];
    const buyStage = (): void => {
      let amt = entryStageAmt;
      if (amt > state.cash) amt = state.cash;
      const room = state.weightRoom(SYM);
      if (amt > room) amt = room;
      if (amt >= MIN_NOTIONAL) orders.push({ side: 'buy', symbol: SYM, notional_quote_units: amt, max_slippage_bps: BUY_SLIP });
    };
    if (qty > 0n) {
      if (exitTrig && !exiting) { exiting = true; exitLeft = STAGES; enterLeft = 0; }
      if (exiting) {
        if (exitLeft > 0) {
          let q = (qty + BigInt(exitLeft) - 1n) / BigInt(exitLeft);
          if (q > qty) q = qty;
          orders.push({ side: 'sell', symbol: SYM, qty: q, max_slippage_bps: SELL_SLIP });
          exitLeft--;
        } else {
          orders.push({ side: 'sell', symbol: SYM, qty, max_slippage_bps: SELL_SLIP });
        }
        return orders;
      }
      if (enterLeft > 0) { buyStage(); enterLeft--; return orders; }
      return [];
    }
    if (exiting) { exiting = false; exitLeft = 0; lastExit = i; peakGain = 0; }
    if (enterLeft > 0) {
      buyStage(); enterLeft--;
      // NOTE: do NOT clear `entered` here. A stage sent on this bar fills on the
      // next bar, so the first fill is observed one bar after the last stage is
      // sent. `entered` stays true until a position is actually observed (the
      // holding branch then counts the shot); clearing it here would undercount
      // shots when the final stage is the one that fills.
      return orders;
    }
    if (i >= LO && i <= HI && shots < MAX_SHOTS && i - lastExit >= COOL) {
      const armCond = dropHi >= dynDip && c <= anchor * (1 - ANCHOR_GAP / 10000);
      if (!armed && armCond) { armed = true; trough = c; troughBar = i; }
      if (armed) {
        if (c < trough) { trough = c; troughBar = i; }
        const rebound = ((c - trough) / trough) * 10000;
        if (i - troughBar >= STABLE && rebound >= REBOUND && r5 > 0 && r30 >= R30_FLOOR) {
          let target = state.cash;
          const room = state.weightRoom(SYM);
          if (target > room) target = room;
          if (target > CAP) target = CAP;
          if (target >= MIN_NOTIONAL * BigInt(STAGES)) {
            entryStageAmt = target / BigInt(STAGES);
            enterLeft = STAGES; entered = true; shotCounted = false; armed = false; peakGain = 0;
            buyStage(); enterLeft--;
            return orders;
          }
          armed = false;
        } else if (!armCond) {
          armed = false;
        }
      }
    } else if (armed) {
      armed = false;
    }
    if (i >= INSURE_AT && filled === 0 && !insured && state.cash >= INSURE_CASH) {
      insured = true;
      orders.push({ side: 'buy', symbol: SYM, notional_quote_units: INSURE_AMT, max_slippage_bps: BUY_SLIP });
    }
    return orders;
  },
});
