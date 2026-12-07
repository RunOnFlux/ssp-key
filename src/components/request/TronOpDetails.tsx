import React, { useEffect, useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { useTranslation } from 'react-i18next';
import { useTheme } from '../../hooks';
import { MONOSPACE_FONT } from '../../lib/typography';
import {
  pruneTronCosignedOps,
  tronCosignedOpChainView,
  tronHttpClient,
  tronOutstandingOpWarning,
  type TronCallView,
  type TronOpView,
} from '../../lib/tron';
import { Card } from '../ui';
import RiskBanner from './RiskBanner';

const EDGE = 6;

/**
 * A full TRON address with its MIDDLE highlighted (TRON_SSP_CONTRACT.md §5.8):
 * address-poisoning lookalikes copy the first and last characters, so the
 * characters in between are the ones to compare. Never truncated.
 */
export const TronAddressText = ({ address }: { address: string }) => {
  const { Colors, Fonts } = useTheme();
  const start = address.slice(0, EDGE);
  const middle = address.slice(EDGE, Math.max(EDGE, address.length - EDGE));
  const end = address.length > EDGE ? address.slice(-EDGE) : '';
  return (
    <Text style={[Fonts.textTiny, styles.mono]} selectable={true}>
      <Text style={{ color: Colors.textGray400 }}>{start}</Text>
      <Text
        style={[
          Fonts.textBold,
          {
            color: Colors.textGray800,
            backgroundColor: Colors.circleButtonBackground,
          },
        ]}
      >
        {middle}
      </Text>
      <Text style={{ color: Colors.textGray400 }}>{end}</Text>
    </Text>
  );
};

function callTitle(
  c: TronCallView,
  t: ReturnType<typeof useTranslation>['t'],
): string {
  switch (c.kind) {
    case 'trxTransfer':
    case 'trc20Transfer':
    case 'trc10Transfer':
      return t('home:tron_call_send');
    case 'approve':
      return t('home:tron_call_approve');
    case 'selfCall':
      return t('home:tron_call_self', { action: c.action ?? '' });
    default:
      return t('home:tron_call_unknown');
  }
}

function callAmount(
  c: TronCallView,
  t: ReturnType<typeof useTranslation>['t'],
): string | null {
  if (c.kind === 'selfCall') return null;
  if (c.kind === 'approve' && c.unlimited) return t('home:tron_unlimited');
  if (c.kind === 'trc10Transfer') {
    return t('home:tron_amount_trc10', {
      amount: c.amountBaseUnits,
      id: c.token ?? '',
    });
  }
  if (c.symbol === null) {
    return t('home:tron_amount_unknown_token', { amount: c.amountBaseUnits });
  }
  return `${c.amount} ${c.symbol}`;
}

/**
 * Calls whose kind is dangerous by itself: approve (lets another account
 * spend), unknown contract code, and the Stake 2.0 self-calls (freeze,
 * delegate, vote, …). SSP Key's policies refuse all of them today; if one
 * ever reaches an approval screen it is shown under a critical banner.
 */
export function tronRiskyCalls(view: TronOpView): TronCallView[] {
  return view.calls.filter(
    (c) =>
      c.kind === 'approve' ||
      c.kind === 'unknown' ||
      (c.kind === 'selfCall' && c.action !== 'invalidateNonces'),
  );
}

function riskyCallText(
  c: TronCallView,
  t: ReturnType<typeof useTranslation>['t'],
): string {
  const index = String(c.index + 1);
  if (c.kind === 'approve') return t('home:tron_risky_call_approve', { index });
  if (c.kind === 'unknown') return t('home:tron_risky_call_unknown', { index });
  return t('home:tron_risky_call_staking', { index, action: c.action ?? '' });
}

/**
 * Every call of a decoded TRON Op, its network fee, deadline and (self-pay)
 * the paying account — the values come ONLY from the on-device
 * decodeOpForDisplay result (lib/tron.ts), never from relay text.
 */
const TronOpDetails = ({
  view,
  enterprise = false,
}: {
  view: TronOpView;
  /**
   * An enterprise vault proposal (VaultSignRequest): this device only adds
   * its signature — it never submits or pays, whatever the Op's fee is.
   */
  enterprise?: boolean;
}) => {
  const { t } = useTranslation(['home']);
  const { Colors, Fonts } = useTheme();
  const label = [Fonts.textTinyTiny, { color: Colors.textGray400 }];
  const warnings = [...new Set(view.warnings)];
  const risky = tronRiskyCalls(view);
  // CHN-9: an earlier payment of this vault this device co-signed may still
  // execute under another nonce. The record is shown at once and re-checked
  // against this device's TRON node (a confirmed payment drops it); signing
  // re-checks it again and fails closed.
  const [outstanding, setOutstanding] = useState(() =>
    tronOutstandingOpWarning(view),
  );
  useEffect(() => {
    let cancelled = false;
    const initial = tronOutstandingOpWarning(view);
    setOutstanding(initial);
    if (initial?.kind !== 'pending') return undefined;
    Promise.resolve()
      .then(() =>
        pruneTronCosignedOps({
          chain: view.chain,
          vault: view.vault,
          exceptNonce: view.nonce,
          ...tronCosignedOpChainView(view.chain, tronHttpClient(view.chain)),
        }),
      )
      .then(() => {
        if (!cancelled) setOutstanding(tronOutstandingOpWarning(view));
      })
      .catch(() => {
        // lookup failed: keep the warning (signing fails closed anyway)
      });
    return () => {
      cancelled = true;
    };
  }, [view.chain, view.vault, view.nonce]);
  return (
    <>
      {outstanding ? (
        <RiskBanner
          severity="critical"
          title={t('home:tron_refused_pending_title')}
          messages={[
            outstanding.kind === 'pending'
              ? t('home:tron_refused_pending_desc', {
                  deadline: new Date(
                    outstanding.deadline * 1000,
                  ).toLocaleString(),
                })
              : t('home:tron_refused_unreadable_desc'),
          ]}
        />
      ) : null}
      {risky.length > 0 ? (
        <RiskBanner
          severity="critical"
          title={t('home:tron_risky_calls_title')}
          messages={risky.map((c) => riskyCallText(c, t))}
        />
      ) : null}
      {warnings.length > 0 ? (
        <RiskBanner
          severity="high"
          title={t('home:tron_warnings_title')}
          messages={warnings.map((w) =>
            t(`home:tron_warning_${w}`, { defaultValue: w }),
          )}
        />
      ) : null}
      {view.selfPay &&
      view.selfPayAccount &&
      !view.selfPayAccount.sufficient ? (
        <RiskBanner
          severity="critical"
          title={t('home:tron_self_pay_fund_title')}
          messages={[
            t('home:tron_self_pay_fund_desc', {
              minimum: view.selfPayAccount.minimum,
              address: view.selfPayAccount.address,
            }),
          ]}
        />
      ) : null}
      {enterprise && view.isCancellation ? (
        <Card style={styles.card}>
          <Text style={[Fonts.textSmall, Fonts.textBold, styles.row]}>
            {t('home:tron_enterprise_cancellation', { nonce: view.nonce })}
          </Text>
          <Text style={label}>
            {t('home:tron_enterprise_cancellation_desc', {
              nonce: view.nonce,
            })}
          </Text>
        </Card>
      ) : null}
      {view.calls.map((c) => {
        const amount = callAmount(c, t);
        return (
          <Card key={c.index} style={styles.card}>
            <Text style={[Fonts.textTiny, Fonts.textBold, styles.row]}>
              {callTitle(c, t)}
              {amount ? `: ${amount}` : ''}
            </Text>
            {c.detail ? (
              <Text
                style={[Fonts.textTiny, styles.mono, styles.row]}
                selectable={true}
              >
                {c.detail}
              </Text>
            ) : null}
            <Text style={label}>
              {c.kind === 'approve'
                ? t('home:spender')
                : c.kind === 'unknown' || c.kind === 'selfCall'
                  ? t('home:tron_contract')
                  : t('home:to_recipient')}
            </Text>
            <TronAddressText address={c.to} />
            {c.token && c.kind !== 'trc10Transfer' ? (
              <>
                <Text style={[label, styles.gap]}>
                  {t('home:tron_token_contract')}
                </Text>
                <TronAddressText address={c.token} />
              </>
            ) : null}
            {c.data ? (
              <>
                <Text style={[label, styles.gap]}>
                  {t('home:tron_calldata')}
                </Text>
                <Text
                  style={[Fonts.textTinyTiny, styles.mono]}
                  selectable={true}
                >
                  {c.data}
                </Text>
              </>
            ) : null}
          </Card>
        );
      })}
      <Card style={styles.card}>
        {view.fee.kind === 'none' && enterprise ? (
          <>
            <Text style={[Fonts.textTiny, Fonts.textBold]}>
              {t('home:tron_fee_none_enterprise')}
            </Text>
            <Text style={[label, styles.gap]}>
              {t('home:tron_fee_none_enterprise_desc')}
            </Text>
          </>
        ) : view.fee.kind === 'none' ? (
          <>
            <Text style={[Fonts.textTiny, Fonts.textBold]}>
              {t('home:tron_fee_self_pay')}
            </Text>
            {view.selfPayAccount ? (
              <>
                <Text style={[label, styles.gap]}>
                  {t('home:tron_self_pay_account')}
                </Text>
                <TronAddressText address={view.selfPayAccount.address} />
                <Text style={[Fonts.textTinyTiny, styles.gap]}>
                  {view.selfPayAccount.balance === null
                    ? t('home:tron_self_pay_balance_unknown')
                    : t('home:tron_self_pay_balance', {
                        balance: view.selfPayAccount.balance,
                        minimum: view.selfPayAccount.minimum,
                      })}
                </Text>
                <Text style={[Fonts.textTinyTiny, styles.gap]}>
                  {t('home:tron_self_pay_max_cost', {
                    max: view.selfPayAccount.maxFee,
                    maxWithDeploy: view.selfPayAccount.maxFeeWithDeploy,
                  })}
                </Text>
              </>
            ) : null}
          </>
        ) : (
          <>
            <View style={styles.feeRow}>
              <Text style={[Fonts.textTiny, { color: Colors.textGray400 }]}>
                {t('home:tron_fee_sponsored')}
              </Text>
              <Text style={[Fonts.textTiny, Fonts.textBold, styles.tabular]}>
                {view.fee.symbol === null
                  ? t('home:tron_amount_unknown_token', {
                      amount: view.fee.amountBaseUnits,
                    })
                  : `${view.fee.amount} ${view.fee.symbol}`}
              </Text>
            </View>
            <Text style={[label, styles.gap]}>
              {t('home:tron_fee_sponsored_desc')}
            </Text>
          </>
        )}
        <View style={[styles.feeRow, styles.gap]}>
          <Text style={label}>{t('home:tron_deadline')}</Text>
          <Text style={[Fonts.textTinyTiny, styles.tabular]}>
            {new Date(view.deadline * 1000).toLocaleString()}
          </Text>
        </View>
        <View style={styles.feeRow}>
          <Text style={label}>{t('home:tron_nonce')}</Text>
          <Text style={[Fonts.textTinyTiny, styles.tabular]}>{view.nonce}</Text>
        </View>
      </Card>
    </>
  );
};

const styles = StyleSheet.create({
  card: {
    // Screen owns the side gutter — see ActionCard.
    alignSelf: 'stretch',
    marginBottom: 12,
  },
  row: {
    marginBottom: 6,
  },
  gap: {
    marginTop: 6,
  },
  feeRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  mono: {
    fontFamily: MONOSPACE_FONT,
  },
  tabular: {
    fontVariant: ['tabular-nums'],
  },
});

export default TronOpDetails;
