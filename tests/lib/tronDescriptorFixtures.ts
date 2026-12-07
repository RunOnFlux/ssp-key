// Real TRON vault descriptors for tests (not a test file itself).
//
// Built from the cross-repo vectors (TRON_VECTORS = ~/repos/tron-ssp-vectors
// .json): the SAME account xpubs the vectors derive their enterprise vaults
// from, wrapped in a descriptor that verifies for real — every member has a
// WK identity made of two identity keys and each used xpub carries a genuine
// attestation signed by the matching identity key. Nothing here is mocked:
// the descriptors go through verifyVaultDescriptor / evaluateVaultDescriptor
// unchanged.
//
//  - TRON_DUAL  (enterpriseDual2of2):   member A {wallet W, key Kk},
//    member B {wallet S3, key Z}, dual, requiredSigners 2 → 4 leaves, 4-of-4.
//  - TRON_SINGLE (enterpriseSingle2of3): members {W}, {Kk}, {S3}, key_only,
//    requiredSigners 2 → 3 leaves, 2-of-3.
// The device under test is the KEY of mnemonic Kk in both.
import { HDKey } from '@scure/bip32';
import { mnemonicToSeedSync } from '@scure/bip39';
import { SigningKey } from 'ethers';

import {
  vaultDescriptorHash,
  wkIdentityOf,
  xpubAttestationMessage,
  type VaultDescriptor,
  type VaultDescriptorMember,
  type VaultDescriptorSigningMode,
} from '../../src/lib/vaultDescriptor';
import { bitcoinMessageDigest } from '../../src/lib/wkMessage';
import {
  MNEMONIC_KK,
  MNEMONIC_S3,
  MNEMONIC_W,
  MNEMONIC_Z,
  TRON_VECTORS,
  tronXpub,
} from './tronFixtures';

const BITCOIN_MESSAGE_PREFIX = '\u0018Bitcoin Signed Message:\n';
const hex = (b: Uint8Array) => Buffer.from(b).toString('hex');

/** A test identity key m/48'/0'/0'/2'/10/{index} of a test mnemonic. */
export function identityKey(
  mnemonic: string,
  index: number,
): { priv: string; pub: string } {
  const node = HDKey.fromMasterSeed(mnemonicToSeedSync(mnemonic)).derive(
    `m/48'/0'/0'/2'/10/${String(index)}`,
  );
  return {
    priv: hex(node.privateKey as Uint8Array),
    pub: hex(node.publicKey as Uint8Array),
  };
}

export interface TronMemberSpec {
  walletIdentity: { priv: string; pub: string };
  keyIdentity: { priv: string; pub: string };
  xpubWallet: string | null;
  xpubKey: string | null;
}

/**
 * A Bitcoin signed message (base64, compressed-key header 31/32) — the
 * attestation format relay-enterprise submitXpub stores. RFC 6979, so the
 * fixtures are deterministic.
 */
const attest = (
  role: 'wallet' | 'key',
  xpub: string | null,
  chain: string,
  orgIndex: number,
  priv: string,
): string | null => {
  if (xpub === null) {
    return null;
  }
  const sig = new SigningKey(`0x${priv}`).sign(
    bitcoinMessageDigest(
      xpubAttestationMessage(role, xpub, chain, orgIndex),
      BITCOIN_MESSAGE_PREFIX,
    ),
  );
  return Buffer.concat([
    Buffer.from([27 + 4 + (sig.v - 27)]),
    Buffer.from(sig.r.slice(2), 'hex'),
    Buffer.from(sig.s.slice(2), 'hex'),
  ]).toString('base64');
};

export function tronMember(
  spec: TronMemberSpec,
  chain: string,
  orgIndex: number,
): VaultDescriptorMember {
  return {
    wkIdentity: wkIdentityOf(
      spec.walletIdentity.pub,
      spec.keyIdentity.pub,
      false,
    ),
    walletPubKey: spec.walletIdentity.pub,
    keyPubKey: spec.keyIdentity.pub,
    xpubWallet: spec.xpubWallet,
    xpubKey: spec.xpubKey,
    walletXpubSignature: attest(
      'wallet',
      spec.xpubWallet,
      chain,
      orgIndex,
      spec.walletIdentity.priv,
    ),
    keyXpubSignature: attest(
      'key',
      spec.xpubKey,
      chain,
      orgIndex,
      spec.keyIdentity.priv,
    ),
  };
}

