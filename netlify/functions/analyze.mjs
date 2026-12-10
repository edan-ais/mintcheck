// MintCheck — due-diligence agent for Solana tokens.
// Evidence: Solana RPC (on-chain mint + holders) + CoinGecko API (market data).
// Memo: LLM via Netlify AI Gateway (env auto-injected in production).

const SOLANA_RPC = process.env.SOLANA_RPC_URL || "https://api.mainnet-beta.solana.com";
const CG_DEMO_KEY = process.env.COINGECKO_DEMO_API_KEY || "";
const CG_PRO_KEY = process.env.COINGECKO_PRO_API_KEY || "";
const CG_BASE = CG_PRO_KEY ? "https://pro-api.coingecko.com/api/v3" : "https://api.coingecko.com/api/v3";
const CG_HEADER = CG_PRO_KEY ? "x-cg-pro-api-key" : "x-cg-demo-api-key";
const CG_KEY = CG_PRO_KEY || CG_DEMO_KEY;
const AI_MODEL = process.env.AI_MODEL || "gpt-4o-mini";

const cache = new Map(); // mint -> {ts, payload}
const CACHE_TTL_MS = 90_000;

function withTimeout(promise, ms, label) {
  return Promise.race([
    promise,
    new Promise((_, rej) => setTimeout(() => rej(new Error(`timeout:${label}`)), ms)),
  ]).catch((e) => ({ __error: String(e && e.message ? e.message : e) }));
}

const RPC_URLS = [process.env.SOLANA_RPC_URL, "https://api.mainnet-beta.solana.com"].filter(Boolean);
async function rpc(method, params) {
  let lastErr = "rpc:unavailable";
  for (const url of RPC_URLS) {
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        const res = await fetch(url, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
        });
        const j = await res.json();
        if (j.error) {
          lastErr = "rpc:" + (j.error.message || method);
          const transient = /too many requests|rate|429|-32429/i.test(String(j.error.message)) || j.error.code === 429;
          if (transient && attempt < 2) { await new Promise(r => setTimeout(r, 600 * (attempt + 1))); continue; }
          break;
        }
        return j.result;
      } catch (e) {
        lastErr = "rpc:" + String(e && e.message ? e.message : e);
        if (attempt < 2) { await new Promise(r => setTimeout(r, 600 * (attempt + 1))); continue; }
      }
    }
  }
  throw new Error(lastErr);
}

async function cg(path) {
  const res = await fetch(`${CG_BASE}${path}`, { headers: { [CG_HEADER]: CG_KEY, accept: "application/json" } });
  if (res.status === 404) return null;
  if (!res.ok) throw new Error(`coingecko:${res.status}:${path.split("?")[0]}`);
  return res.json();
}

const BASE58 = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;

function num(x) { const n = Number(x); return Number.isFinite(n) ? n : null; }
function pct(x) { const n = num(x); return n === null ? null : Math.round(n * 100) / 100; }

export default async (req) => {
  if (req.method !== "POST") return json({ error: "POST only" }, 405);
  let body;
  try { body = await req.json(); } catch { return json({ error: "bad json" }, 400); }
  const mint = String(body.mint || "").trim();
  if (!BASE58.test(mint)) return json({ error: "That does not look like a Solana mint address (base58, 32-44 chars)." }, 400);

  const hit = cache.get(mint);
  if (hit && Date.now() - hit.ts < CACHE_TTL_MS) return json(hit.payload);

  try {
    const payload = await analyze(mint);
    const holdersOk = payload && payload.evidence && payload.evidence.onchain && payload.evidence.onchain.top10_holder_pct !== null;
    if (holdersOk) cache.set(mint, { ts: Date.now(), payload });
    return json(payload);
  } catch (e) {
    const msg = String(e && e.message ? e.message : e);
    if (msg.includes("not a token mint")) return json({ error: "No SPL token mint found at that address." }, 404);
    if (msg.startsWith("rpc:")) return json({ error: "Solana RPC is busy right now. Try again in a few seconds." }, 502);
    return json({ error: "Analysis failed: " + msg }, 500);
  }
};

function json(obj, status = 200) {
  return new Response(JSON.stringify(obj), { status, headers: { "Content-Type": "application/json" } });
}

