import React, { useEffect, useState, useRef } from 'react';
import { MONOSPACE_FONT } from '../../lib/typography';
import {
  ActivityIndicator,
  View,
  Text,
  TouchableOpacity,
  ScrollView,
  StyleSheet,
} from 'react-native';
import { useTranslation } from 'react-i18next';
import Toast from 'react-native-toast-message';
import BigNumber from 'bignumber.js';
import Authentication from '../Authentication/Authentication';
import { useAppSelector, useTheme } from '../../hooks';
import {
  applyZcashTexReceiver,
  decodeTransactionForApproval,
} from '../../lib/transactions';
import type {
  ApprovalRecipient,
  ApprovalWarning,
  UtxoBreakdown,
} from '../../lib/transactions';
import { loadConsumerKeyMaterial } from '../../lib/consumerKeys';
import { decodeErc20Calldata } from '../../lib/calldataDecode';
import { truncateAddress } from '../../lib/addressDisplay';
import type { TronApprovedSummary, TronOpView } from '../../lib/tron';
import { getCryptoUsdRate, formatUsdAmount } from '../../lib/rates';
import type { ApprovalProgress } from '../../lib/approvalProgress';
import { cryptos, utxo } from '../../types';

import { blockchains } from '@storage/blockchains';

import {
  RequestHeader,
  ActionCard,
  RecipientCard,
  FeeRow,
  RiskBanner,
  AdvancedSection,
  SlideToApprove,
  TronOpDetails,
} from '../request';

/**
 * Consumer transaction approval — rebuilt on the shared request blocks.
 *
 * Every displayed value comes from the SAME on-device decode as before
 * (decodeTransactionForApproval); this component only re-presents it.
 * Raw calldata hex is no longer primary content — it lives in Advanced.
 * Decode failures show a clear blocking error state instead of silently
 * auto-rejecting (approval is impossible; reject stays reachable).
 *
 * Payload identity is the safety invariant here: what is DISPLAYED and what
 * approval SIGNS must always be the same transaction. A new rawTx therefore
 * resets every displayed field synchronously and only the newest decode may
 * write state (see decodeSeqRef); until it resolves the screen shows the
 * loading state and approval is disabled.
 *
 * The decode is bound to the key's OWN key material for `path` (the stored
 * wallet xpub + own xpub of this chain): sender, change, input values and the
 * fee are derived on-device, never read from the request. Without a path or
 * synced keys nothing can be verified, so the screen fails closed. The
 * request's `utxos` are kept in the props for compatibility but are never
 * used for any displayed or signed value.
 */
