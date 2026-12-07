import React, { useEffect, useMemo, useState } from 'react';
import { View, Text, TouchableOpacity, Modal, ScrollView } from 'react-native';
import { Picker } from '@react-native-picker/picker';
import { Eye, EyeOff } from 'lucide-react-native';
import { useTranslation } from 'react-i18next';
import { useTheme } from '../../hooks';
import { MONOSPACE_FONT } from '../../lib/typography';
import * as Keychain from '../../lib/keychain';
import {
  generateAddressKeypair,
  generateMultisigAddress,
} from '../../lib/wallet';
import { useAppSelector } from '../../hooks';
import { cryptos } from '../../types';
import BlurOverlay, { useAppPrivacyCover } from '../../BlurOverlay';

import { blockchains } from '@storage/blockchains';
import { isChainSelectable, selectableChainKeys } from '../../lib/chainList';

import * as CryptoJS from 'crypto-js';

const AddressDetails = (props: { actionStatus: (status: boolean) => void }) => {
  const { identityChain } = useAppSelector((state) => state.ssp);
  const [isMainModalOpen, setIsMainModalOpen] = useState(true);
  const [isChainSelectOpen, setIsChainSelectOpen] = useState(false);
  const [selectedChain, setSelectedChain] =
    useState<keyof cryptos>(identityChain);
  const [selectedWallet, setSelectedWallet] = useState('0');
  const selectedPath = useMemo(() => '0-' + selectedWallet, [selectedWallet]);
  const [decryptedRedeemScript, setDecryptedRedeemScript] = useState('');
  const [decryptedWitnessScript, setDecryptedWitnessScript] = useState('');
  const [decryptedPrivateKey, setDecryptedPrivateKey] = useState('');
  const [address, setAddress] = useState('');
  const [redeemScriptVisible, setRedeemScriptVisible] = useState(false);
  const [witnessScriptVisible, setWitnessScriptVisible] = useState(false);
  const [privateKeyVisible, setPrivateKeyVisible] = useState(false);
  const { t } = useTranslation(['home', 'common']);
  const { Fonts, Gutters, Layout, Colors, Common } = useTheme();
  const { xprivKey, xpubKey, xpubWallet } = useAppSelector(
    (state) => state[selectedChain],
  );
  const blockchainConfig = blockchains[selectedChain];
  // KEY-9: never render the revealed private key while the app is inactive /
  // in the background (app-switcher snapshots).
  const isCovered = useAppPrivacyCover();
  const showPrivateKey = privateKeyVisible && !isCovered;

  const generateAddressDetails = (
    chain: keyof cryptos,
    path: string,
    decryptedXpubWallet: string,
    decryptedXpubKey: string,
  ) => {
    const splittedDerPath = path.split('-');
    const typeIndex = Number(splittedDerPath[0]) as 0 | 1;
    const addressIndex = Number(splittedDerPath[1]);
    const addrInfo = generateMultisigAddress(
      decryptedXpubWallet,
      decryptedXpubKey,
      typeIndex,
      addressIndex,
      chain,
    );
    const addrDetails = {
      address: addrInfo.address,
      redeemScript: addrInfo.redeemScript,
      witnessScript: addrInfo.witnessScript,
    };
    return addrDetails;
  };

  useEffect(() => {
    Keychain.getGenericPassword({
      service: 'enc_key',
    })
      .then(async (idData) => {
        // clean up password from encrypted storage
        const passwordData = await Keychain.getGenericPassword({
          service: 'sspkey_pw',
        });
        if (!passwordData || !idData) {
          throw new Error('Unable to decrypt stored data');
        }
        // decrypt passwordData.password with idData.password
        const password = CryptoJS.AES.decrypt(
          passwordData.password,
          idData.password,
        );
        const passwordDecrypted = password.toString(CryptoJS.enc.Utf8);

        const pwForEncryption = idData.password + passwordDecrypted;
        const xpk = CryptoJS.AES.decrypt(xprivKey, pwForEncryption);
        const xprivKeyDecrypted = xpk.toString(CryptoJS.enc.Utf8);
        const xpubk = CryptoJS.AES.decrypt(xpubKey, pwForEncryption);
        const xpubKeyDecrypted = xpubk.toString(CryptoJS.enc.Utf8);
        const xpubw = CryptoJS.AES.decrypt(xpubWallet, pwForEncryption);
        const xpubKeyWalletDecrypted = xpubw.toString(CryptoJS.enc.Utf8);

        const splittedDerPath = selectedPath.split('-');
        const typeIndex = Number(splittedDerPath[0]) as 0 | 1;
        const addressIndex = Number(splittedDerPath[1]);

        const keyPair = generateAddressKeypair(
          xprivKeyDecrypted,
          typeIndex,
          addressIndex,
          selectedChain,
        );
        const privateKey = keyPair.privKey;
        setDecryptedPrivateKey(privateKey);

        const addressDetails = generateAddressDetails(
          selectedChain,
          selectedPath,
          xpubKeyWalletDecrypted,
          xpubKeyDecrypted,
        );
        setDecryptedRedeemScript(addressDetails.redeemScript ?? '');
        setDecryptedWitnessScript(addressDetails.witnessScript ?? '');
        setAddress(addressDetails.address);
      })
      .catch((error) => {
        console.log(error);
        // TRON before its contracts are live: there is nothing to sync yet
        const unavailable = !isChainSelectable(selectedChain)
          ? t('home:err_tron_not_live')
          : t('home:chain_not_synced_scan');
        setDecryptedRedeemScript(unavailable);
        setDecryptedWitnessScript(unavailable);
        setAddress(unavailable);
        setDecryptedPrivateKey(unavailable);
      });
  }, [selectedPath, selectedChain]);

  const close = () => {
    console.log('Close');
    setPrivateKeyVisible(false);
    setRedeemScriptVisible(false);
    setWitnessScriptVisible(false);
    setDecryptedPrivateKey('');
    setDecryptedRedeemScript('');
    setDecryptedWitnessScript('');
    props.actionStatus(false);
  };

  const openChainSelect = () => {
    console.log('Open chain select');
    setIsMainModalOpen(false);
    setTimeout(() => {
      setIsChainSelectOpen(true);
    });
  };

  const closeChainSelect = () => {
    console.log('Close chain select');
    setIsChainSelectOpen(false);
    setTimeout(() => {
      setIsMainModalOpen(true);
    });
  };

  return (
    <>
      <Modal
        animationType="fade"
        transparent={true}
        visible={isMainModalOpen}
        onRequestClose={() => close()}
      >
        <BlurOverlay />
        <ScrollView
          keyboardShouldPersistTaps="always"
          style={[Layout.fill, Common.modalBackdrop]}
          contentInset={{ bottom: 80 }}
          contentContainerStyle={[
            Gutters.smallBPadding,
            Layout.scrollSpaceBetween,
          ]}
        >
          <View style={[Layout.fill, Common.modalView]}>
            <Text style={[Fonts.titleSmall, Fonts.textCenter]}>
              {t('home:chain_addr_details', {
                symbol: blockchainConfig.symbol,
              })}
            </Text>
            <View style={[Gutters.regularTMargin, Layout.colCenter]}>
              <Text style={[Fonts.textBold, Fonts.textSmall, Fonts.textCenter]}>
                {t('home:selected_chain_wallet')}:
              </Text>
              <Text
                selectable={true}
                style={[Fonts.textTiny, Fonts.textCenter, Gutters.smallMargin]}
              >
                {blockchainConfig.name} - {t('common:wallet')}{' '}
                {+selectedWallet + 1}
              </Text>
              <TouchableOpacity
                style={[
                  Common.button.outlineRounded,
                  Common.button.secondaryButton,
                ]}
                onPress={() => openChainSelect()}
              >
                <Text
                  style={[
                    Fonts.textSmall,
                    Fonts.textPrimary,
                    Gutters.regularHPadding,
                  ]}
                >
                  {t('home:select_chain')}
                </Text>
              </TouchableOpacity>
            </View>
            <View
              style={[
                Layout.fill,
                Layout.relative,
                Layout.fullWidth,
                Layout.alignItemsCenter,
                Gutters.regularTMargin,
              ]}
            >
              <View>
                <Text
                  style={[
                    Fonts.textBold,
                    Fonts.textSmall,
                    Fonts.textCenter,
                    Gutters.tinyBMargin,
                  ]}
                >
                  {t('home:wallet_address')}:
                </Text>
                <Text
                  style={[
                    Fonts.textTinyTiny,
                    Fonts.textLight,
                    Fonts.textJustify,
                  ]}
                >
                  {t('home:wallet_address_desc')}
                </Text>
                <Text
                  selectable={true}
                  style={[
                    Fonts.textTiny,
                    Fonts.textCenter,
                    Gutters.smallMargin,
                    { fontFamily: MONOSPACE_FONT },
                  ]}
                >
                  {address}
                </Text>
              </View>
              {decryptedRedeemScript && (
                <View>
                  <View style={[Layout.rowCenter, Gutters.tinyRMargin]}>
                    <TouchableOpacity
                      accessibilityRole="button"
                      accessibilityLabel={`${t(
                        redeemScriptVisible ? 'common:hide' : 'common:show',
                      )} ${t('home:wallet_redeem_script')}`}
                      onPress={() =>
                        setRedeemScriptVisible(!redeemScriptVisible)
                      }
                      style={Common.inputIcon}
                    >
                      {redeemScriptVisible ? (
                        <Eye size={20} color={Colors.primary} />
                      ) : (
                        <EyeOff size={20} color={Colors.primary} />
                      )}
                    </TouchableOpacity>
                    <Text
                      style={[
                        Fonts.textBold,
                        Fonts.textSmall,
                        Fonts.textCenter,
                      ]}
                    >
                      {t('home:wallet_redeem_script')}:
                    </Text>
                  </View>
                  <Text
                    style={[
                      Fonts.textTinyTiny,
                      Fonts.textLight,
                      Fonts.textJustify,
                    ]}
                  >
                    {t('home:wallet_redeem_script_desc')}
                  </Text>
                  <View>
                    <Text
                      selectable={true}
                      style={[
                        Fonts.textTiny,
                        Fonts.textCenter,
                        Gutters.smallMargin,
                        { fontFamily: MONOSPACE_FONT },
                      ]}
                    >
                      {redeemScriptVisible
                        ? decryptedRedeemScript
                        : '*** *** *** *** *** ***'}
                    </Text>
                  </View>
                </View>
              )}
              {decryptedWitnessScript && (
                <View>
                  <View style={[Layout.rowCenter, Gutters.tinyRMargin]}>
                    <TouchableOpacity
                      accessibilityRole="button"
                      accessibilityLabel={`${t(
                        witnessScriptVisible ? 'common:hide' : 'common:show',
                      )} ${t('home:wallet_witness_script')}`}
                      onPress={() =>
                        setWitnessScriptVisible(!witnessScriptVisible)
                      }
                      style={Common.inputIcon}
                    >
                      {witnessScriptVisible ? (
                        <Eye size={20} color={Colors.primary} />
                      ) : (
                        <EyeOff size={20} color={Colors.primary} />
                      )}
                    </TouchableOpacity>
                    <Text
                      style={[
                        Fonts.textBold,
                        Fonts.textSmall,
                        Fonts.textCenter,
                      ]}
                    >
                      {t('home:wallet_witness_script')}:
                    </Text>
                  </View>
                  <Text
                    style={[
                      Fonts.textTinyTiny,
                      Fonts.textLight,
                      Fonts.textJustify,
                    ]}
                  >
                    {t('home:wallet_witness_script_desc')}
                  </Text>
                  <View>
                    <Text
                      selectable={true}
                      style={[
                        Fonts.textTiny,
                        Fonts.textCenter,
                        Gutters.smallMargin,
                        { fontFamily: MONOSPACE_FONT },
                      ]}
                    >
                      {witnessScriptVisible
                        ? decryptedWitnessScript
                        : '*** *** *** *** *** ***'}
                    </Text>
                  </View>
                </View>
              )}
              <View>
                <View style={[Layout.rowCenter, Gutters.tinyRMargin]}>
                  <TouchableOpacity
                    accessibilityRole="button"
                    accessibilityLabel={`${t(
                      privateKeyVisible ? 'common:hide' : 'common:show',
                    )} ${t('home:wallet_private_key')}`}
                    onPress={() => setPrivateKeyVisible(!privateKeyVisible)}
                    style={Common.inputIcon}
                  >
                    {privateKeyVisible ? (
                      <Eye size={20} color={Colors.primary} />
                    ) : (
                      <EyeOff size={20} color={Colors.primary} />
                    )}
                  </TouchableOpacity>
                  <Text
                    style={[Fonts.textBold, Fonts.textSmall, Fonts.textCenter]}
                  >
                    {t('home:wallet_private_key')}:
                  </Text>
                </View>
                <Text
                  style={[
                    Fonts.textTinyTiny,
                    Fonts.textLight,
                    Fonts.textJustify,
                  ]}
                >
                  {t('home:wallet_priv_key_desc')}
                </Text>
                <Text
                  style={[
                    Fonts.textTinyTiny,
                    Fonts.textLight,
                    Gutters.tinyTMargin,
                    Fonts.textJustify,
                    Fonts.textError,
                  ]}
                >
                  {t('home:sensitive_data_warning', {
                    sensitive_data: t('home:wallet_private_key'),
                  })}
                </Text>
                <View>
                  {decryptedPrivateKey == t('home:chain_not_synced_scan') && (
                    <Text
                      selectable={true}
                      style={[
                        Fonts.textTiny,
                        Fonts.textCenter,
                        Gutters.tinyMargin,
                        Gutters.smallBMargin,
                        Gutters.smallTMargin,
                        { fontFamily: MONOSPACE_FONT },
                      ]}
                    >
                      {showPrivateKey
                        ? decryptedPrivateKey
                        : '*** *** *** *** *** ***'}
                    </Text>
                  )}
                  {decryptedPrivateKey !== t('home:chain_not_synced_scan') && (
                    <>
                      <Text
                        selectable={true}
                        style={[
                          Fonts.textTiny,
                          Fonts.textCenter,
                          Gutters.tinyMargin,
                          Gutters.smallTMargin,
                          { fontFamily: MONOSPACE_FONT },
                        ]}
                      >
                        {showPrivateKey
                          ? decryptedPrivateKey.slice(
                              0,
                              Math.floor(decryptedPrivateKey.length / 2),
                            )
                          : '*** *** *** *** *** ***'}
                      </Text>
                      <Text
                        selectable={true}
                        style={[
                          Fonts.textTiny,
                          Fonts.textCenter,
                          Gutters.tinyMargin,
                          Gutters.smallBMargin,
                          { fontFamily: MONOSPACE_FONT },
                        ]}
                      >
                        {showPrivateKey
                          ? decryptedPrivateKey.slice(
                              Math.floor(decryptedPrivateKey.length / 2),
                              decryptedPrivateKey.length,
                            )
                          : '*** *** *** *** *** ***'}
                      </Text>
                    </>
                  )}
                </View>
              </View>
            </View>
            <View style={[Layout.justifyContentEnd]}>
              <TouchableOpacity
                style={[
                  Common.button.outlineRounded,
                  Common.button.secondaryButton,
                  Layout.fullWidth,
                  Gutters.regularTMargin,
                ]}
                onPress={() => close()}
              >
                <Text
                  style={[
                    Fonts.textSmall,
                    Fonts.textPrimary,
                    Gutters.regularHPadding,
                  ]}
                >
                  {t('common:ok')}
                </Text>
              </TouchableOpacity>
            </View>
          </View>
        </ScrollView>
      </Modal>
      <Modal
        animationType="fade"
        transparent={true}
        visible={isChainSelectOpen}
        onRequestClose={() => setIsChainSelectOpen(false)}
      >
        <BlurOverlay />
        <ScrollView
          keyboardShouldPersistTaps="always"
          style={[Layout.fill, Common.modalBackdrop]}
          contentInset={{ bottom: 80 }}
          contentContainerStyle={[
            Gutters.smallBPadding,
            Layout.scrollSpaceBetween,
            Layout.justifyContentCenter,
          ]}
        >
          <View style={[Common.modalView]}>
            <Text style={[Fonts.titleSmall, Fonts.textCenter]}>
              {t('home:select_chain')}
            </Text>
            <View style={[Gutters.regularTMargin]}>
              <Picker
                selectedValue={selectedChain}
                onValueChange={(itemValue) => setSelectedChain(itemValue)}
              >
                {selectableChainKeys().map((key) => (
                  <Picker.Item
                    color={Colors.textInput}
                    label={blockchains[key].name}
                    value={key}
                    key={key}
                  />
                ))}
              </Picker>
              <Picker
                selectedValue={selectedWallet}
                onValueChange={(itemValue) => setSelectedWallet(itemValue)}
              >
                {Array.from(Array(20), (_, i) => (
                  <Picker.Item
                    color={Colors.textInput}
                    label={`Wallet ${i + 1}`}
                    value={i.toString()}
                    key={i.toString()}
                  />
                ))}
              </Picker>
            </View>
            <View style={[Layout.justifyContentEnd]}>
              <TouchableOpacity
                style={[
                  Common.button.outlineRounded,
                  Common.button.secondaryButton,
                  Layout.fullWidth,
                  Gutters.regularTMargin,
                ]}
                onPress={() => closeChainSelect()}
              >
                <Text
                  style={[
                    Fonts.textSmall,
                    Fonts.textPrimary,
                    Gutters.regularHPadding,
                  ]}
                >
                  {t('common:ok')}
                </Text>
              </TouchableOpacity>
            </View>
          </View>
        </ScrollView>
      </Modal>
    </>
  );
};

export default AddressDetails;
