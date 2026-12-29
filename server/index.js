'use strict';
const http = require('http');
const fs = require('fs');
const path = require('path');
const { JsonRpcProvider, Network, Contract, Interface, isAddress, getAddress } = require('ethers');
const ABI = require('./abi');

const E = process.env;
const PORT = +E.PORT || 8422;
const CHAIN_ID = +E.CHAIN_ID || 8453;
const RPC = E.RPC_URL || 'https://base-rpc.publicnode.com';
const MINE = E.MINE && isAddress(E.MINE) ? getAddress(E.MINE) : null;
const TOKEN = E.TOKEN && isAddress(E.TOKEN) ? getAddress(E.TOKEN) : null; // shown before the mine opens
const DEAD = '0x000000000000000000000000000000000000dEaD';
const LOG_SPAN = +E.LOG_SPAN || 9000;
const WEEK = 302400; // blocks
const CLIENT = path.join(__dirname, '..', 'client');

const provider = new JsonRpcProvider(RPC, CHAIN_ID, { staticNetwork: Network.from(CHAIN_ID), polling: true });
const iface = new Interface(ABI.MINE);
const mine = MINE && new Contract(MINE, ABI.MINE, provider);
let token, stake, tokenAddr = TOKEN, stakeAddr, keeper = null;

let state = {
  live: false, chainId: CHAIN_ID, mine: MINE, token: TOKEN, buy: E.BUY_URL || '', block: 0, round: null, rounds: [], miners: [],
  supply: '0', total: '0', rewardPool: '0', mined: '0', reward: '0', motherlode: '0', treasury: '0', buried: '0', revenue: '0', unrefined: '0', costEma: '0',
  staked: '0', apr: 0, autos: 0, lodes: [], buybacks: [], price: { eth: 0, ore: 0, liquidity: 0, volume: 0 },
  x: E.X_URL || 'https://x.com/BoreOnBase', github: E.GITHUB_URL || 'https://github.com/bOREBaseChain/bore',
};

// ── index ─────────────────────────────────────────────────────────
const rounds = new Map(); // id -> { miners: Map, ...result }
const autos = new Map();
let cursor = null, buries = [], buybacks = [], lodes = [];
const R = id => { if (!rounds.has(id)) rounds.set(id, { id, miners: new Map(), order: [] }); return rounds.get(id); };
const bits = m => { let n = 0; for (let x = Number(m); x; x &= x - 1) n++; return n; };

async function index(head) {
  if (cursor === null) cursor = Math.max(+E.DEPLOY_BLOCK || 0, head - WEEK);
  while (cursor <= head) {
    const to = Math.min(cursor + LOG_SPAN - 1, head);
    const logs = await provider.getLogs({ address: MINE, fromBlock: cursor, toBlock: to });
    for (const l of logs) {
      const ev = iface.parseLog(l);
      if (!ev) continue;
      const a = ev.args, blk = l.blockNumber;
      if (ev.name === 'Deployed') {
        const r = R(Number(a.id));
        const m = r.miners.get(a.miner) || { tiles: 0, eth: 0n };
        const n = bits(a.mask);
        m.tiles += n; m.eth += a.perTile * BigInt(n);
        r.miners.set(a.miner, m);
        r.order.push({ miner: a.miner, per: a.perTile, mask: Number(a.mask) });
      } else if (ev.name === 'RoundSettled') {
        const r = R(Number(a.id));
        const on = r.order.filter(o => o.mask >> Number(a.tile) & 1);
        Object.assign(r, { done: 1, block: blk, tx: l.transactionHash, tile: Number(a.tile), solo: a.solo, deployed: a.deployed, vaulted: a.vaulted, reward: a.reward, lode: a.lode, winners: new Set(on.map(o => o.miner)).size, winner: null });
        if (a.solo && on.length) {
          let s = (await mine.round(a.id)).sample;
          for (const o of on) { if (s < o.per) { r.winner = o.miner; break; } s -= o.per; }
        }
        if (a.lode > 0n) lodes.unshift({ id: r.id, tile: r.tile, lode: a.lode, winners: r.winners, block: blk });
      } else if (ev.name === 'RoundRefunded') {
        Object.assign(R(Number(a.id)), { done: 2, block: blk, deployed: a.deployed });
      } else if (ev.name === 'Buried') buries.push({ block: blk, burned: a.burned, stakers: a.toStakers });
      else if (ev.name === 'Buyback') buybacks.unshift({ block: blk, eth: a.ethIn, ore: a.oreOut, tx: l.transactionHash });
    }
    cursor = to + 1;
  }
  const ids = [...rounds.keys()].sort((a, b) => b - a);
  for (const id of ids.slice(300)) rounds.delete(id);
}

