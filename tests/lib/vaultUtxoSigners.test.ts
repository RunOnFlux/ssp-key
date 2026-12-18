// @ts-nocheck test suite — utxo-lib ships no types
import utxolib from '@runonflux/utxo-lib';
import { createHash, randomBytes } from 'crypto';
import { HDKey } from '@scure/bip32';
import * as wallet from '../../src/lib/wallet';
import { fastUtxoSigner } from '../../src/lib/fastSecp256k1';
import { createVaultUtxoSignerCache } from '../../src/lib/vaultUtxoSigners';
import { blockchains } from '../../src/storage/blockchains';

/**
 * Vault UTXO signing derives Key's signer once per address index instead of
 * once per input; the signatures must stay exactly what the per-input
 * derivation produced.
 */

const network = utxolib.networks.flux;
const vaultIndex = 15;
const xpriv = HDKey.fromMasterSeed(
  randomBytes(32),
  blockchains.flux.bip32,
).derive("m/48'/19167'/100'/0'").privateExtendedKey;

const perInputSigner = (addressIndex: number) => {
  const keypair = wallet.generateAddressKeypair(
    xpriv,
    vaultIndex,
    addressIndex,
    'flux',
  );
  return {
    signer: fastUtxoSigner(utxolib.ECPair.fromWIF(keypair.privKey, network)),
    pubKey: keypair.pubKey,
  };
};

afterEach(() => {
  jest.restoreAllMocks();
});

describe('createVaultUtxoSignerCache', () => {
  it('derives once per distinct address index', () => {
    const derive = jest.spyOn(wallet, 'generateAddressKeypair');
    const signers = createVaultUtxoSignerCache(
      xpriv,
      vaultIndex,
      'flux',
      network,
    );
    // 369 inputs on one address plus a few on a second one.
    const indexes = [...Array(369).fill(0), 3, 3, 0, 3];
    indexes.forEach((index) => signers.get(index));
    expect(derive).toHaveBeenCalledTimes(2);
    expect(derive).toHaveBeenCalledWith(xpriv, vaultIndex, 0, 'flux');
    expect(derive).toHaveBeenCalledWith(xpriv, vaultIndex, 3, 'flux');
  });

  it('signs exactly like a signer derived for every input', () => {
    const signers = createVaultUtxoSignerCache(
      xpriv,
      vaultIndex,
      'flux',
      network,
    );
    for (const index of [0, 0, 7]) {
      const cached = signers.get(index);
      const fresh = perInputSigner(index);
      expect(cached.pubKey).toBe(fresh.pubKey);
      expect(cached.signer.getPublicKeyBuffer().toString('hex')).toBe(
        fresh.signer.getPublicKeyBuffer().toString('hex'),
      );
      const hash = createHash('sha256').update(randomBytes(32)).digest();
      expect(cached.signer.sign(hash).toDER().toString('hex')).toBe(
        fresh.signer.sign(hash).toDER().toString('hex'),
      );
    }
  });

  it('derives again after clear()', () => {
    const derive = jest.spyOn(wallet, 'generateAddressKeypair');
    const signers = createVaultUtxoSignerCache(
      xpriv,
      vaultIndex,
      'flux',
      network,
    );
    signers.get(0);
    signers.clear();
    signers.get(0);
    expect(derive).toHaveBeenCalledTimes(2);
  });
});
