import React from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react-native';
import VaultSignRequest from '../../src/components/VaultSignRequest/VaultSignRequest';
import type { TronOpView } from '../../src/lib/tron';
import type { VaultDecodedTx } from '../../src/lib/transactions';
import {
  bindDecodedToRequest,
  disarmVaultApproval,
} from '../../src/lib/vaultApprovalBinding';
import {
  clearVaultVerdict,
  publishVaultVerdict,
  resetAllVaultPins,
} from '../../src/lib/vaultPins';
import {
  evaluateVaultDescriptor,
  type VaultDescriptorVerdict,
} from '../../src/lib/vaultDescriptorGate';
import { pinVaultDescriptor } from '../../src/lib/vaultPins';
import { tronSingleFixture } from '../lib/tronDescriptorFixtures';

// The SDK pins no deployment yet: the vector network stands in for a live
// one, the real pinned table for "not live".
let mockLive = true;
jest.mock('../../src/lib/tron', () => {
  const actual = jest.requireActual('../../src/lib/tron');
  return {
    ...actual,
    tronNetwork: (chain: string) =>
      mockLive
        ? require('../lib/tronFixtures').VECTOR_NETWORK
        : actual.tronNetwork(chain),
  };
});

/**
 * TRON enterprise approval gate: approval is impossible while the tronOp
 * verification is pending (null verdict), after it failed, and whenever there
 * is no decoded view — including through the Authentication callback. The
 * decoded calls replace the generic recipients / fee cards.
 */

jest.mock('../../src/hooks', () => {
  const anyStyle = new Proxy({}, { get: () => ({}) });
  const anyColor = new Proxy({}, { get: () => '#000000' });
  return {
    useTheme: () => ({
      Fonts: anyStyle,
      Gutters: anyStyle,
      Layout: anyStyle,
      Common: anyStyle,
      Colors: anyColor,
    }),
    // VaultPinConfirm reads this device's identity
    useAppSelector: (
      select: (state: {
        ssp: { sspWalletKeyInternalIdentity: string };
      }) => unknown,
    ) => select({ ssp: { sspWalletKeyInternalIdentity: '' } }),
  };
});

jest.mock(
  'lucide-react-native',
  () => new Proxy({}, { get: () => () => null }),
);

// The pin confirmation screen has its own suite; here only that it is asked.
jest.mock('../../src/components/VaultPinConfirm/VaultPinConfirm', () => {
  const { Text } = require('react-native');
  const ReactLib = require('react');
  return {
    __esModule: true,
    default: () =>
      ReactLib.createElement(Text, { testID: 'pin-confirm' }, 'pin'),
  };
});

jest.mock('../../src/components/VaultSignRequest/VaultRiskStrip', () => ({
  __esModule: true,
  default: () => null,
}));

jest.mock('../../src/components/ui', () => {
  const { View } = require('react-native');
  const ReactLib = require('react');
  return {
    Card: (props: { children?: React.ReactNode }) =>
      ReactLib.createElement(View, null, props.children),
  };
});

jest.mock('../../src/components/Authentication/Authentication', () => {
  const { Text } = require('react-native');
  const ReactLib = require('react');
  return {
    __esModule: true,
    default: (props: { actionStatus: (status: boolean) => void }) =>
      ReactLib.createElement(
        Text,
        { testID: 'authentication', onPress: () => props.actionStatus(true) },
        'authentication',
      ),
  };
});

jest.mock('../../src/components/request', () => {
  const { Text } = require('react-native');
  const ReactLib = require('react');
  return {
    SlideToApprove: (props: { disabled?: boolean; onComplete: () => void }) =>
      ReactLib.createElement(
        Text,
        {
          testID: 'slider',
          accessibilityState: { disabled: !!props.disabled },
          onPress: () => props.onComplete(),
        },
        'slide',
      ),
    TronOpDetails: (props: { view: TronOpView; enterprise?: boolean }) =>
      ReactLib.createElement(
        Text,
        { testID: 'tron-details' },
        `${props.enterprise === true ? 'enterprise:' : 'consumer:'}${props.view.calls
          .map((c) => `${c.amount} ${c.symbol}`)
          .join(',')}`,
      ),
  };
});