const js = o => JSON.parse(JSON.stringify(o, (k, v) => typeof v === 'bigint' ? v.toString() : v));

async function loadAutos(n) {
  const list = await Promise.all(Array.from({ length: n }, (_, i) => mine.autos(i).catch(() => null)));
  const live = [...new Set(list.filter(Boolean))];
  const info = await Promise.all(live.map(a => mine.autoOf(a)));
  autos.clear();
  live.forEach((a, i) => autos.set(a, { miner: a, lastRound: Number(info[i].lastRound), minLode: info[i].minLode, maxLode: info[i].maxLode }));
}

let ticking = false;
async function tick() {
  if (!mine || ticking) return;
  ticking = true;
  try {
    if (!token) {
      [tokenAddr, stakeAddr] = await Promise.all([mine.token(), mine.stake()]);
      token = new Contract(tokenAddr, ABI.TOKEN, provider);
      stake = new Contract(stakeAddr, ABI.STAKE, provider);
    }
    const block = await provider.getBlockNumber();
    const [id, motherlode, treasury, buried, revenue, unrefined, costEma, total, dead, staked, nAutos, poolKind, rewardPool, mined, em] = await Promise.all([
      mine.roundId(), mine.motherlode(), mine.treasury(), mine.totalBuried(), mine.totalRevenue(), mine.totalUnrefined(),
      mine.costEma(), token.totalSupply(), token.balanceOf(DEAD), stake.totalStaked(), mine.autoCount(), mine.poolKind(),
      mine.rewardPool(), mine.totalMined(), mine.emission()]);
    const round = await mine.round(id);
    await index(block);
    await loadAutos(Number(nAutos));
    const n = Number(id), cur = rounds.get(n);
    const weekYield = buries.filter(b => b.block > block - WEEK).reduce((s, b) => s + b.stakers, 0n);
    const list = [...rounds.values()].filter(r => r.done).sort((a, b) => b.id - a.id);
    state = js({
      ...state, live: true, block, at: Date.now(), token: tokenAddr, stake: stakeAddr, poolKind: Number(poolKind),
      round: { id: n, start: Number(round.startBlock), end: Number(round.endBlock), solo: Number(round.soloMask), deployed: round.deployed, tiles: [...round.tiles] },
      miners: cur ? [...cur.miners].map(([a, m]) => ({ a, tiles: m.tiles, eth: m.eth })).sort((x, y) => y.eth > x.eth ? 1 : -1).slice(0, 50) : [],
      minerCount: cur ? cur.miners.size : 0,
      rounds: list.slice(0, 60).map(({ miners, order, ...r }) => ({ ...r, players: miners.size })),
      lodes: lodes.slice(0, 40), buybacks: buybacks.slice(0, 40),
      motherlode, treasury, buried, revenue, unrefined, costEma, total, supply: total - dead, rewardPool, mined, reward: em.main, staked, autos: Number(nAutos),
      apr: staked > 0n ? Number(weekYield * 52n * 10000n / staked) / 100 : 0,
    });
    push();
    if (keeper) {
      const prev = list[0];
      keeper.tick({
        block, id: n, round, poolKind: Number(poolKind), treasury, token: tokenAddr,
        autos: [...autos.values()].filter(a => motherlode >= a.minLode * 10n ** 18n && (!a.maxLode || motherlode <= a.maxLode * 10n ** 18n)),
        prev: prev && { id: prev.id, miners: [...prev.miners.keys()].filter(a => !autos.has(a)) },
      }).catch(e => console.log('[keeper]', e.message));
    }
  } catch (e) { console.log('[tick]', e.shortMessage || e.message); }
  finally { ticking = false; }
}

