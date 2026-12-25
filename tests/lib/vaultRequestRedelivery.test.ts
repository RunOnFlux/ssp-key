/**
 * The relay delivers one pending vault request more than once: it replays the
 * action when the socket joins, and Home also polls GET /v1/action on open and
 * when a notification is tapped. A repeated delivery of the request already on
 * screen must not reset it — that closed the open authentication prompt and
 * made the user slide to approve twice.
 */
import { act, renderHook } from '@testing-library/react-native';
import { usePendingRequests } from '../../src/screens/Home/hooks/usePendingRequests';
import { evaluateVaultDescriptor } from '../../src/lib/vaultDescriptorGate';
import type { vaultSigningRequest } from '../../src/types';

jest.mock('react-native-toast-message', () => ({
  __esModule: true,
  default: { show: jest.fn() },
}));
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
jest.mock('../../src/hooks/useSocket', () => ({
  useSocket: jest.fn(() => ({ newTx: { rawTx: '' } })),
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
jest.mock('../../src/lib/vaultDescriptorGate', () => ({
  evaluateVaultDescriptor: jest.fn(),
  checkVaultEvmAccount: jest.fn(() => null),
}));

const evaluate = evaluateVaultDescriptor as jest.Mock;
const OK = { kind: 'ok', descriptor: {}, hash: 'h', pinKey: 'o:v' };

const request = (requestId: string): vaultSigningRequest =>
  ({
    requestId,
    chain: 'eth',
    recipients: [],
    inputDetails: [{ addressIndex: 0 }],
    rawUnsignedTx: '0xabc',
    evmUserOp: { sender: '0x1' },
  }) as unknown as vaultSigningRequest;

const setup = () => renderHook(() => usePendingRequests('btc'));
type Hook = ReturnType<typeof setup>['result'];

const deliver = (hook: Hook, requestId: string) =>
  act(() => {
    // a fresh object each time, as parsed from the relay
    hook.current.ingestVaultSigningRequest(request(requestId), 'test');
  });
const runChecks = () =>
  act(() => {
    jest.advanceTimersByTime(100);
  });

beforeEach(() => {
  jest.useFakeTimers();
  evaluate.mockReset().mockReturnValue(OK);
});
afterEach(() => {
  jest.useRealTimers();
});

describe('repeated delivery of a vault signing request', () => {
  it('keeps the verified request on screen untouched', () => {
    const { result } = setup();
    deliver(result, 'A');
    runChecks();
    const shown = result.current.decodedVaultTx;
    expect(shown).not.toBeNull();

    deliver(result, 'A');
    expect(result.current.decodedVaultTx).toBe(shown);
    runChecks();
    expect(evaluate).toHaveBeenCalledTimes(1);
  });

  it('does not restart checks that are still running', () => {
    const { result } = setup();
    deliver(result, 'A');
    deliver(result, 'A');
    runChecks();
    expect(evaluate).toHaveBeenCalledTimes(1);
    expect(result.current.decodedVaultTx).not.toBeNull();
  });

  it('still replaces the screen with a different request', () => {
    const { result } = setup();
    deliver(result, 'A');
    runChecks();
    deliver(result, 'B');
    expect(result.current.vaultSigningData?.requestId).toBe('B');
    expect(result.current.decodedVaultTx).toBeNull();
    runChecks();
    expect(evaluate).toHaveBeenCalledTimes(2);
  });

  it('checks a request again when its last check failed', () => {
    evaluate.mockReturnValueOnce({
      kind: 'refused',
      code: 'invalid',
      reason: 'no',
    });
    const { result } = setup();
    deliver(result, 'A');
    runChecks();
    expect(result.current.decodedVaultTx?.error).toBe('no');
    deliver(result, 'A');
    runChecks();
    expect(result.current.decodedVaultTx?.error).toBeUndefined();
  });

  it('accepts the same request again after it was cleared', () => {
    const { result } = setup();
    deliver(result, 'A');
    runChecks();
    act(() => result.current.clearVaultSigningState());
    expect(result.current.vaultSigningData).toBeNull();
    deliver(result, 'A');
    expect(result.current.vaultSigningData?.requestId).toBe('A');
  });
});