const VIEW: TronOpView = {
  chain: 'tron',
  vault: 'TEpeXgvKdyvuLPL54ZaavjzKUw9o6CTrGC',
  nonce: '3',
  deadline: 1790000000,
  calls: [
    {
      index: 0,
      kind: 'trc20Transfer',
      to: 'TGjtodRV2nm6tQd9hsxiecLNN9QmhhVbbD',
      amount: '1',
      amountBaseUnits: '1000000',
      symbol: 'USDT',
      decimals: 6,
      token: 'TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t',
      unknownToken: false,
      toVault: false,
    },
  ],
  fee: {
    kind: 'trx',
    amount: '9',
    amountBaseUnits: '9000000',
    symbol: 'TRX',
    token: 'T9yD14Nj9j7xAB4dbGeiX9h8unkKHxuWwb',
    recipient: 'TFhcYVArFkJW6bPUDid4AFCAjKmh6Ez3vv',
  },
  selfPay: false,
  isCancellation: false,
  warnings: [],
};

const REQUEST_DIGEST = 'request-digest-tron';

// The verdicts come from the REAL descriptor gate over a real TRON vault
// descriptor (the key_only 2-of-3 vault of the cross-repo vectors).
const SINGLE = tronSingleFixture();
const gateVerdict = (): VaultDescriptorVerdict =>
  evaluateVaultDescriptor(
    {
      chain: 'tron',
      orgIndex: SINGLE.descriptor.orgIndex,
      vaultIndex: SINGLE.descriptor.vaultIndex,
      vaultDescriptor: SINGLE.descriptor,
      vaultDescriptorHash: SINGLE.hash,
    },
    {
      wkIdentity: SINGLE.own.wkIdentity,
      identityPubKey: SINGLE.own.identityPubKey,
      accountXpub: null,
    },
  );

// A decoded view bound to the request it was decoded from (CHN-5).
const decodedTx: VaultDecodedTx = bindDecodedToRequest(
  { sender: VIEW.vault, recipients: [], fee: '0' },
  REQUEST_DIGEST,
);

beforeEach(() => {
  disarmVaultApproval();
  clearVaultVerdict('vaultsign');
  resetAllVaultPins();
  mockLive = true;
  // the vault was confirmed on this device earlier
  pinVaultDescriptor(SINGLE.descriptor, SINGLE.hash);
  const verdict = gateVerdict();
  expect(verdict).toMatchObject({ kind: 'ok', persisted: true });
  publishVaultVerdict('vaultsign', REQUEST_DIGEST, verdict);
});
const DIGEST_A = '0x' + 'aa'.repeat(32);
const DIGEST_B = '0x' + 'bb'.repeat(32);
const VIEW_B: TronOpView = {
  ...VIEW,
  calls: [{ ...VIEW.calls[0], amount: '5000', amountBaseUnits: '5000000000' }],
};

const renderTron = (
  props: Partial<React.ComponentProps<typeof VaultSignRequest>> = {},
) => {
  const actionStatus = jest.fn();
  const utils = render(
    <VaultSignRequest
      activityStatus={false}
      recipients={[{ address: 'relay-says', amount: '999' }]}
      fee="0"
      chain="tron"
      actionStatus={actionStatus}
      decodedTx={decodedTx}
      {...props}
    />,
  );
  return { actionStatus, ...utils };
};

const sliderDisabled = () =>
  screen.getByTestId('slider').props.accessibilityState.disabled as boolean;

