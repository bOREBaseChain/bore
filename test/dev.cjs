'use strict';
// Local chain + deployed mine + the real server, with a few funded miners. For development only.
const { spawn } = require('child_process');
const os = require('os'), path = require('path');
const fs = require('fs');
const { JsonRpcProvider, Contract, ContractFactory, Wallet, NonceManager, parseEther } = require('ethers');
const { deploy } = require('../contracts/deploy.cjs');
const ABI = require('../server/abi');
const RPC = 'http://127.0.0.1:8599';
const KEY = '0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80'; // anvil's public test key 0
const SEED = '0x' + '11'.repeat(32);
const sleep = ms => new Promise(r => setTimeout(r, ms));
const kids = [];
const run = (c, a, o) => { const k = spawn(c, a, o); kids.push(k); return k; };
const stop = () => { kids.forEach(k => k.kill()); process.exit(0); };
process.on('SIGINT', stop); process.on('SIGTERM', stop); process.on('exit', () => kids.forEach(k => k.kill()));

(async () => {
  run(path.join(os.homedir(), '.foundry/bin/anvil'), ['--port', '8599', '--chain-id', '8453', '--block-time', process.env.BLOCK_TIME || '2', '--accounts', '12', '--silent'], { stdio: 'inherit' });
  const p = new JsonRpcProvider(RPC, 8453, { staticNetwork: true, pollingInterval: 300 });
  for (let i = 0; i < 40; i++) { try { await p.send('eth_blockNumber', []); break; } catch { await sleep(250); } }
  const w = new NonceManager(new Wallet(KEY, p)), art = JSON.parse(fs.readFileSync(path.join(__dirname, '../contracts/out/MockToken.sol/MockToken.json')));
  const tok = await new ContractFactory(art.abi, art.bytecode.object, w).deploy(parseEther('1000000000')); await tok.waitForDeployment();
  const d = await deploy({ rpc: RPC, key: KEY, seed: SEED, token: await tok.getAddress(), length: 5000 });
  w.reset();
  const t = new Contract(d.token, ABI.TOKEN, w), funded = parseEther('300000000');
  await (await t.approve(d.mine, funded)).wait(); await (await new Contract(d.mine, ABI.MINE, w).fund(funded)).wait();
  run(process.execPath, [path.join(__dirname, '../server/index.js')], { stdio: 'inherit', env: { ...process.env, PORT: process.env.PORT || '8422', RPC_URL: RPC, MINE: d.mine, DEPLOY_BLOCK: String(d.block), KEEPER_KEY: KEY, SEED, CHAIN_LENGTH: '5000', TICK_MS: '700' } });
  const accts = await p.send('eth_accounts', []);
  const mine = new Contract(d.mine, ABI.MINE, p);
  const played = {};
  for (;;) {
    await sleep(900);
    try {
      const id = Number(await mine.roundId()), r = await mine.round(id), b = await p.getBlockNumber();
      if (b < Number(r.startBlock) || (Number(r.endBlock) && b >= Number(r.endBlock) - 1)) continue;
      const i = 3 + Math.floor(Math.random() * 8);
      if (played[i] === id) continue;
      played[i] = id;
      let mask = Math.random() < .5 ? (1 << 25) - 1 : 0;
      for (let t = 0; !mask || (t < 25 && mask !== (1 << 25) - 1); t++) if (Math.random() < .4) mask |= 1 << (t % 25);
      let n = 0; for (let x = mask; x; x &= x - 1) n++;
      const per = parseEther((0.0004 + Math.random() * .004).toFixed(5));
      await (await p.getSigner(accts[i])).sendTransaction({ to: d.mine, data: mine.interface.encodeFunctionData('deploy', [mask]), value: per * BigInt(n) });
    } catch (e) { console.log('[miners]', e.shortMessage || e.message); }
  }
})();
