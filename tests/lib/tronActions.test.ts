/**
 * TRON wiring in the Home actions, end to end with real keys (the vector
 * mnemonics) and a mocked relay:
 *  - approveTransaction (consumer): refuses without the displayed summary;
 *    co-signs, POSTs /v1/tron/broadcast and posts `txid`; a relay refusal
 *    posts `txrejected` with the relay's reason; an unknown outcome keeps
 *    the request (retry is safe) and posts nothing;
 *  - handleVaultSignAction (enterprise): fail-closed verdict gate, the TRON
 *    branch before EVM/UTXO, reply `enterprisevaultsigned {keySignature,
 *    keyPubKey, requestId}`.
 */
import * as CryptoJS from 'crypto-js';
import * as Keychain from 'react-native-keychain';
import * as T from '@runonflux/tron-multisig';

import type { HomeActionContext } from '../../src/screens/Home/actions/types';
import type { TronApprovedSummary } from '../../src/lib/tron';
import {
  TRON_COSIGNED_OPS_STORAGE_KEY,
  outstandingTronCosignedOps,
} from '../../src/lib/tron';
import { storage } from '../../src/store/index';
import {
  MNEMONIC_KK,
  TRON_VECTORS,
  consumerPayload,
  VECTOR_FEE_COLLECTOR,
  VECTOR_NETWORK,
  VECTOR_NOW,
  VECTOR_RECIPIENT,
  executedReceipt,
  leafPriv,
  tronXpriv,
} from './tronFixtures';

jest.mock('react-native-keychain', () => ({
  getGenericPassword: jest.fn(),
}));

jest.mock('@storage/ssp', () => ({
  sspConfig: () => ({ relay: 'relay.example.com' }),
}));

jest.mock('../../src/lib/rates', () => ({
  getCryptoUsdRate: jest.fn(() => Promise.resolve(0)),
  getCryptoUsdRateForCap: jest.fn(() => Promise.resolve(0)),
  prefetchRates: jest.fn(),
}));

// The pinned SDK table has no deployment yet: the actions resolve the
// network through tronNetwork(), which the tests pin to the vector network.
// CHN-9: the on-chain nonce lookup behind the co-signed-Op gate.
const mockTronClient = {
  hasCode: jest.fn(() => Promise.resolve(true)),
  isNonceUsed: jest.fn<Promise<boolean>, [string, bigint]>(() =>
    Promise.resolve(false),
  ),
  // the receipt a record is cleared on (the vault's Executed event)
  getTransactionInfo: jest.fn<Promise<unknown>, [string]>(() =>
    Promise.resolve(null),
  ),
};
// the TronGrid event index (transaction-id hints only)
const mockListExecuted = jest.fn<Promise<string[]>, [string, string[]]>(() =>
  Promise.resolve([]),
);
jest.mock('../../src/lib/tron', () => {
  const actual = jest.requireActual('../../src/lib/tron');
  return {
    ...actual,
    // resolved lazily: the fixtures import this module themselves
    tronNetwork: () => require('./tronFixtures').VECTOR_NETWORK,
    tronHttpClient: () => mockTronClient,
    // the real lookups over the mocked node / event index
    tronCosignedOpChainView: () => ({
      isNonceUsed: actual.tronNonceUsedLookup(mockTronClient),
      hasExecuted: actual.tronExecutedLookup(mockTronClient, mockListExecuted),
    }),
  };
});

// The REAL vault descriptor gate (VD-3 / VD-4) runs here: the enterprise
// requests carry real descriptors (tronDescriptorFixtures).
import { approveTransaction } from '../../src/screens/Home/actions/signingActions';
import {
  armVaultApproval,
  disarmVaultApproval,
  vaultRequestDigest,
} from '../../src/lib/vaultApprovalBinding';
import { handleVaultSignAction } from '../../src/screens/Home/actions/vaultActions';
import {
  getVaultPin,
  resetAllVaultPins,
  stageVaultPinConfirmation,
  vaultPinKey,
} from '../../src/lib/vaultPins';
import {
  SINGLE_MEMBERS,
  buildTronDescriptor,
  tronSingleFixture,
} from './tronDescriptorFixtures';

