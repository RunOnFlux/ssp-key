/**
 * Vault descriptor — TRON family (TRON_FIX_SPEC §1), through the REAL gate
 * with real descriptors (tests/lib/tronDescriptorFixtures.ts):
 *  - chain family, signing modes, signer caps, standard-xpub parsing;
 *  - derivation reproduces the cross-repo vectors exactly (signers,
 *    threshold, CREATE2 address);
 *  - first sight asks for the pin; while the SDK pins no deployment the
 *    vault is refused outright (never a pin prompt);
 *  - the per-request binding: a tronOp whose signers / threshold / vault are
 *    not the descriptor-derived ones is refused even when it is
 *    CREATE2-self-consistent.
 */
import * as T from '@runonflux/tron-multisig';
import { createMMKV } from 'react-native-mmkv';

// The pinned SDK table has no deployment yet: the network is resolved
// through tronNetwork(), which the tests switch between the vector network
// (live) and the real pinned table (not live).
let mockLive = true;
// factory + implementation pinned, sponsor / fee collector still null
let mockHalfPinned = false;
// another deployment (other factory) of a live network
let mockOtherFactory: string | null = null;
jest.mock('../../src/lib/tron', () => {
  const actual = jest.requireActual('../../src/lib/tron');
  return {
    ...actual,
    tronNetwork: (chain: string) => {
      if (mockOtherFactory !== null) {
        const full = require('./tronFixtures').VECTOR_NETWORK;
        return { ...full, factory: mockOtherFactory };
      }
      if (mockHalfPinned) {
        const full = require('./tronFixtures').VECTOR_NETWORK;
        return { ...full, sponsor: null, feeCollector: null };
      }
      return mockLive
        ? require('./tronFixtures').VECTOR_NETWORK
        : actual.tronNetwork(chain);
    },
  };
});

import {
  canonicalDescriptorJson,
  chainFamily,
  deriveVaultAddress,
  parseVaultDescriptorShape,
  vaultDescriptorHash,
  verifyVaultDescriptor,
  wkIdentityOf,
} from '../../src/lib/vaultDescriptor';
import {
  evaluateVaultDescriptor,
  requireVaultDescriptor,
  vaultTronBinding,
} from '../../src/lib/vaultDescriptorGate';
import {
  resetAllVaultPins,
  stageVaultPinConfirmation,
} from '../../src/lib/vaultPins';
import {
  decodeTronVaultRequest,
  signTronVaultRequest,
  verifyTronVaultRequest,
  type TronVaultBinding,
  type VaultTronSigningPayload,
} from '../../src/lib/tronVault';
import { TronVerifyError } from '../../src/lib/tron';
import {
  MNEMONIC_KK,
  MNEMONIC_S3,
  MNEMONIC_W,
  MNEMONIC_Z,
  TRON_VECTORS,
  VECTOR_FEE_COLLECTOR,
  VECTOR_NETWORK,
  VECTOR_NOW,
  VECTOR_RECIPIENT,
  leafPriv,
  tronXpriv,
  tronXpub,
} from './tronFixtures';
import {
  DUAL_MEMBER_A,
  DUAL_MEMBER_B,
  buildTronDescriptor,
  identityKey,
  tronDualFixture,
  tronSingleFixture,
  type TronMemberSpec,
} from './tronDescriptorFixtures';

const DUAL = tronDualFixture();
const SINGLE = tronSingleFixture();
const ORG = 100;

const own = (f: typeof DUAL, accountXpub: string | null = null) => ({
  wkIdentity: f.own.wkIdentity,
  identityPubKey: f.own.identityPubKey,
  accountXpub,
});

const gateRequest = (
  f: typeof DUAL,
  overrides: Record<string, unknown> = {},
) => ({
  chain: f.descriptor.chain,
  orgIndex: f.descriptor.orgIndex,
  vaultIndex: f.descriptor.vaultIndex,
  vaultDescriptor: f.descriptor,
  vaultDescriptorHash: f.hash,
  ...overrides,
});

