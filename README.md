# bORE

**[borebase.xyz](https://borebase.xyz)** · [X](https://x.com/BoreOnBase)

A 5x5 virtual mining protocol on Base. Deploy ETH on a grid, one tile wins about every minute, and the miners on it earn bORE.

The mechanics follow the open-source ORE program, [regolith-labs/ore](https://github.com/regolith-labs/ore) (Apache-2.0),
written from scratch in Solidity. bORE is an independent project and is not affiliated with ORE or Regolith Labs.

## How it works

- **Rounds** last 30 Base blocks and start with the first deploy. Every tile has a 1 in 25 chance.
- **ETH back:** 99% on the winning tile, 89.1% on every other tile.
- **Rewards** come from a bORE pool locked in the mine, with no withdraw function. Each round pays 1/60,000 of the pool to the
  winning tile and a fifth of that to the Motherlode, which has a 1 in 500 chance of paying out.
- **Solo and split tiles:** 10 solo tiles pay one miner, 15 split tiles pay everyone on the tile by share.
- **Refining:** claiming mined bORE costs 10%, paid to miners who keep holding.
- **Buybacks:** 9.9% of ETH on losing tiles buys bORE on Uniswap. 90% goes to the dead address, 10% to stakers.
- **The draw** hashes a secret committed in advance with a block hash that does not exist until deploys close.
  If the secret is not revealed within 256 blocks, anyone can void the round and every miner is refunded in full.

## Layout

| Path | What it is |
|---|---|
| `contracts/src/BoreMine.sol` | Rounds, draw, settlement, refining, autominer, buybacks |
| `contracts/src/BoreStake.sol` | Staking, paid from buybacks |
| `contracts/deploy.cjs`, `setup.cjs` | Deploy and configure. Both only preview until you add `--send` |
| `server/` | Reads the chain, serves the site, runs the keeper |
| `client/` | The site, plain JavaScript with no build step |

## Run it locally

Needs Node 20 or newer and [Foundry](https://getfoundry.sh).

    npm install
    npm run build        # compile the contracts
    npm run dev          # local chain, deployed mine, site on http://localhost:8422

## Test

    npm test                                 # contract tests
    node test/fork.cjs 8597 v3               # buyback through Uniswap V3 on a fork of Base
    node test/fork.cjs 8597 <token address>  # the same through a live launchpad pool

## Host it

Use the Dockerfile. Copy the variables from `.env.example` into your host's settings. Run one instance.

## Roles

The owner names the keeper and the admin fee address, and picks the Uniswap pool for buybacks once. The keeper reveals draws,
runs buybacks and can replace the commitment chain between rounds, before anyone has deployed. Neither role can withdraw miners'
ETH, mined bORE, staked bORE or the reward pool, and treasury ETH can only be spent through the chosen pool. The contracts have not had an external audit.

## License

Apache-2.0