describe('VaultSignRequest (tron)', () => {
  it('NOT LIVE: the gate refuses the vault — the reason is shown, no pin prompt, no approval', () => {
    resetAllVaultPins();
    mockLive = false;
    const verdict = gateVerdict();
    expect(verdict).toMatchObject({ kind: 'refused' });
    publishVaultVerdict('vaultsign', REQUEST_DIGEST, verdict);
    const { actionStatus } = renderTron({
      tronDecodeBlocked: false,
      tronView: VIEW,
      tronDigest: DIGEST_A,
    });
    expect(
      screen.getByText('TRON vaults are not live yet on mainnet'),
    ).toBeTruthy();
    expect(screen.queryByTestId('pin-confirm')).toBeNull();
    expect(sliderDisabled()).toBe(true);
    fireEvent.press(screen.getByTestId('slider'));
    expect(screen.queryByTestId('authentication')).toBeNull();
    expect(actionStatus).not.toHaveBeenCalled();
  });

  it('first sight of a TRON vault: approval is blocked until the pin is confirmed', () => {
    resetAllVaultPins();
    const verdict = gateVerdict();
    expect(verdict).toMatchObject({ kind: 'needs_pin' });
    publishVaultVerdict('vaultsign', REQUEST_DIGEST, verdict);
    renderTron({
      tronDecodeBlocked: false,
      tronView: VIEW,
      tronDigest: DIGEST_A,
    });
    // the pin confirmation replaces the request: nothing can be approved
    expect(screen.getByTestId('pin-confirm')).toBeTruthy();
    expect(screen.queryByTestId('slider')).toBeNull();
  });

  it('shows the on-device decode and allows approval only from an ok verdict', () => {
    const { actionStatus } = renderTron({
      tronDecodeBlocked: false,
      tronView: VIEW,
      tronDigest: DIGEST_A,
    });
    // rendered as an ENTERPRISE proposal: this device signs, it does not pay
    expect(screen.getByTestId('tron-details')).toHaveTextContent(
      'enterprise:1 USDT',
    );
    // the generic recipient / fee cards are not rendered for TRON
    expect(screen.queryByText('home:vault_sign_recipients')).toBeNull();
    expect(screen.queryByText('home:vault_sign_fee')).toBeNull();
    expect(sliderDisabled()).toBe(false);
    fireEvent.press(screen.getByTestId('slider'));
    fireEvent.press(screen.getByTestId('authentication'));
    // the approval carries the digest that was on screen
    expect(actionStatus).toHaveBeenCalledWith(true, DIGEST_A);
  });

  it('blocks an ok verdict without the displayed digest (fail closed)', () => {
    const { actionStatus } = renderTron({
      tronDecodeBlocked: false,
      tronView: VIEW,
    });
    expect(sliderDisabled()).toBe(true);
    fireEvent.press(screen.getByTestId('slider'));
    expect(actionStatus).not.toHaveBeenCalled();
  });

  it('a proposal swapped while Authentication is open is never approved', () => {
    const { actionStatus, rerender } = renderTron({
      tronDecodeBlocked: false,
      tronView: VIEW,
      tronDigest: DIGEST_A,
    });
    fireEvent.press(screen.getByTestId('slider')); // user approved A
    expect(screen.getByTestId('authentication')).toBeTruthy();
    // the relay replaces the request with B, which verifies fine
    act(() => {
      rerender(
        <VaultSignRequest
          activityStatus={false}
          recipients={[]}
          fee="0"
          chain="tron"
          actionStatus={actionStatus}
          decodedTx={decodedTx}
          tronDecodeBlocked={false}
          tronView={VIEW_B}
          tronDigest={DIGEST_B}
        />,
      );
    });
    // Authentication for A is gone: B must be reviewed and approved anew
    expect(screen.queryByTestId('authentication')).toBeNull();
    expect(actionStatus).not.toHaveBeenCalled();
    fireEvent.press(screen.getByTestId('slider'));
    fireEvent.press(screen.getByTestId('authentication'));
    expect(actionStatus).toHaveBeenCalledWith(true, DIGEST_B);
    expect(actionStatus).not.toHaveBeenCalledWith(true, DIGEST_A);
  });

  it('blocks while the verdict is pending (no failure banner)', () => {
    renderTron({ tronDecodeBlocked: true });
    expect(sliderDisabled()).toBe(true);
    expect(screen.queryByText('home:vault_sign_tron_decode_failed')).toBeNull();
  });

  it('blocks a failed verdict and shows its reasons', () => {
    renderTron({
      tronDecodeBlocked: true,
      tronDecodeReasons: ['TRON proposal digest does not match its operation'],
    });
    expect(sliderDisabled()).toBe(true);
    expect(screen.getByText('home:vault_sign_tron_decode_failed')).toBeTruthy();
    expect(
      screen.getByText('TRON proposal digest does not match its operation'),
    ).toBeTruthy();
  });

  it('blocks an ok verdict that carries no decoded view (fail closed)', () => {
    renderTron({ tronDecodeBlocked: false, tronView: undefined });
    expect(sliderDisabled()).toBe(true);
  });

  it('never approves through Authentication once the verdict turned blocking', () => {
    const { actionStatus, rerender } = renderTron({
      tronDecodeBlocked: false,
      tronView: VIEW,
      tronDigest: DIGEST_A,
    });
    fireEvent.press(screen.getByTestId('slider')); // opens Authentication
    act(() => {
      rerender(
        <VaultSignRequest
          activityStatus={false}
          recipients={[]}
          fee="0"
          chain="tron"
          actionStatus={actionStatus}
          decodedTx={decodedTx}
          tronDecodeBlocked={true}
          tronView={VIEW}
          tronDigest={DIGEST_A}
        />,
      );
    });
    fireEvent.press(screen.getByTestId('authentication'));
    expect(actionStatus).not.toHaveBeenCalledWith(true);
  });
});
