window.LEARN = [
['Basics', [
 ['what-is-bore', 'What is bORE?', 'ORE, rebuilt for Base.', `
<p>bORE is the ORE mining protocol written for Base. You deploy ETH on a grid, a tile wins every round, and new bORE goes to the miners on it.</p>
<p>bORE has a fixed supply. Mining rewards come from a <b>reward pool</b> locked in the mine. It has no withdraw function, for anyone, and every round pays a slice of what is left.</p><p id="pool"></p>
<h2>What came from ORE</h2>
<p>The 5×5 grid, the solo and split tiles, the ETH returns, the Motherlode odds, the refining fee and the buyback split all follow ORE's open-source program, <code>regolith-labs/ore</code>.</p>
<h2>What is different on Base</h2>
<ul><li>You mine with ETH.</li><li>Rewards are paid from a locked pool. ORE mints new tokens.</li><li>Rounds are counted in Base blocks: 30 blocks, about a minute.</li><li>The draw uses a secret fixed in advance plus a Base block hash. See <a href="/learn/draw"><b>The draw</b></a>.</li><li>Finished positions never expire. Claim whenever you like.</li><li>If a round cannot be drawn, every miner gets all of their ETH back.</li></ul>`],
 ['getting-started', 'Getting started', 'From wallet to first round.', `
<ol><li>Get ETH on Base in any wallet.</li><li>Open <a href="/mine"><b>Mine</b></a> and connect.</li><li>In Lite, type an amount and press Deploy. You are on all 25 tiles, so you are on the winning tile every round.</li><li>Mined bORE builds up in <a href="/rewards"><b>Rewards</b></a>. Claim it, or leave it there to earn refining yield.</li></ol>`],
 ['contracts', 'Contracts', 'Where everything lives.', `<div id="contracts"></div><p>The mine is tied to one token and one staking contract from the moment it is deployed. Neither can be swapped out.</p>
<h2>What the operator can do</h2><p>Name the keeper that reveals draws and runs buybacks, name the address that receives the 1% admin fee, and choose the Uniswap pool used for buybacks once. The operator cannot pause the mine or take miners' ETH, mined bORE, staked bORE or the reward pool. Treasury ETH can only be spent through the chosen pool.</p><h2>Trading fees</h2><p>bORE launches on Clanker, which charges a tax on trades. The creator share goes to the team. It is separate from the buyback treasury, which is funded by mining.</p>`]]],
['Mining', [
 ['how-mining-works', 'How it works', 'One grid, one winning tile a minute.', `
<h2>The grid</h2><p>Every round, miners deploy ETH across 25 shared tiles. The clock starts with the first deploy. When it runs out, one tile is drawn, each with the same 1 in 25 chance.</p>
<h2>Solo and split tiles</h2><p>Each round has 10 solo tiles, marked with a star, and 15 split tiles. You can see which is which before you deploy.</p>
<ul><li><b>Split:</b> the round's bORE is divided among everyone on the tile, by ETH deployed there.</li><li><b>Solo:</b> one miner takes all of it. Your chance equals your share of the ETH on the tile.</li></ul>
<h2>What mining costs</h2><p>Most of your ETH comes back every round.</p>
<table><tr><th>Tile</th><th>You get back</th><th>Kept</th></tr><tr><td>Winning</td><td>99%</td><td>1% admin</td></tr><tr><td>Every other</td><td>89.1%</td><td>1% admin, 9.9% treasury</td></tr></table>
<p>Cover all 25 tiles and a round costs 10.504% of what you deployed. Treasury ETH has one exit in the contract: buying bORE.</p>
<h2>Emissions</h2><p>Each round pays 1/60,000 of the reward pool to the winning tile and a fifth of that to the Motherlode. The pool shrinks a little every round, so rewards start high and ease down smoothly. They halve about every 34,700 rounds. If nobody is on the winning tile, its share stays in the pool.</p><p>Anyone can add bORE to the pool, which raises the reward for every round after it.</p>
<h2>The Motherlode</h2><p>The pool grows every round. Each round has a 1 in 500 chance of hitting it, and then everyone on the winning tile shares the whole pool by ETH deployed there.</p>`],
 ['draw', 'The draw', 'How a tile is chosen, and how to check it.', `
<p>The result needs two things that nobody holds at the same time.</p>
<ol><li><b>A secret fixed in advance.</b> The keeper commits the end of a long hash chain. Each round reveals the link before it, and the contract only accepts the one value that hashes to the last.</li><li><b>A block hash that does not exist yet.</b> It comes from the block where deploys close.</li></ol>
<p>The contract hashes the secret, the block hash and the round number together. That number picks the tile, the solo winner and the Motherlode.</p>
<h2>If a secret never arrives</h2><p>The keeper cannot change a result, only fail to deliver it. After 256 blocks, about nine minutes, anyone can void the round. Every miner gets 100% of their ETH back and no bORE is paid.</p>
<h2>Check a round</h2><p>Take <code>secret</code> from the RoundSettled event and the hash of the round's end block, then compute:</p><p><code>keccak256(secret ‖ blockhash ‖ roundId) mod 25</code></p>`],
 ['lite-mode', 'Lite mode', 'The fastest way in.', `<p>Lite puts you on all 25 tiles and spreads your ETH over several rounds. Returned ETH goes back into your miner, so it keeps going well past the first pass.</p><p>Top up or stop at any time. Stopping sends the remaining balance to your wallet. ETH in a round that is still running is returned when it settles.</p>`],
 ['pro-mode', 'Pro mode', 'Pick tiles, rounds and conditions.', `
<p>Choose your tiles on the board, enter a total, and set how many rounds to divide it over. More tiles means you win more often. Fewer tiles means a larger share when you do.</p>
<h2>Settings</h2><ul><li><b>Auto reload</b> puts returned ETH back into your miner. Off, it waits in Rewards.</li><li><b>Randomize tiles</b> uses your picks for the first round, then a new random set of the same size.</li><li><b>Solo tiles</b> sets how many of the random tiles are solo.</li><li><b>Min and max Motherlode</b> skip rounds when the pool is outside your range. Skipped rounds cost nothing.</li></ul>
<h2>Executor fee</h2><p>After your first round, an executor sends the transactions for you and collects a small fixed fee per round, which you set when you start. Anyone can be an executor. They cannot change your tiles or your amount.</p>`],
 ['refining', 'Refining', 'Hold mined bORE, earn from those who claim.', `
<p>Mined bORE starts out <b>unrefined</b>. Claiming it costs a 10% refining fee, and the whole fee goes to miners who still hold unrefined bORE, by share.</p><p>What you earn this way is <b>refined</b> and has no fee. A claim takes the same percentage of both.</p><p>Example: with 10 unrefined and 2 refined, a 50% claim takes 5 and 1. The fee is 0.5, and you receive 5.5 bORE.</p><p>A round starts earning for you once it is settled, which the keeper does right after the draw.</p>`]]],
['Staking', [
 ['how-staking-works', 'How it works', 'Where the yield comes from.', `
<p>Treasury ETH buys bORE on Uniswap. <b>90%</b> of what it buys is sent to the dead address, out of supply for good, and <b>10%</b> goes to stakers, by share.</p><p>Yield is paid in bORE that was bought on the market. APR on the Stake page is the last seven days, annualized, and it moves with mining activity.</p><p>Each deposit is held for one hour. After that you can withdraw at any time. Nobody else can move a staked balance.</p>`]]],
];
