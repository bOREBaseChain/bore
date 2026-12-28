'use strict';
// After deploying: node contracts/setup.cjs status | fund <bORE> | pool [number] | fees | donate <ETH>     (add --send to do it)
// Env: MINE, DEPLOYER_KEY (owner), optional RPC_URL. "fees" is optional: it redirects Clanker creator fees to buybacks.
const { JsonRpcProvider, Wallet, NonceManager, Contract, parseEther, formatEther } = require('ethers');
const ABI = require('../server/abi'), { findPools, CLANKER, CLANKER_ABI } = require('./pools.cjs');
const e = process.env, [cmd, arg] = process.argv.slice(2).filter(x => x !== '--send'), send = process.argv.includes('--send');
(async () => {
  const p = new JsonRpcProvider(e.RPC_URL || 'https://base-rpc.publicnode.com', undefined, { pollingInterval: 1000 });
  const w = e.DEPLOYER_KEY ? new NonceManager(new Wallet(e.DEPLOYER_KEY, p)) : p;
  const mine = new Contract(e.MINE, ABI.MINE, w), token = new Contract(await mine.token(), ABI.TOKEN, w);
  const go = async (what, f) => { if (!send) return console.log(`Would ${what}. Add --send to do it.`); const r = await (await f()).wait(); console.log(`Done: ${what}. ${r.hash}`); };
  if (cmd === 'fund') {
    const v = parseEther(arg), me = await w.getAddress(), bal = await token.balanceOf(me);
    if (bal < v) throw new Error(`Wallet holds ${formatEther(bal)} bORE`);
    await go(`lock ${arg} bORE in the reward pool for good`, async () => { if (await token.allowance(me, e.MINE) < v) await (await token.approve(e.MINE, v)).wait(); return mine.fund(v); });
  } else if (cmd === 'pool') {
    const l = await findPools(p, await mine.token());
    l.forEach((x, i) => console.log(`${i + 1}. Uniswap V${x.kind} ${x.pair} ${x.kind === 3 ? 'fee ' + x.fee : x.key[4] === CLANKER.hook ? 'CLANKER' : 'hook ' + x.key[4]} liquidity ${x.liquidity}`));
    if (!l.length) throw new Error('No ETH or WETH pool found for this token in the last week');
    const x = l[(arg || 1) - 1];
    await go(`use pool ${arg || 1} for buybacks, permanently`, () => x.kind === 3 ? mine.setPoolV3(x.fee) : mine.setPoolV4(x.key));
  } else if (cmd === 'fees') {
    const f = new Contract(CLANKER.factory, CLANKER_ABI, w), t = await mine.token(), c = await f.currentCreatorOf(t);
    if (c.toLowerCase() !== (await w.getAddress()).toLowerCase()) throw new Error(`Only the token creator ${c} can do this`);
    await go('send all future Clanker creator fees to the buyback treasury', () => f.setCreatorFeeRecipient(t, e.MINE));
  } else if (cmd === 'donate') await go(`add ${arg} ETH to the buyback treasury`, () => mine.donate({ value: parseEther(arg) }));
  else {
    const [r, em, t, k, id] = await Promise.all([mine.rewardPool(), mine.emission(), mine.treasury(), mine.poolKind(), mine.roundId()]);
    console.log(`round ${id}\nreward pool ${formatEther(r)} bORE\nper round ${formatEther(em.main)} + ${formatEther(em.lode)} motherlode\ntreasury ${formatEther(t)} ETH\nbuyback pool ${Number(k) ? 'Uniswap V' + k : 'not set'}`);
  }
  process.exit(0);
})().catch(x => { console.error(x.shortMessage || x.message); process.exit(1); });
