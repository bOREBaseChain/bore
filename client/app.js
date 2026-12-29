'use strict';
const { Interface, parseEther, formatEther } = ethers;
const $ = (s, r = document) => r.querySelector(s), $$ = (s, r = document) => [...r.querySelectorAll(s)];
const ic = n => `<svg class="i"><use href="#i-${n}"/></svg>`;
const ALL = (1 << 25) - 1, FEE = 5000000000000n; // executor fee per round
const M = new Interface([
  'function deploy(uint256)', 'function claimEth()', 'function claimOre(uint256)', 'function topUp()', 'function stopAuto()',
  'function startAuto(tuple(uint96 perTile,uint32 mask,uint96 fee,uint64 minLode,uint64 maxLode,uint8 count,uint8 soloCount,bool random,bool reload) p)',
  'function deposit(uint256)', 'function withdraw(uint256)', 'function claim()', 'function approve(address,uint256)',
  'error Closed()', 'error BadTiles()', 'error BadAmount()', 'error Nothing()', 'error Held()', 'error Insufficient()', 'error Unfunded()']);
const ERR = { Closed: 'The round just closed. Try again in a few seconds.', BadTiles: 'You already hold one of those tiles this round.', BadAmount: 'That amount is too small for the number of tiles and rounds.', Nothing: 'Nothing to claim yet.', Held: 'Deposits are held for one hour.', Insufficient: 'Not enough bORE.', Unfunded: 'The reward pool is empty.' };

let S = null, W = { addr: null, p: null }, U = null, stop = null, result = null, seen = null, clockAt = 0;
const ui = { mode: localStorage.bm || 'lite', amt: '', sel: 0, rounds: 1, gear: false, reload: true, random: true, solo: '', min: '', max: '', stake: 'deposit', samt: '', bps: 10000, tab: 'rounds', menu: false };

// ── format ───────────────────────────────────────────────────────
const f = (wei, d = 4) => { const x = +formatEther(wei || 0); if (!x) return '0'; if (x < 10 ** -d) return '<' + (10 ** -d).toFixed(d); if (x >= 1e6) return (x / 1e6).toLocaleString('en-US', { maximumFractionDigits: 2 }) + 'M'; return x.toLocaleString('en-US', { maximumFractionDigits: x >= 1000 ? 0 : x >= 100 ? 2 : d }); };
const usd = x => !x ? '–' : x < 0.01 ? '$' + x.toPrecision(3) : '$' + x.toLocaleString('en-US', { maximumFractionDigits: x >= 1000 ? 0 : 2 });
const sh = a => a.slice(0, 6) + '…' + a.slice(-4);
const cnt = m => { let n = 0; for (; m; m &= m - 1) n++; return n; };
const wei = s => { try { return parseEther((s || '0').trim()); } catch { return 0n; } };
const ago = b => { const s = Math.max(0, (S.block - b) * 2); return s < 60 ? s + ' sec ago' : s < 3600 ? (s / 60 | 0) + ' min ago' : s < 86400 ? (s / 3600 | 0) + ' hr ago' : (s / 86400 | 0) + ' d ago'; };
const who = a => `<span class="who" style="--h:${parseInt(a.slice(2, 6), 16) % 360}">${W.addr && a.toLowerCase() === W.addr.toLowerCase() ? 'You' : sh(a)}</span>`;
const row = (l, v, t) => `<div class="row"><span class="lab"${t ? ` title="${t}"` : ''}>${l}</span><span class="v num">${v}</span></div>`;
let tt; function toast(m, bad) { const t = $('#toast'); t.textContent = m; t.className = 'on' + (bad ? ' bad' : ''); clearTimeout(tt); tt = setTimeout(() => t.className = '', 5000); }
function set(el, h) { if (el && el._h !== h) { el.innerHTML = h; el._h = h; } }

