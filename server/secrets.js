'use strict';
// A hash chain: every future secret is fixed the moment its tip is committed onchain.
const { keccak256, getBytes, hexlify, concat, toBeHex } = require('ethers');

function build(seed, epoch, length) {
  const buf = new Uint8Array(32 * (length + 1));
  let cur = getBytes(keccak256(concat([getBytes(seed), toBeHex(epoch, 32)])));
  buf.set(cur, 0);
  for (let i = 1; i <= length; i++) {
    cur = getBytes(keccak256(cur));
    buf.set(cur, i * 32);
  }
  const at = i => hexlify(buf.subarray(i * 32, i * 32 + 32));
  return {
    length,
    epoch,
    tip: at(length),
    at,
    // position of a committed value in the chain, or -1
    find(tip) {
      const t = getBytes(tip);
      outer: for (let i = length; i >= 0; i--) {
        for (let k = 0; k < 32; k++) if (buf[i * 32 + k] !== t[k]) continue outer;
        return i;
      }
      return -1;
    },
  };
}
module.exports = { build };
