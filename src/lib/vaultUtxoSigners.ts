import utxolib from '@runonflux/utxo-lib';
import { generateAddressKeypair } from './wallet';
import { fastUtxoSigner } from './fastSecp256k1';
import { cryptos } from '../types';

export type VaultUtxoSigner = ReturnType<typeof fastUtxoSigner>;
type UtxoNetwork = Parameters<typeof utxolib.ECPair.fromWIF>[1];

export interface VaultUtxoSignerCache {
  /** The signer for this vault address index, derived on first use. */
  get: (addressIndex: number) => { signer: VaultUtxoSigner; pubKey: string };
  /** Drops every derived signer (and the private keys they hold). */
  clear: () => void;
}

/**
 * Signers for a vault UTXO transaction, one per vault address index.
 *
 * Deriving a signer (BIP32 child key, then its public key through utxo-lib)
 * costs a few hundred milliseconds on Hermes. Every input of a vault
 * transaction usually spends the same vault address, so deriving it again for
 * each input made a 369-input proposal freeze SSP Key for minutes; with this
 * cache the work is done once per distinct address index.
 */
export function createVaultUtxoSignerCache(
  vaultXpriv: string,
  vaultIndex: number,
  chain: keyof cryptos,
  network: UtxoNetwork,
): VaultUtxoSignerCache {
  const signers = new Map<
    number,
    { signer: VaultUtxoSigner; pubKey: string }
  >();
  return {
    get: (addressIndex: number) => {
      const cached = signers.get(addressIndex);
      if (cached) {
        return cached;
      }
      const keypair = generateAddressKeypair(
        vaultXpriv,
        vaultIndex,
        addressIndex,
        chain,
      );
      // noble-backed signer (same RFC 6979 low-S signatures, much faster).
      const signer = fastUtxoSigner(
        utxolib.ECPair.fromWIF(keypair.privKey, network),
      );
      const entry = { signer, pubKey: keypair.pubKey };
      keypair.privKey = '';
      signers.set(addressIndex, entry);
      return entry;
    },
    clear: () => {
      signers.clear();
    },
  };
}
