/**
 * First signature for a vault, through the real request hook and the real
 * approval screen: the user confirms the vault once and slides once, even when
 * the relay delivers the request again while authentication is open and the
 * sign action saves the vault pin while the request is still on screen.
 */
import fs from 'fs';
import path from 'path';
import React from 'react';
import { act, render, screen } from '@testing-library/react-native';
import VaultSignRequest from '../../src/components/VaultSignRequest/VaultSignRequest';
import { usePendingRequests } from '../../src/screens/Home/hooks/usePendingRequests';
import {
  commitVaultPin,
  type VaultDescriptorVerdict,
} from '../../src/lib/vaultDescriptorGate';
import {
  consumeVaultApproval,
  vaultRequestDigest,
} from '../../src/lib/vaultApprovalBinding';
import { resetAllVaultPins } from '../../src/lib/vaultPins';
import type { VaultDescriptor } from '../../src/lib/vaultDescriptor';
import type { vaultSigningRequest } from '../../src/types';

jest.mock(
  'lucide-react-native',
  () => new Proxy({}, { get: () => () => null }),
);
jest.mock('react-native-toast-message', () => ({
  __esModule: true,
  default: { show: jest.fn() },
}));
jest.mock('../../src/hooks', () => {
  const anyStyle = new Proxy({}, { get: () => ({}) });
  return {
    useTheme: () => ({
      Fonts: anyStyle,
      Gutters: anyStyle,
      Layout: anyStyle,
      Common: anyStyle,
      Colors: new Proxy({}, { get: () => '#000000' }),
    }),
    useAppSelector: (
      select: (state: { ssp: Record<string, string> }) => unknown,
    ) => select({ ssp: { sspWalletKeyInternalIdentity: 'bc1qown' } }),
  };
});
jest.mock('../../src/hooks/useSocket', () => ({
  useSocket: jest.fn(() => ({ newTx: { rawTx: '' } })),
}));
jest.mock('../../src/components/ui', () => {
  const { Text, View } = require('react-native');
  const ReactLib = require('react');
  return {
    Card: (props: { children?: React.ReactNode }) =>
      ReactLib.createElement(View, null, props.children),
    PrimaryButton: (props: { label: string; onPress: () => void }) =>
      ReactLib.createElement(
        Text,
        { testID: 'pin-confirm', onPress: props.onPress },
        props.label,
      ),
  };
});
jest.mock('../../src/components/Authentication/Authentication', () => {
  const { Text } = require('react-native');
  const ReactLib = require('react');
  return {
    __esModule: true,
    default: (props: { actionStatus: (status: boolean) => void }) =>
      ReactLib.createElement(Text, {
        testID: 'authentication',
        onPress: () => props.actionStatus(true),
      }),
  };
});
jest.mock('../../src/components/request', () => {
  const { Text } = require('react-native');
  const ReactLib = require('react');
  return {
    RiskBanner: () => null,
    SlideToApprove: (props: { disabled?: boolean; onComplete: () => void }) =>
      ReactLib.createElement(Text, {
        testID: 'slider',
        onPress: () => {
          if (!props.disabled) props.onComplete();
        },
      }),
  };
});
jest.mock('../../src/lib/transactions', () => ({
  decodeVaultTransaction: jest.fn(() => ({
    sender: '0x1',
    recipients: [],
    fee: '0',
  })),
}));
jest.mock('../../src/lib/vaultSolanaDecode', () => ({
  applyVaultSolDecode: jest.fn(),
}));
jest.mock('../../src/lib/enterpriseGuards', () => ({
  ...jest.requireActual('../../src/lib/enterpriseGuards'),
  validateVaultSigningRequest: jest.fn(() => null),
  checkVaultEvmUserOp: jest.fn((userOp: unknown) => ({ ok: true, userOp })),
}));
jest.mock('../../src/lib/userOpVerify', () => ({
  userOpHashMatches: jest.fn(() => true),
  messageDigestMatches: jest.fn(() => true),
}));
// The descriptor crypto has its own tests; the pin logic here is the real one.
jest.mock('../../src/lib/vaultDescriptorGate', () => ({
  ...jest.requireActual('../../src/lib/vaultDescriptorGate'),
  evaluateVaultDescriptor: jest.fn(() => mockFirstSight),
  checkVaultEvmAccount: jest.fn(() => null),
}));

const DESCRIPTOR = (
  JSON.parse(
    fs.readFileSync(
      path.join(__dirname, '..', 'lib', 'fixtures', 'vd-vectors.json'),
      'utf8',
    ),
  ) as { vectors: Array<{ descriptor: VaultDescriptor }> }
).vectors[2].descriptor;

const PIN = {
  descriptor: DESCRIPTOR,
  hash: 'b'.repeat(64),
  pinKey: `${DESCRIPTOR.orgId}:${DESCRIPTOR.vaultId}`,
};
const mockFirstSight: VaultDescriptorVerdict = { kind: 'needs_pin', ...PIN };

const request = () =>
  ({
    requestId: 'A',
    chain: 'eth',
    recipients: [],
    inputDetails: [{ addressIndex: 0 }],
    rawUnsignedTx: '0xabc',
    evmUserOp: { sender: '0x1' },
  }) as unknown as vaultSigningRequest;

let pending: ReturnType<typeof usePendingRequests>;
const actionStatus = jest.fn();

// The part of Home that shows a vault request.
const Harness = () => {
  const current = usePendingRequests('btc');
  React.useLayoutEffect(() => {
    pending = current;
  });
  const data = current.vaultSigningData;
  return data ? (
    <VaultSignRequest
      activityStatus={false}
      recipients={[]}
      fee="0"
      chain={data.chain}
      decodedTx={current.decodedVaultTx}
      actionStatus={actionStatus}
    />
  ) : null;
};

// Two renders, as on a device: the checks run a moment after the request is
// shown, so a reset request is on screen without its decoded view in between.
const deliver = () => {
  act(() => pending.ingestVaultSigningRequest(request(), 'test'));
  act(() => jest.advanceTimersByTime(100));
};
const press = (testID: string) =>
  act(() => screen.getByTestId(testID).props.onPress());

beforeEach(() => {
  jest.useFakeTimers();
  actionStatus.mockClear();
  resetAllVaultPins();
});
afterEach(() => {
  jest.useRealTimers();
});

it('keeps authentication open when the relay delivers the request again', () => {
  render(<Harness />);
  deliver();
  press('pin-confirm');
  press('slider');
  expect(screen.getByTestId('authentication')).toBeTruthy();

  deliver();
  expect(screen.queryByTestId('authentication')).toBeTruthy();
  press('authentication');
  expect(actionStatus).toHaveBeenCalledTimes(1);
  expect(actionStatus).toHaveBeenCalledWith(true);
  expect(consumeVaultApproval(vaultRequestDigest(request()))).toBe(true);
});

it('does not return to the vault confirmation when signing saves the pin', () => {
  render(<Harness />);
  deliver();
  press('pin-confirm');
  press('slider');
  press('authentication');

  act(() => commitVaultPin({ kind: 'ok', ...PIN, persisted: false }));
  expect(screen.queryByTestId('pin-confirm')).toBeNull();

  act(() => pending.clearVaultSigningState());
  expect(screen.queryByTestId('slider')).toBeNull();
});
