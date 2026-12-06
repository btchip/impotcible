// Copy the compiled Noir circuit into the app and derive its verification key.
// Run after `nargo compile` in circuits/impotcible:  node scripts/build-circuit.mjs
import { readFileSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { Barretenberg, UltraHonkBackend } from '@aztec/bb.js';

const src = new URL('../../circuits/impotcible/target/impotcible.json', import.meta.url);
const dst = new URL('../src/circuit/', import.meta.url);
const circuit = JSON.parse(readFileSync(src, 'utf8'));
const slim = { noir_version: circuit.noir_version, hash: circuit.hash, abi: circuit.abi, bytecode: circuit.bytecode };
writeFileSync(new URL('impotcible.json', dst), JSON.stringify(slim));

const api = await Barretenberg.new();
const vk = await new UltraHonkBackend(circuit.bytecode, api).getVerificationKey();
await api.destroy();
const sha256 = createHash('sha256').update(vk).digest('hex');
writeFileSync(new URL('vk.json', dst), JSON.stringify({ vk: Buffer.from(vk).toString('base64'), sha256 }, null, 2) + '\n');
console.log(`circuit ${circuit.noir_version}, vk ${vk.length} bytes, sha256 ${sha256}`);
