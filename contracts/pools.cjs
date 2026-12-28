'use strict';
// Finds the Uniswap pools a launched token trades in on Base (V4 paired with ETH or WETH, and V3 with WETH).
const { Interface, Contract, keccak256, AbiCoder, toBeHex } = require('ethers');
const MANAGER = '0x498581fF718922c3f8e6A244956aF099B2652b2b', FACTORY = '0x33128a8fC17869897dcE68Ed026d694621f6FDfD';
const WETH = '0x4200000000000000000000000000000000000006', ZERO = '0x' + '0'.repeat(40);
const I = new Interface(['event Initialize(bytes32 indexed id,address indexed currency0,address indexed currency1,uint24 fee,int24 tickSpacing,address hooks,uint160 sqrtPriceX96,int24 tick)']);

// Clanker v5 on Base
const CLANKER = { factory: '0x572e88D3cD7f23E4241EB6ceDD96667271bF09A0', hook: '0x5E320eA6278107968C119942E57d876c5F922AcC', escrow: '0x5dd237d1f716C65426CCd2FAe82B95109825FA61' };
const CLANKER_ABI = ['function currentCreatorOf(address) view returns (address)', 'function setCreatorFeeRecipient(address token,address recipient)', 'function owed(address recipient,address currency) view returns (uint256)', 'function claimFor(address recipient,address currency)'];

async function findPools(p, token, back = 300000, span = 9000) {
  const head = await p.getBlockNumber(), t = I.getEvent('Initialize').topicHash, pad = toBeHex(token, 32), out = [];
  const ranges = [];
  for (let to = head; to > Math.max(0, head - back); to -= span) ranges.push([Math.max(0, to - span + 1), to]);
  for (let i = 0; i < ranges.length; i += 6) {
    const got = await Promise.all(ranges.slice(i, i + 6).flatMap(([fromBlock, toBlock]) => [[t, null, null, pad], [t, null, pad]].map(topics => p.getLogs({ address: MANAGER, topics, fromBlock, toBlock }))));
    for (const l of got.flat()) {
      const a = I.parseLog(l).args, other = a.currency0.toLowerCase() === token.toLowerCase() ? a.currency1 : a.currency0;
      if (other === WETH || other === ZERO) out.push({ kind: 4, id: a.id, key: [a.currency0, a.currency1, a.fee, a.tickSpacing, a.hooks], pair: other === ZERO ? 'ETH' : 'WETH' });
    }
    if (out.length) break;
  }
  const m = new Contract(MANAGER, ['function extsload(bytes32) view returns (bytes32)'], p);
  for (const x of out) x.liquidity = BigInt(await m.extsload(toBeHex(BigInt(keccak256(AbiCoder.defaultAbiCoder().encode(['bytes32', 'uint256'], [x.id, 6]))) + 3n, 32))) & ((1n << 128n) - 1n);
  const f = new Contract(FACTORY, ['function getPool(address,address,uint24) view returns (address)'], p);
  for (const fee of [100, 500, 3000, 10000]) {
    const a = await f.getPool(token, WETH, fee);
    if (a !== ZERO) out.push({ kind: 3, id: a, fee, pair: 'WETH', liquidity: await new Contract(a, ['function liquidity() view returns (uint128)'], p).liquidity() });
  }
  // Anyone can open a copycat pool, so the launchpad's own locked pool always comes first.
  const own = x => x.kind === 4 && x.key[4] === CLANKER.hook ? 1 : 0;
  return out.sort((a, b) => own(b) - own(a) || (b.liquidity > a.liquidity ? 1 : -1));
}
module.exports = { CLANKER, CLANKER_ABI, findPools, WETH, MANAGER };