const V = TRON_VECTORS;
const E = V.enterpriseSingle2of3;
const ENC_KEY = 'enc-key';
const PASSWORD = 'password';
const PW = ENC_KEY + PASSWORD;
const encrypt = (v: string) => CryptoJS.AES.encrypt(v, PW).toString();
const TXID = 'cd'.repeat(32);

const TRON_TX = JSON.stringify({
  format: 'ssp-tron-op',
  version: 1,
  network: 'ssp-vectors', // SDK name of the (mocked) pinned network
  vault: V.consumerOp.vault,
  signers: V.consumer.leaves['0-0'].signers,
  threshold: 2,
  op: V.consumerOp.op,
  walletSignature: V.consumerOp.walletSignature,
});
const APPROVED: TronApprovedSummary = {
  chain: 'tron',
  vault: V.consumerOp.vault,
  digest: V.consumerOp.digest,
};

function consumerCtx(extra: Partial<HomeActionContext> = {}) {
  return {
    xpubKey: encrypt(V.consumer.keyXpub),
    xpubWallet: encrypt(V.consumer.walletXpub),
    xprivKey: encrypt(tronXpriv(MNEMONIC_KK, 0)),
    publicNonces: '',
    enterprisePublicNonces: '',
    seedPhrase: encrypt(MNEMONIC_KK),
    identityChain: 'btc',
    dispatch: jest.fn(),
    postAction: jest.fn(() => Promise.resolve()),
    // RA-2: Home.createWkAuth — WK 'action' auth over the request body
    createWkAuth: jest.fn(
      (action: string, wkIdentity: string, body: Record<string, unknown>) =>
        Promise.resolve({
          signature: 'sig',
          message: JSON.stringify({ action, identity: wkIdentity, body }),
          publicKey: 'pub',
          witnessScript: 'ws',
        }),
    ),
    displayMessage: jest.fn(),
    t: ((key: string) => key) as unknown as HomeActionContext['t'],
    sspWalletKeyInternalIdentity: 'wk',
    setSubmittingTransaction: jest.fn(),
    setRawTx: jest.fn(),
    setTxPath: jest.fn(),
    setTxUtxos: jest.fn(),
    setTxid: jest.fn(),
    clearVaultSigningState: jest.fn(),
    clearVaultSigningRequest: jest.fn(),
    solDecodeState: null,
    kasDecodeState: null,
    tronDecodeState: null,
    ...extra,
  } as unknown as HomeActionContext & {
    postAction: jest.Mock;
    displayMessage: jest.Mock;
    setTxid: jest.Mock;
    setRawTx: jest.Mock;
  };
}

const keychain = Keychain.getGenericPassword as jest.Mock;
const fetchMock = jest.fn();

function relayReplies(body: unknown) {
  fetchMock.mockImplementation(() =>
    Promise.resolve({
      ok: true,
      status: 200,
      json: () => Promise.resolve(body),
    }),
  );
}

beforeEach(() => {
  jest.clearAllMocks();
  keychain.mockImplementation((opts: { service: string }) =>
    Promise.resolve(
      opts.service === 'enc_key'
        ? { password: ENC_KEY }
        : { password: CryptoJS.AES.encrypt(PASSWORD, ENC_KEY).toString() },
    ),
  );
  global.fetch = fetchMock;
  jest.spyOn(Date, 'now').mockReturnValue(Number(VECTOR_NOW) * 1000);
  storage.set(TRON_COSIGNED_OPS_STORAGE_KEY, '[]');
  mockTronClient.hasCode.mockImplementation(() => Promise.resolve(true));
  mockTronClient.isNonceUsed.mockImplementation(() => Promise.resolve(false));
  mockTronClient.getTransactionInfo.mockImplementation(() =>
    Promise.resolve(null),
  );
  mockListExecuted.mockImplementation(() => Promise.resolve([]));
});

afterEach(() => {
  jest.restoreAllMocks();
});