async function analyze(mint) {
  // 1) On-chain: mint account + largest holders (Solana RPC), in parallel with CoinGecko
  const infoP = withTimeout(rpc("getAccountInfo", [mint, { encoding: "jsonParsed" }]), 6000, "accountInfo");
  const largestP = withTimeout(rpc("getTokenLargestAccounts", [mint]), 9200, "largestAccounts");
  const cgEarly = {
    token: withTimeout(cg(`/onchain/networks/solana/tokens/${mint}`), 6000, "cg:token"),
    info: withTimeout(cg(`/onchain/networks/solana/tokens/${mint}/info`), 6000, "cg:info"),
    pools: withTimeout(cg(`/onchain/networks/solana/tokens/${mint}/pools`), 6000, "cg:pools"),
  };
  const info = await infoP;
  if (info.__error) throw new Error(info.__error.replace("timeout:", "rpc:"));
  const parsed = info && info.value && info.value.data && info.value.data.parsed;
  if (!parsed || parsed.type !== "mint") throw new Error("not a token mint");
  const mintInfo = parsed.info;
  const tokenProgram = info.value.owner === "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb" ? "Token-2022" : "SPL Token";

  const largest = await largestP;
  const holdersAvailable = !largest.__error;
  const largestList = holdersAvailable ? (largest.value || []) : [];
  const supplyRaw = num(mintInfo.supply) || 0;
  const supplyUi = supplyRaw / Math.pow(10, mintInfo.decimals || 0);
  const top10 = largestList.slice(0, 10).reduce((s, a) => s + (num(a.amount) || 0), 0);
  const top10Pct = holdersAvailable && supplyRaw > 0 ? Math.round((top10 / supplyRaw) * 1000) / 10 : null;
  const top20 = largestList.slice(0, 20).reduce((s, a) => s + (num(a.amount) || 0), 0);
  const top20Pct = holdersAvailable && supplyRaw > 0 ? Math.round((top20 / supplyRaw) * 1000) / 10 : null;

  // 2) Market data: CoinGecko onchain endpoints (GeckoTerminal), network = solana
  const cgCalls = cgEarly;
  const cgRes = {};
  for (const [k, p] of Object.entries(cgCalls)) cgRes[k] = await withTimeout(p, 6000, "cg:" + k);
  const cgToken = cgRes.token && !cgRes.token.__error ? cgRes.token : null;
  const cgInfo = cgRes.info && !cgRes.info.__error ? cgRes.info : null;
  const cgPools = cgRes.pools && !cgRes.pools.__error ? cgRes.pools : null;
  const cgError = (!cgToken && cgRes.token && cgRes.token.__error) ? cgRes.token.__error : null;

  const ta = (cgToken && cgToken.data && cgToken.data.attributes) || {};
  const ia = (cgInfo && cgInfo.data && cgInfo.data.attributes) || {};
  const poolsRaw = (cgPools && cgPools.data) || [];
  const pools = poolsRaw.slice(0, 8).map((p) => {
    const a = p.attributes || {};
    return {
      address: a.address,
      name: a.name,
      dex: (p.relationships && p.relationships.dex && p.relationships.dex.data && p.relationships.dex.data.id) || null,
      reserve_usd: num(a.reserve_in_usd),
      volume_h24: num(a.volume_usd && a.volume_usd.h24),
      buys_h24: num(a.transactions && a.transactions.h24 && a.transactions.h24.buys),
      sells_h24: num(a.transactions && a.transactions.h24 && a.transactions.h24.sells),
      price_change_h24: pct(a.price_change_percentage && a.price_change_percentage.h24),
      created_at: a.pool_created_at || null,
    };
  });
  const totalLiquidity = pools.reduce((s, p) => s + (p.reserve_usd || 0), 0);
  const totalVol24 = pools.reduce((s, p) => s + (p.volume_h24 || 0), 0);
  const buys24 = pools.reduce((s, p) => s + (p.buys_h24 || 0), 0);
  const sells24 = pools.reduce((s, p) => s + (p.sells_h24 || 0), 0);
  const topPool = pools[0] || null;

  // 3) 7-day price trend from the deepest pool (CoinGecko OHLCV)
  let ohlcv = null;
  if (topPool && topPool.address) {
    const o = await withTimeout(
      cg(`/onchain/networks/solana/pools/${topPool.address}/ohlcv/day?aggregate=1&limit=7`), 4500, "cg:ohlcv");
    if (o && !o.__error && o.data && o.data.attributes) {
      ohlcv = (o.data.attributes.ohlcv_list || []).map((r) => ({ t: r[0], o: r[1], h: r[2], l: r[3], c: r[4] }));
    }
  }

  // 4) Recent large trades (CoinGecko)
  let trades = [];
  {
    const t = await withTimeout(
      cg(`/onchain/networks/solana/tokens/${mint}/trades?trade_volume_in_usd_greater_than=100`), 4500, "cg:trades");
    if (t && !t.__error && t.data) {
      trades = t.data.slice(0, 12).map((x) => {
        const a = x.attributes || {};
        return { kind: a.kind, volume_usd: num(a.volume_in_usd), price_usd: num(a.price_to_in_usd), ts: a.block_timestamp };
      });
    }
  }

  // 5) Deterministic flags from the evidence (computed here, never invented by the model)
  const flags = [];
  const push = (severity, title, detail, source) => flags.push({ severity, title, detail, source });
  if (mintInfo.mintAuthority) push("high", "Mint authority is live", "New supply can still be created by the mint authority.", "Solana RPC getAccountInfo");
  if (mintInfo.freezeAuthority) push("high", "Freeze authority is live", "The freeze authority can freeze token accounts, blocking transfers.", "Solana RPC getAccountInfo");
  if (top10Pct !== null && top10Pct > 60) push("high", "Supply is highly concentrated", `Top 10 token accounts hold about ${top10Pct}% of supply (may include liquidity pool vaults).`, "Solana RPC getTokenLargestAccounts");
  else if (top10Pct !== null && top10Pct > 35) push("medium", "Supply concentration is elevated", `Top 10 token accounts hold about ${top10Pct}% of supply (may include pool vaults).`, "Solana RPC getTokenLargestAccounts");
  if (cgToken === null && !cgError) push("high", "No tracked liquidity", "CoinGecko tracks no DEX pools for this mint, so there is no reliable market data.", "CoinGecko /onchain networks/solana/tokens");
  else if (totalLiquidity > 0 && totalLiquidity < 5000) push("high", "Very thin liquidity", `Total tracked liquidity is about $${Math.round(totalLiquidity).toLocaleString()}.`, "CoinGecko /onchain pools");
  else if (totalLiquidity >= 5000 && totalLiquidity < 25000) push("medium", "Thin liquidity", `Total tracked liquidity is about $${Math.round(totalLiquidity).toLocaleString()}.`, "CoinGecko /onchain pools");
  if (topPool && topPool.created_at) {
    const ageDays = (Date.now() - new Date(topPool.created_at).getTime()) / 86400000;
    if (ageDays < 7) push("medium", "Pool is less than a week old", `Oldest tracked pool was created ${new Date(topPool.created_at).toISOString().slice(0, 10)}.`, "CoinGecko /onchain pools");
  }
  if (sells24 > 0 && buys24 > 0 && sells24 > buys24 * 3) push("medium", "Sells dominate buys", `24h transactions: ${buys24} buys vs ${sells24} sells across tracked pools.`, "CoinGecko /onchain pools");
  if (pools.length === 1) push("low", "Single-pool liquidity", "Liquidity sits in one pool on one DEX.", "CoinGecko /onchain pools");
  if (cgInfo && !ia.websites?.length && !ia.twitter_handle) push("low", "No website or socials listed", "CoinGecko metadata lists no website or Twitter for this token.", "CoinGecko /onchain token info");

  const evidence = {
    mint,
    token_program: tokenProgram,
    name: ia.name || ta.name || null,
    symbol: ia.symbol || ta.symbol || null,
    image: ia.image_url || null,
    description: ia.description ? String(ia.description).slice(0, 600) : null,
    websites: ia.websites || [],
    twitter: ia.twitter_handle || null,
    gt_score: num(ia.gt_score) === null ? null : Math.round(num(ia.gt_score) * 10) / 10,
    coingecko_coin_id: (ia.coingecko_coin_id) || null,
    onchain: {
      decimals: mintInfo.decimals,
      supply_ui: supplyUi,
      mint_authority_live: Boolean(mintInfo.mintAuthority),
      freeze_authority_live: Boolean(mintInfo.freezeAuthority),
      top10_holder_pct: top10Pct,
      top20_holder_pct: top20Pct,
      largest_accounts: largestList.slice(0, 10).map((a) => ({ address: a.address, pct: supplyRaw > 0 ? Math.round(((num(a.amount) || 0) / supplyRaw) * 1000) / 10 : null })),
    },
    market: {
      price_usd: num(ta.price_usd),
      market_cap_usd: num(ta.market_cap_usd),
      fdv_usd: num(ta.fdv_usd),
      volume_h24_usd: totalVol24 || num(ta.volume_usd && ta.volume_usd.h24),
      price_change_h24: pct(ta.price_change_percentage && ta.price_change_percentage.h24),
      total_liquidity_usd: totalLiquidity || null,
      pools_count: poolsRaw.length || 0,
      buys_h24: buys24 || null,
      sells_h24: sells24 || null,
      ohlcv_7d: ohlcv,
    },
    pools,
    recent_trades: trades,
    flags,
    errors: { coingecko: cgError, holders: holdersAvailable ? null : (largest.__error || "unavailable") },
  };

  // 6) Agent memo via Netlify AI Gateway (OpenAI-compatible, env auto-injected)
  const memo = await writeMemo(evidence);
  return { ok: true, evidence, memo, attribution: "Data by CoinGecko API - on-chain data via Solana RPC", generated_at: new Date().toISOString() };
}

