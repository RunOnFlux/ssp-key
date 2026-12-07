import React from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react-native';
import { getCryptoUsdRate } from '../../src/lib/rates';
import TransactionRequest from '../../src/components/TransactionRequest/TransactionRequest';
import { decodeTransactionForApproval } from '../../src/lib/transactions';

/**
 * TRON approval wiring: the decode must receive the pair's DECRYPTED xpubs
 * (this chain's stored ones) and the request path (the vault is derived
 * on-device against the pinned network, never read from the payload); the
 * on-device Op view is rendered; approval
 * hands back exactly the displayed digest summary; a refused payload, a
 * missing summary or an unfunded self-pay account never approves.
 */

jest.mock('react-native-keychain', () => ({
  getGenericPassword: jest.fn((opts: { service: string }) =>
    Promise.resolve(
      opts.service === 'enc_key'
        ? { password: 'enc-key' }
        : {
            password: require('crypto-js')
              .AES.encrypt('pw', 'enc-key')
              .toString(),
          },
    ),
  ),
}));

jest.mock('../../src/lib/transactions', () => ({
  decodeTransactionForApproval: jest.fn(),
  // the real ZIP 320 check: it must leave a TRON decode exactly as it is
  applyZcashTexReceiver: jest.requireActual('../../src/lib/transactions')
    .applyZcashTexReceiver,
}));

jest.mock('../../src/lib/rates', () => ({
  getCryptoUsdRate: jest.fn(() => Promise.resolve(0)),
  formatUsdAmount: (usd: number) => usd.toFixed(2),
}));

jest.mock('react-native-toast-message', () => ({
  __esModule: true,
  default: { show: jest.fn() },
}));

// useTheme needs the redux store; the styles are irrelevant here.
jest.mock('../../src/hooks', () => {
  const anyStyle = new Proxy({}, { get: () => ({}) });
  const anyColor = new Proxy({}, { get: () => '#000000' });
  // This chain's stored (encrypted) xpubs, as the screen reads them.
  const enc = (v: string) =>
    require('crypto-js')
      .AES.encrypt(v, 'enc-key' + 'pw')
      .toString();
  const chainState = {
    xpubWallet: enc('XPUB_WALLET'),
    xpubKey: enc('XPUB_KEY'),
  };
  const state = new Proxy({}, { get: () => chainState });
  return {
    useTheme: () => ({
      Fonts: anyStyle,
      Gutters: anyStyle,
      Layout: anyStyle,
      Common: anyStyle,
      Colors: anyColor,
    }),
    useAppSelector: (selector: (s: unknown) => unknown) => selector(state),
  };
});

// Authentication surfaces its callback so the "approve after the payload
// changed" path can be driven directly.
jest.mock('../../src/components/Authentication/Authentication', () => {
  const { Text } = require('react-native');
  const ReactLib = require('react');
  return {
    __esModule: true,
    default: (props: { actionStatus: (status: boolean) => void }) =>
      ReactLib.createElement(
        Text,
        {
          testID: 'authentication',
          onPress: () => props.actionStatus(true),
        },
        'authentication',
      ),
  };
});

// The shared request blocks are replaced by leaves that expose the decoded
// values verbatim — the global react-i18next mock returns bare keys, so
// interpolated copy (ActionCard) cannot carry the amount.
jest.mock('../../src/components/request', () => {
  const { Text } = require('react-native');
  const ReactLib = require('react');
  const leaf = (testID: string, value?: string) =>
    ReactLib.createElement(Text, { testID }, value ?? '');
  return {
    RequestHeader: (props: { identity?: string }) =>
      leaf('sender', props.identity),
    ActionCard: (props: { action: string; fiat?: string }) =>
      ReactLib.createElement(
        ReactLib.Fragment,
        null,
        leaf('action', props.action),
        leaf('fiat', props.fiat),
      ),
    RecipientCard: (props: { address: string }) =>
      leaf('recipient', props.address),
    FeeRow: (props: { fee: string }) => leaf('fee', props.fee),
    RiskBanner: (props: { title: string }) => leaf('risk', props.title),
    AdvancedSection: (props: { children?: React.ReactNode }) =>
      ReactLib.createElement(ReactLib.Fragment, null, props.children),
    TronOpDetails: (props: { view: { calls: { amount: string }[] } }) =>
      leaf('tron-details', props.view.calls.map((c) => c.amount).join(',')),
    SlideToApprove: (props: {
      disabled?: boolean;
      accessibilityLabel?: string;
      onComplete: () => void;
    }) =>
      ReactLib.createElement(
        Text,
        {
          testID: 'slider',
          accessibilityLabel: props.accessibilityLabel,
          accessibilityState: { disabled: !!props.disabled },
          onPress: () => props.onComplete(),
        },
        'slide',
      ),
  };
});

const decodeMock = decodeTransactionForApproval as jest.MockedFunction<
  typeof decodeTransactionForApproval
>;

const RAW = '{"format":"ssp-tron-op","version":1}';

