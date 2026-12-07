/**
 * usePendingRequests, TRON routing:
 *  - a TRON `tx` is refused outright (txrejected via onUnsupportedChain, a
 *    clear "not live" message) while the SDK table has no deployment;
 *  - a TRON vault request is decoded ONLY through the tronOp verification
 *    (never utxolib) and fails closed while TRON is not live;
 *  - tron is refused for EVM message signing (contract §7).
 */
import { act, renderHook } from '@testing-library/react-native';
import Toast from 'react-native-toast-message';

import type { evmSigningRequest, vaultSigningRequest } from '../../src/types';

jest.mock('react-native-toast-message', () => ({
  __esModule: true,
  default: { show: jest.fn() },
}));

jest.mock('../../src/hooks/useSocket', () => {
  const socket = {
    newTx: { rawTx: '', chain: '', path: '', utxos: [] },
    publicNoncesRequest: '',
    evmSigningRequest: null,
    wkSigningRequest: null,
    vaultXpubRequest: null,
    vaultSigningRequest: null,
    keyNonceSyncRequest: null,
    fluxNodeStartRequest: null,
  };
  return { useSocket: () => socket };
});

const mockDecodeVaultTransaction = jest.fn();
jest.mock('../../src/lib/transactions', () => ({
  decodeVaultTransaction: (...args: unknown[]) =>
    mockDecodeVaultTransaction(...args),
  // Zcash TEX labelling of UTXO vault recipients (never reached for TRON)
  labelVaultTexRecipients: (recipients: unknown) => ({ recipients }),
}));

jest.mock('../../src/lib/rates', () => ({
  getCryptoUsdRate: jest.fn(() => Promise.resolve(0)),
  getCryptoUsdRateForCap: jest.fn(() => Promise.resolve(0)),
  prefetchRates: jest.fn(),
}));

// The REAL vault descriptor gate runs here (no mock): the requests carry real
// descriptors (tronDescriptorFixtures). Only the network is switched: the
// SDK's pinned table (not live) or the vector network (live).
let mockLive = false;
jest.mock('../../src/lib/tron', () => {
  const actual = jest.requireActual('../../src/lib/tron');
  return {
    ...actual,
    tronNetwork: (chain: string) =>
      mockLive
        ? require('./tronFixtures').VECTOR_NETWORK
        : actual.tronNetwork(chain),
  };
});

import * as T from '@runonflux/tron-multisig';
import { createMMKV } from 'react-native-mmkv';
import { store } from '../../src/store';
import {
  setSspWalletKeyInternalIdentity,
  setSspWalletKeyInternalIdentityPubKey,
} from '../../src/store/ssp';
import {
  clearVaultVerdict,
  readLatestVaultVerdict,
  resetAllVaultPins,
} from '../../src/lib/vaultPins';
import {
  TRON_VECTORS,
  VECTOR_FEE_COLLECTOR,
  VECTOR_NETWORK,
  VECTOR_RECIPIENT,
} from './tronFixtures';
import { tronDualFixture } from './tronDescriptorFixtures';
import { usePendingRequests } from '../../src/screens/Home/hooks/usePendingRequests';

const TRON_TX = JSON.stringify({ format: 'ssp-tron-op', version: 1 });

beforeEach(() => {
  jest.clearAllMocks();
});

