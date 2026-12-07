/**
 * Chain pickers: TRON / TRON Nile are offered only once their vault
 * contracts are live. Before that nothing about them can be derived, synced
 * or signed, so they are not listed at all.
 */
import fs from 'fs';
import path from 'path';

import { blockchains } from '@storage/blockchains';
import {
  isChainSelectable,
  selectableChainKeys,
} from '../../src/lib/chainList';
import { isTronChainLive } from '../../src/lib/tron';

const SRC = path.join(__dirname, '..', '..', 'src');
const walk = (dir: string): string[] =>
  fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) return walk(full);
    return /\.tsx$/.test(entry.name) ? [full] : [];
  });

describe('selectable chains', () => {
  it('TRON is not live in this build, so no picker lists it', () => {
    expect(isTronChainLive('tron')).toBe(false);
    expect(isTronChainLive('tronNile')).toBe(false);
    const keys = selectableChainKeys();
    expect(keys).not.toContain('tron');
    expect(keys).not.toContain('tronNile');
    expect(isChainSelectable('tron')).toBe(false);
    // every other registered chain is still offered, in registry order
    expect(keys).toEqual(
      Object.keys(blockchains).filter((k) => k !== 'tron' && k !== 'tronNile'),
    );
  });

  it('lists a TRON chain as soon as it is live (each network on its own)', () => {
    const all = selectableChainKeys(() => true);
    expect(all).toEqual(Object.keys(blockchains));
    const nileOnly = selectableChainKeys((chain) => chain === 'tronNile');
    expect(nileOnly).toContain('tronNile');
    expect(nileOnly).not.toContain('tron');
  });

  it('an unknown chain is never selectable', () => {
    expect(isChainSelectable('nope')).toBe(false);
  });

  it('no screen builds its chain list straight from the registry', () => {
    const offenders = walk(SRC).filter((file) =>
      /Object\.(keys|entries|values)\(blockchains\)/.test(
        fs.readFileSync(file, 'utf8'),
      ),
    );
    expect(offenders.map((f) => path.relative(SRC, f))).toEqual([]);
  });

  it('every chain picker uses the selectable list', () => {
    for (const file of [
      'components/Receive/Receive.tsx',
      'components/AddressDetails/AddressDetails.tsx',
      'components/SettingsSection/SettingsSection.tsx',
      'components/SSPKeyDetails/SSKeyDetails.tsx',
    ]) {
      expect(fs.readFileSync(path.join(SRC, file), 'utf8')).toMatch(
        /selectableChainKeys\(\)\.map\(/,
      );
    }
  });
});