const TransactionRequest = (props: {
  rawTx: string;
  chain: keyof cryptos;
  /** Request derivation path `typeIndex-addressIndex`. */
  path?: string;
  utxos: utxo[];
  /**
   * The recipient as the user entered it in SSP Wallet. Only a Zcash TEX
   * address is used: it is shown instead of the `t1…` output it encodes, and
   * a TEX address that no output pays blocks approval (applyZcashTexReceiver).
   */
  receiverHint?: string;
  activityStatus: boolean;
  // TRON approvals hand back exactly what was displayed; the signing path
  // refuses unless its own re-verification yields the identical digest.
  actionStatus: (status: boolean, tronApproved?: TronApprovedSummary) => void;
}) => {
  // Monotonic decode token. Every decode run captures its value; a run whose
  // token is no longer current has been superseded by a newer payload and
  // must not write ANY state. This replaces an earlier boolean re-entrancy
  // guard that returned from the whole effect while a decode was in flight —
  // a request arriving mid-decode was then never decoded at all, so the
  // screen kept showing transaction #1 while approval signed #2.
  const decodeSeqRef = useRef(0);
  const { t } = useTranslation(['home', 'common']);
  const { Fonts, Gutters, Layout, Colors } = useTheme();
  const [sendingAmount, setSendingAmount] = useState('');
  const [receiverAddress, setReceiverAddress] = useState('');
  const [senderAddress, setSenderAddress] = useState('');
  const [token, setToken] = useState('');
  const [tokenSymbol, setTokenSymbol] = useState('');
  const [txData, setTxData] = useState('');
  const [fee, setFee] = useState('');
  const [usdRate, setUsdRate] = useState(0);
  // True until this payload's USD rate fetch settles (shown as a placeholder).
  const [usdRateLoading, setUsdRateLoading] = useState(false);
  // What the decode is doing right now, shown under the loading state.
  const [progress, setProgress] = useState<ApprovalProgress | null>(null);
  // Starts true and only ever goes false for a decode that is still current:
  // no payload has been read yet, so there is nothing safe to display or
  // approve (fail closed — a component mounted without a rawTx stays here).
  const [decoding, setDecoding] = useState(true);
  const [decodeFailed, setDecodeFailed] = useState(false);
  const [multiRecipient, setMultiRecipient] = useState(false);
  const [recipients, setRecipients] = useState<ApprovalRecipient[]>([]);
  const [warnings, setWarnings] = useState<ApprovalWarning[]>([]);
  const [nativeValue, setNativeValue] = useState('');
  const [memo, setMemo] = useState('');
  const [selfTransfer, setSelfTransfer] = useState(false);
  const [utxoBreakdown, setUtxoBreakdown] = useState<UtxoBreakdown | undefined>(
    undefined,
  );
  // TRON: the decoded Op view and the digest summary of the CURRENT payload
  // (undefined until its decode resolves). Approval of a tron payload
  // without one never signs.
  const [tronView, setTronView] = useState<TronOpView | undefined>(undefined);
  const [tronApproved, setTronApproved] = useState<
    TronApprovedSummary | undefined
  >(undefined);
  // Why the decode failed, when this device knows (shown in the banner).
  const [decodeFailReason, setDecodeFailReason] = useState('');
  const [authenticationOpen, setAuthenticationOpen] = useState(false);
  const blockchainConfig = blockchains[props.chain];
  // Why a TRON payload was refused, as shown to the user.
  const tronRefusalMessage = (detail: string | undefined): string => {
    if (detail === 'not_live') return t('home:err_tron_not_live');
    if (
      detail === 'wrong_vault' ||
      detail === 'wrong_network' ||
      detail === 'bad_path'
    ) {
      return t('home:err_tron_wrong_vault');
    }
    if (detail === 'bad_wallet_signature') {
      return t('home:err_tron_wallet_signature');
    }
    if (detail?.startsWith('policy:')) {
      const reason = detail.slice('policy:'.length);
      return `${t('home:err_tron_policy')} ${t(`home:tron_policy_${reason}`, {
        defaultValue: '',
      })}`.trim();
    }
    return t('home:err_tx_decode');
  };
  // Encrypted per-chain xpubs; decrypted only inside the decode run.
  const chainState = useAppSelector((state) => state[props.chain]);
  const encryptedXpubWallet = chainState?.xpubWallet;
  const encryptedXpubKey = chainState?.xpubKey;

  const approve = () => {
    console.log('Approve');
    if (decoding || decodeFailed) {
      // Single choke point for BOTH approve paths (slider and a completed
      // Authentication): what was not decoded and displayed is never signed.
      return;
    }
    if (blockchainConfig.chainType === 'tron') {
      if (!tronApproved || !tronView) {
        return; // nothing displayed for this payload — never sign it
      }
      // Self-pay: an unfunded account is shown (TronOpDetails banner) but
      // not blocked here — the user may fund it while this screen is open.
      // The signing path re-reads the balance and refuses before anything
      // is broadcast (constructTx.selfSubmitTronOp).
      props.actionStatus(true, tronApproved);
      return;
    }
    props.actionStatus(true);
  };
  const openAuthentication = () => {
    console.log('Open Authentication');
    setAuthenticationOpen(true);
  };
  const reject = () => {
    console.log('Reject');
    props.actionStatus(false);
  };
  const handleAuthenticationOpen = (status: boolean) => {
    console.log(status);
    console.log('authentication modal close.');
    setAuthenticationOpen(false);
    if (status === true) {
      approve();
    }
  };
  useEffect(() => {
    if (!props.rawTx || !props.chain) {
      setDecoding(true); // nothing to decode — stay in the fail-closed state
      return;
    }
    // Claim this decode run. Anything still in flight for an older payload is
    // superseded from here on and its results are dropped.
    decodeSeqRef.current += 1;
    const decodeSeq = decodeSeqRef.current;
    const isCurrentDecode = () => decodeSeqRef.current === decodeSeq;
    console.log('Transaction Request');
    console.log(props.rawTx);
    console.log(props.chain);
    // Reset EVERY displayed field synchronously, before the first await: while
    // this decode runs the screen must show the loading state, never a value
    // that belongs to the payload the user is no longer being asked about.
    setDecoding(true);
    setDecodeFailed(false);
    // An Authentication started for the previous payload must not carry over
    // into this one — the user re-approves what is now on screen.
    setAuthenticationOpen(false);
    setSendingAmount('');
    setReceiverAddress('');
    setSenderAddress('');
    setMultiRecipient(false);
    setTronView(undefined);
    setTronApproved(undefined);
    setDecodeFailReason('');
    setRecipients([]);
    setWarnings([]);
    setNativeValue('');
    setMemo('');
    setSelfTransfer(false);
    setUtxoBreakdown(undefined);
    setToken('');
    setTokenSymbol('');
    setTxData('');
    setFee('');
    setUsdRate(0); // never show a stale fiat value on a re-used component
    setProgress(null);
    // USD estimate for the chain's NATIVE asset — used for the native amount
    // and for the fee (fees are always native). Token amounts never get a
    // fiat estimate (never risk a wrong fiat value for tokens on an
    // authorization screen). Fetched in parallel with the decode and never
    // blocks or fails the approval path; a placeholder shows until it lands.
    setUsdRateLoading(true);
    void getCryptoUsdRate(props.chain).then((rate) => {
      if (!isCurrentDecode()) {
        return; // effect re-ran for a new tx — this rate is stale
      }
      if (rate > 0) {
        setUsdRate(rate);
      }
      setUsdRateLoading(false);
    });
    void (async function () {
      try {
        const keyMaterial = await loadConsumerKeyMaterial(
          encryptedXpubWallet,
          encryptedXpubKey,
          props.path,
        );
        if (!isCurrentDecode()) {
          return;
        }
        const txInfo = applyZcashTexReceiver(
          await decodeTransactionForApproval(
            props.rawTx,
            props.chain,
            keyMaterial,
            {},
            (next) => {
              if (isCurrentDecode()) {
                setProgress(next);
              }
            },
          ),
          props.chain,
          props.receiverHint,
        );
        if (!isCurrentDecode()) {
          return; // a newer payload arrived — these values are not on screen
        }
        console.log(txInfo);
        setSendingAmount(txInfo.amount);
        setReceiverAddress(txInfo.receiver);
        setMultiRecipient((txInfo.recipientCount ?? 0) > 1);
        setRecipients(txInfo.recipients ?? []);
        setWarnings(txInfo.warnings ?? []);
        setNativeValue(txInfo.nativeValue ?? '');
        setMemo(txInfo.memo ?? '');
        setSelfTransfer(!!txInfo.selfTransfer);
        setUtxoBreakdown(txInfo.utxoBreakdown);
        setSenderAddress(txInfo.sender);
        setToken(txInfo.token || '');
        setTokenSymbol(txInfo.tokenSymbol);
        setTxData(txInfo.data || '');
        setTronView(txInfo.tron);
        setTronApproved(txInfo.tronApproved);
        // H-2: the fee is computed on-device for every chain and is always
        // shown; a decode that cannot compute it fails below.
        setFee(txInfo.fee);
        if (
          txInfo.amount === 'decodingError' ||
          txInfo.receiver === 'decodingError' ||
          txInfo.sender === 'decodingError'
        ) {
          // Fail closed with a VISIBLE error state — approval is impossible,
          // reject stays reachable. Previously this silently auto-rejected.
          const failMessage =
            txInfo.errorReason === 'tron'
              ? tronRefusalMessage(txInfo.errorDetail)
              : t('home:err_tx_decode');
          displayMessage('error', failMessage);
          if (txInfo.errorReason === 'tron') {
            setDecodeFailReason(failMessage);
          }
          setDecodeFailed(true);
        }
      } catch (error) {
        console.log(error);
        if (!isCurrentDecode()) {
          return; // failure of a superseded payload — never shown or blocked on
        }
        displayMessage('error', t('home:err_tx_decode'));
        setDecodeFailed(true);
      } finally {
        if (isCurrentDecode()) {
          setDecoding(false);
        }
      }
    })();
    return () => {
      // Props changed or unmounted: bumping the token discards whatever this
      // run still has in flight (including its USD rate fetch).
      decodeSeqRef.current += 1;
    };
  }, [props.rawTx, props.chain, props.path, props.receiverHint]);
  const displayMessage = (type: string, content: string) => {
    Toast.show({
      type,
      text1: content,
    });
  };

  // ---- Presentation-only derivations (no re-deriving of signed data) ----
  const displaySymbol = token ? tokenSymbol : blockchainConfig.symbol;

  // Human decode of leftover raw calldata (unknown-token contract executions).
  // Display-only: approval still signs the exact original payload.
  const humanCalldata =
    token && txData && txData !== '0x'
      ? decodeErc20Calldata(txData, token, props.chain)
      : null;

  // Native amount fiat (never for tokens); fee fiat (fees are always native).
  // TRON: a fiat estimate only for a single plain TRX transfer (never for a
  // token, a batch or a cancellation).
  const tronSingleTrx =
    !!tronView &&
    tronView.calls.length === 1 &&
    tronView.calls[0].kind === 'trxTransfer';
  const amountUsd = (() => {
    if (
      token ||
      !sendingAmount ||
      decodeFailed ||
      usdRate <= 0 ||
      (tronView && !tronSingleTrx)
    ) {
      return '';
    }
    const usd = new BigNumber(sendingAmount).multipliedBy(usdRate);
    if (usd.isFinite() && usd.isGreaterThan(0)) {
      return formatUsdAmount(usd.toNumber());
    }
    return '';
  })();
  const feeUsd = (() => {
    if (!fee || decodeFailed || usdRate <= 0) {
      return '';
    }
    const usd = new BigNumber(fee).multipliedBy(usdRate);
    if (usd.isFinite() && usd.isGreaterThan(0)) {
      return formatUsdAmount(usd.toNumber());
    }
    return '';
  })();

  // Plain-language status of the decode, under "Reading this transaction…".
  const progressText = (() => {
    switch (progress?.step) {
      case 'checking_operation':
        return t('home:tx_progress_checking_operation');
      case 'loading_inputs':
        return t('home:tx_progress_loading_inputs');
      case 'verifying_signatures':
        return t('home:tx_progress_verifying_signatures', {
          done: progress.done,
          total: progress.total,
        });
      case 'checking_fee':
        return t('home:tx_progress_checking_fee');
      default:
        return '';
    }
  })();

  // Allowance-granting calls (spend-rights, not a movement of funds). The
  // decode is display-only; the exact original payload is what gets signed.
  const isAllowanceGrant =
    humanCalldata?.kind === 'approve' ||
    humanCalldata?.kind === 'increaseAllowance';
  // Human amount for allowance lines: token symbol/decimals ONLY when the
  // on-device registry confidently knows them (decodeErc20Calldata never
  // guesses decimals — a wrong human amount on a spend-rights grant would be
  // worse than a raw one), otherwise the honest raw base-unit figure.
  const allowanceAmountText = humanCalldata
    ? humanCalldata.amount && humanCalldata.tokenSymbol
      ? `${humanCalldata.amount} ${humanCalldata.tokenSymbol}`
      : t('home:token_base_units', { amount: humanCalldata.amountRaw })
    : '';

  // Plain-language action + recipient presentation
  let actionText = t('home:action_send_amount', {
    amount: sendingAmount,
    symbol: displaySymbol,
  });
  let recipientLabel = selfTransfer
    ? t('home:to_own_wallet')
    : t('home:to_recipient');
  let recipientAddress = receiverAddress;
  // Zcash TEX recipient (matched to its output on this device): say what the
  // address type is and which `t1…` address explorers will show.
  const texNotes = (address: string) => {
    const transparent = recipients.find(
      (r) => r.address === address,
    )?.transparentAddress;
    return transparent
      ? {
          note: t('home:tex_address_note'),
          expandedNote: t('home:tex_address_onchain', {
            address: transparent,
          }),
        }
      : {};
  };
  if (humanCalldata) {
    const known = humanCalldata.amount && humanCalldata.tokenSymbol;
    if (humanCalldata.kind === 'transfer') {
      actionText = known
        ? t('home:action_send_amount', {
            amount: humanCalldata.amount,
            symbol: humanCalldata.tokenSymbol,
          })
        : t('home:action_send_raw_units', { amount: humanCalldata.amountRaw });
    } else if (humanCalldata.kind === 'approve') {
      actionText = humanCalldata.unlimited
        ? t('home:action_approve_unlimited')
        : known
          ? t('home:action_approve_spend', {
              amount: humanCalldata.amount,
              symbol: humanCalldata.tokenSymbol,
            })
          : t('home:action_approve_spend_raw', {
              amount: humanCalldata.amountRaw,
            });
      recipientLabel = t('home:spender');
    } else if (humanCalldata.kind === 'increaseAllowance') {
      actionText = humanCalldata.unlimited
        ? t('home:action_approve_unlimited')
        : known
          ? t('home:action_increase_allowance', {
              amount: humanCalldata.amount,
              symbol: humanCalldata.tokenSymbol,
            })
          : t('home:action_increase_allowance_raw', {
              amount: humanCalldata.amountRaw,
            });
      recipientLabel = t('home:spender');
    } else if (humanCalldata.kind === 'setApprovalForAll') {
      actionText = humanCalldata.approved
        ? t('home:action_approval_for_all')
        : t('home:action_revoke_approval_for_all');
      recipientLabel = t('home:operator');
    } else {
      actionText = known
        ? t('home:action_transfer_from', {
            amount: humanCalldata.amount,
            symbol: humanCalldata.tokenSymbol,
          })
        : t('home:action_transfer_from_raw', {
            amount: humanCalldata.amountRaw,
          });
    }
    recipientAddress = humanCalldata.counterparty;
  } else if (token && txData && txData !== '0x') {
    // Unrecognized contract execution — generic action, raw hex in Advanced.
    actionText = t('home:action_contract_interaction');
  } else if (token && !tokenSymbol) {
    // Token this device does not know (Solana SPL mint): never borrow a
    // symbol from the request — say so and show the raw units.
    actionText = t('home:unknown_token_units', { amount: sendingAmount });
  }
  if (tronView) {
    // TRON: the headline summarizes the WHOLE Op; every call is listed below.
    const only = tronView.calls.length === 1 ? tronView.calls[0] : null;
    if (tronView.isCancellation) {
      actionText = t('home:tron_cancellation', { nonce: tronView.nonce });
    } else if (only && only.symbol !== null && only.kind !== 'trc10Transfer') {
      actionText = t('home:action_send_amount', {
        amount: only.amount,
        symbol: only.symbol,
      });
    } else if (only) {
      actionText = t('home:action_send_raw_units', {
        amount: only.amountBaseUnits,
      });
    } else {
      actionText = t('home:tron_action_multi', {
        count: tronView.calls.length,
      });
    }
  }

  // Solana SPL: the recipient card shows the verified OWNER when the wallet
  // supplied one, otherwise the raw token account with a warning.
  const splOwnerUnverified = warnings.includes('spl_owner_unverified');
  if (!humanCalldata && recipients.length === 1) {
    if (recipients[0].ownerVerified) {
      recipientLabel = t('home:spl_recipient_verified');
    } else if (splOwnerUnverified) {
      recipientLabel = t('home:token_account');
    }
  }
  // Unknown token, but only where an amount is shown in raw units: an ERC-20
  // call on a contract this device does not list, or an unlisted SPL mint.
  const showUnverifiedToken =
    warnings.includes('unknown_token') &&
    (!!humanCalldata || (!txData && !!token));
  // KAS-4: every non-change destination is listed, not only the first.
  const listAllRecipients =
    !tronView && !humanCalldata && recipients.length > 1;
  const contractCallWithValue =
    warnings.includes('contract_call_with_value') && !!nativeValue;
  // A token transfer (EVM token contract or Solana mint) always shows the
  // token address in the main view.
  // (TRON lists every call's token contract in TronOpDetails.)
  const showTokenAddress = !tronView && !!token && (!!humanCalldata || !txData);

  const hasAdvancedContent =
    !!senderAddress || (!!txData && txData !== '0x') || !!token;

  return (
    <>
      <ScrollView
        style={[Layout.fill, Layout.fullWidth]}
        contentContainerStyle={[
          Layout.alignItemsCenter,
          Gutters.tinyHPadding,
          { paddingTop: 20, paddingBottom: 20 },
        ]}
        showsVerticalScrollIndicator={true}
      >
        <RequestHeader
          title={t('home:transaction_request')}
          identity={senderAddress || undefined}
          chain={props.chain}
        />
        {decodeFailed ? (
          <RiskBanner
            severity="critical"
            title={t('home:tx_decode_failed_title')}
            messages={
              decodeFailReason
                ? [decodeFailReason, t('home:tx_decode_failed_desc')]
                : [t('home:tx_decode_failed_desc')]
            }
          />
        ) : decoding ? (
          // Nothing has been decoded from the CURRENT payload yet, so there is
          // nothing to show: the value blocks below stay unmounted rather than
          // render blanks (or, before the reset above, the previous payload).
          <View style={[Layout.alignItemsCenter, Gutters.regularTMargin]}>
            <ActivityIndicator size="large" color={Colors.textGray400} />
            <Text
              style={[
                Fonts.textSmall,
                Fonts.textCenter,
                { color: Colors.textGray400, marginTop: 8 },
              ]}
            >
              {t('home:tx_decoding')}
            </Text>
            {progressText ? (
              <Text
                style={[
                  Fonts.textTinyTiny,
                  Fonts.textCenter,
                  { color: Colors.textGray400, marginTop: 4 },
                ]}
              >
                {progressText}
              </Text>
            ) : null}
          </View>
        ) : (
          <>
            {isAllowanceGrant && humanCalldata?.unlimited ? (
              <RiskBanner
                severity="high"
                title={t('home:vault_sim_warn_UNLIMITED_APPROVAL')}
                messages={[
                  t('home:risk_unlimited_spender', {
                    spender: truncateAddress(humanCalldata.counterparty),
                  }),
                ]}
              />
            ) : null}
            {isAllowanceGrant && humanCalldata && !humanCalldata.unlimited ? (
              <RiskBanner
                severity="info"
                title={
                  humanCalldata.amountRaw === '0'
                    ? t('home:risk_revoked_approval', {
                        spender: truncateAddress(humanCalldata.counterparty),
                      })
                    : t('home:risk_bounded_approval', {
                        spender: truncateAddress(humanCalldata.counterparty),
                        amount: allowanceAmountText,
                      })
                }
              />
            ) : null}
            {humanCalldata?.kind === 'setApprovalForAll' &&
            humanCalldata.approved ? (
              <RiskBanner
                severity="high"
                title={t('home:risk_approval_for_all')}
                messages={[
                  t('home:risk_approval_for_all_operator', {
                    operator: truncateAddress(humanCalldata.counterparty),
                  }),
                ]}
              />
            ) : null}
            {contractCallWithValue ? (
              <RiskBanner
                severity="high"
                title={t('home:risk_contract_call_value_title', {
                  amount: nativeValue,
                  symbol: blockchainConfig.symbol,
                })}
                messages={[t('home:risk_contract_call_value_desc')]}
              />
            ) : null}
            {!humanCalldata && token && txData && txData !== '0x' ? (
              <RiskBanner
                severity={contractCallWithValue ? 'high' : 'info'}
                title={t('home:risk_unreadable_contract_call')}
              />
            ) : null}
            {showUnverifiedToken ? (
              <RiskBanner
                severity="high"
                title={t('home:risk_unverified_token_title')}
                messages={[t('home:risk_unverified_token_desc')]}
              />
            ) : null}
            {splOwnerUnverified ? (
              <RiskBanner
                severity="high"
                title={t('home:risk_spl_owner_unverified_title')}
                messages={[t('home:risk_spl_owner_unverified_desc')]}
              />
            ) : null}
            <ActionCard
              action={actionText}
              fiat={
                amountUsd !== ''
                  ? t('home:approx_usd', { usd: amountUsd })
                  : usdRateLoading &&
                      !token &&
                      sendingAmount &&
                      // TRON: only a single plain TRX transfer ever gets a
                      // fiat estimate, so nothing else waits for one
                      (!tronView || tronSingleTrx)
                    ? t('home:usd_rate_loading')
                    : undefined
              }
              decodedOnDevice={true}
            />
            {listAllRecipients ? (
              <>
                <Text
                  style={[
                    Fonts.textSmall,
                    { color: Colors.error, marginBottom: 8 },
                  ]}
                >
                  {t('home:warn_multi_recipient_listed', {
                    count: recipients.length,
                  })}
                </Text>
                {recipients.map((recipient, index) => (
                  <RecipientCard
                    key={`${recipient.address}-${index}`}
                    label={t('home:recipient_n', {
                      amount: recipient.amount,
                      symbol: token
                        ? tokenSymbol || t('home:vault_sign_unknown_token')
                        : blockchainConfig.symbol,
                    })}
                    address={recipient.address}
                    {...texNotes(recipient.address)}
                  />
                ))}
              </>
            ) : tronView ? (
              <TronOpDetails view={tronView} />
            ) : recipientAddress ? (
              <RecipientCard
                label={recipientLabel}
                address={recipientAddress}
                {...texNotes(recipientAddress)}
              />
            ) : null}
            {!tronView && multiRecipient && !listAllRecipients ? (
              <Text
                style={[
                  Fonts.textSmall,
                  { color: Colors.error, marginBottom: 8 },
                ]}
              >
                {t('home:warn_multi_recipient')}
              </Text>
            ) : null}
            {showTokenAddress ? (
              <View style={[styles.mainBlock, Layout.fullWidth]}>
                <Text
                  style={[Fonts.textTinyTiny, { color: Colors.textGray400 }]}
                >
                  {blockchainConfig.chainType === 'sol'
                    ? t('home:vault_sign_token_mint')
                    : t('home:token_contract')}
                </Text>
                <Text
                  style={[Fonts.textTinyTiny, styles.mono]}
                  selectable={true}
                >
                  {token}
                </Text>
              </View>
            ) : null}
            {memo ? (
              <View style={[styles.mainBlock, Layout.fullWidth]}>
                <Text
                  style={[Fonts.textTinyTiny, { color: Colors.textGray400 }]}
                >
                  {t('home:vault_sign_memo')}
                </Text>
                <Text style={[Fonts.textTiny]} selectable={true}>
                  {memo}
                </Text>
              </View>
            ) : null}
            {!tronView && fee ? (
              <FeeRow
                label={t('home:network_fee')}
                fee={fee}
                symbol={blockchainConfig.symbol}
                fiat={
                  feeUsd !== ''
                    ? t('home:approx_usd', { usd: feeUsd })
                    : usdRateLoading
                      ? t('home:usd_rate_loading')
                      : undefined
                }
              />
            ) : null}
            {hasAdvancedContent ? (
              <AdvancedSection>
                {senderAddress ? (
                  <View style={styles.advancedBlock}>
                    <Text
                      style={[
                        Fonts.textTinyTiny,
                        { color: Colors.textGray400 },
                      ]}
                    >
                      {t('home:from_sender')}
                    </Text>
                    <Text
                      style={[Fonts.textTinyTiny, styles.mono]}
                      selectable={true}
                    >
                      {senderAddress}
                    </Text>
                  </View>
                ) : null}
                {utxoBreakdown ? (
                  <View style={styles.advancedBlock}>
                    <Text
                      style={[
                        Fonts.textTinyTiny,
                        { color: Colors.textGray400, marginBottom: 4 },
                      ]}
                    >
                      {t('home:utxo_inputs_outputs')}
                    </Text>
                    {[
                      {
                        label: t('home:utxo_spending_inputs', {
                          inputs: utxoBreakdown.inputCount,
                        }),
                        value: utxoBreakdown.inputTotal,
                      },
                      {
                        label: selfTransfer
                          ? t('home:utxo_sending_own_wallet')
                          : t('home:utxo_sending'),
                        value: utxoBreakdown.sent,
                      },
                      {
                        label: t('home:utxo_change_same_address'),
                        value: utxoBreakdown.change,
                      },
                      {
                        label: t('home:network_fee'),
                        value: utxoBreakdown.fee,
                      },
                    ].map((row) => (
                      <View key={row.label} style={styles.breakdownRow}>
                        <Text
                          style={[
                            Fonts.textTiny,
                            styles.breakdownLabel,
                            { color: Colors.textGray400 },
                          ]}
                        >
                          {row.label}
                        </Text>
                        <Text
                          style={[
                            Fonts.textTiny,
                            Fonts.textBold,
                            styles.tabular,
                          ]}
                        >
                          {row.value} {blockchainConfig.symbol}
                        </Text>
                      </View>
                    ))}
                    <Text
                      style={[
                        Fonts.textTinyTiny,
                        { color: Colors.textGray400, marginTop: 6 },
                      ]}
                    >
                      {t('home:utxo_change_explainer', {
                        inputs: utxoBreakdown.inputCount,
                      })}
                    </Text>
                  </View>
                ) : null}
                {token ? (
                  <View style={styles.advancedBlock}>
                    <Text
                      style={[
                        Fonts.textTinyTiny,
                        { color: Colors.textGray400 },
                      ]}
                    >
                      {t('home:token_contract')}
                    </Text>
                    <Text
                      style={[Fonts.textTinyTiny, styles.mono]}
                      selectable={true}
                    >
                      {token}
                    </Text>
                  </View>
                ) : null}
                {txData && txData !== '0x' ? (
                  <View style={styles.advancedBlock}>
                    <Text
                      style={[
                        Fonts.textTinyTiny,
                        { color: Colors.textGray400 },
                      ]}
                    >
                      {t('home:tx_data')}
                    </Text>
                    <View
                      style={[
                        styles.rawDataBox,
                        {
                          backgroundColor: Colors.inputBackground,
                          borderColor: Colors.border,
                        },
                      ]}
                    >
                      <ScrollView
                        style={styles.rawDataScroll}
                        showsVerticalScrollIndicator={true}
                        nestedScrollEnabled={true}
                      >
                        <Text
                          style={[
                            Fonts.textTinyTiny,
                            styles.mono,
                            styles.rawDataText,
                            { color: Colors.textGray800 },
                          ]}
                          selectable={true}
                        >
                          {txData}
                        </Text>
                      </ScrollView>
                    </View>
                  </View>
                ) : null}
              </AdvancedSection>
            ) : null}
          </>
        )}
      </ScrollView>
      <View
        style={[
          Layout.selfStretch,
          Layout.justifyContentEnd,
          Gutters.tinyHMargin,
        ]}
      >
        {!decodeFailed && (
          <SlideToApprove
            label={t('home:slide_to_approve')}
            // While decoding there is no amount/recipient to announce — and
            // nothing may be approved either, hence disabled below.
            accessibilityLabel={
              decoding
                ? t('home:tx_decoding')
                : tronView
                  ? // TRON: the headline summarizes the WHOLE Op (every
                    // call, raw units for unknown tokens) — never the first
                    // call's amount with the native symbol.
                    t('home:a11y_approve_action', { action: actionText })
                  : t('home:a11y_approve_send', {
                      amount: sendingAmount,
                      symbol: displaySymbol,
                      recipient: recipientAddress,
                    })
            }
            style={[Gutters.regularBMargin, Gutters.smallTMargin]}
            disabled={decoding || authenticationOpen || props.activityStatus}
            loading={decoding || authenticationOpen || props.activityStatus}
            onComplete={() => openAuthentication()}
          />
        )}
        <TouchableOpacity
          accessibilityRole="button"
          accessibilityLabel={t('home:a11y_reject')}
          disabled={authenticationOpen || props.activityStatus}
          onPress={() => reject()}
          hitSlop={{ top: 12, bottom: 12, left: 24, right: 24 }}
        >
          <Text
            style={[
              Fonts.textSmall,
              Fonts.textPrimary,
              Gutters.regularBMargin,
              Fonts.textCenter,
            ]}
          >
            {t('home:reject')}
          </Text>
        </TouchableOpacity>
      </View>
      {authenticationOpen && (
        <Authentication
          actionStatus={handleAuthenticationOpen}
          type="tx"
          biomatricsAllowed={true}
        />
      )}
    </>
  );
};

const styles = StyleSheet.create({
  mono: {
    fontFamily: MONOSPACE_FONT,
  },
  mainBlock: {
    marginBottom: 8,
    paddingHorizontal: 4,
  },
  breakdownRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    paddingVertical: 3,
  },
  tabular: {
    fontVariant: ['tabular-nums'],
  },
  breakdownLabel: {
    flexShrink: 1,
    marginRight: 12,
  },
  advancedBlock: {
    marginBottom: 8,
  },
  rawDataBox: {
    borderRadius: 8,
    padding: 10,
    marginTop: 4,
    borderWidth: 1,
    maxHeight: 100,
  },
  rawDataScroll: {
    flex: 1,
  },
  rawDataText: {
    lineHeight: 16,
  },
});

export default TransactionRequest;
