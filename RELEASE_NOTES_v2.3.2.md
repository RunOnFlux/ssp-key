# SSP Key v2.3.2

_Release date: 21 December 2026_

A Flux vault transaction with 369 inputs kept SSP Key on a frozen screen for minutes while it signed. In our tests it now takes about a second. SSP Key was deriving the same signing key again for every input; it now derives it once per vault address, and the signatures are identical to before.

The Zcash library is updated for the 17 December network upgrade (NU8). Version 2.3.1 already co-signs ZEC transactions made after the upgrade; to send ZEC, update SSP Wallet to 2.3.1.

## Translations

- The French app was mostly English, because only two of its sections were loaded. All of it is French now.
- Transaction history stayed in English in every language. It now follows the language you picked.
- Danish and Turkish are new, and community translations were updated.

## Android builds

WalletScrutiny rebuilt SSP Key 2.3.1 from source and found one difference from our APK: the IP address of the machine that built it, which the React Native build writes into the app's resources. The value is now pinned to `localhost`, so a rebuild from the `v2.3.2` tag should match the published APK.