describe('approveTransaction (tron)', () => {
  it('refuses to sign without the displayed summary', async () => {
    const ctx = consumerCtx();
    await approveTransaction(ctx, TRON_TX, 'tron', '0-0', []);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(ctx.postAction).not.toHaveBeenCalled();
    expect(ctx.displayMessage).toHaveBeenCalledWith(
      'error',
      'home:err_tron_not_displayed',
    );
  });

  it('co-signs, broadcasts through the relay sponsor and posts the txid', async () => {
    relayReplies({ status: 'success', data: { txid: TXID } });
    const ctx = consumerCtx();
    await approveTransaction(ctx, TRON_TX, 'tron', '0-0', [], APPROVED);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('https://relay.example.com/v1/tron/broadcast');
    const payload = {
      chain: 'tron',
      signers: V.consumer.leaves['0-0'].signers,
      threshold: 2,
      op: V.consumerOp.op,
      signatures: [V.consumerOp.walletSignature, V.consumerOp.keySignature],
      wkIdentity: 'wk',
    };
    // RA-2: WK-authenticated as this device's identity, action 'action',
    // over exactly the body that is posted
    expect(JSON.parse(init.body as string)).toEqual({
      ...payload,
      signature: 'sig',
      message: JSON.stringify({
        action: 'action',
        identity: 'wk',
        body: payload,
      }),
      publicKey: 'pub',
      witnessScript: 'ws',
    });
    expect(ctx.postAction).toHaveBeenCalledWith(
      'txid',
      TXID,
      'tron',
      '0-0',
      'wk',
    );
    expect(ctx.setTxid).toHaveBeenCalledWith(TXID);
  });

  it('a relay refusal posts txrejected and shows the relay reason', async () => {
    relayReplies({
      status: 'error',
      data: {
        code: '400',
        name: 'TronSponsorRefusal',
        message: 'nonce already used',
      },
    });
    const ctx = consumerCtx();
    await approveTransaction(ctx, TRON_TX, 'tron', '0-0', [], APPROVED);
    expect(ctx.postAction).toHaveBeenCalledTimes(1);
    expect(ctx.postAction).toHaveBeenCalledWith(
      'txrejected',
      TRON_TX,
      'tron',
      '0-0',
      'wk',
    );
    expect(ctx.setRawTx).toHaveBeenCalledWith('');
    expect(ctx.setTxid).not.toHaveBeenCalled();
    expect(ctx.displayMessage).toHaveBeenCalledWith(
      'error',
      'home:err_tron_relay_refused',
    );
  });

  it('CHN-9: after a refusal, a re-send under another nonce is refused until the first is burned or expired', async () => {
    relayReplies({
      status: 'error',
      data: { code: '400', name: 'TronSponsorRefusal', message: 'no energy' },
    });
    await approveTransaction(
      consumerCtx(),
      TRON_TX,
      'tron',
      '0-0',
      [],
      APPROVED,
    );
    // the refused (co-signed) Op is remembered until its deadline
    expect(
      outstandingTronCosignedOps('tron', V.consumerOp.vault, VECTOR_NOW),
    ).toEqual([
      expect.objectContaining({
        nonce: V.consumerOp.op.nonce,
        deadline: Number(V.consumerOp.op.deadline),
      }),
    ]);
    // a NEW payment under another nonce: refused before anything is signed
    const op2 = T.opFromJson({ ...V.consumerOp.op, nonce: '8' });
    const tx2 = consumerPayload(op2);
    const approved2: TronApprovedSummary = {
      chain: 'tron',
      vault: V.consumerOp.vault,
      digest: T.to0x(
        T.opDigest(VECTOR_NETWORK.chainId, V.consumerOp.vault, op2),
      ),
    };
    fetchMock.mockClear();
    relayReplies({ status: 'success', data: { txid: TXID } });
    const ctx = consumerCtx();
    await approveTransaction(ctx, tx2, 'tron', '0-0', [], approved2);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(ctx.postAction).not.toHaveBeenCalled();
    expect(mockTronClient.isNonceUsed).toHaveBeenCalledWith(
      V.consumerOp.vault,
      7n,
    );
    expect(ctx.displayMessage).toHaveBeenCalledWith(
      'error',
      expect.stringMatching(/co-signed \(nonce 7\)/),
    );
    // re-sending under the refused nonce is fine (only one can execute)
    const ok = consumerCtx();
    await approveTransaction(ok, TRON_TX, 'tron', '0-0', [], APPROVED);
    expect(ok.setTxid).toHaveBeenCalledWith(TXID);
    // The node now says nonce 7 is used — but shows no Executed event of an
    // Op this device co-signed: a bare answer never clears the record.
    mockTronClient.isNonceUsed.mockImplementation(() => Promise.resolve(true));
    const unproven = consumerCtx();
    fetchMock.mockClear();
    await approveTransaction(unproven, tx2, 'tron', '0-0', [], approved2);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(unproven.setTxid).not.toHaveBeenCalled();
    expect(unproven.displayMessage).toHaveBeenCalledWith(
      'error',
      expect.stringMatching(/co-signed \(nonce 7\)/),
    );
    // the relay's txid (a hint) was looked up on this device's node
    expect(mockTronClient.getTransactionInfo).toHaveBeenCalledWith(TXID);
    // once the node shows the Op EXECUTED (its Executed event), the new
    // payment goes through
    mockTronClient.getTransactionInfo.mockImplementation(() =>
      Promise.resolve(
        executedReceipt(V.consumerOp.vault, V.consumerOp.digest, 7n),
      ),
    );
    const later = consumerCtx();
    await approveTransaction(
      later,
      tx2,
      'tron',
      '0-0',
      [],

      approved2,
    );
    expect(later.setTxid).toHaveBeenCalledWith(TXID);
    // nonce 7 is dropped; the new payment's own record (nonce 8) stays until
    // the node shows it used too
    expect(
      outstandingTronCosignedOps('tron', V.consumerOp.vault, VECTOR_NOW).map(
        (e) => e.nonce,
      ),
    ).toEqual(['8']);
  });

  // CHN-9 (review D-1): the co-signed Op is recorded BEFORE it is posted, so
  // every non-refusal outcome — a generic relay error, a 5xx, a timeout, or a
  // "success" txid that never lands on-chain — keeps the nonce reserved.
  const op2 = T.opFromJson({ ...V.consumerOp.op, nonce: '8' });
  const tx2 = consumerPayload(op2);
  const approved2: TronApprovedSummary = {
    chain: 'tron',
    vault: V.consumerOp.vault,
    digest: T.to0x(T.opDigest(VECTOR_NETWORK.chainId, V.consumerOp.vault, op2)),
  };
  const outcomes: [string, () => Promise<unknown>][] = [
    [
      'a generic relay error',
      () =>
        Promise.resolve({
          ok: true,
          status: 200,
          json: () =>
            Promise.resolve({
              status: 'error',
              data: { code: '500', name: 'Error', message: 'internal' },
            }),
        }),
    ],
    [
      'an HTTP 5xx',
      () =>
        Promise.resolve({
          ok: false,
          status: 502,
          json: () => Promise.reject(new Error('not json')),
        }),
    ],
    [
      'a timeout',
      () =>
        Promise.reject(
          Object.assign(new Error('The operation was aborted'), {
            name: 'AbortError',
          }),
        ),
    ],
    [
      'a fake success txid that is not on-chain',
      () =>
        Promise.resolve({
          ok: true,
          status: 200,
          json: () =>
            Promise.resolve({ status: 'success', data: { txid: TXID } }),
        }),
    ],
  ];
  it.each(outcomes)(
    'CHN-9: after %s, a second send under another nonce is refused until the first nonce is used on-chain',
    async (_label, reply) => {
      let recordedBeforePost = false;
      fetchMock.mockImplementation(() => {
        recordedBeforePost =
          outstandingTronCosignedOps('tron', V.consumerOp.vault, VECTOR_NOW)
            .length === 1;
        return reply();
      });
      await approveTransaction(
        consumerCtx(),
        TRON_TX,
        'tron',
        '0-0',
        [],
        APPROVED,
      );
      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect(recordedBeforePost).toBe(true);
      expect(
        outstandingTronCosignedOps('tron', V.consumerOp.vault, VECTOR_NOW),
      ).toEqual([
        expect.objectContaining({
          nonce: V.consumerOp.op.nonce,
          deadline: Number(V.consumerOp.op.deadline),
          digest: V.consumerOp.digest,
        }),
      ]);

      // a NEW payment under another nonce: refused, nothing signed or posted
      fetchMock.mockClear();
      relayReplies({ status: 'success', data: { txid: TXID } });
      const second = consumerCtx();
      await approveTransaction(
        second,
        tx2,
        'tron',
        '0-0',
        [],

        approved2,
      );
      expect(fetchMock).not.toHaveBeenCalled();
      expect(second.postAction).not.toHaveBeenCalled();
      expect(second.displayMessage).toHaveBeenCalledWith(
        'error',
        expect.stringMatching(/co-signed \(nonce 7\)/),
      );

      // the same payment re-sent under the outstanding nonce is fine
      const again = consumerCtx();
      await approveTransaction(again, TRON_TX, 'tron', '0-0', [], APPROVED);
      expect(again.setTxid).toHaveBeenCalledWith(TXID);

      // once this device's node shows nonce 7 used AND the Op executed
      // (found through the event index, checked on the node), the new
      // payment signs
      mockTronClient.isNonceUsed.mockImplementation((_v: string, n: bigint) =>
        Promise.resolve(n === 7n),
      );
      mockListExecuted.mockImplementation(() =>
        Promise.resolve(['ef'.repeat(32)]),
      );
      mockTronClient.getTransactionInfo.mockImplementation((txid: string) =>
        Promise.resolve(
          txid === 'ef'.repeat(32)
            ? executedReceipt(V.consumerOp.vault, V.consumerOp.digest, 7n)
            : null,
        ),
      );
      const later = consumerCtx();
      await approveTransaction(
        later,
        tx2,
        'tron',
        '0-0',
        [],

        approved2,
      );
      expect(later.setTxid).toHaveBeenCalledWith(TXID);
      expect(
        outstandingTronCosignedOps('tron', V.consumerOp.vault, VECTOR_NOW).map(
          (e) => e.nonce,
        ),
      ).toEqual(['8']);
    },
  );

  it('CHN-9: an Op whose record cannot be saved is never posted', async () => {
    relayReplies({ status: 'success', data: { txid: TXID } });
    const setSpy = jest.spyOn(storage, 'set');
    setSpy.mockImplementation(() => {
      throw new Error('disk full');
    });
    const ctx = consumerCtx();
    await approveTransaction(ctx, TRON_TX, 'tron', '0-0', [], APPROVED);
    setSpy.mockRestore();
    expect(fetchMock).not.toHaveBeenCalled();
    expect(ctx.postAction).not.toHaveBeenCalled();
    expect(ctx.displayMessage).toHaveBeenCalledWith('error', expect.anything());
  });

  it('an unknown outcome posts nothing and keeps the request for a retry', async () => {
    fetchMock.mockImplementation(() => Promise.reject(new Error('offline')));
    const ctx = consumerCtx();
    await approveTransaction(ctx, TRON_TX, 'tron', '0-0', [], APPROVED);
    expect(ctx.postAction).not.toHaveBeenCalled();
    expect(ctx.setRawTx).not.toHaveBeenCalled();
    expect(ctx.displayMessage).toHaveBeenCalledWith(
      'error',
      'home:err_tron_broadcast_unknown',
    );
  });

  it('refuses a payload that changed after it was displayed', async () => {
    relayReplies({ status: 'success', data: { txid: TXID } });
    const ctx = consumerCtx();
    await approveTransaction(ctx, TRON_TX, 'tron', '0-0', [], {
      ...APPROVED,
      digest: '0x' + '00'.repeat(32),
    });
    expect(fetchMock).not.toHaveBeenCalled();
    expect(ctx.postAction).not.toHaveBeenCalled();
    expect(ctx.displayMessage).toHaveBeenCalledWith(
      'error',
      expect.stringMatching(/changed since it was displayed/),
    );
  });
});