// ── wallet ───────────────────────────────────────────────────────
const found = [];
addEventListener('eip6963:announceProvider', e => { if (!found.some(x => x.info.uuid === e.detail.info.uuid)) found.push(e.detail); });
dispatchEvent(new Event('eip6963:requestProvider'));
async function connect(quiet) {
  const p = window.ethereum || (found[0] && found[0].provider);
  if (!p) { if (!quiet) toast('No wallet found. Open this page in a browser with a wallet.', true); return false; }
  try {
    const a = await p.request({ method: quiet ? 'eth_accounts' : 'eth_requestAccounts' });
    if (!a[0]) return false;
    W = { addr: a[0], p }; localStorage.bw = 1;
    if (!p._b && p.on) { p._b = 1; p.on('accountsChanged', x => { W.addr = x[0] || null; U = null; refresh(); header(); route(); }); }
    header(); await refresh(); paint(); return true;
  } catch (e) { if (!quiet) toast(e.message || 'Connection declined', true); return false; }
}
async function chain() {
  const id = '0x' + S.chainId.toString(16);
  if (await W.p.request({ method: 'eth_chainId' }) === id) return;
  try { await W.p.request({ method: 'wallet_switchEthereumChain', params: [{ chainId: id }] }); }
  catch (e) {
    if (e.code !== 4902) throw e;
    await W.p.request({ method: 'wallet_addEthereumChain', params: [{ chainId: id, chainName: 'Base', nativeCurrency: { name: 'Ether', symbol: 'ETH', decimals: 18 }, rpcUrls: ['https://mainnet.base.org'], blockExplorerUrls: ['https://basescan.org'] }] });
  }
}
let sending = false;
async function send(to, fn, args = [], value = 0n, ok = 'Done') {
  if (sending) return false;
  sending = true; paint();
  try {
    await chain();
    const tx = { from: W.addr, to, data: M.encodeFunctionData(fn, args), value: '0x' + value.toString(16) };
    const gas = BigInt(await W.p.request({ method: 'eth_estimateGas', params: [tx] }));
    tx.gas = '0x' + (gas * 5n / 4n).toString(16);
    toast('Confirm in your wallet');
    const h = await W.p.request({ method: 'eth_sendTransaction', params: [tx] });
    toast('Sent. Waiting for the block');
    for (let i = 0; i < 90; i++) {
      const r = await W.p.request({ method: 'eth_getTransactionReceipt', params: [h] });
      if (r) { if (BigInt(r.status) !== 1n) throw new Error('The transaction reverted'); toast(ok); await refresh(); return true; }
      await new Promise(r => setTimeout(r, 1000));
    }
    throw new Error('Still pending. Check your wallet.');
  } catch (e) {
    const hex = (JSON.stringify([e, e.data, e.message, e.info]) || '').match(/0x[0-9a-f]{8}(?![0-9a-f])/i);
    let m; try { m = hex && ERR[M.parseError(hex[0]).name]; } catch {}
    toast(m || (e.code === 4001 ? 'Declined in wallet' : /insufficient funds/i.test(e.message) ? 'Not enough ETH for this.' : e.message.slice(0, 120)), true);
    return false;
  } finally { sending = false; paint(); }
}
async function refresh() {
  if (!W.addr || !S || !S.live) return;
  try { const r = await fetch('/api/miner/' + W.addr); if (r.ok) U = await r.json(); } catch {}
}

// ── header ───────────────────────────────────────────────────────
const path = () => location.pathname.replace(/\/$/, '') || '/';
const links = [['/mine', 'Mine'], ['/stake', 'Stake'], ['/trade', 'Trade']];
const SOC = () => [[S && S.x || 'https://x.com/BoreOnBase', 'x', 'X'], [S && S.github || 'https://github.com/bOREBaseChain/bore', 'github', 'GitHub']];
function header() {
  const soc = `<div class="soc">${SOC().map(([u, i, t]) => `<a href="${u}" target="_blank" rel="noopener" aria-label="bORE on ${t}" title="${t}">${ic(i)}</a>`).join('')}</div>`;
  const p = path(), home = p === '/';
  const nav = links.map(([h, t]) => `<a href="${h}" class="${p === h ? 'on' : ''}">${t}</a>`).join('');
  const more = `<button id="more" aria-label="More pages" aria-expanded="${ui.menu}" class="${/explore|learn|rewards/.test(p) ? 'on' : ''}"><svg class="i" style="font-size:19px"><use href="#i-menu"/></svg></button>`;
  const pr = S ? S.price : { eth: 0, ore: 0 };
  set($('#top'), `<a class="logo" href="/" aria-label="bORE home">bORE</a>` + (home
    ? `<nav class="right" style="gap:10px">${nav}</nav>${soc}`
    : `<nav>${nav}${more}</nav>${ui.menu ? '<div class="menu"><a href="/explore">Explore</a><a href="/learn">Learn</a><a href="/rewards">Rewards</a>' + SOC().map(([u, , t]) => `<a class="sm" href="${u}" target="_blank" rel="noopener">${t}</a>`).join('') + '</div>' : ''}
  <div class="right">${pr.ore ? `<span class="px num">${ic('ore')} bORE <i>${usd(pr.ore)}</i></span>` : ''}${pr.eth ? `<span class="px num">${ic('eth')} ETH <i>${usd(pr.eth)}</i></span>` : ''}
  ${soc}<button class="pill" id="conn">${W.addr ? sh(W.addr) : 'Connect'}</button></div>`));
}
const foot = () => `<footer><a href="/learn/what-is-bore">About</a><a href="/learn/draw">The draw</a><a href="/learn/contracts">Contracts</a>${S && S.x ? `<a href="${S.x}">X</a>` : ''}${S && S.github ? `<a href="${S.github}">GitHub</a>` : ''}</footer>`;