function op(): T.Op {
  return T.buildOp({
    calls: [T.trxTransferCall(VECTOR_RECIPIENT, 2500000n)],
    nonce: 3n,
    deadline: VECTOR_NOW + 86400n,
    fee: T.trxFee(9000000n, VECTOR_FEE_COLLECTOR),
  });
}

/** A request whose tronOp states `vault` = predict(signers, threshold). */
function tronRequest(
  signers: readonly string[],
  threshold: number,
  over: Partial<VaultTronSigningPayload> = {},
): VaultTronSigningPayload {
  const vault = T.deriveVault(VECTOR_NETWORK, {
    signers: [...signers],
    threshold,
  }).address;
  const o = op();
  return {
    chain: 'tron',
    orgIndex: ORG,
    rawUnsignedTx: T.to0x(T.opDigest(VECTOR_NETWORK.chainId, vault, o)),
    tronOp: {
      network: 'ssp-vectors',
      vault,
      signers: [...signers],
      threshold,
      op: T.opToJson(o),
    },
    inputDetails: [{ index: 0, addressIndex: 0 }],
    ...over,
  };
}

beforeEach(() => {
  mockLive = true;
  mockHalfPinned = false;
  mockOtherFactory = null;
  createMMKV().clearAll();
  resetAllVaultPins();
});

