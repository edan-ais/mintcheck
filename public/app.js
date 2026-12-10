const EXAMPLES = [
  ["Jupiter (JUP)", "JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN"],
  ["Bonk (BONK)", "DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263"],
  ["USD Coin (USDC)", "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v"],
  ["Wrapped SOL", "So11111111111111111111111111111111111111112"],
];
const $ = (id) => document.getElementById(id);
const esc = (s) => String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));

const chips = $("chips");
for (const [label, mint] of EXAMPLES) {
  const b = document.createElement("button");
  b.className = "chip"; b.type = "button"; b.textContent = label;
  b.onclick = () => { $("mint").value = mint; run(mint); };
  chips.appendChild(b);
}

$("go").addEventListener("submit", (e) => { e.preventDefault(); run($("mint").value.trim()); });

const fmtUsd = (n) => n == null ? "n/a" : n >= 1e9 ? "$" + (n/1e9).toFixed(2) + "B" : n >= 1e6 ? "$" + (n/1e6).toFixed(2) + "M" : n >= 1e3 ? "$" + (n/1e3).toFixed(1) + "K" : n >= 1 ? "$" + n.toFixed(2) : "$" + Number(n).toPrecision(3);
const fmtPx = (n) => n == null ? "n/a" : n >= 1 ? "$" + n.toLocaleString(undefined, {maximumFractionDigits: 4}) : "$" + Number(n).toPrecision(4);
const fmtPct = (n) => n == null ? "n/a" : (n > 0 ? "+" : "") + n + "%";

async function run(mint) {
  $("error").classList.add("hidden"); $("result").classList.add("hidden");
  $("status").classList.remove("hidden"); $("goBtn").disabled = true;
  const steps = ["Reading the mint account on Solana…", "Pulling holders and authorities…", "Asking CoinGecko for pools, liquidity, trades…", "Writing the memo (every figure gets a source)…"];
  let i = 0; $("statusText").textContent = steps[0];
  const tick = setInterval(() => { i = (i + 1) % steps.length; $("statusText").textContent = steps[i]; }, 1800);
  try {
    const res = await fetch("/.netlify/functions/analyze", {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ mint }),
    });
    const j = await res.json();
    if (!res.ok) throw new Error(j.error || ("HTTP " + res.status));
    render(j);
  } catch (e) {
    $("error").textContent = e.message; $("error").classList.remove("hidden");
  } finally {
    clearInterval(tick); $("status").classList.add("hidden"); $("goBtn").disabled = false;
  }
}

function stat(k, v, s, cls) {
  return `<div class="stat"><div class="k">${esc(k)}</div><div class="v ${cls || ""}">${v}</div><div class="s">${esc(s)}</div></div>`;
}