const renderTron = (
  actionStatus: jest.Mock = jest.fn(),
  receiverHint?: string,
) =>
  render(
    <TransactionRequest
      rawTx={RAW}
      chain="tron"
      utxos={[]}
      path="0-3"
      receiverHint={receiverHint}
      activityStatus={false}
      actionStatus={actionStatus}
    />,
  );

const APPROVED = {
  chain: 'tron',
  vault: 'TWq9eJbomJDmkME7ahC4renGL2BXacL2vd',
  digest: '0x5792bc619441f3f65ee8a181e43fbbc1bccd49eb1ed0afa6f9a51e855bd6065c',
};

const view = (extra: Record<string, unknown> = {}) => ({
  chain: 'tron',
  vault: APPROVED.vault,
  nonce: '7',
  deadline: 1790000000,
  calls: [
    {
      index: 0,
      kind: 'trc20Transfer' as const,
      to: 'TGjtodRV2nm6tQd9hsxiecLNN9QmhhVbbD',
      amount: '25',
      amountBaseUnits: '25000000',
      symbol: 'USDT',
      decimals: 6,
      token: 'TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t',
      unknownToken: false,
      toVault: false,
    },
  ],
  fee: {
    kind: 'trx' as const,
    amount: '6.3',
    amountBaseUnits: '6300000',
    symbol: 'TRX',
    token: 'T9yD14Nj9j7xAB4dbGeiX9h8unkKHxuWwb',
    recipient: 'TFhcYVArFkJW6bPUDid4AFCAjKmh6Ez3vv',
  },
  selfPay: false,
  isCancellation: false,
  warnings: [],
  ...extra,
});

const decoded = (extra: Record<string, unknown> = {}) => ({
  sender: APPROVED.vault,
  receiver: 'TGjtodRV2nm6tQd9hsxiecLNN9QmhhVbbD',
  amount: '25',
  fee: '6.3',
  tokenSymbol: 'USDT',
  token: 'TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t',
  recipientCount: 1,
  tron: view(),
  tronApproved: APPROVED,
  ...extra,
});

const settle = async () => {
  await act(async () => {
    await new Promise((r) => setTimeout(r, 0));
  });
};

const approveThroughAuth = () => {
  fireEvent.press(screen.getByTestId('slider'));
  const auth = screen.queryByTestId('authentication');
  if (auth) fireEvent.press(auth);
};

beforeEach(() => {
  jest.clearAllMocks();
});