describe('vault descriptor: TRON family', () => {
  it('tron and tronNile are the tron family', () => {
    expect(chainFamily('tron')).toBe('tron');
    expect(chainFamily('tronNile')).toBe('tron');
  });

  it('derives exactly the cross-repo vectors (dual 2-of-2 → 4-of-4 leaves)', () => {
    const derived = deriveVaultAddress(DUAL.descriptor, 0, 0);
    expect(derived.family).toBe('tron');
    expect(derived.signers).toEqual(TRON_VECTORS.enterpriseDual2of2.signers);
    expect(derived.threshold).toBe(4);
    expect(derived.address).toBe(TRON_VECTORS.enterpriseDual2of2.address);
    expect(vaultTronBinding(DUAL.descriptor, 0)).toEqual({
      vault: TRON_VECTORS.enterpriseDual2of2.address,
      signers: TRON_VECTORS.enterpriseDual2of2.signers,
      threshold: 4,
      addressIndex: 0,
    });
  });

  it('derives exactly the cross-repo vectors (key_only 2-of-3)', () => {
    const derived = deriveVaultAddress(SINGLE.descriptor, 0, 0);
    expect(derived.signers).toEqual(TRON_VECTORS.enterpriseSingle2of3.signers);
    expect(derived.threshold).toBe(2);
    expect(derived.address).toBe(TRON_VECTORS.enterpriseSingle2of3.address);
    // another address index is another vault
    expect(deriveVaultAddress(SINGLE.descriptor, 0, 1).address).not.toBe(
      derived.address,
    );
  });

  it('wallet_only derives from the wallet leaves only, threshold = requiredSigners', () => {
    const { descriptor } = buildTronDescriptor({
      members: [DUAL_MEMBER_A, DUAL_MEMBER_B],
      signingMode: 'wallet_only',
      requiredSigners: 2,
      vaultId: '66f1a00000000000000000f4',
    });
    const derived = deriveVaultAddress(descriptor, 0, 0);
    expect(derived.threshold).toBe(2);
    expect(derived.signers).toHaveLength(2);
    // the two wallet leaves are two of the dual vault's four signers
    derived.signers!.forEach((s) =>
      expect(TRON_VECTORS.enterpriseDual2of2.signers).toContain(s),
    );
  });

  it('verifies the real descriptors, with and without the own xpub', () => {
    for (const f of [DUAL, SINGLE]) {
      expect(
        verifyVaultDescriptor(
          f.descriptor,
          f.hash,
          f.own.wkIdentity,
          'key',
          tronXpub(MNEMONIC_KK, ORG),
          { ownIdentityPubKey: f.own.identityPubKey },
        ),
      ).toMatchObject({ ok: true, ownXpubChecked: true });
    }
    // another device's xpub is not this vault's key
    expect(
      verifyVaultDescriptor(
        DUAL.descriptor,
        DUAL.hash,
        DUAL.own.wkIdentity,
        'key',
        tronXpub(MNEMONIC_Z, ORG),
      ),
    ).toMatchObject({ ok: false });
  });

  it('refuses a Solana signing mode on a TRON vault', () => {
    const wrong = { ...DUAL.descriptor, signingMode: 'sol_dual' };
    expect(parseVaultDescriptorShape(wrong)).toEqual({
      ok: false,
      reason: 'invalid signing mode for this chain',
    });
  });

  it('caps signers at 40 leaves: 20 members dual, 40 single-device', () => {
    const many = (n: number, signingMode: string) => ({
      ...DUAL.descriptor,
      signingMode,
      requiredSigners: 1,
      members: Array.from({ length: n }, (_, i) => ({
        ...DUAL.descriptor.members[0],
        wkIdentity: `bc1q${String(i).padStart(4, '0')}`,
      })),
    });
    expect(parseVaultDescriptorShape(many(20, 'dual')).ok).toBe(true);
    expect(parseVaultDescriptorShape(many(21, 'dual'))).toMatchObject({
      ok: false,
      reason: expect.stringContaining('exceeds the limit of 20'),
    });
    expect(parseVaultDescriptorShape(many(40, 'key_only')).ok).toBe(true);
    expect(parseVaultDescriptorShape(many(41, 'wallet_only'))).toMatchObject({
      ok: false,
      reason: expect.stringContaining('exceeds the limit of 40'),
    });
  });

  it('refuses an xpub with non-standard version bytes (no utxo-lib fallback)', () => {
    // the same key material re-encoded with other version bytes (Zpub…)
    const node = require('@scure/bip32').HDKey.fromExtendedKey(
      tronXpub(MNEMONIC_Z, ORG),
    );
    const zpub = new (require('@scure/bip32').HDKey)({
      publicKey: node.publicKey,
      chainCode: node.chainCode,
      depth: node.depth,
      index: node.index,
      parentFingerprint: node.parentFingerprint,
      versions: { public: 0x02aa7ed3, private: 0x02aa7a99 },
    }).publicExtendedKey as string;
    expect(zpub.startsWith('xpub')).toBe(false);
    const { descriptor, hash } = buildTronDescriptor({
      members: [DUAL_MEMBER_A, { ...DUAL_MEMBER_B, xpubKey: zpub }],
      signingMode: 'dual',
      requiredSigners: 2,
      vaultId: '66f1a00000000000000000f5',
    });
    expect(
      verifyVaultDescriptor(descriptor, hash, DUAL.own.wkIdentity, 'key', null),
    ).toMatchObject({
      ok: false,
      reason: expect.stringContaining('invalid or duplicated key xpub'),
    });
  });
});

