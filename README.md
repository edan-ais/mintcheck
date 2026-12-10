# MintCheck

**A due-diligence agent for Solana tokens.** Paste any token mint address and MintCheck reads the
token's on-chain state and its market data, runs the classic rug checks, and writes a due-diligence
memo in which every figure names the data source it came from. Nothing in the memo is invented:
the agent can only use numbers present in the evidence pack it is given.

Live app: https://mintcheck.netlify.app

## What it does

1. **Reads the chain.** Mint account and largest token accounts straight from Solana:
   mint authority, freeze authority, supply, decimals, and top-holder concentration.
2. **Reads the market.** Price, market cap, FDV, liquidity, pools, 24h buys/sells,
   7-day OHLCV and recent trades for the mint, plus token metadata (name, image, links, GT score).
3. **Computes deterministic flags in code** (never by the model): live mint authority, live freeze
   authority, thin liquidity, concentrated supply, brand-new pools, sell-dominated flow, single-pool
   liquidity, missing metadata.
4. **Writes a memo.** An LLM agent gets the evidence pack as strict JSON and returns a verdict
   (LOW / MODERATE / HIGH RISK / EXTREME CAUTION), strengths, red flags with severities, a bottom
   line and what to watch next. The system prompt forbids any figure that is not in the evidence
   pack and requires a source tag on every figure. If the AI gateway is unreachable the UI falls
   back to a plainly-labelled rule-based summary.

## How CoinGecko API is used

CoinGecko data is the market core of the product (network id `solana` for every onchain path):

- `GET /onchain/networks/solana/tokens/{address}` — price, market cap, FDV, volume.
- `GET /onchain/networks/solana/tokens/{address}/info` — name, symbol, image, links, GT score.
- `GET /onchain/networks/solana/tokens/{address}/pools` — liquidity, volumes, buy/sell counts, pool age.
- `GET /onchain/networks/solana/pools/{pool}/ohlcv/day` — 7-day price trend of the deepest pool.
- `GET /onchain/networks/solana/tokens/{address}/trades` — recent trade sample.

Every figure shown in the UI carries a small source tag, and every data surface shows
"Data by CoinGecko API". The API key stays server-side in a Netlify Function; it is never
shipped to the browser and never committed (see `.env.example`).

## How Solana is used

MintCheck reads live on-chain state over Solana JSON-RPC (Helius mainnet endpoint):

- `getAccountInfo(mint, jsonParsed)` — mint authority, freeze authority, supply, decimals,
  token program (SPL Token vs Token-2022).
- `getTokenLargestAccounts(mint)` — top token accounts, used for top-10 / top-20 concentration.

These on-chain facts drive the highest-severity flags (live mint/freeze authority, concentrated
supply), which market data alone cannot see.

## Stack

- Static front end (vanilla HTML/CSS/JS) on Netlify.
- One Netlify Function (`netlify/functions/analyze.mjs`) that gathers the evidence pack.
- Memo written through **Netlify AI Gateway** (OpenAI-compatible; no AI keys to manage).

## Run it yourself

```bash
npm install -g netlify-cli
cp .env.example .env   # add your CoinGecko demo key and (optionally) a Solana RPC URL
netlify env:set COINGECKO_DEMO_API_KEY <your key>     # or edit .env for netlify dev
netlify dev            # serves the site + function locally
netlify deploy --prod
```

No build step. The judge can also just use the live app: paste a mint, e.g. Jupiter's
`JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN`.

## Screenshots

See `screenshots/`.

## Notes

- Research tool, not financial advice. Top holder accounts can include liquidity pool vaults.
- Built during the Long Tail build window (Dec 1-15, 2026) for the AI Agents track.