describe('TransactionRequest (tron)', () => {
  it('decodes with the decrypted pair xpubs and path', async () => {
    decodeMock.mockResolvedValue(decoded());
    renderTron();
    await settle();
    expect(decodeMock).toHaveBeenCalledWith(
      RAW,
      'tron',
      {
        xpubWallet: 'XPUB_WALLET',
        xpubKey: 'XPUB_KEY',
        path: '0-3',
      },
      {},
      expect.any(Function), // approval progress listener
    );
    expect(screen.getByTestId('tron-details')).toHaveTextContent('25');
    // the on-device Op view replaces the generic recipient / fee rows
    expect(screen.queryByTestId('recipient')).toBeNull();
    expect(screen.queryByTestId('fee')).toBeNull();
    expect(screen.getByTestId('slider').props.accessibilityState.disabled).toBe(
      false,
    );
  });

  it('announces the whole Op to screen readers, never "amount + native symbol"', async () => {
    // an unknown TRC-20 would otherwise be read out as "sending 5000000 TRX"
    decodeMock.mockResolvedValue(
      decoded({
        amount: '5000000',
        tokenSymbol: '',
        token: 'TWr4qR84ARRVT2s2ccExEzhy1AbvUg5JUo',
        tron: view({
          calls: [
            {
              ...view().calls[0],
              amount: '5000000',
              symbol: null,
              decimals: null,
              token: 'TWr4qR84ARRVT2s2ccExEzhy1AbvUg5JUo',
              unknownToken: true,
            },
          ],
        }),
      }),
    );
    renderTron();
    await settle();
    expect(screen.getByTestId('slider').props.accessibilityLabel).toBe(
      'home:a11y_approve_action',
    );
  });

  it('hands the displayed digest summary back on approval', async () => {
    decodeMock.mockResolvedValue(decoded());
    const actionStatus = jest.fn();
    renderTron(actionStatus);
    await settle();
    approveThroughAuth();
    expect(actionStatus).toHaveBeenCalledWith(true, APPROVED);
  });

  it('never approves a tron payload whose decode carried no summary', async () => {
    decodeMock.mockResolvedValue(decoded({ tronApproved: undefined }));
    const actionStatus = jest.fn();
    renderTron(actionStatus);
    await settle();
    approveThroughAuth();
    expect(actionStatus).not.toHaveBeenCalledWith(
      true,
      expect.anything(),
      expect.anything(),
    );
    expect(actionStatus).not.toHaveBeenCalledWith(true);
  });

  it('blocks approval of a refused payload and says why', async () => {
    decodeMock.mockResolvedValue({
      sender: 'decodingError',
      receiver: 'decodingError',
      amount: 'decodingError',
      fee: 'decodingError',
      tokenSymbol: 'decodingError',
      errorReason: 'tron',
      errorDetail: 'policy:FEE_ABOVE_CEILING',
    });
    renderTron();
    await settle();
    expect(screen.queryByTestId('slider')).toBeNull();
    expect(screen.getByTestId('risk')).toHaveTextContent(
      'home:tx_decode_failed_title',
    );
  });

  it('shows an unfunded self-pay account; the signing path re-checks the balance', async () => {
    decodeMock.mockResolvedValue(
      decoded({
        fee: '0',
        tron: view({
          fee: { kind: 'none' },
          selfPay: true,
          selfPayAccount: {
            address: 'TNpFc6D1wF1NEZVdX1nPTm1yPPX3tUm1sV',
            balanceSun: '1000000',
            balance: '1',
            minimumSun: '25000000',
            minimum: '25',
            sufficient: false,
          },
        }),
      }),
    );
    const actionStatus = jest.fn();
    renderTron(actionStatus);
    await settle();
    // the view (with its funding banner) is on screen …
    expect(screen.getByTestId('tron-details')).toBeTruthy();
    // … and approval hands the digest to the signing path, which reads the
    // balance again and refuses before broadcasting when it is still short
    approveThroughAuth();
    expect(actionStatus).toHaveBeenCalledWith(true, APPROVED);
  });

  // Master shows a wallet-entered Zcash TEX recipient and refuses when no
  // output pays it. A TRON request never has one; whatever `receiver` the
  // relay attaches must change nothing about a TRON approval.
  it.each([
    ['a TRON address', 'TGjtodRV2nm6tQd9hsxiecLNN9QmhhVbbD'],
    ['a Zcash TEX address', 'tex1s2rt77ggv6q989lr49rkgzmh5slsksa9khdgte'],
    ['garbage', 'not-an-address'],
  ])(
    'a receiver hint (%s) leaves the TRON approval untouched',
    async (_n, hint) => {
      decodeMock.mockResolvedValue(decoded());
      const actionStatus = jest.fn();
      renderTron(actionStatus, hint);
      await settle();
      expect(screen.queryByTestId('risk')).toBeNull();
      expect(screen.getByTestId('tron-details')).toHaveTextContent('25');
      approveThroughAuth();
      expect(actionStatus).toHaveBeenCalledWith(true, APPROVED);
    },
  );

  describe('fiat estimate while the USD rate is still loading', () => {
    const rateMock = getCryptoUsdRate as jest.MockedFunction<
      typeof getCryptoUsdRate
    >;
    afterEach(() => rateMock.mockImplementation(() => Promise.resolve(0)));
    const trxOnly = () =>
      decoded({
        amount: '12',
        tokenSymbol: 'TRX',
        token: undefined,
        tron: view({
          calls: [
            {
              index: 0,
              kind: 'trxTransfer' as const,
              to: 'TGjtodRV2nm6tQd9hsxiecLNN9QmhhVbbD',
              amount: '12',
              amountBaseUnits: '12000000',
              symbol: 'TRX',
              decimals: 6,
              unknownToken: false,
              toVault: false,
            },
          ],
        }),
      });

    it('a single TRX transfer shows the placeholder, then its estimate', async () => {
      let resolveRate: (rate: number) => void = () => undefined;
      rateMock.mockImplementation(
        () => new Promise<number>((resolve) => (resolveRate = resolve)),
      );
      decodeMock.mockResolvedValue(trxOnly());
      renderTron();
      await settle();
      expect(screen.getByTestId('fiat')).toHaveTextContent(
        'home:usd_rate_loading',
      );
      await act(async () => {
        resolveRate(0.25);
        await Promise.resolve();
      });
      expect(screen.getByTestId('fiat')).toHaveTextContent('home:approx_usd');
    });

    it('a TRC-10 transfer or a batch never waits for an estimate it will not get', async () => {
      rateMock.mockImplementation(() => new Promise<number>(() => undefined));
      const trc10 = {
        index: 0,
        kind: 'trc10Transfer' as const,
        to: 'TGjtodRV2nm6tQd9hsxiecLNN9QmhhVbbD',
        amount: '5000000',
        amountBaseUnits: '5000000',
        symbol: null,
        decimals: null,
        token: '1002000',
        unknownToken: true,
        toVault: false,
      };
      // no TRC-20 contract in `token`: only the TRON rule can suppress it
      decodeMock.mockResolvedValue(
        decoded({
          amount: '5000000',
          tokenSymbol: '',
          token: undefined,
          tron: view({ calls: [trc10] }),
        }),
      );
      const first = renderTron();
      await settle();
      expect(screen.getByTestId('fiat')).toHaveTextContent('');
      first.unmount();
      const batch = trxOnly();
      decodeMock.mockResolvedValue({
        ...batch,
        recipientCount: 2,
        tron: {
          ...batch.tron,
          calls: [batch.tron.calls[0], { ...batch.tron.calls[0], index: 1 }],
        },
      });
      renderTron();
      await settle();
      expect(screen.getByTestId('fiat')).toHaveTextContent('');
    });
  });
});