async function prices() {
  try {
    const r = await (await fetch('https://api.coinbase.com/v2/prices/ETH-USD/spot')).json();
    state.price.eth = +r.data.amount || state.price.eth;
  } catch {}
  if (tokenAddr && CHAIN_ID === 8453) try {
    const r = await (await fetch('https://api.dexscreener.com/latest/dex/tokens/' + tokenAddr)).json();
    const p = (r.pairs || []).sort((a, b) => (b.liquidity?.usd || 0) - (a.liquidity?.usd || 0))[0];
    if (p) Object.assign(state.price, { ore: +p.priceUsd || 0, liquidity: p.liquidity?.usd || 0, volume: p.volume?.h24 || 0 });
  } catch {}
}

async function miner(a) {
  const [m, au, eth, ore, allowance, st, y] = await Promise.all([
    mine.minerOf(a), mine.autoOf(a), provider.getBalance(a), token.balanceOf(a), token.allowance(a, stakeAddr),
    stake.accounts(a), stake.yieldOf(a)]);
  return js({
    eth: m.eth, unrefined: m.unrefined, refined: m.refined, activeRound: Number(m.activeRound), mask: Number(m.mask), amounts: [...m.amounts],
    auto: Number(au.index) ? { balance: au.balance + m.autoReturn, perTile: au.perTile, mask: Number(au.mask), fee: au.fee, count: Number(au.count), soloCount: Number(au.soloCount), random: au.random, reload: au.reload, minLode: Number(au.minLode), maxLode: Number(au.maxLode) } : null,
    wallet: { eth, ore }, allowance, stake: { staked: st.staked, yield: y, unlockAt: Number(st.unlockAt) },
  });
}

// ── http ──────────────────────────────────────────────────────────
const clients = new Set();
function push() { const s = `data: ${JSON.stringify(state)}\n\n`; for (const c of clients) c.write(s); }
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png' };
const PAGES = new Set(['/', '/mine', '/stake', '/trade', '/explore', '/rewards']);
const HTML = path.join(CLIENT, 'index.html');
const ETHERS = path.join(__dirname, '..', 'node_modules', 'ethers', 'dist', 'ethers.umd.min.js');

function file(res, f, cache) {
  fs.readFile(f, (e, b) => {
    if (e) { res.writeHead(404); return res.end('Not found'); }
    res.writeHead(200, { 'Content-Type': TYPES[path.extname(f)] || 'application/octet-stream', 'Cache-Control': cache || 'no-cache' });
    res.end(b);
  });
}
const json = (res, o, c = 200) => { res.writeHead(c, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }); res.end(JSON.stringify(o)); };

http.createServer(async (req, res) => {
  const p = new URL(req.url, 'http://x').pathname;
  if (p === '/api/state') return json(res, state);
  if (p === '/api/stream') {
    res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store', 'X-Accel-Buffering': 'no' });
    res.write(`data: ${JSON.stringify(state)}\n\n`);
    clients.add(res);
    return req.on('close', () => clients.delete(res));
  }
  if (p.startsWith('/api/miner/')) {
    const a = p.slice(11);
    if (!isAddress(a)) return json(res, { error: 'bad address' }, 400);
    if (!token) return json(res, { error: 'mine not open' }, 503);
    try { return json(res, await miner(getAddress(a))); } catch (e) { return json(res, { error: e.shortMessage || 'rpc error' }, 502); }
  }
  if (p === '/ethers.js') return file(res, ETHERS, 'public, max-age=86400');
  if (PAGES.has(p) || p === '/learn' || /^\/learn\/[a-z-]+$/.test(p)) return file(res, HTML);
  const f = path.normalize(path.join(CLIENT, p));
  if (!f.startsWith(CLIENT + path.sep)) { res.writeHead(403); return res.end(); }
  file(res, f);
}).listen(PORT, () => console.log(`bORE on :${PORT} chain ${CHAIN_ID} mine ${MINE || '(not set)'}`));

if (MINE && E.KEEPER_KEY && E.SEED) {
  keeper = require('./keeper')({
    provider, mineAddr: MINE, abi: ABI.MINE, key: E.KEEPER_KEY, seed: E.SEED, length: +E.CHAIN_LENGTH || 200000,
    buybackMin: BigInt(E.BUYBACK_MIN_WEI || 5e15), buybackEvery: +E.BUYBACK_EVERY_MS || 600000,
  });
}
prices(); setInterval(prices, 60000);
tick(); setInterval(tick, +E.TICK_MS || 2000);
