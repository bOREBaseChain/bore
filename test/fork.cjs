'use strict';
// Mine + buyback on a fork of Base. Usage: node test/fork.cjs <port> <token address | v3>
// With an address it uses that live token and its real launchpad pool. With "v3" it opens a new V3 pool.
const { spawn } = require('child_process');
const os = require('os'), path = require('path'), fs = require('fs'), assert = require('assert');
const { JsonRpcProvider, Contract, ContractFactory, Wallet, NonceManager, parseEther, formatEther } = require('ethers');
const { deploy } = require('../contracts/deploy.cjs'), { build } = require('../server/secrets'), { findPools, WETH, MANAGER, CLANKER, CLANKER_ABI } = require('../contracts/pools.cjs');
const [port, target] = [process.argv[2] || '8597', process.argv[3] || 'v3'];
const ABI = require('../server/abi'), RPC = 'http://127.0.0.1:' + port, FORK = process.env.FORK || 'https://base-rpc.publicnode.com', KEY = '0x' + '7a'.repeat(32), SEED = '0x' + '22'.repeat(32);
const NPM = '0x03a520b32C04BF3bEEf7BEb72E919cf822Ed34f1';
const an = spawn(path.join(os.homedir(), '.foundry/bin/anvil'), ['--port', port, '--fork-url', FORK, '--silent']);
const quit = c => { an.kill(); process.exit(c); };
setTimeout(() => { console.error(target, 'timed out'); quit(1); }, 90000);
let step='';
const say = (...a) => console.log(`[${target.slice(0, 8)}]`, ...a);
(async () => {
  const p = new JsonRpcProvider(RPC, 8453, { staticNetwork: true, pollingInterval: 200 }), big = '0x' + parseEther('1000').toString(16);
  for (let i = 0; ; i++) { try { await p.send('eth_blockNumber', []); break; } catch (e) { if (i > 60) throw e; await new Promise(r => setTimeout(r, 300)); } }
  const w = new NonceManager(new Wallet(KEY, p)), me = await w.getAddress(), chain = build(SEED, 0, 50), ok = async t => { step = new Error().stack.split('\n')[2].trim().split('test')[1]; return (await t).wait(); };
  await p.send('anvil_setBalance', [me, big]);
  let addr = target, pool;
  if (target === 'v3') {
    const a = JSON.parse(fs.readFileSync(path.join(__dirname, '../contracts/out/MockToken.sol/MockToken.json')));
    const c = await new ContractFactory(a.abi, a.bytecode.object, w).deploy(parseEther('1000000000')); await c.waitForDeployment(); addr = await c.getAddress();
    const e = new Contract(WETH, ['function deposit() payable', 'function approve(address,uint256)'], w), t = new Contract(addr, ABI.TOKEN, w);
    await ok(e.deposit({ value: parseEther('10') })); await ok(e.approve(NPM, parseEther('10'))); await ok(t.approve(NPM, parseEther('400000000')));
    const npm = new Contract(NPM, ['function createAndInitializePoolIfNecessary(address,address,uint24,uint160) payable returns (address)', 'function mint(tuple(address,address,uint24,int24,int24,uint256,uint256,uint256,uint256,address,uint256)) payable'], w);
    const first = BigInt(WETH) < BigInt(addr), [t0, t1] = first ? [WETH, addr] : [addr, WETH], Q = 1n << 96n;
    await ok(npm.createAndInitializePoolIfNecessary(t0, t1, 10000, first ? Q * 6324n : Q / 6324n, { gasLimit: 9000000 })); // about 40M bORE per ETH
    const x = parseEther('400000000'), y = parseEther('10');
    await ok(npm.mint([t0, t1, 10000, -887200, 887200, first ? y : x, first ? x : y, 0, 0, me, 9999999999], { gasLimit: 9000000 }));
    pool = { kind: 3, fee: 10000 };
  } else {
    pool = (await findPools(new JsonRpcProvider(FORK, 8453, { staticNetwork: true }), addr))[0]; assert(pool, 'no pool');
    await p.send('anvil_setBalance', [MANAGER, big]); await p.send('anvil_impersonateAccount', [MANAGER]);
    const pm = await p.getSigner(MANAGER), t = new Contract(addr, ABI.TOKEN, pm);
    await ok(t.transfer(me, (await t.balanceOf(MANAGER)) / BigInt(process.env.PART || 5)));
    say('real pool: V' + pool.kind, pool.pair, pool.key ? 'hook ' + pool.key[4] : 'fee ' + pool.fee);
  }
  const d = await deploy({ rpc: RPC, key: KEY, seed: SEED, token: addr, length: 50, log() {} });
  w.reset();
  const mine = new Contract(d.mine, ABI.MINE, w), token = new Contract(addr, ABI.TOKEN, w), stake = new Contract(d.stake, ABI.STAKE, w);
  const bal = await token.balanceOf(me), fund = bal / 2n;
  await ok(token.approve(d.mine, fund)); await ok(mine.fund(fund));
  await ok(token.approve(d.stake, bal / 10n)); await ok(stake.deposit(bal / 10n));
  await ok(pool.kind === 3 ? mine.setPoolV3(pool.fee) : mine.setPoolV4(pool.key));
  for (let i = 1; i <= 2; i++) {
    await ok(mine.deploy((1 << 25) - 1, { value: parseEther('0.25') }));
    await p.send('anvil_mine', ['0x20']); await ok(mine.reveal(chain.at(50 - i))); await p.send('anvil_mine', ['0x5']);
  }
  const clanker = pool.key && pool.key[4] === CLANKER.hook;
  if (clanker) {
    const f = new Contract(CLANKER.factory, CLANKER_ABI, p), c = await f.currentCreatorOf(addr);
    await p.send('anvil_setBalance', [c, big]); await p.send('anvil_impersonateAccount', [c]);
    await ok(f.connect(await p.getSigner(c)).setCreatorFeeRecipient(addr, d.mine));
  }
  await ok(mine.claimOre(10000));
  const treasury = await mine.treasury(), dead = '0x000000000000000000000000000000000000dEaD', gone = await token.balanceOf(dead), id = await mine.roundId(), before = await p.getBalance(d.mine);
  assert(treasury > 0n);
  const k = require('../server/keeper')({ provider: p, mineAddr: d.mine, abi: ABI.MINE, key: KEY, seed: SEED, length: 50, buybackMin: 1n, buybackEvery: 0, log: x => /fail|quote/.test(x) && say(x) });
  await k.tick({ block: await p.getBlockNumber(), id: Number(id), round: await mine.round(id), autos: [], prev: null, poolKind: pool.kind, treasury, token: addr });
  const left = await mine.treasury(), burned = await token.balanceOf(dead) - gone, y = await stake.yieldOf(me), spent = treasury - left;
  assert(spent > 0n && burned > 0n && y > 0n, 'buyback did not run');
  assert.equal(before - await p.getBalance(d.mine), spent, 'ETH accounting');
  const share = Number(burned * 10000n / (burned + y)) / 100;
  assert(share > 89.9 && share < 90.1, 'split ' + share);
  say(`spent ${formatEther(spent)} ETH, destroyed ${formatEther(burned)}, stakers ${formatEther(y)} (${share}%). PASSED`);
  if (clanker) {
    const esc = new Contract(CLANKER.escrow, CLANKER_ABI, p), z = '0x' + '0'.repeat(40), due = await esc.owed(d.mine, z), t0 = await mine.treasury(), i = await mine.roundId();
    say(`creator fee on that buy, owed to the mine: ${formatEther(due)} ETH`);
    assert(due > 0n, 'no creator fee');
    await k.tick({ block: await p.getBlockNumber(), id: Number(i), round: await mine.round(i), autos: [], prev: null, poolKind: 4, treasury: 0n, token: addr });
    assert.equal(await mine.treasury() - t0, due); say('creator fee landed in the buyback treasury. PASSED');
  }
  quit(0);
})().catch(e => { say('FAILED', e.shortMessage || e.message, 'after', step, 'data', e.data || e.info?.error?.data || '', JSON.stringify(e.error || '').slice(0, 300), 'tx', e.receipt?.hash || ''); quit(1); });