function render(j) {
  const e = j.evidence, m = j.memo, mk = e.market, oc = e.onchain;
  const vcls = (m.verdict || "").split(" ")[0];
  let h = "";

  h += `<div class="tokhead">
    ${e.image ? `<img src="${esc(e.image)}" alt="">` : ""}
    <div><div class="nm">${esc(e.name || "Unknown token")} ${e.symbol ? `<span style="color:var(--muted);font-weight:600">(${esc(e.symbol)})</span>` : ""}</div>
    <div class="addr">${esc(e.mint)} · ${esc(e.token_program)}</div></div>
    <div class="verdict"><span class="badge ${esc(vcls)}">${esc(m.verdict)}</span>
    <div class="oneline">${esc(m.one_line || "")}</div></div></div>`;

  h += `<div class="grid">
    ${stat("Price", fmtPx(mk.price_usd), "CoinGecko /onchain token")}
    ${stat("24h", `<span class="${(mk.price_change_h24||0) >= 0 ? "pos" : "neg"}">${fmtPct(mk.price_change_h24)}</span>`, "CoinGecko pools")}
    ${stat("Market cap", fmtUsd(mk.market_cap_usd), "CoinGecko /onchain token")}
    ${stat("FDV", fmtUsd(mk.fdv_usd), "CoinGecko /onchain token")}
    ${stat("Liquidity", fmtUsd(mk.total_liquidity_usd), `${mk.pools_count || 0} pools · CoinGecko`)}
    ${stat("24h volume", fmtUsd(mk.volume_h24_usd), "CoinGecko pools")}
    ${stat("24h txns", mk.buys_h24 != null ? `${mk.buys_h24}B / ${mk.sells_h24}S` : "n/a", "CoinGecko pools")}
    ${stat("GT score", e.gt_score ?? "n/a", "CoinGecko info")}
  </div>`;

  if (e.flags.length) {
    h += `<div class="panel"><h2>Deterministic security flags (${e.flags.length})</h2>`;
    for (const f of e.flags)
      h += `<div class="flag"><span class="dot ${esc(f.severity)}"></span><div><b>${esc(f.title)}</b> — ${esc(f.detail)}<div class="src">${esc(f.source)}</div></div></div>`;
    h += `</div>`;
  }

  h += `<div class="panel memo"><h2>Agent memo</h2>`;
  if (m.strengths && m.strengths.length) { h += `<p><b>What looks solid</b></p><ul>`; for (const s of m.strengths) h += `<li>${esc(s)}</li>`; h += `</ul>`; }
  if (m.red_flags && m.red_flags.length) { h += `<p><b>Red flags</b></p><ul>`; for (const f of m.red_flags) h += `<li>[${esc(f.severity).toUpperCase()}] ${esc(f.text)}</li>`; h += `</ul>`; }
  if (m.bottom_line) h += `<p><b>Bottom line:</b> ${esc(m.bottom_line)}</p>`;
  if (m.watch_next && m.watch_next.length) { h += `<p><b>Watch next</b></p><ul>`; for (const w of m.watch_next) h += `<li>${esc(w)}</li>`; h += `</ul>`; }
  h += `<div class="engine">memo engine: ${esc(m.engine || "?")}</div></div>`;

  h += `<div class="panel"><h2>Holders (Solana RPC getTokenLargestAccounts)</h2>
    <div>Top 10 accounts hold <b>${oc.top10_holder_pct ?? "n/a"}%</b> · top 20 hold <b>${oc.top20_holder_pct ?? "n/a"}%</b> of supply
    <div class="bar"><div style="width:${Math.min(oc.top10_holder_pct || 0, 100)}%"></div></div></div>`;
  for (const a of (oc.largest_accounts || []).slice(0, 6))
    h += `<div class="holder-row"><span>${esc(a.address.slice(0, 12))}…${esc(a.address.slice(-6))}</span><b>${a.pct ?? "?"}%</b></div>`;
  h += `<div class="src" style="color:var(--muted);font-size:11px;margin-top:8px;font-family:var(--mono)">Top accounts can include liquidity pool vaults. Authorities: mint ${oc.mint_authority_live ? "<span style='color:var(--red)'>LIVE</span>" : "<span style='color:var(--green)'>revoked</span>"} · freeze ${oc.freeze_authority_live ? "<span style='color:var(--red)'>LIVE</span>" : "<span style='color:var(--green)'>revoked</span>"}</div></div>`;

  if (e.pools && e.pools.length) {
    h += `<div class="panel"><h2>Pools (CoinGecko /onchain pools)</h2><table><tr><th>Pool</th><th>DEX</th><th>Liquidity</th><th>Vol 24h</th><th>Δ 24h</th></tr>`;
    for (const p of e.pools.slice(0, 6))
      h += `<tr><td class="mono">${esc(p.name || p.address.slice(0, 10))}</td><td class="mono">${esc((p.dex || "").replace("_", " "))}</td><td>${fmtUsd(p.reserve_usd)}</td><td>${fmtUsd(p.volume_h24)}</td><td class="${(p.price_change_h24||0)>=0?"pos":"neg"}">${fmtPct(p.price_change_h24)}</td></tr>`;
    h += `</table></div>`;
  }

  if (mk.ohlcv_7d && mk.ohlcv_7d.length > 1) {
    const closes = mk.ohlcv_7d.map((r) => r.c).filter((x) => x != null);
    const min = Math.min(...closes), max = Math.max(...closes);
    h += `<div class="panel"><h2>7-day close, deepest pool (CoinGecko OHLCV)</h2><div class="spark">` +
      closes.map((c) => `<i style="height:${max > min ? 8 + ((c - min) / (max - min)) * 44 : 26}px"></i>`).join("") + `</div></div>`;
  }

  h += `<div class="attribution">${esc(j.attribution)} · ${e.coingecko_coin_id ? `<a target="_blank" rel="noopener" href="https://www.coingecko.com/en/coins/${esc(e.coingecko_coin_id)}">CoinGecko page ↗</a> · ` : ""}not financial advice</div>`;

  const el = $("result"); el.innerHTML = h; el.classList.remove("hidden");
  el.scrollIntoView({ behavior: "smooth", block: "start" });
}