async function writeMemo(evidence) {
  const base = process.env.OPENAI_BASE_URL;
  const key = process.env.OPENAI_API_KEY;
  const fallback = ruleBasedMemo(evidence);
  if (!base || !key) return { ...fallback, engine: "rules (AI gateway not configured)" };

  const sys = [
    "You are MintCheck, a due-diligence agent for Solana tokens.",
    "You receive an evidence pack of verified facts. You may only state figures that appear in it. Never invent numbers, dates, or facts.",
    "When you cite a figure, name its source in brackets, choosing from: [Solana RPC], [CoinGecko token], [CoinGecko pools], [CoinGecko info], [CoinGecko trades], [CoinGecko OHLCV].",
    "Be direct and plain. No hype. If data is missing, say it is missing instead of guessing.",
    "Note in one line that top holder accounts can include liquidity pool vaults when you discuss concentration.",
    "Answer with strict JSON only: {\"verdict\": one of \"LOW RISK\",\"MODERATE RISK\",\"HIGH RISK\",\"EXTREME CAUTION\", \"one_line\": string, \"strengths\": string[] (0-4), \"red_flags\": [{\"severity\":\"high|medium|low\",\"text\": string}] (0-6), \"bottom_line\": string, \"watch_next\": string[] (1-3)}.",
  ].join(" ");
  const user = "Evidence pack JSON:\n" + JSON.stringify(evidence, null, 0).slice(0, 11000);

  const models = [AI_MODEL, "gpt-4o-mini", "gpt-5-mini", "claude-haiku-4-5-20251001", "gemini-2.0-flash"];
  let lastErr = "";
  for (const model of [...new Set(models)]) {
    try {
      const res = await withTimeout(fetch(`${base.replace(/\/$/, "")}/chat/completions`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${key}` },
        body: JSON.stringify({
          model,
          messages: [
            { role: "system", content: sys },
            { role: "user", content: user },
          ],
          max_tokens: 800,
          temperature: 0.2,
        }),
      }), 9000, "llm");
      if (res.__error) { lastErr = res.__error; continue; }
      if (!res.ok) { lastErr = "llm:" + res.status; continue; }
      const j = await res.json();
      const text = j.choices && j.choices[0] && j.choices[0].message && j.choices[0].message.content;
      const parsed = parseMemoJson(text);
      if (parsed) return { ...parsed, engine: model };
      lastErr = "llm:unparseable";
    } catch (e) { lastErr = String(e && e.message ? e.message : e); }
  }
  return { ...fallback, engine: `rules (LLM unavailable: ${lastErr})` };
}

function parseMemoJson(text) {
  if (!text) return null;
  let t = String(text).trim();
  const start = t.indexOf("{");
  const end = t.lastIndexOf("}");
  if (start === -1 || end === -1) return null;
  try {
    const j = JSON.parse(t.slice(start, end + 1));
    if (!j.verdict && !j.bottom_line) return null;
    return {
      verdict: String(j.verdict || "MODERATE RISK"),
      one_line: String(j.one_line || ""),
      strengths: Array.isArray(j.strengths) ? j.strengths.map(String).slice(0, 4) : [],
      red_flags: Array.isArray(j.red_flags) ? j.red_flags.slice(0, 6).map((f) => ({ severity: String(f.severity || "medium"), text: String(f.text || "") })) : [],
      bottom_line: String(j.bottom_line || ""),
      watch_next: Array.isArray(j.watch_next) ? j.watch_next.map(String).slice(0, 3) : [],
    };
  } catch { return null; }
}

function ruleBasedMemo(e) {
  const high = e.flags.filter((f) => f.severity === "high").length;
  const med = e.flags.filter((f) => f.severity === "medium").length;
  const verdict = high >= 2 ? "EXTREME CAUTION" : high === 1 ? "HIGH RISK" : med >= 2 ? "MODERATE RISK" : "LOW RISK";
  return {
    verdict,
    one_line: `${e.name || "This token"} (${e.symbol || "?"}) shows ${e.flags.length} flag(s): ${high} high, ${med} medium.`,
    strengths: [],
    red_flags: e.flags.map((f) => ({ severity: f.severity, text: `${f.title}: ${f.detail} [${f.source}]` })),
    bottom_line: "Rule-based summary shown because the AI memo was unavailable.",
    watch_next: ["Re-check after the AI gateway is reachable."],
  };
}
