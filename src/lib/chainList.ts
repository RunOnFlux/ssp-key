import { blockchains } from '@storage/blockchains';
import type { cryptos } from '../types';
import { isTronChainLive } from './tron';

/**
 * Whether a chain may be offered in a chain picker. TRON chains are offered
 * only once their vault contracts are live (the SDK pins the network's
 * deployment): before that no TRON address can be derived, nothing can be
 * synced or signed, and the chain would only show as "not synced".
 */
export function isChainSelectable(
  chain: string,
  isTronLive: (chain: string) => boolean = isTronChainLive,
): boolean {
  const config = blockchains[chain as keyof cryptos] as
    | { chainType?: string }
    | undefined;
  if (!config) {
    return false;
  }
  return config.chainType !== 'tron' || isTronLive(chain);
}

/** The chains a picker lists, in registry order. */
export function selectableChainKeys(
  isTronLive: (chain: string) => boolean = isTronChainLive,
): Array<keyof cryptos> {
  return (Object.keys(blockchains) as Array<keyof cryptos>).filter((chain) =>
    isChainSelectable(chain, isTronLive),
  );
}