describe('usePendingRequests (tron)', () => {
  it('refuses a TRON tx while TRON is not live and tells the wallet', () => {
    const onUnsupported = jest.fn();
    const { result } = renderHook(() =>
      usePendingRequests('btc', onUnsupported),
    );
    act(() => {
      result.current.handleTxRequest(TRON_TX, 'tron', '0-0', []);
    });
    expect(result.current.rawTx).toBe('');
    expect(onUnsupported).toHaveBeenCalledWith('tx', 'tron');
    expect(Toast.show).toHaveBeenCalledWith(
      expect.objectContaining({ text1: 'home:err_tron_not_live' }),
    );
    act(() => {
      result.current.handleTxRequest(TRON_TX, 'tronNile', '0-0', []);
    });
    expect(onUnsupported).toHaveBeenCalledWith('tx', 'tronNile');
  });

  const DUAL = tronDualFixture();
  const D = TRON_VECTORS.enterpriseDual2of2;
  const vaultRequest = (
    signers: readonly string[],
    threshold: number,
    over: Record<string, unknown> = {},
  ) => {
    const vault = T.deriveVault(VECTOR_NETWORK, {
      signers: [...signers],
      threshold,
    }).address;
    const op = T.buildOp({
      calls: [T.trxTransferCall(VECTOR_RECIPIENT, 2500000n)],
      nonce: 3n,
      deadline: BigInt(Math.floor(Date.now() / 1000)) + 86400n,
      fee: T.trxFee(9000000n, VECTOR_FEE_COLLECTOR),
    });
    return {
      chain: 'tron',
      orgIndex: DUAL.descriptor.orgIndex,
      vaultIndex: DUAL.descriptor.vaultIndex,
      requestId: 'r',
      rawUnsignedTx: T.to0x(T.opDigest(VECTOR_NETWORK.chainId, vault, op)),
      tronOp: JSON.stringify({
        network: 'ssp-vectors',
        vault,
        signers,
        threshold,
        op: T.opToJson(op),
      }),
      inputDetails: JSON.stringify([{ index: 0, addressIndex: 0 }]),
      recipients: '[]',
      fee: '0',
      walletSignatures: [],
      walletPubKey: '',
      wkIdentity: DUAL.own.wkIdentity,
      vaultDescriptor: DUAL.descriptor,
      vaultDescriptorHash: DUAL.hash,
      ...over,
    } as unknown as vaultSigningRequest;
  };
  // The vault checks run deferred, after the "Verifying vault…" screen has
  // drawn (VAULT_CHECK_DEFER_MS in the hook): wait well past that, then let
  // the async TRON decode settle.
  const settleVaultChecks = () =>
    act(async () => {
      await new Promise((r) => setTimeout(r, 150));
    });
  const ingest = async (request: vaultSigningRequest) => {
    const hook = renderHook(() => usePendingRequests('btc'));
    act(() => {
      hook.result.current.ingestVaultSigningRequest(request, 'label');
    });
    await settleVaultChecks();
    return hook.result;
  };

  describe('vault requests through the real descriptor gate', () => {
    beforeEach(() => {
      createMMKV().clearAll();
      resetAllVaultPins();
      store.dispatch(setSspWalletKeyInternalIdentity(DUAL.own.wkIdentity));
      store.dispatch(
        setSspWalletKeyInternalIdentityPubKey(DUAL.own.identityPubKey),
      );
    });
    afterEach(() => {
      mockLive = false;
    });

    describe('deferred vault checks ("Verifying vault…")', () => {
      const rates = require('../../src/lib/rates') as {
        getCryptoUsdRateForCap: jest.Mock;
      };
      beforeEach(() => clearVaultVerdict('vaultsign'));
      afterEach(() =>
        rates.getCryptoUsdRateForCap.mockImplementation(() =>
          Promise.resolve(0),
        ),
      );

      it('nothing is verified, published or approvable before the checks run', async () => {
        mockLive = true;
        const hook = renderHook(() => usePendingRequests('btc'));
        act(() => {
          hook.result.current.ingestVaultSigningRequest(
            vaultRequest(D.signers, D.threshold),
            'label',
          );
        });
        // the screen shows the request in its verifying state …
        expect(hook.result.current.vaultSigningData).not.toBeNull();
        expect(hook.result.current.decodedVaultTx).toBeNull();
        expect(hook.result.current.tronDecodeState).toBeNull();
        expect(readLatestVaultVerdict('vaultsign')).toBeUndefined();
        // … until the deferred checks publish the verdict and the TRON decode
        await settleVaultChecks();
        expect(readLatestVaultVerdict('vaultsign')).toMatchObject({
          kind: 'needs_pin',
        });
        expect(hook.result.current.tronDecodeState?.status).toBe('ok');
      });

      it('a newer request before the checks run discards the older TRON run', async () => {
        mockLive = true;
        const forged = T.buildConfig(
          [D.signers[0], T.addressFromBytes20(new Uint8Array(20).fill(0x77))],
          1,
        );
        const genuine = vaultRequest(D.signers, D.threshold);
        const hook = renderHook(() => usePendingRequests('btc'));
        act(() => {
          hook.result.current.ingestVaultSigningRequest(
            vaultRequest(forged.signers, forged.threshold),
            'label',
          );
          hook.result.current.ingestVaultSigningRequest(genuine, 'label');
        });
        await settleVaultChecks();
        // only the newer (genuine) request was ever verified
        expect(hook.result.current.tronDecodeState).toEqual(
          expect.objectContaining({
            status: 'ok',
            digest: genuine.rawUnsignedTx,
          }),
        );
        expect(hook.result.current.decodedVaultTx?.error).toBeUndefined();
      });

      it('a request cleared before the checks run is never verified', async () => {
        mockLive = true;
        const hook = renderHook(() => usePendingRequests('btc'));
        act(() => {
          hook.result.current.ingestVaultSigningRequest(
            vaultRequest(D.signers, D.threshold),
            'label',
          );
          hook.result.current.clearVaultSigningState();
        });
        await settleVaultChecks();
        expect(hook.result.current.vaultSigningData).toBeNull();
        expect(hook.result.current.decodedVaultTx).toBeNull();
        expect(hook.result.current.tronDecodeState).toBeNull();
        expect(readLatestVaultVerdict('vaultsign')).toBeUndefined();
      });

      it('a TRON decode still waiting for its rate is discarded once the request is cleared or replaced', async () => {
        mockLive = true;
        let releaseRate: (rate: number) => void = () => undefined;
        rates.getCryptoUsdRateForCap.mockImplementationOnce(
          () => new Promise<number>((resolve) => (releaseRate = resolve)),
        );
        const hook = renderHook(() => usePendingRequests('btc'));
        act(() => {
          hook.result.current.ingestVaultSigningRequest(
            vaultRequest(D.signers, D.threshold),
            'label',
          );
        });
        // the deferred checks ran; the TRON decode waits for the rate
        await settleVaultChecks();
        expect(readLatestVaultVerdict('vaultsign')).toBeDefined();
        expect(hook.result.current.tronDecodeState).toBeNull();
        act(() => {
          hook.result.current.clearVaultSigningState();
        });
        await act(async () => {
          releaseRate(0.25);
          await new Promise((r) => setTimeout(r, 0));
        });
        // the late verdict of the cleared request never lands
        expect(hook.result.current.tronDecodeState).toBeNull();
        expect(hook.result.current.decodedVaultTx).toBeNull();
      });

      it('the TRON decode state of an earlier request is reset as soon as a new request arrives', async () => {
        mockLive = true;
        const hook = renderHook(() => usePendingRequests('btc'));
        act(() => {
          hook.result.current.ingestVaultSigningRequest(
            vaultRequest(D.signers, D.threshold),
            'label',
          );
        });
        await settleVaultChecks();
        expect(hook.result.current.tronDecodeState?.status).toBe('ok');
        act(() => {
          hook.result.current.ingestVaultSigningRequest(
            vaultRequest(D.signers, 1),
            'label',
          );
        });
        // reset at once, together with the decoded view, before any check
        expect(hook.result.current.tronDecodeState).toBeNull();
        expect(hook.result.current.decodedVaultTx).toBeNull();
        await settleVaultChecks();
        expect(hook.result.current.tronDecodeState?.status).toBe('failed');
      });
    });

    it('NOT LIVE: the vault is refused at the descriptor gate, approval stays blocked', async () => {
      mockLive = false;
      const result = await ingest(vaultRequest(D.signers, D.threshold));
      expect(mockDecodeVaultTransaction).not.toHaveBeenCalled(); // never utxolib
      expect(result.current.decodedVaultTx?.error).toMatch(/not live/);
      // no 'ok' verdict: HomeRequests blocks approval on anything else
      expect(result.current.tronDecodeState?.status).not.toBe('ok');
      act(() => {
        result.current.clearVaultSigningState();
      });
      expect(result.current.tronDecodeState).toBeNull();
    });

    it('refuses a TRON request without a vault descriptor', async () => {
      mockLive = true;
      const result = await ingest(
        vaultRequest(D.signers, D.threshold, {
          vaultDescriptor: undefined,
          vaultDescriptorHash: undefined,
        }),
      );
      expect(result.current.decodedVaultTx?.error).toMatch(
        /vault descriptor missing/,
      );
      expect(result.current.tronDecodeState).toBeNull();
    });

    it('LIVE: decodes the Op of the descriptor-derived vault (verdict ok, with its digest)', async () => {
      mockLive = true;
      const request = vaultRequest(D.signers, D.threshold);
      const result = await ingest(request);
      expect(mockDecodeVaultTransaction).not.toHaveBeenCalled();
      expect(result.current.tronDecodeState).toEqual(
        expect.objectContaining({
          status: 'ok',
          digest: request.rawUnsignedTx,
        }),
      );
      expect(result.current.tronDecodeState?.view?.vault).toBe(D.address);
      expect(result.current.decodedVaultTx?.error).toBeUndefined();
    });

    it('LIVE: a forged, CREATE2-self-consistent signer set is refused', async () => {
      mockLive = true;
      const forged = T.buildConfig(
        [D.signers[0], T.addressFromBytes20(new Uint8Array(20).fill(0x77))],
        1,
      );
      const result = await ingest(
        vaultRequest(forged.signers, forged.threshold),
      );
      expect(result.current.tronDecodeState?.status).toBe('failed');
      expect(result.current.tronDecodeState?.reasons[0]).toMatch(
        /not this vault's/,
      );
      expect(result.current.decodedVaultTx?.error).toBeTruthy();
    });

    it('LIVE: the right signers under another threshold are refused', async () => {
      mockLive = true;
      const result = await ingest(vaultRequest(D.signers, 1));
      expect(result.current.tronDecodeState?.status).toBe('failed');
    });

    it('LIVE: a request naming another signing mode than the vault is refused', async () => {
      mockLive = true;
      const result = await ingest(
        vaultRequest(D.signers, D.threshold, { signingMode: 'wallet_only' }),
      );
      expect(result.current.decodedVaultTx?.error).toMatch(/signing mode/);
      expect(result.current.tronDecodeState).toBeNull();
    });
  });

  it('refuses tron for EVM message signing', () => {
    const onUnsupported = jest.fn();
    const { result } = renderHook(() =>
      usePendingRequests('btc', onUnsupported),
    );
    act(() => {
      result.current.handleEvmSigningRequest({
        chain: 'tron',
        walletInUse: '0-0',
        requestId: 'x',
      } as unknown as evmSigningRequest);
    });
    expect(result.current.evmSigningData).toBeNull();
    expect(onUnsupported).toHaveBeenCalledWith('evmsigning', 'tron');
  });
});