export interface TronDescriptorFixture {
  descriptor: VaultDescriptor;
  hash: string;
  /** The device under test (the Key of mnemonic Kk). */
  own: { wkIdentity: string; identityPubKey: string; mnemonic: string };
  /** What the cross-repo vectors say this descriptor derives at 0/0. */
  expected: {
    signers: readonly string[];
    threshold: number;
    address: string;
  };
}

export function buildTronDescriptor(opts: {
  members: TronMemberSpec[];
  signingMode: VaultDescriptorSigningMode;
  requiredSigners: number;
  vaultId: string;
  chain?: string;
  orgIndex?: number;
  vaultIndex?: number;
  orgId?: string;
}): { descriptor: VaultDescriptor; hash: string } {
  const chain = opts.chain ?? 'tron';
  const orgIndex = opts.orgIndex ?? 100;
  const members = opts.members
    .map((m) => tronMember(m, chain, orgIndex))
    .sort((a, b) => (a.wkIdentity < b.wkIdentity ? -1 : 1));
  const descriptor: VaultDescriptor = {
    v: 1,
    orgId: opts.orgId ?? '66f1a00000000000000000a1',
    vaultId: opts.vaultId,
    orgIndex,
    vaultIndex: opts.vaultIndex ?? 0,
    chain,
    signingMode: opts.signingMode,
    requiredSigners: opts.requiredSigners,
    members,
  };
  return { descriptor, hash: vaultDescriptorHash(descriptor) };
}

const ORG = TRON_VECTORS.enterpriseSingle2of3.orgIndex;

export const DUAL_MEMBER_A: TronMemberSpec = {
  walletIdentity: identityKey(MNEMONIC_W, 0),
  keyIdentity: identityKey(MNEMONIC_KK, 0),
  xpubWallet: tronXpub(MNEMONIC_W, ORG),
  xpubKey: tronXpub(MNEMONIC_KK, ORG),
};
export const DUAL_MEMBER_B: TronMemberSpec = {
  walletIdentity: identityKey(MNEMONIC_S3, 0),
  keyIdentity: identityKey(MNEMONIC_Z, 0),
  xpubWallet: tronXpub(MNEMONIC_S3, ORG),
  xpubKey: tronXpub(MNEMONIC_Z, ORG),
};

export const SINGLE_MEMBERS: TronMemberSpec[] = [
  MNEMONIC_W,
  MNEMONIC_KK,
  MNEMONIC_S3,
].map((mnemonic) => ({
  walletIdentity: identityKey(mnemonic, 1),
  keyIdentity: identityKey(mnemonic, 2),
  // key_only derives from the key xpubs alone
  xpubWallet: null,
  xpubKey: tronXpub(mnemonic, ORG),
}));

export function tronDualFixture(): TronDescriptorFixture {
  const built = buildTronDescriptor({
    members: [DUAL_MEMBER_A, DUAL_MEMBER_B],
    signingMode: 'dual',
    requiredSigners: TRON_VECTORS.enterpriseDual2of2.requiredSigners,
    vaultId: '66f1a00000000000000000d2',
  });
  return {
    ...built,
    own: {
      wkIdentity: wkIdentityOf(
        DUAL_MEMBER_A.walletIdentity.pub,
        DUAL_MEMBER_A.keyIdentity.pub,
        false,
      ),
      identityPubKey: DUAL_MEMBER_A.keyIdentity.pub,
      mnemonic: MNEMONIC_KK,
    },
    expected: {
      signers: TRON_VECTORS.enterpriseDual2of2.signers,
      threshold: TRON_VECTORS.enterpriseDual2of2.threshold,
      address: TRON_VECTORS.enterpriseDual2of2.address,
    },
  };
}

export function tronSingleFixture(): TronDescriptorFixture {
  const built = buildTronDescriptor({
    members: SINGLE_MEMBERS,
    signingMode: 'key_only',
    requiredSigners: TRON_VECTORS.enterpriseSingle2of3.threshold,
    vaultId: '66f1a00000000000000000e3',
  });
  const kk = SINGLE_MEMBERS[1];
  return {
    ...built,
    own: {
      wkIdentity: wkIdentityOf(
        kk.walletIdentity.pub,
        kk.keyIdentity.pub,
        false,
      ),
      identityPubKey: kk.keyIdentity.pub,
      mnemonic: MNEMONIC_KK,
    },
    expected: {
      signers: TRON_VECTORS.enterpriseSingle2of3.signers,
      threshold: TRON_VECTORS.enterpriseSingle2of3.threshold,
      address: TRON_VECTORS.enterpriseSingle2of3.address,
    },
  };
}