describe('handleVaultSignAction (tron)', () => {
  // CHN-5: the approval screen arms the digest of the request it showed.
  const signShown = async (ctx: HomeActionContext, approved?: string) => {
    armVaultApproval(vaultRequestDigest(ctx.vaultSigningData));
    await handleVaultSignAction(ctx, approved);
  };
  afterEach(() => disarmVaultApproval());
  const op = T.buildOp({
    calls: [T.trxTransferCall(VECTOR_RECIPIENT, 1000000n)],
    nonce: 1n,
    deadline: VECTOR_NOW + 86400n,
    fee: T.trxFee(9000000n, VECTOR_FEE_COLLECTOR),
  });
  const digest = T.to0x(T.opDigest(VECTOR_NETWORK.chainId, E.address, op));
  // The real key_only 2-of-3 vault of the vectors; this device is the Key
  // of mnemonic Kk (one of its three members).
  const SINGLE = tronSingleFixture();
  const pinKey = vaultPinKey(
    SINGLE.descriptor.orgId,
    SINGLE.descriptor.vaultId,
  );
  const baseCtx = (extra: Partial<HomeActionContext> = {}) =>
    consumerCtx({
      sspWalletKeyInternalIdentity: SINGLE.own.wkIdentity,
      sspWalletKeyInternalIdentityPubKey: SINGLE.own.identityPubKey,
      ...extra,
    });
  beforeEach(() => {
    resetAllVaultPins();
    // the user confirmed this vault on the pin screen
    stageVaultPinConfirmation(pinKey, SINGLE.hash);
  });
  const vaultData = (extra: Record<string, unknown> = {}) => ({
    vaultDescriptor: SINGLE.descriptor,
    vaultDescriptorHash: SINGLE.hash,
    chain: 'tron',
    orgIndex: E.orgIndex,
    vaultIndex: E.vaultIndex,
    requestId: 'req-7',
    rawUnsignedTx: digest,
    tronOp: {
      network: 'ssp-vectors',
      vault: E.address,
      signers: E.signers,
      threshold: E.threshold,
      op: T.opToJson(op),
    },
    inputDetails: [{ index: 0, addressIndex: 0 }],
    recipients: [],
    fee: '0',
    signingMode: 'key_only',
    // EVM fields that must never pull a TRON proposal into the EVM path
    reservedNonce: { kPublic: 'aa', kTwoPublic: 'bb' },
    ...extra,
  });
  const ok = { status: 'ok' as const, reasons: [], digest };

  it.each([
    ['pending (null)', null, false],
    ['failed', { status: 'failed' as const, reasons: ['x'] }, true],
  ])('never signs while the verdict is %s', async (_name, state, shows) => {
    const ctx = baseCtx({
      vaultSigningData: vaultData() as never,
      tronDecodeState: state,
    });
    await signShown(ctx);
    expect(ctx.postAction).not.toHaveBeenCalled();
    if (shows) {
      expect(ctx.displayMessage).toHaveBeenCalledWith(
        'error',
        'home:vault_sign_tron_decode_failed',
        8000,
      );
    }
  });

  it('co-signs the recomputed digest with the org leaf and replies', async () => {
    const ctx = baseCtx({
      vaultSigningData: vaultData() as never,
      tronDecodeState: ok,
    });
    await signShown(ctx, digest);
    expect(ctx.postAction).toHaveBeenCalledTimes(1);
    const [action, payload, chain] = ctx.postAction.mock.calls[0] as [
      string,
      string,
      string,
    ];
    expect(action).toBe('enterprisevaultsigned');
    expect(chain).toBe('tron');
    const reply = JSON.parse(payload) as {
      keySignature: string;
      keyPubKey: string;
      requestId: string;
    };
    expect(Object.keys(reply).sort()).toEqual([
      'keyPubKey',
      'keySignature',
      'requestId',
    ]);
    expect(reply.requestId).toBe('req-7');
    const leaf = T.localSigner(leafPriv(MNEMONIC_KK, E.orgIndex, 0, 0));
    expect(reply.keySignature).toBe(
      T.to0x(leaf.signDigest(T.hexToBytes(digest))),
    );
    expect(T.addressFromPublicKey(T.hexToBytes(reply.keyPubKey))).toBe(
      leaf.address,
    );
    leaf.destroy();
    expect(ctx.displayMessage).toHaveBeenCalledWith(
      'success',
      'home:vault_sign_success',
    );
    expect(ctx.clearVaultSigningState).toHaveBeenCalled();
    // the pin confirmed on screen was saved with the signature
    expect(getVaultPin(pinKey)).toMatchObject({ hash: SINGLE.hash });
  });

  const rejection = (ctx: ReturnType<typeof baseCtx>) =>
    ctx.postAction.mock.calls.map(
      (c) =>
        [
          c[0] as string,
          (JSON.parse(c[1] as string) as { errorCode?: string }).errorCode,
        ] as const,
    );

  it('refuses a request without a vault descriptor (nothing decrypted)', async () => {
    const ctx = baseCtx({
      vaultSigningData: vaultData({
        vaultDescriptor: undefined,
        vaultDescriptorHash: undefined,
      }) as never,
      tronDecodeState: ok,
    });
    await signShown(ctx, digest);
    expect(keychain).not.toHaveBeenCalled();
    expect(rejection(ctx)).toEqual([
      ['enterprisevaultsignrejected', 'VAULT_DESCRIPTOR_MISSING'],
    ]);
  });

  it('refuses a vault that was not confirmed on this device', async () => {
    resetAllVaultPins();
    const ctx = baseCtx({
      vaultSigningData: vaultData() as never,
      tronDecodeState: ok,
    });
    await signShown(ctx, digest);
    expect(rejection(ctx)).toEqual([
      ['enterprisevaultsignrejected', 'VAULT_PIN_REFUSED'],
    ]);
    expect(getVaultPin(pinKey)).toBeNull();
  });

  it('refuses a forged, CREATE2-self-consistent signer set that still contains this Key (no signature, no pin)', async () => {
    // The relay keeps this device's leaf, swaps the co-signers for its own
    // and lowers the threshold: vault = predict(forged) is self-consistent
    // and this Key IS one of its signers — only the descriptor binding
    // tells it is not the confirmed vault.
    const kk = T.localSigner(leafPriv(MNEMONIC_KK, E.orgIndex, 0, 0)).address;
    const forged = T.buildConfig(
      [kk, T.addressFromBytes20(new Uint8Array(20).fill(0x77))],
      1,
    );
    const forgedVault = T.deriveVault(VECTOR_NETWORK, forged).address;
    const forgedDigest = T.to0x(
      T.opDigest(VECTOR_NETWORK.chainId, forgedVault, op),
    );
    const ctx = baseCtx({
      vaultSigningData: vaultData({
        rawUnsignedTx: forgedDigest,
        tronOp: {
          network: 'ssp-vectors',
          vault: forgedVault,
          signers: forged.signers,
          threshold: forged.threshold,
          op: T.opToJson(op),
        },
      }) as never,
      // even a forged 'ok' verdict for it must not be enough
      tronDecodeState: {
        status: 'ok' as const,
        reasons: [],
        digest: forgedDigest,
      },
    });
    await signShown(ctx, forgedDigest);
    expect(
      ctx.postAction.mock.calls.filter((c) => c[0] === 'enterprisevaultsigned'),
    ).toEqual([]);
    expect(ctx.displayMessage).toHaveBeenCalledWith(
      'error',
      expect.stringMatching(/not this vault's/),
      8000,
    );
    // nothing was signed, so the on-screen confirmation was not saved
    expect(getVaultPin(pinKey)).toBeNull();
  });

  it('refuses the right signers under a wrong threshold', async () => {
    const lowVault = T.deriveVault(VECTOR_NETWORK, {
      signers: [...E.signers],
      threshold: 1,
    }).address;
    const lowDigest = T.to0x(T.opDigest(VECTOR_NETWORK.chainId, lowVault, op));
    const ctx = baseCtx({
      vaultSigningData: vaultData({
        rawUnsignedTx: lowDigest,
        tronOp: {
          network: 'ssp-vectors',
          vault: lowVault,
          signers: E.signers,
          threshold: 1,
          op: T.opToJson(op),
        },
      }) as never,
      tronDecodeState: {
        status: 'ok' as const,
        reasons: [],
        digest: lowDigest,
      },
    });
    await signShown(ctx, lowDigest);
    expect(
      ctx.postAction.mock.calls.filter((c) => c[0] === 'enterprisevaultsigned'),
    ).toEqual([]);
  });

  it('refuses a request that names another signing mode than the pinned vault', async () => {
    const ctx = baseCtx({
      vaultSigningData: vaultData({ signingMode: 'wallet_only' }) as never,
      tronDecodeState: ok,
    });
    await signShown(ctx, digest);
    expect(rejection(ctx)).toEqual([
      ['enterprisevaultsignrejected', 'VAULT_DESCRIPTOR_INVALID'],
    ]);
  });

  it('wallet_only vault: verified, replies without a key signature', async () => {
    // the same three leaves, held by the WALLETS: the same vault address
    const walletOnly = buildTronDescriptor({
      members: SINGLE_MEMBERS.map((m) => ({
        ...m,
        xpubWallet: m.xpubKey,
        xpubKey: null,
      })),
      signingMode: 'wallet_only',
      requiredSigners: 2,
      vaultId: '66f1a00000000000000000e4',
    });
    stageVaultPinConfirmation(
      vaultPinKey(walletOnly.descriptor.orgId, walletOnly.descriptor.vaultId),
      walletOnly.hash,
    );
    const ctx = baseCtx({
      vaultSigningData: vaultData({
        signingMode: 'wallet_only',
        vaultDescriptor: walletOnly.descriptor,
        vaultDescriptorHash: walletOnly.hash,
      }) as never,
      tronDecodeState: ok,
    });
    await signShown(ctx, digest);
    const reply = JSON.parse(
      (ctx.postAction.mock.calls[0] as [string, string])[1],
    ) as Record<string, string>;
    expect(ctx.postAction.mock.calls[0][0]).toBe('enterprisevaultsigned');
    expect(Object.keys(reply).sort()).toEqual(['keyPubKey', 'requestId']);
  });

  it('re-verifies at sign time: a swapped digest is refused', async () => {
    const ctx = baseCtx({
      vaultSigningData: vaultData({
        rawUnsignedTx: '0x' + '11'.repeat(32),
      }) as never,
      tronDecodeState: ok, // a stale / forged verdict must not be enough
    });
    await signShown(ctx, digest);
    expect(ctx.postAction).not.toHaveBeenCalled();
    expect(ctx.displayMessage).toHaveBeenCalledWith(
      'error',
      expect.stringMatching(/digest does not match/),
      8000,
    );
  });

  it('never signs without the digest the approval screen displayed', async () => {
    const ctx = baseCtx({
      vaultSigningData: vaultData() as never,
      tronDecodeState: ok,
    });
    await signShown(ctx);
    expect(ctx.postAction).not.toHaveBeenCalled();
  });

  it('refuses a proposal swapped in after the user approved another one', async () => {
    // The user approved A; the relay replaced the request with B (valid,
    // same vault) and its verdict is already ok. B was never approved.
    const opB = T.buildOp({
      calls: [T.trxTransferCall(VECTOR_RECIPIENT, 900000000n)],
      nonce: 2n,
      deadline: VECTOR_NOW + 86400n,
      fee: T.trxFee(9000000n, VECTOR_FEE_COLLECTOR),
    });
    const digestB = T.to0x(T.opDigest(VECTOR_NETWORK.chainId, E.address, opB));
    const ctx = baseCtx({
      vaultSigningData: vaultData({
        rawUnsignedTx: digestB,
        tronOp: {
          network: 'ssp-vectors',
          vault: E.address,
          signers: E.signers,
          threshold: E.threshold,
          op: T.opToJson(opB),
        },
      }) as never,
      tronDecodeState: { status: 'ok' as const, reasons: [], digest: digestB },
    });
    await signShown(ctx, digest);
    expect(ctx.postAction).not.toHaveBeenCalled();
    expect(ctx.displayMessage).toHaveBeenCalledWith(
      'error',
      'home:vault_sign_tron_decode_failed',
      8000,
    );
  });
});
