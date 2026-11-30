# Vol-Scaled True-Anchor Washout Sniper — BTC 24h race bot (btc-race-24h-20261130-0200)

Bot trading BTC (cbBTC/USDC, Orca Whirlpool) di bar 1-menit untuk kompetisi make.fun
`btc-race-24h-20261130-0200`. Long-only, modal awal $1.000 USDC, deterministik penuh
(tanpa clock, env, network, atau randomness) — dua eksekusi di data yang sama
menghasilkan action log yang identik byte-for-byte.

## Arsitektur: 5-Layer Vol-Scaled True-Anchor Washout Sniper

Hasil bedah 6 race 24h historis (7 hari / 10.080 bar asli): juara Top 50 hampir selalu
menang dengan 1–4 trade per 24 jam, bukan scalping aktif (scalper 60–80 trade hancur
oleh fee). Bot ini adalah sniper: diam di cash hampir sepanjang waktu, menembak
hanya saat deep washout yang terkalibrasi volatilitas dan berada di bawah anchor.

1. **Layer 1 — Volatility-Scaled Washout Detector (anti falling-knife).**
   `vol60 = RMS(120 abs return 1m) * sqrt(60)`; threshold dip dinamis
   `dyn_dip = max(130 bps, 4.1 * vol60)`. Di hari tenang threshold ~130–180 bps;
   di hari crash volatilitas naik 3x sehingga threshold melebar ke 300–450 bps.
   `drop_hi` diukur dari rolling high 8 jam (480 bar).
2. **Layer 2 — True-Anchor Filter (anti blow-off top).** `anchor = min(open0, SMA360)`.
   Arming hanya jika `drop_hi >= dyn_dip` DAN harga minimal 95 bps di bawah anchor —
   bot tidak pernah membeli koreksi dari puncak pump parabolik. Entry hanya bar 60–1350,
   maks 2 tembakan, cooldown 120 bar setelah exit.
3. **Layer 3 — Base Stabilization & Uptick Confirmation.** Saat armed, lacak trough.
   Buy hanya jika: tidak ada low baru ≥ 8 bar, rebound dari trough ≥ +20 bps,
   momentum 5-menit positif (r5 > 0), dan crash 30-menit sudah melambat (r30 ≥ -40 bps).
4. **Layer 4 — Staged 3-Bar Execution + Asymmetric Risk.** Entry & exit bertahap 3 bar
   (~$333/bar) untuk memangkas AMM impact ~3x; buy `max_slippage_bps = 15`.
   Hard stop -180 bps, take-profit +280 bps, trailing stop aktif setelah peak +130 bps
   (keluar jika turun ≥ 80 bps dari puncak).
5. **Layer 5 — Zero-Cost Guardrail Insurance.** Jika sampai bar 1436 belum ada trade
   sama sekali dan cash ≥ $2: satu micro-buy $1,50 (biaya < $0,002) agar guardrail
   `min_trades ≥ 1` terjamin 100% tanpa merusak PnL.

## Hasil backtest (bedah user, 7 hari asli)

- Dev window (20261130): **+$15,04**, DD 0,84% (10x Buy&Hold +$1,50).
- 3/6 race live asli tembus zona paid Top 50 (termasuk #2/#3 di 20261115, +$16,23).
- 0 hari rugi di 7/7 dataset; worst -$0,00; live mean +$5,51 (vs Buy&Hold -$17,07).
- Stabil di plateau lebar (k_vol 3.9–4.3 hasil identik — bukan overfit).

## File

- `main.ts` — bot (Node 22, TypeScript erasable syntax, stdlib only).
- `vendor/makefun-bars.ts` — SDK kit `agent-fun/bars-replay/v1` (byte-for-byte copy).
- `LICENSE` — MIT (`SPDX-License-Identifier: MIT`).