// ── pages ────────────────────────────────────────────────────────
const V = {};
V['/'] = { html: () => `<div class="home"><canvas></canvas><div class="say"><h1>Hard money,<br>mined on Base.</h1><div class="go"><a class="pill" href="/mine">Start mining</a><a href="/learn">Learn more →</a></div></div></div>`, on() { stop = startHero($('canvas')); }, noFoot: 1 };

const clock = () => {
  if (!S.live) return ['--:--', 0];
  const r = S.round, b = S.block + Math.max(0, (Date.now() - clockAt) / 2000);
  if (result) return ['00:00', 1];
  if (!r.end) return ['01:00', 0];
  const s = Math.max(0, Math.ceil((r.end - b) * 2));
  return [`0${s / 60 | 0}:${String(s % 60).padStart(2, '0')}`, s <= 10];
};
const stats = () => { const [t, hot] = clock(), d = result ? result.deployed : S.live ? S.round.deployed : 0;
  return `<div><b class="num">${ic('eth')}${f(d, 3)}</b><span>Deployed</span></div><div class="lode"><b class="num">${ic('ore')}${f(S.motherlode, 1)}</b><span>Motherlode</span></div><div><b class="num ${hot ? 'hot' : ''}">${t}</b><span>Time</span></div>`; };

function plan() {
  const total = wei(ui.amt), lite = ui.mode === 'lite', mask = lite ? ALL : ui.sel, n = cnt(mask);
  let rounds = lite ? 10 : Math.max(1, ui.rounds | 0);
  if (!n || !total) return { total, mask, n, rounds, per: 0n, cost: 0n };
  const auto = lite || rounds > 1;
  const pot = auto ? total - FEE * BigInt(rounds - 1) : total;
  const per = pot > 0n ? pot / BigInt(rounds) / BigInt(n) : 0n, cost = per * BigInt(n);
  return { total, mask, n, rounds, per, cost, auto };
}
const est = (bal, cost, n, reload) => {
  bal = +formatEther(bal); cost = +formatEther(cost); if (!cost || bal < cost) return 0;
  const loss = reload ? cost * (1 - (0.99 + (24) * .891) / 25) : cost;
  return Math.floor((bal - cost) / (loss + 5e-6)) + 1;
};
const cost = () => { const x = +formatEther(S.costEma || 0); return !x ? '–' : S.price.eth ? '$' + (x * S.price.eth).toPrecision(3) : ic('eth') + x.toPrecision(3); };
function gridHtml() {
  const r = S.live ? S.round : { tiles: Array(25).fill('0'), solo: 0 }, res = result;
  const tiles = res ? res.tiles : r.tiles, solo = res ? res.soloMask : r.solo, held = U && U.activeRound === r.id && !res ? U.mask : 0;
  return tiles.map((t, i) => `<button class="tile${ui.sel >> i & 1 && !res ? ' sel' : ''}${held >> i & 1 ? ' held' : ''}${res && res.tile === i ? ' win' : ''}" data-tile="${i}" aria-pressed="${!!(ui.sel >> i & 1)}" aria-label="Tile ${i + 1}, ${solo >> i & 1 ? 'solo' : 'split'}, ${f(t)} ETH">
  <span class="n num">${i + 1}</span>${solo >> i & 1 ? `<span class="s">${ic('star')}</span>` : ''}${held >> i & 1 ? '<span class="m"></span>' : ''}<span class="e num">${ic('eth')}${f(t, 4)}</span></button>`).join('');
}
function lastHtml() {
  const l = S.rounds[0]; if (!l) return S.live ? row('Round reward', ic('ore') + f(S.reward, 2)) : '';
  const w = l.done === 2 ? '<span class="tag">Refunded</span>' : !l.winners ? '<span class="tag">Empty</span>' : l.solo ? who(l.winner) : '<span class="tag">Split</span>';
  return row('Round reward', ic('ore') + f(S.reward, 2), 'bORE for the winning tile this round') + row('Last round', `<span class="last">${l.done === 1 ? '#' + (l.tile + 1) : ''} ${w}${l.lode > 0 ? '<span class="tag b">Motherlode</span>' : ''}</span>`);
}
function goHtml() {
  const p = plan(), a = U && U.auto;
  if (!S.live) return `<button class="big" disabled>Deploy</button><p class="note">The mine opens with the first round.</p>`;
  if (!W.addr) return `<button class="big" data-a="connect">Connect</button>`;
  const poor = U && p.total > BigInt(U.wallet.eth), small = p.total > 0n && p.n && p.per < 1000000000000n;
  const t = sending ? 'Working' : poor ? 'Not enough ETH' : ui.mode === 'pro' && !p.n ? 'Select tiles' : small ? 'Amount too small' : a ? 'Update miner' : 'Deploy';
  return `<button class="big" data-a="deploy" ${sending || poor || small || !p.per ? 'disabled' : ''}>${t}</button>`;
}
function autoHtml() {
  const a = U && U.auto; if (!a) return '';
  const n = a.random ? a.count : cnt(a.mask), cost = BigInt(a.perTile) * BigInt(n);
  return `<h2 class="sec">Autominer</h2>${row('Balance', ic('eth') + f(a.balance, 5))}${row('Per round', ic('eth') + f(cost, 5))}${row('Est. rounds', est(a.balance, cost, n, a.reload), 'Counts the ETH that comes back each round when auto reload is on')}
  <div class="four" style="grid-template-columns:1fr 1fr;margin-top:10px"><button data-a="top" ${wei(ui.amt) ? '' : 'disabled title="Enter an amount above"'}>Top up</button><button data-a="stop">Stop</button></div>`;
}
const sw = (k, l, t) => `<div class="row"><span class="lab" title="${t}">${l}</span><button class="sw" role="switch" aria-label="${l}" aria-checked="${ui[k]}" data-sw="${k}"></button></div>`;
V['/mine'] = {
  html() {
    const pro = ui.mode === 'pro';
    const panel = `<div class="panel"><div id="last"></div>
<div class="tabs"><button data-mode="lite" class="${pro ? '' : 'on'}">Lite</button><button data-mode="pro" class="${pro ? 'on' : ''}">Pro</button>${pro ? `<button class="gear" data-a="gear" aria-label="Pro settings" aria-expanded="${ui.gear}">${ic('gear')}</button>` : ''}</div>
${pro && ui.gear ? `<div class="set">${sw('reload', 'Auto reload', 'Returned ETH goes back into your miner')}${sw('random', 'Randomize tiles', 'A new random set of the same size after the first round')}
${ui.random ? `<div class="row"><span class="lab" title="How many of the random tiles are solo">Solo tiles</span><input type="text" inputmode="numeric" data-in="solo" placeholder="Any" value="${ui.solo}" aria-label="Solo tiles"></div>` : ''}
<div class="row"><span class="lab" title="Skip rounds when the pool is smaller">Min motherlode</span><input type="text" inputmode="numeric" data-in="min" placeholder="0" value="${ui.min}" aria-label="Min motherlode"></div><div class="row"><span class="lab" title="Skip rounds when the pool is larger">Max motherlode</span><input type="text" inputmode="numeric" data-in="max" placeholder="None" value="${ui.max}" aria-label="Max motherlode"></div></div>` : ''}
<label class="amt"><input data-in="amt" inputmode="decimal" autocomplete="off" placeholder="0" value="${ui.amt}" aria-label="ETH to deploy"><small>${ic('eth')}<span id="bal"></span></small></label>
<div class="four"><button data-add="0.001">+0.001</button><button data-add="0.01">+0.01</button><button data-add="0.1">+0.1</button><button data-add="max">MAX</button></div>
${pro ? `<div class="row"><span class="lab" title="Select tiles on the board, or add them here">Tiles</span><span class="step"><button data-t="all">ALL</button><button data-t="-1" aria-label="Fewer tiles">−</button><input id="tn" class="num" readonly tabindex="-1" aria-label="Tiles selected"><button data-t="1" aria-label="More tiles">+</button></span></div>
<div class="row"><span class="lab" title="Your ETH is divided over this many rounds">Rounds</span><span class="step"><button data-r="-1" aria-label="Fewer rounds">−</button><input class="num" data-in="rounds" inputmode="numeric" value="${ui.rounds}" aria-label="Rounds"><button data-r="1" aria-label="More rounds">+</button></span></div>` : ''}
<div id="plan"></div><div id="go"></div><div id="auto"></div></div>`;
    return pro ? `<div class="mine"><div class="grid" id="grid"></div><div class="side"><div class="stats" id="stats"></div>${panel}<div class="panel" id="miners"></div></div></div>`
      : `<div class="col"><div class="stats" id="stats"></div>${panel}</div>`;
  },
  paint() {
    set($('#stats'), stats()); set($('#last'), lastHtml());
    const g = $('#grid'); if (g) { const a = document.activeElement, k = a && a.dataset && a.dataset.tile; set(g, gridHtml()); g.className = 'grid' + (result ? ' drawn' : ''); if (k !== undefined && k !== null) { const b = $(`[data-tile="${k}"]`); b && b.focus({ preventScroll: true }); } }
    const p = plan(); if ($('#tn')) $('#tn').value = p.n;
    set($('#bal'), U ? f(U.wallet.eth, 4) + ' ETH' : 'ETH');
    set($('#plan'), (ui.mode === 'lite' ? row('Rounds', p.cost ? est(p.total, p.cost, 25, true) : 0, 'Estimated, counting the ETH that comes back each round') : '') + row('Per round', ic('eth') + f(p.cost, 5)));
    set($('#go'), goHtml()); set($('#auto'), autoHtml());
    if ($('#miners')) set($('#miners'), S.miners.length ? `<div style="height:22px"></div><div class="row"><span class="lab">Miners</span><span class="v">${S.minerCount}</span></div>` + S.miners.slice(0, 12).map(m => `<div class="row">${who(m.a)}<span class="v num"><span style="color:var(--dim);font-size:14px">${m.tiles} tiles</span> ${ic('eth')}${f(m.eth)}</span></div>`).join('') : '');
  },
};

