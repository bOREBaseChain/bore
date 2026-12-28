'use strict';
// Runs the mine: reveals secrets, runs autominers, settles finished rounds, buys back and buries.
const { Wallet, Contract, NonceManager } = require('ethers');
const { build } = require('./secrets');
const { CLANKER, CLANKER_ABI } = require('../contracts/pools.cjs');
const ETH = '0x0000000000000000000000000000000000000000';

module.exports = function keeper({ provider, mineAddr, abi, key, seed, length, buybackMin, buybackEvery, log = console.log }) {
  const wallet = new NonceManager(new Wallet(key, provider));
  const mine = new Contract(mineAddr, abi, wallet);
  let chain = build(seed, 0, length);
  let pos = null;
  let busy = false;
  let lastBuyback = 0, lastFees = 0;
  const settled = new Set();

  async function send(name, args) {
    try {
      const gas = await mine[name].estimateGas(...args);
      const tx = await mine[name](...args, { gasLimit: gas * 13n / 10n });
      const r = await tx.wait(1, 30000);
      log(`[keeper] ${name} ${r.hash} gas ${r.gasUsed}`);
      return r;
    } catch (e) {
      wallet.reset();
      log(`[keeper] ${name} failed: ${e.shortMessage || e.message}`);
      return null;
    }
  }

  async function locate() {
    const tip = await mine.tip();
    for (let e = chain.epoch; e < chain.epoch + 3; e++) {
      const c = e === chain.epoch ? chain : build(seed, e, length);
      const i = c.find(tip);
      if (i >= 0) { chain = c; pos = i; return true; }
    }
    pos = null;
    log('[keeper] SEED does not match the committed tip; rounds cannot be revealed');
    return false;
  }

  // s: { block, id, round, motherlode, autos: [{miner, lastRound}], prev: {id, miners} }
  async function tick(s) {
    if (busy) return;
    busy = true;
    try {
      const { block, round, id } = s;
      const end = Number(round.endBlock);
      if (end && block > end + 256) return void (await send('voidRound', []));
      if (end && block > end) {
        if (!(await locate()) || pos === 0) return;
        await send('reveal', [chain.at(pos - 1)]);
        return;
      }
      if (!end && (pos === null || pos <= 5)) {
        if (pos === null) await locate();
        if (pos !== null && pos <= 5) {
          const next = build(seed, chain.epoch + 1, length);
          if (await send('commit', [next.tip])) { chain = next; pos = length; }
        }
      }
      if (block >= Number(round.startBlock) && (!end || block < end - 2)) {
        const due = s.autos.filter(a => a.lastRound < id).map(a => a.miner);
        for (let i = 0; i < due.length; i += 12) await send('runAutos', [due.slice(i, i + 12)]);
      }
      if (s.prev && !settled.has(s.prev.id)) {
        settled.add(s.prev.id);
        for (let i = 0; i < s.prev.miners.length; i += 20) await send('settle', [s.prev.miners.slice(i, i + 20)]);
      }
      if (s.poolKind === 4 && Date.now() - lastFees > buybackEvery) {
        lastFees = Date.now();
        // If the mine is the token's Clanker fee recipient, pull those fees into the treasury.
        const esc = new Contract(CLANKER.escrow, CLANKER_ABI, wallet), due = await esc.owed(mineAddr, ETH).catch(() => 0n);
        if (due >= buybackMin / 2n && due > 0n) try { await (await esc.claimFor(mineAddr, ETH)).wait(1, 30000); log(`[keeper] creator fees ${due}`); } catch (e) { wallet.reset(); log('[keeper] fee claim failed: ' + (e.shortMessage || e.message)); }
      }
      if (s.poolKind && s.treasury >= buybackMin && Date.now() - lastBuyback > buybackEvery) {
        lastBuyback = Date.now();
        try {
          const out = await mine.buyback.staticCall(s.treasury, 1n); // dry run gives the exact output
          if (out > 0n) await send('buyback', [s.treasury, out * 97n / 100n]);
        } catch (e) { log('[keeper] no quote: ' + (e.shortMessage || e.message) + ' ' + (e.data || '')); }
      }
    } finally { busy = false; }
  }
  return { tick, address: () => wallet.getAddress() };
};