describe('gate: TRON vault descriptor (VD-3)', () => {
  it('first sight asks for the pin; a confirmed pin passes', () => {
    expect(evaluateVaultDescriptor(gateRequest(DUAL), own(DUAL))).toMatchObject(
      { kind: 'needs_pin', hash: DUAL.hash },
    );
    stageVaultPinConfirmation(
      `${DUAL.descriptor.orgId}:${DUAL.descriptor.vaultId}`,
      DUAL.hash,
    );
    expect(
      requireVaultDescriptor(
        gateRequest(DUAL),
        own(DUAL, tronXpub(MNEMONIC_KK, ORG)),
      ),
    ).toMatchObject({ kind: 'ok', persisted: false });
  });

  it('NOT LIVE: refused outright, never a pin prompt, even once confirmed', () => {
    mockLive = false;
    const verdict = evaluateVaultDescriptor(gateRequest(DUAL), own(DUAL));
    expect(verdict).toEqual({
      kind: 'refused',
      code: 'invalid',
      reason: 'TRON vaults are not live yet on mainnet',
    });
    stageVaultPinConfirmation(
      `${DUAL.descriptor.orgId}:${DUAL.descriptor.vaultId}`,
      DUAL.hash,
    );
    expect(() => requireVaultDescriptor(gateRequest(DUAL), own(DUAL))).toThrow(
      /not live/,
    );
    expect(() => vaultTronBinding(DUAL.descriptor, 0)).toThrow(/not live/);
    // Nile too
    // the attestations name the chain, so the Nile descriptor is built anew
    const nile = buildTronDescriptor({
      members: [DUAL_MEMBER_A, DUAL_MEMBER_B],
      signingMode: 'dual',
      requiredSigners: 2,
      vaultId: '66f1a00000000000000000f6',
      chain: 'tronNile',
    });
    expect(
      evaluateVaultDescriptor(
        {
          chain: 'tronNile',
          orgIndex: ORG,
          vaultIndex: 0,
          vaultDescriptor: nile.descriptor,
          vaultDescriptorHash: nile.hash,
        },
        own(DUAL),
      ),
    ).toMatchObject({
      kind: 'refused',
      reason: 'TRON vaults are not live yet on nile',
    });
  });

  it('NOT LIVE while only factory + implementation are pinned: all four pins are required', () => {
    mockHalfPinned = true;
    expect(evaluateVaultDescriptor(gateRequest(DUAL), own(DUAL))).toEqual({
      kind: 'refused',
      code: 'invalid',
      reason: 'TRON vaults are not live yet on ssp-vectors',
    });
    expect(() => deriveVaultAddress(DUAL.descriptor, 0, 0)).toThrow(/not live/);
  });

  it('refuses a descriptor without an explicit signing mode (never defaults to dual)', () => {
    for (const signingMode of [undefined, null, '']) {
      const noMode = { ...DUAL.descriptor, signingMode };
      expect(parseVaultDescriptorShape(noMode)).toEqual({
        ok: false,
        reason: 'invalid signing mode for this chain',
      });
      expect(
        evaluateVaultDescriptor(
          gateRequest(DUAL, {
            vaultDescriptor: noMode,
            vaultDescriptorHash: vaultDescriptorHash(noMode),
          }),
          own(DUAL),
        ),
      ).toMatchObject({ kind: 'refused', code: 'invalid' });
    }
  });

  it('refuses a request that names another signing mode than the vault', () => {
    expect(
      evaluateVaultDescriptor(
        gateRequest(DUAL, { signingMode: 'wallet_only' }),
        own(DUAL),
      ),
    ).toMatchObject({
      kind: 'refused',
      code: 'invalid',
      reason: 'the request names a different signing mode than the vault',
    });
  });

  it('a device that is not a member is refused', () => {
    expect(
      evaluateVaultDescriptor(gateRequest(DUAL), {
        wkIdentity: 'bc1qnotamember',
        accountXpub: null,
      }),
    ).toMatchObject({ kind: 'refused', code: 'invalid' });
  });
});