V['/stake'] = {
  html: () => `<div class="col"><div class="head"><div><h1>Stake</h1><p class="sub">Earn a share of every buyback.</p></div></div>
<div class="tabs"><button data-st="deposit" class="${ui.stake === 'deposit' ? 'on' : ''}">Deposit</button><button data-st="withdraw" class="${ui.stake === 'withdraw' ? 'on' : ''}">Withdraw</button></div>
<label class="amt"><input data-in="samt" inputmode="decimal" autocomplete="off" placeholder="0" value="${ui.samt}" aria-label="bORE amount"><small>${ic('ore')}<span id="bal"></span></small></label>
<div class="four">${[25, 50, 75, 100].map(x => `<button data-pct="${x}">${x === 100 ? 'MAX' : x + '%'}</button>`).join('')}</div><div id="go"></div><div id="mystake"></div><h2 class="sec">Summary</h2><div id="sum"></div></div>`,
  paint() {
    const dep = ui.stake === 'deposit', have = U ? BigInt(dep ? U.wallet.ore : U.stake.staked) : 0n, v = wei(ui.samt);
    set($('#bal'), f(have) + ' bORE');
    const wait = U && !dep ? U.stake.unlockAt - Date.now() / 1000 : 0, need = U && dep && BigInt(U.allowance) < v;
    set($('#go'), S.live && !W.addr ? '<button class="big" data-a="connect">Connect</button>' : `<button class="big" data-a="stake" ${!S.live || sending || !v || v > have || wait > 0 ? 'disabled' : ''}>${sending ? 'Working' : v > have ? 'Not enough bORE' : wait > 0 ? `Unlocks in ${Math.ceil(wait / 60)} min` : need ? 'Approve bORE' : dep ? 'Deposit' : 'Withdraw'}</button>`);
    set($('#mystake'), U && (BigInt(U.stake.staked) || BigInt(U.stake.yield)) ? `<h2 class="sec">Your stake</h2>${row('Staked', ic('ore') + f(U.stake.staked))}${row('Yield', ic('ore') + f(U.stake.yield, 6))}<button class="big alt" data-a="yield" ${BigInt(U.stake.yield) ? '' : 'disabled'}>Claim yield</button>` : '');
    set($('#sum'), row('APR', S.apr ? S.apr.toFixed(2) + '%' : '–', 'Staking distributions over the last 7 days, annualized') + row('Deposits', ic('ore') + f(S.staked, 2)) + row('TVL', usd(+formatEther(S.staked) * S.price.ore)) + row('Buyback treasury', ic('eth') + f(S.treasury), 'ETH from mining waiting to buy bORE. It cannot be withdrawn.'));
  },
};
V['/trade'] = {
  html: () => `<div class="col"><div class="head"><div><h1>Trade</h1><p class="sub">Buy and sell bORE on Base.</p></div></div><div id="tr"></div></div>`,
  paint() {
    const t = S.token;
    set($('#tr'), row('Price', usd(S.price.ore)) + row('Volume (24h)', usd(S.price.volume)) + row('Liquidity', usd(S.price.liquidity)) + row('Mining cost', cost(), 'Protocol revenue per bORE mined, 20 round average')
      + (t ? `<a class="big" style="text-align:center" target="_blank" rel="noopener" href="${S.buy || `https://app.uniswap.org/swap?chain=base&inputCurrency=ETH&outputCurrency=${t}`}">Buy bORE</a><p class="note" style="overflow-wrap:anywhere">${t}</p>` : `<a class="big" style="text-align:center" href="/mine">Mine bORE</a><p class="note">The contract address appears here at launch.</p>`));
  },
};
V['/explore'] = {
  html: () => `<div class="full"><h1>Explore</h1><p class="sub">Protocol stats and activity, read from the contracts.</p><div class="cols" id="ex"></div><h2 class="sec">Activity</h2><div class="tabs" style="justify-content:flex-start">${[['rounds', 'Rounds'], ['lodes', 'Motherlodes'], ['buybacks', 'Buybacks']].map(([k, t]) => `<button data-tab="${k}" class="${ui.tab === k ? 'on' : ''}">${t}</button>`).join('')}</div><div class="scroll" id="tb"></div></div>`,
  paint() {
    const px = S.price, sup = +formatEther(S.supply);
    set($('#ex'), `<div><h2 class="sec">Market</h2>${row('Price', usd(px.ore))}${row('Volume (24h)', usd(px.volume))}${row('Market cap', usd(px.ore * sup))}</div>
<div><h2 class="sec">Mining</h2>${row('Round', S.live ? '#' + S.round.id : '–')}${row('Miners', S.live ? S.minerCount : 0)}${row('Mining cost', cost(), 'Protocol revenue per bORE mined, 20 round average')}</div>
<div><h2 class="sec">Revenue</h2>${row('All time', ic('eth') + f(S.revenue))}${row('Waiting to buy', ic('eth') + f(S.treasury))}${row('Buried', ic('ore') + f(S.buried), 'bORE destroyed by buybacks')}</div>
<div><h2 class="sec">Supply</h2>${row('Circulating', ic('ore') + f(S.supply, 1))}${row('Left to mine', ic('ore') + f(S.rewardPool, 2), 'The reward pool. Nobody can withdraw it.')}${row('Unrefined', ic('ore') + f(S.unrefined, 2))}</div>`);
    const E = x => ic('eth') + f(x), O = x => ic('ore') + f(x, 2), scan = 'https://basescan.org/tx/';
    const T = { rounds: [['Round', 'Tile', 'bORE winner', 'Miners', 'Deployed', 'Vaulted', 'Motherlode', 'Time'], S.rounds.map(r => [`<a target="_blank" rel="noopener" href="${scan}${r.tx || ''}">#${r.id}</a>`, r.done === 2 ? '–' : '#' + (r.tile + 1), r.done === 2 ? '<span class="tag">Refunded</span>' : !r.winners ? '–' : r.solo ? sh(r.winner) : '<span class="tag">Split</span>', r.players, E(r.deployed), r.done === 2 ? '–' : E(r.vaulted), r.lode > 0 ? O(r.lode) : '–', ago(r.block)])],
      lodes: [['Round', 'Tile', 'Winners', 'Motherlode', 'Time'], S.lodes.map(r => ['#' + r.id, '#' + (r.tile + 1), r.winners, O(r.lode), ago(r.block)])],
      buybacks: [['Transaction', 'Spent', 'Bought', 'Time'], S.buybacks.map(r => [`<a target="_blank" rel="noopener" href="${scan}${r.tx}">${sh(r.tx)}</a>`, E(r.eth), O(r.ore), ago(r.block)])] }[ui.tab];
    set($('#tb'), T[1].length ? `<table class="num"><tr>${T[0].map(x => `<th>${x}</th>`).join('')}</tr>${T[1].map(r => `<tr>${r.map(x => `<td>${x}</td>`).join('')}</tr>`).join('')}</table>` : `<p class="empty">${{ rounds: 'No rounds yet. The first deploy starts the clock.', lodes: 'The Motherlode has not been hit yet.', buybacks: 'No buybacks yet.' }[ui.tab]}</p>`);
  },
};
V['/rewards'] = {
  html: () => `<div class="col"><div class="head"><div><h1>Rewards</h1><p class="sub">Claim bORE and returned ETH.</p></div></div><div id="rw"></div></div>`,
  paint() {
    if (!W.addr) return set($('#rw'), `<button class="big" data-a="connect">Connect</button>`);
    if (!U) return set($('#rw'), '<p class="empty">Nothing mined yet.</p>');
    const u = BigInt(U.unrefined), r = BigInt(U.refined), b = BigInt(ui.bps), fee = u * b / 10000n / 10n, get = u * b / 10000n - fee + r * b / 10000n;
    set($('#rw'), `<div class="stats" style="grid-template-columns:1fr 1fr"><div><b class="num">${ic('ore')}${f(u)}</b><span>Unrefined</span></div><div class="lode"><b class="num">${ic('ore')}${f(r)}</b><span>Refined</span></div></div>
<div class="four">${[2500, 5000, 7500, 10000].map(x => `<button data-bps="${x}" class="${ui.bps === x ? 'on' : ''}">${x === 10000 ? 'MAX' : x / 100 + '%'}</button>`).join('')}</div>
${row('You receive', ic('ore') + f(get))}${row('Fee', ic('ore') + f(fee), '10% of unrefined bORE, paid to miners who keep holding')}<button class="big" data-a="ore" ${sending || !(u + r) ? 'disabled' : ''}>Claim bORE</button>
<h2 class="sec">ETH</h2>${row('Returned', ic('eth') + f(U.eth, 6))}<button class="big alt" data-a="eth" ${sending || !BigInt(U.eth) ? 'disabled' : ''}>Claim ETH</button>`);
  },
};
V['/learn'] = { html: () => `<div class="mid"><h1>Learn</h1><p class="sub">Understand how bORE works.</p><div class="index">${LEARN.map(([g, l]) => `<div><h2>${g}</h2>${l.map(a => `<a href="/learn/${a[0]}">${a[1]}</a>`).join('')}</div>`).join('')}</div></div>` };
const article = slug => ({
  html() {
    const g = LEARN.find(x => x[1].some(a => a[0] === slug)); if (!g) return V['/learn'].html();
    const a = g[1].find(a => a[0] === slug);
    return `<div class="learn"><aside>${LEARN.map(([n, l]) => `<h3>${n}</h3>${l.map(x => `<a href="/learn/${x[0]}" class="${x[0] === slug ? 'on' : ''}">${x[1]}</a>`).join('')}`).join('')}</aside><article><span class="sub">${g[0]}</span><h1>${a[1]}</h1><p class="sub">${a[2]}</p>${a[3]}</article></div>`;
  },
  paint() { const q = $('#pool'); if (q && S.live) set(q, `In the pool now: <b>${f(S.rewardPool, 2)} bORE</b>. Paid out so far: <b>${f(S.mined, 2)} bORE</b>.`);
    const c = $('#contracts'); if (c) set(c, S.mine && S.token ? [['Mine', S.mine], ['bORE token', S.token], ['Staking', S.stake]].map(([n, a]) => `<p><b>${n}</b><br><a href="https://basescan.org/address/${a}" target="_blank" rel="noopener"><code>${a}</code></a></p>`).join('') : '<p>Addresses are listed here from the first round.</p>'); },
});

let view;
function route() {
  if (stop) { stop(); stop = null; }
  const p = path(); view = p.startsWith('/learn/') ? article(p.slice(7)) : V[p] || V['/'];
  $('#view').innerHTML = view.html() + (view.noFoot ? '' : foot());
  header(); if (view.on) view.on(); paint();
}
function paint() {
  const a = $('.amt input'); if (a) { const n = a.value.length, k = innerWidth < 640 ? 52 : 66; a.style.fontSize = (n > 7 ? Math.max(20, k * 7.5 / n) : k) + 'px'; }
  if (S && view && view.paint) view.paint();
}
function go(h) { history.pushState(null, '', h); ui.menu = false; scrollTo(0, 0); route(); }
addEventListener('popstate', route);

// ── input ────────────────────────────────────────────────────────
const act = {
  connect: () => connect(), gear: () => { ui.gear = !ui.gear; route(); },
  async deploy() {
    const p = plan();
    const solo = ui.solo === '' ? 255 : +ui.solo, lite = ui.mode === 'lite';
    if (!lite && ui.random && solo !== 255 && (solo > p.n || solo > 10 || p.n - solo > 15)) return toast('With ' + p.n + ' tiles, solo tiles must be between ' + Math.max(0, p.n - 15) + ' and ' + Math.min(10, p.n) + '.', true);
    let ok;
    if (!p.auto && !(U && U.auto)) ok = await send(S.mine, 'deploy', [p.mask], p.cost, 'Deployed');
    else ok = await send(S.mine, 'startAuto', [{ perTile: p.per, mask: p.mask, fee: FEE, minLode: lite ? 0 : BigInt(ui.min || 0), maxLode: lite ? 0 : BigInt(ui.max || 0), count: p.n, soloCount: lite ? 255 : ui.random ? solo : 255, random: lite ? false : ui.random, reload: lite ? true : ui.reload }], p.total, 'Your miner is running');
    if (ok) { ui.amt = ''; ui.sel = 0; route(); }
  },
  async top() { if (await send(S.mine, 'topUp', [], wei(ui.amt), 'Topped up')) { ui.amt = ''; route(); } },
  stop: () => send(S.mine, 'stopAuto', [], 0n, 'Stopped. The balance is in your wallet.'),
  ore: () => send(S.mine, 'claimOre', [ui.bps], 0n, 'bORE claimed'), eth: () => send(S.mine, 'claimEth', [], 0n, 'ETH claimed'), yield: () => send(S.stake, 'claim', [], 0n, 'Yield claimed'),
  async stake() {
    const v = wei(ui.samt), dep = ui.stake === 'deposit';
    if (dep && BigInt(U.allowance) < v) return void await send(S.token, 'approve', [S.stake, v], 0n, 'Approved. Now deposit.');
    if (await send(S.stake, dep ? 'deposit' : 'withdraw', [v], 0n, dep ? 'Deposited' : 'Withdrawn')) { ui.samt = ''; route(); }
  },
};
document.addEventListener('click', e => {
  const a = e.target.closest('a'); if (a && a.origin === location.origin && !a.target && !e.ctrlKey && !e.metaKey) { e.preventDefault(); return go(a.pathname); }
  if (ui.menu && !e.target.closest('.menu,#more')) { ui.menu = false; header(); }
  const b = e.target.closest('button'); if (!b || b.disabled) return;
  const d = b.dataset;
  if (b.id === 'more') { ui.menu = !ui.menu; header(); }
  else if (b.id === 'conn') { if (W.addr) { W = { addr: null, p: null }; U = null; delete localStorage.bw; header(); paint(); } else connect(); }
  else if (d.a) act[d.a]();
  else if (d.mode) { ui.mode = localStorage.bm = d.mode; route(); }
  else if (d.tile) { ui.sel ^= 1 << d.tile; paint(); }
  else if (d.sw) { ui[d.sw] = !ui[d.sw]; route(); }
  else if (d.st) { ui.stake = d.st; ui.samt = ''; route(); }
  else if (d.tab) { ui.tab = d.tab; route(); }
  else if (d.bps) { ui.bps = +d.bps; paint(); }
  else if (d.pct) { const h = BigInt(U ? ui.stake === 'deposit' ? U.wallet.ore : U.stake.staked : 0); ui.samt = formatEther(h * BigInt(d.pct) / 100n).replace(/\.0$/, ''); $('[data-in=samt]').value = ui.samt; paint(); }
  else if (d.add) { const bal = U ? BigInt(U.wallet.eth) : 0n, keep = 100000000000000n; ui.amt = formatEther(d.add === 'max' ? (bal > keep ? bal - keep : 0n) : wei(ui.amt) + parseEther(d.add)).replace(/\.0$/, ''); $('[data-in=amt]').value = ui.amt; paint(); }
  else if (d.t) { if (d.t === 'all') ui.sel = ui.sel === ALL ? 0 : ALL; else { const add = d.t === '1', c = [...Array(25).keys()].filter(i => !!(ui.sel >> i & 1) !== add); if (c.length) ui.sel ^= 1 << c[Math.random() * c.length | 0]; } paint(); }
  else if (d.r) { ui.rounds = Math.max(1, (ui.rounds | 0) + +d.r); $('[data-in=rounds]').value = ui.rounds; paint(); }
});
document.addEventListener('input', e => { const k = e.target.dataset.in; if (!k) return; let v = e.target.value.replace(',', '.').replace(/[^0-9.]/g, ''); if (!/amt/.test(k)) v = v.replace(/\./g, ''); if (v !== e.target.value) e.target.value = v; ui[k] = v; paint(); });

// ── live ─────────────────────────────────────────────────────────
let first = true, prevRound = null;
function onState(n) {
  if (!S || S.block !== n.block) clockAt = Date.now();
  const last = n.rounds && n.rounds[0];
  if (last && last.done === 1 && seen !== null && last.id > seen && prevRound && prevRound.id === last.id) {
    result = { ...last, tiles: prevRound.tiles, soloMask: prevRound.solo };
    const mine = U && U.activeRound === last.id && U.mask >> last.tile & 1;
    if (mine) toast(last.solo ? (W.addr && last.winner && last.winner.toLowerCase() === W.addr.toLowerCase() ? 'Solo win. The whole round is yours.' : 'You were on the winning tile. A solo miner took the bORE.') : 'You were on the winning tile.');
    setTimeout(() => { result = null; paint(); }, 5000);
  }
  if (last) seen = Math.max(seen || 0, last.id); else seen = seen || 0;
  S = n; if (n.live) prevRound = n.round;
  header();
  if (first) { first = false; route(); if (localStorage.bw) connect(true); } else paint();
}
new EventSource('/api/stream').onmessage = e => onState(JSON.parse(e.data));
setInterval(() => { if (S && $('#stats') && path() === '/mine') set($('#stats'), stats()); }, 250);
setInterval(async () => { if (W.addr && !sending) { await refresh(); paint(); } }, 4000);
route();
