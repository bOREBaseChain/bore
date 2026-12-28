'use strict';
// Deploys the mine for a token that already exists (the staking contract is created by the mine).
// Env: TOKEN (the launched bORE address), DEPLOYER_KEY, SEED (32 byte hex, keep secret), KEEPER (address), FEE_RECIPIENT, optional RPC_URL, CHAIN_LENGTH.
// Without --send it only prints what it would do and the gas cost.
const fs = require('fs'), path = require('path');
const { JsonRpcProvider, Wallet, ContractFactory, Contract, formatEther, isAddress } = require('ethers');
const { build } = require('../server/secrets');
const ROUTER = '0x2626664c2603336E57B271c5C0b26F421741e481', MANAGER = '0x498581fF718922c3f8e6A244956aF099B2652b2b', WETH = '0x4200000000000000000000000000000000000006';

async function deploy({ rpc, key, seed, token, keeper, fee, length = 200000, send = true, log = console.log }) {
  const art = JSON.parse(fs.readFileSync(path.join(__dirname, 'out/BoreMine.sol/BoreMine.json')));
  const provider = new JsonRpcProvider(rpc, undefined, { pollingInterval: 500 });
  const w = new Wallet(key, provider);
  const f = new ContractFactory(art.abi, art.bytecode.object, w);
  const args = [keeper || w.address, fee || w.address, build(seed, 0, length).tip, token, ROUTER, MANAGER, WETH];
  const t = new Contract(token, ['function symbol() view returns (string)', 'function decimals() view returns (uint8)', 'function totalSupply() view returns (uint256)'], provider);
  const [sym, dec, sup] = await Promise.all([t.symbol(), t.decimals(), t.totalSupply()]);
  if (Number(dec) !== 18) throw new Error('bORE must have 18 decimals');
  log(`token ${sym} ${token} supply ${formatEther(sup)}`);
  const tx = await f.getDeployTransaction(...args);
  const gas = await provider.estimateGas({ ...tx, from: w.address });
  const price = (await provider.getFeeData()).gasPrice;
  log(`deployer ${w.address}  balance ${formatEther(await provider.getBalance(w.address))} ETH`);
  log(`keeper ${args[0]}  fees to ${args[1]}  gas ${gas}  about ${formatEther(gas * price)} ETH`);
  if (!send) return log('Dry run. Add --send to deploy.');
  const c = await f.deploy(...args);
  const r = await c.deploymentTransaction().wait();
  const out = { mine: await c.getAddress(), token, stake: await c.stake(), block: r.blockNumber };
  log(`MINE=${out.mine}\nDEPLOY_BLOCK=${out.block}\ntoken ${out.token}\nstake ${out.stake}`);
  return out;
}
module.exports = { deploy };
if (require.main === module) {
  const e = process.env;
  if (!e.DEPLOYER_KEY || !e.SEED || !isAddress(e.TOKEN)) { console.error('Set TOKEN, DEPLOYER_KEY and SEED'); process.exit(1); }
  deploy({ rpc: e.RPC_URL || 'https://base-rpc.publicnode.com', key: e.DEPLOYER_KEY, seed: e.SEED, token: e.TOKEN, keeper: e.KEEPER, fee: e.FEE_RECIPIENT, length: +e.CHAIN_LENGTH || 200000, send: process.argv.includes('--send') })
    .then(() => process.exit(0), x => { console.error(x.shortMessage || x.message); process.exit(1); });
}