describe('per-request binding to the descriptor-derived vault (VD-4)', () => {
  const binding = (): TronVaultBinding => vaultTronBinding(DUAL.descriptor, 0);
  const D = TRON_VECTORS.enterpriseDual2of2;

  it('accepts the genuine vault', () => {
    const data = tronRequest(D.signers, D.threshold);
    expect(() =>
      verifyTronVaultRequest(data, VECTOR_NETWORK, VECTOR_NOW, 0, binding()),
    ).not.toThrow();
    expect(
      decodeTronVaultRequest(data, VECTOR_NETWORK, VECTOR_NOW, 0, binding())
        .state.status,
    ).toBe('ok');
  });

  it('refuses a forged but CREATE2-self-consistent signer set that still contains this device', () => {
    // The attacker keeps this Key's leaf and replaces the three co-signers
    // with its own; vault = predict(forged signers, 1) is self-consistent.
    const kkLeaf = T.localSigner(leafPriv(MNEMONIC_KK, ORG, 0, 0)).address;
    const attacker = T.addressFromBytes20(new Uint8Array(20).fill(0x77));
    const forged = T.buildConfig([kkLeaf, attacker], 1);
    const data = tronRequest(forged.signers, forged.threshold);
    // self-consistent: passes every rule except the descriptor binding
    expect(() =>
      verifyTronVaultRequest(data, VECTOR_NETWORK, VECTOR_NOW),
    ).not.toThrow();
    let refusal: unknown;
    try {
      verifyTronVaultRequest(data, VECTOR_NETWORK, VECTOR_NOW, 0, binding());
    } catch (error) {
      refusal = error;
    }
    expect(refusal).toBeInstanceOf(TronVerifyError);
    expect((refusal as TronVerifyError).reason).toBe('wrong_vault');
    expect(
      decodeTronVaultRequest(data, VECTOR_NETWORK, VECTOR_NOW, 0, binding())
        .state.status,
    ).toBe('failed');
    // and it is never signed
    expect(() =>
      signTronVaultRequest({
        data,
        vaultXpriv: tronXpriv(MNEMONIC_KK, ORG),
        vaultIndex: 0,
        network: VECTOR_NETWORK,
        now: VECTOR_NOW,
        approvedDigest: data.rawUnsignedTx as string,
        binding: binding(),
      }),
    ).toThrow(/signers are not this vault's signers|threshold/);
  });

  it('refuses the right signers under a wrong threshold (self-consistent vault)', () => {
    const data = tronRequest(D.signers, 1);
    expect(() =>
      verifyTronVaultRequest(data, VECTOR_NETWORK, VECTOR_NOW),
    ).not.toThrow();
    expect(() =>
      verifyTronVaultRequest(data, VECTOR_NETWORK, VECTOR_NOW, 0, binding()),
    ).toThrow(/threshold is not this vault's threshold/);
  });

  it('refuses another source address and another address index', () => {
    const base = tronRequest(D.signers, D.threshold);
    expect(() =>
      verifyTronVaultRequest(
        { ...base, sourceAddress: VECTOR_RECIPIENT },
        VECTOR_NETWORK,
        VECTOR_NOW,
        0,
        binding(),
      ),
    ).toThrow(TronVerifyError);
    expect(() =>
      verifyTronVaultRequest(
        { ...base, inputDetails: [{ index: 0, addressIndex: 1 }] },
        VECTOR_NETWORK,
        VECTOR_NOW,
        0,
        binding(),
      ),
    ).toThrow(/another address index/);
  });

  it('signs the genuine request with the org leaf, under the bound vault', () => {
    const data = tronRequest(D.signers, D.threshold);
    const result = signTronVaultRequest({
      data,
      vaultXpriv: tronXpriv(MNEMONIC_KK, ORG),
      vaultIndex: 0,
      signingMode: DUAL.descriptor.signingMode,
      network: VECTOR_NETWORK,
      now: VECTOR_NOW,
      approvedDigest: data.rawUnsignedTx as string,
      binding: binding(),
    });
    expect(
      T.recoverSigner(
        T.hexToBytes(data.rawUnsignedTx as string),
        T.hexToBytes(result.keySignature as string),
      ),
    ).toBe(T.localSigner(leafPriv(MNEMONIC_KK, ORG, 0, 0)).address);
  });

  it('a descriptor with a swapped member derives another vault (its hash changes too)', () => {
    const swapped = buildTronDescriptor({
      members: [
        DUAL_MEMBER_A,
        {
          ...DUAL_MEMBER_B,
          keyIdentity: identityKey(MNEMONIC_Z, 5),
          xpubKey: tronXpub(MNEMONIC_Z, 101),
        },
      ],
      signingMode: 'dual',
      requiredSigners: 2,
      vaultId: DUAL.descriptor.vaultId,
    });
    expect(swapped.hash).not.toBe(DUAL.hash);
    expect(vaultDescriptorHash(swapped.descriptor)).toBe(swapped.hash);
    expect(deriveVaultAddress(swapped.descriptor, 0, 0).address).not.toBe(
      D.address,
    );
  });
});

/**
 * Cross-repo: the exact descriptors SSP Wallet built and derived
 * (tests/lib/fixtures/tron-wallet-descriptor-fixture.json, copied verbatim
 * from the wallet's fixture). SSP Key must compute the identical canonical
 * JSON, hash, signers, threshold and vault address from them.
 */
describe('SSP Wallet TRON descriptor fixture reproduces exactly on SSP Key', () => {
  interface WalletVector {
    name: string;
    descriptor: Record<string, unknown> & { vaultIndex: number };
    canonicalJson: string;
    descriptorHash: string;
    derived: Array<{
      typeIndex: number;
      addressIndex: number;
      signers: string[];
      threshold: number;
      address: string;
    }>;
  }
  const W = JSON.parse(
    require('fs').readFileSync(
      require('path').join(
        __dirname,
        'fixtures',
        'tron-wallet-descriptor-fixture.json',
      ),
      'utf8',
    ),
  ) as {
    network: { chainId: string; factory: string; implementation: string };
    members: Record<string, { wkIdentity: string }>;
    vectors: WalletVector[];
  };

  it('uses the same test network as the Key fixtures', () => {
    expect(W.network).toEqual({
      chainId: VECTOR_NETWORK.chainId.toString(),
      factory: VECTOR_NETWORK.factory,
      implementation: VECTOR_NETWORK.implementation,
    });
    expect(W.vectors.map((v) => v.derived[0].address)).toEqual([
      'TFYDwwuj2h6CUXVMHKkAzKFThKjiXHeysr',
      'TEpeXgvKdyvuLPL54ZaavjzKUw9o6CTrGC',
      'TKegWpn2UJoiyKzmvW7sdEsA5BcApV2g7R',
    ]);
  });

  it.each(W.vectors.map((v) => [v.name, v] as const))(
    '%s: identical canonical JSON, hash, signers, threshold and address',
    (_name, v) => {
      expect(canonicalDescriptorJson(v.descriptor)).toBe(v.canonicalJson);
      expect(vaultDescriptorHash(v.descriptor)).toBe(v.descriptorHash);
      // the descriptor verifies on the Key (identities + attestations), as a
      // member's Key device
      const verified = verifyVaultDescriptor(
        v.descriptor,
        v.descriptorHash,
        W.members.A.wkIdentity,
        'key',
        null,
      );
      expect(verified).toMatchObject({ ok: true });
      if (!verified.ok) return;
      expect(v.derived.length).toBeGreaterThanOrEqual(2);
      for (const d of v.derived) {
        const derived = deriveVaultAddress(
          verified.descriptor,
          d.typeIndex,
          d.addressIndex,
        );
        expect(d.typeIndex).toBe(v.descriptor.vaultIndex);
        expect(derived.family).toBe('tron');
        expect(derived.signers).toEqual(d.signers);
        expect(derived.threshold).toBe(d.threshold);
        expect(derived.address).toBe(d.address);
        expect(vaultTronBinding(verified.descriptor, d.addressIndex)).toEqual({
          vault: d.address,
          signers: d.signers,
          threshold: d.threshold,
          addressIndex: d.addressIndex,
        });
      }
    },
  );
});

/**
 * Backend-shaped single-device descriptors: relay-enterprise stores BOTH
 * xpubs and BOTH attestations for every TRON signer in every mode, so a real
 * wallet_only / key_only descriptor carries the side the mode does not use
 * as non-null (and its hash covers it). As for UTXO / EVM vaults, the Key
 * verifies and derives from the mode's side only.
 */
describe('single-device TRON descriptors with the unused side present (backend shape)', () => {
  const E = TRON_VECTORS.enterpriseSingle2of3;
  const USED = [MNEMONIC_W, MNEMONIC_KK, MNEMONIC_S3];
  // The device under test is the Key of mnemonic Z, a member of the vault.
  const members = (mode: 'wallet_only' | 'key_only'): TronMemberSpec[] =>
    USED.map((mnemonic, i) => {
      const used = tronXpub(mnemonic, ORG);
      // the other side: a distinct, validly attested xpub the mode ignores
      const unused = tronXpub(MNEMONIC_Z, ORG + i);
      return {
        walletIdentity: identityKey(mnemonic, 3),
        keyIdentity: identityKey(mnemonic, 4),
        xpubWallet: mode === 'wallet_only' ? used : unused,
        xpubKey: mode === 'wallet_only' ? unused : used,
      };
    });
  const build = (
    mode: 'wallet_only' | 'key_only',
    specs = members(mode),
    vaultId = mode === 'wallet_only'
      ? '66f1a00000000000000000b1'
      : '66f1a00000000000000000b2',
  ) =>
    buildTronDescriptor({
      members: specs,
      signingMode: mode,
      requiredSigners: 2,
      vaultId,
    });
  const ownOf = (specs: TronMemberSpec[], i: number) =>
    wkIdentityOf(specs[i].walletIdentity.pub, specs[i].keyIdentity.pub, false);

  it.each(['wallet_only', 'key_only'] as const)(
    '%s: accepted, both sides non-null, derived from the mode side only (the vector vault)',
    (mode) => {
      const specs = members(mode);
      const { descriptor, hash } = build(mode, specs);
      for (const m of descriptor.members) {
        expect(m.xpubWallet).not.toBeNull();
        expect(m.xpubKey).not.toBeNull();
        expect(m.walletXpubSignature).not.toBeNull();
        expect(m.keyXpubSignature).not.toBeNull();
      }
      expect(
        verifyVaultDescriptor(descriptor, hash, ownOf(specs, 0), 'key', null),
      ).toMatchObject({ ok: true });
      const derived = deriveVaultAddress(descriptor, 0, 0);
      expect(derived.signers).toEqual(E.signers);
      expect(derived.threshold).toBe(E.threshold);
      expect(derived.address).toBe(E.address);
      expect(derived.pubKeys).toHaveLength(3); // one leaf per member
      // the same vault as the descriptor whose unused side is null …
      const lean = build(
        mode,
        specs.map((m) =>
          mode === 'wallet_only'
            ? { ...m, xpubKey: null }
            : { ...m, xpubWallet: null },
        ),
      );
      expect(deriveVaultAddress(lean.descriptor, 0, 0).address).toBe(E.address);
      // … but another descriptor hash: it is computed over the fuller one
      expect(lean.hash).not.toBe(hash);
      // the gate asks for the pin and binds the request to that vault
      expect(
        evaluateVaultDescriptor(
          {
            chain: 'tron',
            orgIndex: ORG,
            vaultIndex: 0,
            vaultDescriptor: descriptor,
            vaultDescriptorHash: hash,
          },
          { wkIdentity: ownOf(specs, 0), accountXpub: null },
        ),
      ).toMatchObject({ kind: 'needs_pin', hash });
      expect(vaultTronBinding(descriptor, 0)).toMatchObject({
        vault: E.address,
        threshold: E.threshold,
      });
    },
  );

  it.each(['wallet_only', 'key_only'] as const)(
    '%s: refused when the USED side is missing or badly attested',
    (mode) => {
      const specs = members(mode);
      const role = mode === 'wallet_only' ? 'wallet' : 'key';
      // missing
      const missing = build(
        mode,
        specs.map((m, i) =>
          i !== 1
            ? m
            : mode === 'wallet_only'
              ? { ...m, xpubWallet: null }
              : { ...m, xpubKey: null },
        ),
      );
      expect(
        verifyVaultDescriptor(
          missing.descriptor,
          missing.hash,
          ownOf(specs, 0),
          'key',
          null,
        ),
      ).toMatchObject({
        ok: false,
        reason: expect.stringContaining(`has no attested ${role} xpub`),
      });
      // badly attested: the used xpub carries the OTHER side's attestation
      const good = build(mode, specs);
      const forged = {
        ...good.descriptor,
        members: good.descriptor.members.map((m, i) =>
          i !== 0
            ? m
            : mode === 'wallet_only'
              ? { ...m, walletXpubSignature: m.keyXpubSignature }
              : { ...m, keyXpubSignature: m.walletXpubSignature },
        ),
      };
      expect(
        verifyVaultDescriptor(
          forged,
          vaultDescriptorHash(forged),
          ownOf(specs, 0),
          'key',
          null,
        ),
      ).toMatchObject({
        ok: false,
        reason: expect.stringContaining(
          `the ${role} xpub attestation does not verify`,
        ),
      });
      expect(
        evaluateVaultDescriptor(
          {
            chain: 'tron',
            orgIndex: ORG,
            vaultIndex: 0,
            vaultDescriptor: forged,
            vaultDescriptorHash: vaultDescriptorHash(forged),
          },
          { wkIdentity: ownOf(specs, 0), accountXpub: null },
        ),
      ).toMatchObject({ kind: 'refused', code: 'invalid' });
    },
  );

  it("wallet_only: this device's own key xpub, when the descriptor lists one, must still be its own (as for UTXO / EVM)", () => {
    const specs = members('wallet_only');
    const { descriptor, hash } = build('wallet_only', specs);
    const check = (ownXpub: string) =>
      verifyVaultDescriptor(descriptor, hash, ownOf(specs, 0), 'key', ownXpub);
    // member 0's (unused) key xpub is tronXpub(Z, ORG): the device's own
    expect(check(tronXpub(MNEMONIC_Z, ORG))).toMatchObject({ ok: true });
    expect(check(tronXpub(MNEMONIC_KK, ORG))).toMatchObject({
      ok: false,
      reason: "the vault's key for this device is not this device's key",
    });
  });

  it('matches the UTXO / EVM rule: only the used side is verified', () => {
    // a key_only vault whose UNUSED wallet attestation is garbage is still
    // accepted — exactly as a key_only UTXO / EVM descriptor is
    const specs = members('key_only');
    const good = build('key_only', specs);
    const junkUnused = {
      ...good.descriptor,
      members: good.descriptor.members.map((m) => ({
        ...m,
        walletXpubSignature: 'not-a-signature',
      })),
    };
    expect(
      verifyVaultDescriptor(
        junkUnused,
        vaultDescriptorHash(junkUnused),
        ownOf(specs, 0),
        'key',
        null,
      ),
    ).toMatchObject({ ok: true });
    expect(deriveVaultAddress(junkUnused, 0, 0).address).toBe(E.address);
  });
});

/**
 * SSP Key 2.3.0 caches EVM vault addresses per session. TRON derivation is
 * not cached: every call re-reads the network pins, so a not-live answer is
 * never remembered as a result, a cached result can never outlive a pin
 * change, and the signer list the TRON binding needs is always the freshly
 * derived one.
 */
describe('TRON vault derivation is never served from a cache', () => {
  it('not live → live → not live: each call follows the pins of that moment', () => {
    mockLive = false;
    expect(() => deriveVaultAddress(DUAL.descriptor, 0, 0)).toThrow(/not live/);
    mockLive = true;
    const live = deriveVaultAddress(DUAL.descriptor, 0, 0);
    expect(live.address).toBe(TRON_VECTORS.enterpriseDual2of2.address);
    expect(vaultTronBinding(DUAL.descriptor, 0).signers).toEqual(
      TRON_VECTORS.enterpriseDual2of2.signers,
    );
    mockLive = false;
    expect(() => deriveVaultAddress(DUAL.descriptor, 0, 0)).toThrow(/not live/);
    expect(() => vaultTronBinding(DUAL.descriptor, 0)).toThrow(/not live/);
  });

  it('another factory pin derives another vault (no stale address)', () => {
    const before = deriveVaultAddress(DUAL.descriptor, 0, 0).address;
    mockOtherFactory = T.addressFromBytes20(new Uint8Array(20).fill(0x42));
    const after = deriveVaultAddress(DUAL.descriptor, 0, 0);
    expect(after.address).not.toBe(before);
    // same signers and threshold: only the deployment changed
    expect(after.signers).toEqual(TRON_VECTORS.enterpriseDual2of2.signers);
    expect(after.threshold).toBe(4);
    mockOtherFactory = null;
    expect(deriveVaultAddress(DUAL.descriptor, 0, 0).address).toBe(before);
  });
});
