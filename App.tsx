import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  Animated,
  FlatList,
  Modal,
  PermissionsAndroid,
  NativeModules,
  NativeEventEmitter,
  Pressable,
  ScrollView,
  Platform,
  TextInput,
  StatusBar,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import Tts from 'react-native-tts';
import { toRomaji } from 'wanakana';
import {
  SafeAreaProvider,
  SafeAreaView,
} from 'react-native-safe-area-context';

const COLORS = {
  background: '#F6F8FC',
  surface: '#FFFFFF',
  surfaceSoft: '#F0F2EE',
  border: '#E0E4DE',
  text: '#111111',
  muted: '#6F756D',
  accent: '#4B7AF6',
  accentSoft: 'rgba(75, 122, 246, 0.12)',
  accentBorder: 'rgba(75, 122, 246, 0.28)',
  recording: '#EF4444',
  recordingSoft: 'rgba(239, 68, 68, 0.14)',
  placeholder: '#A1A6A0',
};

const DETECT_LANGUAGE_LABEL = 'Detect language';

const LANGUAGE_OPTIONS = [
  'Arabic',
  'Bengali',
  'Chinese (Simplified)',
  'Chinese (Traditional)',
  'Danish',
  'Dutch',
  'English',
  'Filipino',
  'French',
  'German',
  'Hindi',
  'Indonesian',
  'Italian',
  'Japanese',
  'Korean',
  'Malay',
  'Norwegian',
  'Polish',
  'Portuguese',
  'Russian',
  'Spanish',
  'Swedish',
  'Thai',
  'Turkish',
  'Ukrainian',
  'Vietnamese',
];

const LANGUAGE_PICKER_OPTIONS = [DETECT_LANGUAGE_LABEL, ...LANGUAGE_OPTIONS];

const DEFAULT_VOSK_MODEL = 'vosk-model-small-en-us-0.15';
const VOSK_MODEL_BY_LANGUAGE: Record<string, string> = {
  English: 'vosk-model-small-en-us-0.15',
  Filipino: 'vosk-model-tl-ph-generic-0.6',
  Japanese: 'vosk-model-small-ja-0.22',
  'Chinese (Simplified)': 'vosk-model-small-cn-0.22',
  French: 'vosk-model-small-fr-0.22',
  Italian: 'vosk-model-small-it-0.22',
  [DETECT_LANGUAGE_LABEL]: 'vosk-model-small-en-us-0.15',
};
const AVAILABLE_VOSK_LANGUAGES = new Set([
  DETECT_LANGUAGE_LABEL,
  ...Object.keys(VOSK_MODEL_BY_LANGUAGE),
]);

type OfflineTranslationNativeModule = {
  addListener: (eventName: string) => void;
  removeListeners: (count: number) => void;
  isModelDownloaded: (targetLanguage: string) => Promise<boolean>;
  downloadModel: (
    targetLanguage: string,
    requireWifi: boolean,
  ) => Promise<boolean>;
  translate: (
    text: string,
    sourceLanguage: string,
    targetLanguage: string,
  ) => Promise<string>;
};

type VoskNativeModule = {
  addListener: (eventName: string) => void;
  removeListeners: (count: number) => void;
  startListening: (modelName: string) => Promise<void>;
  stopListening: () => Promise<void>;
  cancelListening: () => Promise<void>;
};

type VoskPartialEvent = {
  value?: string;
  raw?: string;
  modelName?: string;
  final?: boolean;
};

type VoskResultEvent = VoskPartialEvent;

type VoskErrorEvent = {
  message?: string;
  code?: string;
  modelName?: string;
};

const getVoskModule = () =>
  NativeModules.VoskModule as VoskNativeModule | undefined;

const getOfflineTranslationModule = () =>
  NativeModules.OfflineTranslationModule as
    | OfflineTranslationNativeModule
    | undefined;

function App() {
  return (
    <SafeAreaProvider>
      <StatusBar barStyle="dark-content" backgroundColor={COLORS.background} />
      <AppContent />
    </SafeAreaProvider>
  );
}

function AppContent() {
  const [sourceLanguage, setSourceLanguage] = useState(DETECT_LANGUAGE_LABEL);
  const [targetLanguage, setTargetLanguage] = useState('English');
  const [recognizedText, setRecognizedText] = useState('');
  const [translatedText, setTranslatedText] = useState('');
  const [translationError, setTranslationError] = useState('');
  const [copyHintVisible, setCopyHintVisible] = useState(false);
  const [languagePickerVisible, setLanguagePickerVisible] = useState(false);
  const [languagePickerTarget, setLanguagePickerTarget] = useState<
    'source' | 'target'
  >('source');
  const [languageSearch, setLanguageSearch] = useState('');
  const [isTranslating, setIsTranslating] = useState(false);
  const transcriptBaseRef = useRef('');
  const committedTranscriptRef = useRef('');
  const currentTranscriptRef = useRef('');
  const sourceLanguageRef = useRef(sourceLanguage);
  const micScale = useRef(new Animated.Value(1)).current;
  const recordingPulse = useRef(new Animated.Value(0)).current;
  const recordingTone = useRef(new Animated.Value(0)).current;
  const recordingLoop = useRef<Animated.CompositeAnimation | null>(null);
  const isLongPressStarted = useRef(false);
  const isRecordingStartInFlight = useRef(false);
  const isStoppingRecording = useRef(false);
  const [isRecording, setIsRecording] = useState(false);
  const [isSpeaking, setIsSpeaking] = useState(false);
  const [speechStatus, setSpeechStatus] = useState('');
  const [isModelDownloading, setIsModelDownloading] = useState(false);
  const [downloadStage, setDownloadStage] = useState<
    'idle' | 'starting' | 'downloading' | 'retrying' | 'complete' | 'failed'
  >('idle');
  const [downloadPercent, setDownloadPercent] = useState(0);
  const [hasMicPermission, setHasMicPermission] = useState(
    Platform.OS !== 'android',
  );
  const hasMicPermissionRef = useRef(hasMicPermission);
  const translateTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const translateRequestIdRef = useRef(0);
  const downloadProgress = useRef(new Animated.Value(0)).current;

  const updateDownloadProgress = useCallback(
    (percent: number, stage: 'starting' | 'downloading' | 'retrying' | 'complete' | 'failed') => {
      setDownloadStage(stage);
      setDownloadPercent(percent);

      Animated.timing(downloadProgress, {
        toValue: percent / 100,
        duration: 220,
        useNativeDriver: false,
      }).start();
    },
    [downloadProgress],
  );

  useEffect(() => {
    if (!copyHintVisible) {
      return undefined;
    }

    const timer = setTimeout(() => {
      setCopyHintVisible(false);
    }, 1500);

    return () => clearTimeout(timer);
  }, [copyHintVisible]);

  useEffect(() => {
    if (!speechStatus) {
      return undefined;
    }

    const timer = setTimeout(() => {
      setSpeechStatus('');
    }, 1800);

    return () => clearTimeout(timer);
  }, [speechStatus]);

  useEffect(() => {
    if (downloadStage !== 'complete' && downloadStage !== 'failed') {
      return undefined;
    }

    const timer = setTimeout(() => {
      setDownloadStage('idle');
      setDownloadPercent(0);
      Animated.timing(downloadProgress, {
        toValue: 0,
        duration: 200,
        useNativeDriver: false,
      }).start();
    }, 1200);

    return () => clearTimeout(timer);
  }, [downloadProgress, downloadStage]);

  useEffect(() => {
    if (!isModelDownloading) {
      return undefined;
    }

    const timer = setInterval(() => {
      setDownloadPercent((current) => {
        const next = Math.min(current + 4, 85);
        Animated.timing(downloadProgress, {
          toValue: next / 100,
          duration: 260,
          useNativeDriver: false,
        }).start();
        return next;
      });
    }, 450);

    return () => clearInterval(timer);
  }, [downloadProgress, isModelDownloading]);

  useEffect(() => {
    sourceLanguageRef.current = sourceLanguage;
  }, [sourceLanguage]);

  useEffect(() => {
    hasMicPermissionRef.current = hasMicPermission;
  }, [hasMicPermission]);

  useEffect(() => {
    let mounted = true;

    Tts.getInitStatus()
      .then(() => {
        if (mounted) {
          Tts.setDefaultRate(0.5);
          Tts.setDefaultPitch(1.0);
        }
      })
      .catch(() => undefined);

    const handleStart = () => {
      setIsSpeaking(true);
    };
    const handleFinish = () => {
      setIsSpeaking(false);
    };
    const handleCancel = () => {
      setIsSpeaking(false);
    };

    const startSubscription = Tts.addListener('tts-start', handleStart);
    const finishSubscription = Tts.addListener('tts-finish', handleFinish);
    const cancelSubscription = Tts.addListener('tts-cancel', handleCancel);

    return () => {
      mounted = false;
      startSubscription?.remove?.();
      finishSubscription?.remove?.();
      cancelSubscription?.remove?.();
      Tts.stop();
    };
  }, []);

  useEffect(() => {
    return () => {
      if (translateTimerRef.current) {
        clearTimeout(translateTimerRef.current);
        translateTimerRef.current = null;
      }

      translateRequestIdRef.current += 1;
    };
  }, []);

  useEffect(() => {
    return () => {
      isLongPressStarted.current = false;
      isRecordingStartInFlight.current = false;
      isStoppingRecording.current = true;

      const vosk = getVoskModule();
      if (vosk) {
        vosk.cancelListening().catch(() => undefined);
      }
    };
  }, []);

  useEffect(() => {
    if (Platform.OS !== 'android') {
      return undefined;
    }

    let isMounted = true;

    const checkPermission = async () => {
      try {
        const granted = await PermissionsAndroid.check(
          PermissionsAndroid.PERMISSIONS.RECORD_AUDIO,
        );

        if (granted) {
          if (isMounted) {
            setHasMicPermission(true);
          }
          return;
        }

        const result = await PermissionsAndroid.request(
          PermissionsAndroid.PERMISSIONS.RECORD_AUDIO,
        );

        if (isMounted) {
          setHasMicPermission(result === PermissionsAndroid.RESULTS.GRANTED);
        }
      } catch {
        if (isMounted) {
          setHasMicPermission(false);
        }
      }
    };

    checkPermission().catch(() => undefined);

    return () => {
      isMounted = false;
    };
  }, []);

  const ensureMicPermission = useCallback(async () => {
    if (Platform.OS !== 'android') {
      return true;
    }

    if (hasMicPermissionRef.current) {
      return true;
    }

    try {
      const granted = await PermissionsAndroid.request(
        PermissionsAndroid.PERMISSIONS.RECORD_AUDIO,
      );
      const isGranted = granted === PermissionsAndroid.RESULTS.GRANTED;
      setHasMicPermission(isGranted);
      return isGranted;
    } catch {
      setHasMicPermission(false);
      return false;
    }
  }, []);

  useEffect(() => {
    if (isRecording) {
      recordingLoop.current?.stop();
      recordingPulse.setValue(0);

      Animated.parallel([
        Animated.spring(micScale, {
          toValue: 1.1,
          friction: 6,
          tension: 170,
          useNativeDriver: true,
        }),
        Animated.timing(recordingTone, {
          toValue: 1,
          duration: 180,
          useNativeDriver: true,
        }),
      ]).start();

      const loop = Animated.loop(
        Animated.sequence([
          Animated.timing(recordingPulse, {
            toValue: 1,
            duration: 560,
            useNativeDriver: true,
          }),
          Animated.timing(recordingPulse, {
            toValue: 0,
            duration: 560,
            useNativeDriver: true,
          }),
        ]),
      );

      recordingLoop.current = loop;
      loop.start();
    } else {
      recordingLoop.current?.stop();
      recordingLoop.current = null;
      recordingPulse.stopAnimation(() => {
        recordingPulse.setValue(0);
      });
      Animated.parallel([
        Animated.spring(micScale, {
          toValue: 1,
          friction: 6,
          tension: 160,
          useNativeDriver: true,
        }),
        Animated.timing(recordingTone, {
          toValue: 0,
          duration: 180,
          useNativeDriver: true,
        }),
      ]).start();
    }

    return () => {
      recordingLoop.current?.stop();
      recordingLoop.current = null;
    };
  }, [isRecording, micScale, recordingPulse, recordingTone]);

  const handleSwapLanguages = () => {
    setSourceLanguage(targetLanguage);
    setTargetLanguage(sourceLanguage);
  };

  const handleOpenLanguagePicker = (target: 'source' | 'target') => {
    setLanguagePickerTarget(target);
    setLanguageSearch('');
    setLanguagePickerVisible(true);
  };

  const handleSelectLanguage = (language: string) => {
    if (languagePickerTarget === 'source') {
      setSourceLanguage(language);
    } else {
      setTargetLanguage(language);
    }
    setLanguagePickerVisible(false);
  };

  const handleClear = () => {
    setRecognizedText('');
    setTranslatedText('');
    setTranslationError('');
    setIsTranslating(false);
    setCopyHintVisible(false);
    translateRequestIdRef.current += 1;
    transcriptBaseRef.current = '';
    committedTranscriptRef.current = '';
    currentTranscriptRef.current = '';
  };

  const handleRecognizedTextChange = useCallback((value: string) => {
    setRecognizedText(value);
    committedTranscriptRef.current = value;
    currentTranscriptRef.current = value;
    transcriptBaseRef.current = value;
  }, []);

  const commitTranscript = useCallback((transcript: string) => {
    const nextTranscript = transcriptBaseRef.current
      ? `${transcriptBaseRef.current} ${transcript}`.trim()
      : transcript;

    currentTranscriptRef.current = transcript;
    committedTranscriptRef.current = nextTranscript;
    setRecognizedText(nextTranscript);
  }, []);

  const handleClearTranslation = () => {
    setTranslatedText('');
    setTranslationError('');
    setIsTranslating(false);
    setCopyHintVisible(false);
    translateRequestIdRef.current += 1;
  };

  const handleCopy = async () => {
    if (!translatedText) {
      return;
    }

    try {
      const clipboardModule = await import('@react-native-clipboard/clipboard');
      const clipboard =
        clipboardModule.default ?? clipboardModule;

      if (typeof clipboard.setString !== 'function') {
        throw new Error('Clipboard module is not available.');
      }

      clipboard.setString(translatedText);
      setCopyHintVisible(true);
    } catch {
      setCopyHintVisible(false);
      setTranslationError('Copy is not available on this device.');
    }
  };

  const handleSpeakTranslation = useCallback(async () => {
    if (!translatedText.trim()) {
      return;
    }

    if (isSpeaking) {
      await Tts.stop();
      setIsSpeaking(false);
      setSpeechStatus('');
      return;
    }

    try {
      const languageCode = getSpeechLanguageCode(targetLanguage);
      if (languageCode) {
        await Tts.setDefaultLanguage(languageCode);
      }

      await Tts.speak(translatedText, {
        androidParams: {
          KEY_PARAM_STREAM: 'STREAM_MUSIC',
          KEY_PARAM_VOLUME: 1,
          KEY_PARAM_PAN: 0,
        },
      } as any);
      setSpeechStatus('Speaking...');
    } catch {
      setSpeechStatus('Text to speech is not available on this device.');
      setIsSpeaking(false);
    }
  }, [isSpeaking, targetLanguage, translatedText]);

  const translationStatusLabel = translationError
    ? 'Translation not available'
    : isModelDownloading
      ? downloadStage === 'starting'
        ? 'Starting download'
        : downloadStage === 'retrying'
          ? 'Retrying translation'
          : downloadStage === 'complete'
            ? 'Download complete'
            : 'Downloading model'
    : isTranslating
      ? 'Offline translating...'
      : translatedText
        ? 'Translation ready'
        : 'Ready to translate';

  const translationStatusTone = translationError
    ? 'error'
    : isModelDownloading || isTranslating
      ? 'loading'
      : translatedText
        ? 'ready'
        : 'idle';

  const downloadDebugLabel =
    downloadStage === 'starting'
      ? 'Starting download'
      : downloadStage === 'downloading'
        ? `Downloading ${targetLanguage} model`
        : downloadStage === 'retrying'
          ? 'Retrying translation'
          : downloadStage === 'complete'
            ? 'Download complete'
            : downloadStage === 'failed'
              ? 'Download failed'
              : '';

  const japaneseSpelling =
    targetLanguage === 'Japanese' && translatedText
      ? toRomaji(translatedText)
      : '';

  useEffect(() => {
    if (translateTimerRef.current) {
      clearTimeout(translateTimerRef.current);
      translateTimerRef.current = null;
    }

    const trimmedText = recognizedText.trim();

    if (!trimmedText) {
      setTranslatedText('');
      setTranslationError('');
      setIsTranslating(false);
      return undefined;
    }

    const requestId = ++translateRequestIdRef.current;
    setIsTranslating(true);

    translateTimerRef.current = setTimeout(() => {
      setTranslationError('');
      (async () => {
        let downloadAttempted = false;

        try {
          const module = getOfflineTranslationModule();
          if (!module) {
            throw new Error('Offline translation module is not available.');
          }

          const isModelReady = await module
            .isModelDownloaded(targetLanguage)
            .catch(() => false);

          if (!isModelReady) {
            downloadAttempted = true;
            setIsModelDownloading(true);
            updateDownloadProgress(8, 'starting');
            updateDownloadProgress(35, 'downloading');
            await withTimeout(
              module.downloadModel(targetLanguage, false),
              120000,
              'Offline translation model download timed out.',
            );
            updateDownloadProgress(100, 'retrying');
            setIsModelDownloading(false);
          }

          const translated = await translateText(
            trimmedText,
            sourceLanguageRef.current,
            targetLanguage,
          );

          if (translateRequestIdRef.current !== requestId) {
            return;
          }

          setTranslationError('');
          setTranslatedText(translated);

          if (downloadAttempted) {
            updateDownloadProgress(100, 'complete');
          }
        } catch {
          if (translateRequestIdRef.current !== requestId) {
            return;
          }

          setTranslatedText('');
          setTranslationError(
            downloadAttempted
              ? 'Offline translation model is not ready yet.'
              : 'Offline translation failed for this language.',
          );

          if (downloadAttempted) {
            updateDownloadProgress(0, 'failed');
          }
        } finally {
          if (translateRequestIdRef.current === requestId) {
            setIsModelDownloading(false);
            setIsTranslating(false);
          }
        }
      })().catch(() => undefined);
    }, 450);

    return () => {
      if (translateTimerRef.current) {
        clearTimeout(translateTimerRef.current);
        translateTimerRef.current = null;
      }
    };
  }, [
    recognizedText,
    sourceLanguage,
    targetLanguage,
    updateDownloadProgress,
  ]);

  const beginRecordingSession = useCallback(
    async () => {
      if (
        !isLongPressStarted.current ||
        isRecordingStartInFlight.current ||
        isStoppingRecording.current
      ) {
        return;
      }

      const vosk = getVoskModule();

      if (!vosk) {
        setIsRecording(false);
        return;
      }

      const granted = await ensureMicPermission();

      if (!granted) {
        setIsRecording(false);
        return;
      }

      if (!isLongPressStarted.current || isStoppingRecording.current) {
        setIsRecording(false);
        return;
      }

      isRecordingStartInFlight.current = true;
      setIsRecording(true);
      transcriptBaseRef.current = committedTranscriptRef.current;
      currentTranscriptRef.current = '';

      const modelName = getVoskModelName(sourceLanguageRef.current);

      try {
        await vosk.startListening(modelName);

        if (!isLongPressStarted.current || isStoppingRecording.current) {
          setIsRecording(false);
          await vosk.stopListening().catch(() =>
            vosk.cancelListening().catch(() => undefined),
          );
          return;
        }
      } catch (error) {
        console.warn('Vosk start failed', error);
        setIsRecording(false);
      } finally {
        isRecordingStartInFlight.current = false;
      }
    },
    [ensureMicPermission],
  );

  const handleMicPressIn = () => {
    if (isLongPressStarted.current) {
      return;
    }

    isLongPressStarted.current = true;
    beginRecordingSession().catch(() => undefined);
  };

  const handleMicPressOut = async () => {
    isLongPressStarted.current = false;
    isStoppingRecording.current = true;

    setIsRecording(false);

    const vosk = getVoskModule();

    if (!vosk) {
      isStoppingRecording.current = false;
      return;
    }

    try {
      await vosk.stopListening();
    } catch {
      await vosk.cancelListening().catch(() => undefined);
    } finally {
      isStoppingRecording.current = false;
    }
  };

  useEffect(() => {
    const vosk = getVoskModule();

    if (!vosk) {
      return undefined;
    }

    const emitter = new NativeEventEmitter(vosk);

    const partialSubscription = emitter.addListener(
      'onPartial',
      (event: VoskPartialEvent) => {
        const transcript = event.value?.trim();
        if (transcript) {
          commitTranscript(transcript);
        }
      },
    );

    const resultSubscription = emitter.addListener(
      'onResult',
      (event: VoskResultEvent) => {
        const transcript = event.value?.trim();
        if (transcript) {
          commitTranscript(transcript);
        }
      },
    );

    const errorSubscription = emitter.addListener(
      'onError',
      (_event: VoskErrorEvent) => {
        setIsRecording(false);
      },
    );

    return () => {
      partialSubscription.remove();
      resultSubscription.remove();
      errorSubscription.remove();
    };
  }, [commitTranscript]);

  const handleSourcePress = () => {
    handleOpenLanguagePicker('source');
  };

  const handleTargetPress = () => {
    handleOpenLanguagePicker('target');
  };

  return (
    <View style={styles.screen}>
      <View style={styles.backgroundOrbTop} />
      <View style={styles.backgroundOrbBottom} />

      <SafeAreaView style={styles.safeArea}>
        <ScrollView
          contentContainerStyle={styles.scrollContent}
          showsVerticalScrollIndicator={false}
        >
          <View style={styles.content}>
            <Header />

            <View style={styles.section}>
              <LanguageSelectorBar
                sourceLabel={formatLanguageLabel(sourceLanguage, 'source')}
                targetLabel={formatLanguageLabel(targetLanguage, 'target')}
                onSourcePress={handleSourcePress}
                onTargetPress={handleTargetPress}
                onSwapPress={handleSwapLanguages}
              />
            </View>

            <View style={styles.voiceSection}>
              <Animated.View
                style={[
                  styles.voiceButtonWrap,
                  {
                    transform: [{ scale: micScale }],
                  },
                ]}
              >
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel="Hold to record voice"
                  onPressIn={handleMicPressIn}
                  onPressOut={handleMicPressOut}
                  style={({ pressed }) => [
                    styles.voiceButton,
                    isRecording && styles.voiceButtonRecording,
                    pressed && styles.voiceButtonPressed,
                  ]}
                >
                  {isRecording ? (
                    <Animated.View
                      style={[
                        styles.recordingGlow,
                        {
                          opacity: recordingPulse.interpolate({
                            inputRange: [0, 1],
                            outputRange: [0.58, 0.18],
                          }),
                          transform: [
                            {
                              scale: recordingPulse.interpolate({
                                inputRange: [0, 1],
                                outputRange: [1, 1.18],
                              }),
                            },
                          ],
                        },
                      ]}
                    />
                  ) : (
                    <View style={styles.voiceGlow} />
                  )}
                  {isRecording ? (
                    <Animated.View
                      style={[
                        styles.recordingRing,
                        styles.recordingRingActive,
                        {
                          opacity: recordingPulse.interpolate({
                            inputRange: [0, 1],
                            outputRange: [0.38, 0],
                          }),
                          transform: [
                            {
                              scale: recordingPulse.interpolate({
                                inputRange: [0, 1],
                                outputRange: [1, 1.34],
                              }),
                            },
                          ],
                        },
                      ]}
                    />
                  ) : null}
                  <View style={styles.voiceButtonInner}>
                    {isRecording ? (
                      <Animated.View
                        pointerEvents="none"
                        style={[
                          styles.voiceButtonRecordingOverlay,
                          {
                            opacity: recordingTone,
                          },
                        ]}
                      />
                    ) : null}
                    <MicIcon />
                  </View>
                </Pressable>
              </Animated.View>
              <Text style={[styles.recordingHint, isRecording && styles.recordingHintActive]}>
                {isRecording ? 'Recording... release to stop' : 'Hold to record'}
              </Text>
            </View>

            <TranscriptCard
              title="Source text"
              tone="surface"
              rightAction={
                recognizedText ? (
                  <TranscriptClearButton onPress={handleClear} />
                ) : null
              }
            >
              <View style={styles.cardBody}>
                <Text style={styles.cardHelperText}>
                  Type or speak the original message here.
                </Text>
                <TextInput
                  multiline
                  value={recognizedText}
                  onChangeText={handleRecognizedTextChange}
                  editable
                  showSoftInputOnFocus
                  selectTextOnFocus
                  autoCorrect
                  autoCapitalize="sentences"
                  placeholder="Type here or hold the mic to capture speech"
                  placeholderTextColor={COLORS.placeholder}
                  style={styles.inputText}
                  textAlignVertical="top"
                />
              </View>
            </TranscriptCard>

            <TranscriptCard
              title="Translated output"
              tone="highlighted"
              rightAction={
                <View style={styles.cardActionRow}>
                  <SpeakerButton onPress={handleSpeakTranslation} speaking={isSpeaking} />
                  {translatedText ? (
                    <ClearTranslationButton onPress={handleClearTranslation} />
                  ) : null}
                </View>
              }
            >
              <View style={[styles.cardBody, styles.outputBody]}>
                <Text style={styles.cardHelperText}>
                  TalkTa shows the translated result here.
                </Text>
                <View
                  style={[
                    styles.statusBadge,
                    translationStatusTone === 'idle' && styles.statusBadgeIdle,
                    translationStatusTone === 'loading' && styles.statusBadgeLoading,
                    translationStatusTone === 'ready' && styles.statusBadgeReady,
                    translationStatusTone === 'error' && styles.statusBadgeError,
                  ]}
                >
                  <Text
                    style={[
                      styles.statusBadgeText,
                      translationStatusTone === 'idle' && styles.statusBadgeTextIdle,
                      translationStatusTone === 'loading' && styles.statusBadgeTextLoading,
                      translationStatusTone === 'ready' && styles.statusBadgeTextReady,
                      translationStatusTone === 'error' && styles.statusBadgeTextError,
                    ]}
                  >
                    {translationStatusLabel}
                  </Text>
                </View>
                {downloadStage !== 'idle' ? (
                  <View style={styles.downloadProgressSection}>
                    <Text style={styles.downloadProgressText}>
                      {downloadDebugLabel}
                    </Text>
                    <View style={styles.downloadProgressTrack}>
                      <Animated.View
                        style={[
                          styles.downloadProgressFill,
                          {
                            opacity: downloadProgress.interpolate({
                              inputRange: [0, 1],
                              outputRange: [0.35, 1],
                            }),
                            transform: [
                              {
                                scaleX: downloadProgress.interpolate({
                                  inputRange: [0, 1],
                                  outputRange: [0.2, 1],
                                }),
                              },
                            ],
                          },
                        ]}
                      />
                    </View>
                    <Text style={styles.downloadProgressPercent}>
                      Estimated {downloadPercent}%
                    </Text>
                  </View>
                ) : null}
                <Text
                  style={[
                    styles.translationText,
                    !translatedText && !translationError && styles.placeholderText,
                  ]}
                >
                  {translationError ||
                    translatedText ||
                    (isTranslating
                      ? 'Offline translating...'
                      : 'Translated result will appear here.')}
                </Text>
                {japaneseSpelling ? (
                  <Text style={styles.translationSpelling}>
                    {japaneseSpelling}
                  </Text>
                ) : null}
              </View>
            </TranscriptCard>

            <View style={styles.actionRow}>
              <ActionButton label="Clear" variant="neutral" onPress={handleClear} />
              <ActionButton label="Copy" variant="accent" onPress={handleCopy} />
            </View>

            {speechStatus ? (
              <View style={styles.speechHint}>
                <Text style={styles.speechHintText}>{speechStatus}</Text>
              </View>
            ) : null}

            {copyHintVisible ? (
              <View style={styles.copyHint}>
                <Text style={styles.copyHintText}>Copied</Text>
              </View>
            ) : null}
          </View>
        </ScrollView>

        <LanguagePickerModal
          visible={languagePickerVisible}
          title={
            languagePickerTarget === 'source'
              ? 'Choose source language'
              : 'Choose target language'
          }
          selectedLanguage={
            languagePickerTarget === 'source' ? sourceLanguage : targetLanguage
          }
          searchValue={languageSearch}
          onChangeSearch={setLanguageSearch}
          onClose={() => setLanguagePickerVisible(false)}
          onSelect={handleSelectLanguage}
        />
      </SafeAreaView>
    </View>
  );
}

function Header() {
  return (
    <View style={styles.header}>
      <View style={styles.headerBackdrop} />
      <Text style={styles.title}>TalkTa</Text>
      <Text style={styles.subtitle}>Speak and translate instantly</Text>
    </View>
  );
}

type LanguageRole = 'source' | 'target';

function formatLanguageLabel(language: string, role: LanguageRole) {
  if (language === DETECT_LANGUAGE_LABEL) {
    return DETECT_LANGUAGE_LABEL;
  }

  if (role === 'target' && language === 'English') {
    return 'English (American)';
  }

  return language;
}

function getSpeechLanguageCode(language: string) {
  switch (language) {
    case 'English':
      return 'en-US';
    case 'Filipino':
      return 'fil-PH';
    case 'Japanese':
      return 'ja-JP';
    case 'Chinese (Simplified)':
      return 'zh-CN';
    case 'French':
      return 'fr-FR';
    case 'Italian':
      return 'it-IT';
    default:
      return null;
  }
}

function getVoskModelName(language: string) {
  return VOSK_MODEL_BY_LANGUAGE[language] ?? DEFAULT_VOSK_MODEL;
}

async function translateText(
  text: string,
  sourceLanguage: string,
  targetLanguage: string,
) {
  const module = getOfflineTranslationModule();

  if (!module) {
    throw new Error('Offline translation module is not available.');
  }

  return module.translate(text, sourceLanguage, targetLanguage);
}

async function withTimeout<T>(
  promise: Promise<T>,
  timeoutMs: number,
  errorMessage: string,
) {
  let timeoutHandle: ReturnType<typeof setTimeout> | null = null;

  try {
    return await Promise.race([
      promise,
      new Promise<T>((_, reject) => {
        timeoutHandle = setTimeout(() => {
          reject(new Error(errorMessage));
        }, timeoutMs);
      }),
    ]);
  } finally {
    if (timeoutHandle) {
      clearTimeout(timeoutHandle);
    }
  }
}

type LanguageSelectorBarProps = {
  sourceLabel: string;
  targetLabel: string;
  onSourcePress: () => void;
  onTargetPress: () => void;
  onSwapPress: () => void;
};

function LanguageSelectorBar({
  sourceLabel,
  targetLabel,
  onSourcePress,
  onTargetPress,
  onSwapPress,
}: LanguageSelectorBarProps) {
  return (
    <View style={styles.selectorCard}>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={`Source language: ${sourceLabel}`}
        onPress={onSourcePress}
        style={({ pressed }) => [
          styles.selectorSide,
          styles.selectorSideLeft,
          pressed && styles.selectorSidePressed,
        ]}
      >
        <Text style={styles.selectorCaption}>Source</Text>
        <Text style={styles.selectorValueLeft}>{sourceLabel}</Text>
      </Pressable>

      <Pressable
        accessibilityRole="button"
        accessibilityLabel="Swap source and target languages"
        onPress={onSwapPress}
        style={({ pressed }) => [
          styles.swapButton,
          pressed && styles.swapButtonPressed,
        ]}
      >
        <SwapIcon />
      </Pressable>

      <Pressable
        accessibilityRole="button"
        accessibilityLabel={`Target language: ${targetLabel}`}
        onPress={onTargetPress}
        style={({ pressed }) => [
          styles.selectorSide,
          styles.selectorSideRight,
          pressed && styles.selectorSidePressed,
        ]}
      >
        <Text style={[styles.selectorCaption, styles.selectorCaptionRight]}>
          Target
        </Text>
        <Text style={styles.selectorValueRight}>{targetLabel}</Text>
      </Pressable>
    </View>
  );
}

type LanguagePickerModalProps = {
  visible: boolean;
  title: string;
  selectedLanguage: string;
  searchValue: string;
  onChangeSearch: (value: string) => void;
  onClose: () => void;
  onSelect: (language: string) => void;
};

function LanguagePickerModal({
  visible,
  title,
  selectedLanguage,
  searchValue,
  onChangeSearch,
  onClose,
  onSelect,
}: LanguagePickerModalProps) {
  const filteredLanguages = LANGUAGE_PICKER_OPTIONS.filter((language) =>
    language.toLowerCase().includes(searchValue.trim().toLowerCase()),
  );

  return (
    <Modal
      visible={visible}
      transparent
      animationType="fade"
      onRequestClose={onClose}
    >
      <View style={styles.modalOverlay}>
        <Pressable style={styles.modalBackdrop} onPress={onClose} />

        <View style={styles.modalSheet}>
          <View style={styles.modalHandle} />
          <Text style={styles.modalTitle}>{title}</Text>
          <Text style={styles.modalSubtitle}>
            Search and pick a language for translation
          </Text>

          <View style={styles.searchField}>
            <Text style={styles.searchIcon}>⌕</Text>
            <TextInput
              value={searchValue}
              onChangeText={onChangeSearch}
              placeholder="Search language"
              placeholderTextColor="#8D96A3"
              autoCorrect={false}
              autoCapitalize="none"
              style={styles.searchInput}
              returnKeyType="search"
            />
            {searchValue.length > 0 ? (
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="Clear search"
                onPress={() => onChangeSearch('')}
                style={styles.searchClearButton}
              >
                <Text style={styles.searchClearText}>×</Text>
              </Pressable>
            ) : null}
          </View>

            <FlatList
              data={filteredLanguages}
              keyExtractor={(item) => item}
              keyboardShouldPersistTaps="handled"
              showsVerticalScrollIndicator={false}
              contentContainerStyle={styles.languageList}
              renderItem={({ item }) => {
                const isSelected = item === selectedLanguage;
                const isAvailable = AVAILABLE_VOSK_LANGUAGES.has(item);

                return (
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel={
                      isAvailable ? `Select ${item}` : `${item} not available`
                    }
                    accessibilityState={{
                      selected: isSelected,
                      disabled: !isAvailable,
                    }}
                    disabled={!isAvailable}
                    onPress={() => {
                      if (isAvailable) {
                        onSelect(item);
                      }
                    }}
                    style={({ pressed }) => [
                      styles.languageOption,
                      isSelected && styles.languageOptionSelected,
                      !isAvailable && styles.languageOptionUnavailable,
                      pressed && styles.languageOptionPressed,
                    ]}
                  >
                    <View style={styles.languageOptionContent}>
                      <Text
                        style={[
                          styles.languageOptionText,
                          isSelected && styles.languageOptionTextSelected,
                          !isAvailable && styles.languageOptionTextUnavailable,
                        ]}
                      >
                        {item}
                      </Text>
                      {!isAvailable ? (
                        <Text style={styles.languageAvailability}>
                          Not available
                        </Text>
                      ) : null}
                    </View>
                    {isSelected && isAvailable ? (
                      <Text style={styles.languageCheck}>✓</Text>
                    ) : null}
                  </Pressable>
                );
              }}
            ListEmptyComponent={
              <View style={styles.emptyState}>
                <Text style={styles.emptyStateTitle}>No languages found</Text>
                <Text style={styles.emptyStateText}>
                  Try a different search term.
                </Text>
              </View>
            }
          />
        </View>
      </View>
    </Modal>
  );
}

type TranscriptCardProps = {
  title: string;
  tone: 'surface' | 'highlighted';
  children: React.ReactNode;
  rightAction?: React.ReactNode;
};

function TranscriptCard({
  title,
  tone,
  children,
  rightAction,
}: TranscriptCardProps) {
  return (
    <View
      style={[
        styles.card,
        tone === 'highlighted' ? styles.cardHighlighted : styles.cardSurface,
      ]}
    >
      <View style={styles.cardHeader}>
        <Text style={styles.cardTitle}>{title}</Text>
        {rightAction ? <View style={styles.cardAction}>{rightAction}</View> : null}
      </View>
      {children}
    </View>
  );
}

type ActionButtonProps = {
  label: string;
  variant: 'neutral' | 'accent';
  onPress: () => void;
};

function ActionButton({ label, variant, onPress }: ActionButtonProps) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      onPress={onPress}
      style={({ pressed }) => [
        styles.actionButton,
        variant === 'accent' ? styles.actionButtonAccent : styles.actionButtonNeutral,
        pressed && styles.actionButtonPressed,
      ]}
    >
      <Text
        style={[
          styles.actionButtonText,
          variant === 'accent'
            ? styles.actionButtonTextAccent
            : styles.actionButtonTextNeutral,
        ]}
      >
        {label}
      </Text>
    </Pressable>
  );
}

function SpeakerButton({
  onPress,
  speaking,
}: {
  onPress: () => void;
  speaking: boolean;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={speaking ? 'Stop translated audio' : 'Play translated audio'}
      onPress={onPress}
      style={({ pressed }) => [
        styles.speakerButton,
        speaking && styles.speakerButtonSpeaking,
        pressed && styles.speakerButtonPressed,
      ]}
    >
      <SpeakerIcon />
    </Pressable>
  );
}

function ClearTranslationButton({ onPress }: { onPress: () => void }) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel="Clear translated result"
      onPress={onPress}
      style={({ pressed }) => [
        styles.clearTranslationButton,
        pressed && styles.clearTranslationButtonPressed,
      ]}
    >
      <Text style={styles.clearTranslationIcon}>×</Text>
    </Pressable>
  );
}

function TranscriptClearButton({ onPress }: { onPress: () => void }) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel="Clear transcript"
      onPress={onPress}
      style={({ pressed }) => [
        styles.clearTranslationButton,
        pressed && styles.clearTranslationButtonPressed,
      ]}
    >
      <Text style={styles.clearTranslationIcon}>×</Text>
    </Pressable>
  );
}

function SwapIcon() {
  return (
    <View style={styles.swapIcon}>
      <View style={styles.swapIconRowTop}>
        <View style={styles.swapArrowShort} />
        <View style={styles.swapArrowLong} />
      </View>
      <View style={styles.swapIconRowBottom}>
        <View style={styles.swapArrowLongReverse} />
        <View style={styles.swapArrowShortReverse} />
      </View>
    </View>
  );
}

function SpeakerIcon() {
  return (
    <View style={styles.speakerIcon}>
      <View style={styles.speakerBody} />
      <View style={styles.speakerCone} />
      <View style={styles.speakerWaveSmall} />
      <View style={styles.speakerWaveLarge} />
    </View>
  );
}

function MicIcon() {
  return (
    <View style={styles.micIcon}>
      <View style={styles.micHead} />
      <View style={styles.micStem} />
      <View style={styles.micBase} />
      <View style={styles.micStand} />
    </View>
  );
}

const styles = StyleSheet.create({
  screen: {
    flex: 1,
    backgroundColor: COLORS.background,
  },
  safeArea: {
    flex: 1,
  },
  scrollContent: {
    flexGrow: 1,
    justifyContent: 'center',
    paddingHorizontal: 20,
    paddingVertical: 18,
  },
  content: {
    width: '100%',
    maxWidth: 460,
    alignSelf: 'center',
    alignItems: 'stretch',
  },
  backgroundOrbTop: {
    position: 'absolute',
    top: -96,
    right: -74,
    width: 246,
    height: 246,
    borderRadius: 123,
    backgroundColor: 'rgba(79, 123, 255, 0.08)',
  },
  backgroundOrbBottom: {
    position: 'absolute',
    left: -92,
    bottom: 108,
    width: 200,
    height: 200,
    borderRadius: 100,
    backgroundColor: 'rgba(17, 24, 39, 0.035)',
  },
  header: {
    alignItems: 'center',
    marginBottom: 24,
    paddingVertical: 6,
  },
  headerBackdrop: {
    position: 'absolute',
    top: 4,
    width: 212,
    height: 84,
    borderRadius: 42,
    backgroundColor: 'rgba(79, 123, 255, 0.08)',
  },
  title: {
    color: COLORS.text,
    fontSize: 35,
    fontWeight: '700',
    letterSpacing: -0.8,
  },
  subtitle: {
    marginTop: 10,
    color: COLORS.muted,
    fontSize: 14,
    lineHeight: 21,
    textAlign: 'center',
  },
  section: {
    marginBottom: 18,
  },
  selectorCard: {
    flexDirection: 'row',
    alignItems: 'center',
    minHeight: 70,
    padding: 6,
    borderRadius: 22,
    borderWidth: 1,
    borderColor: '#E7EAF0',
    backgroundColor: 'rgba(255, 255, 255, 0.94)',
    shadowColor: '#000000',
    shadowOpacity: 0.07,
    shadowRadius: 18,
    shadowOffset: {
      width: 0,
      height: 8,
    },
    elevation: 3,
  },
  selectorSide: {
    flex: 1,
    justifyContent: 'center',
    minHeight: 60,
    paddingHorizontal: 16,
    borderRadius: 18,
  },
  selectorSideLeft: {
    alignItems: 'flex-start',
  },
  selectorSideRight: {
    alignItems: 'flex-end',
  },
  selectorSidePressed: {
    backgroundColor: COLORS.surfaceSoft,
  },
  selectorCaption: {
    color: COLORS.muted,
    fontSize: 11,
    fontWeight: '600',
    letterSpacing: 0.7,
    textTransform: 'uppercase',
    marginBottom: 4,
  },
  selectorCaptionRight: {
    textAlign: 'right',
  },
  selectorValueLeft: {
    color: COLORS.text,
    fontSize: 16,
    fontWeight: '600',
    letterSpacing: -0.2,
  },
  selectorValueRight: {
    color: COLORS.text,
    fontSize: 16,
    fontWeight: '600',
    letterSpacing: -0.2,
    textAlign: 'right',
  },
  swapButton: {
    width: 46,
    height: 46,
    borderRadius: 23,
    marginHorizontal: 6,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: '#F9FBFF',
    borderWidth: 1,
    borderColor: '#E4EAF7',
    shadowColor: '#000000',
    shadowOpacity: 0.06,
    shadowRadius: 10,
    shadowOffset: {
      width: 0,
      height: 5,
    },
    elevation: 2,
  },
  swapButtonPressed: {
    transform: [{ scale: 0.94 }],
    borderColor: COLORS.accentBorder,
    backgroundColor: '#F4F7FF',
  },
  swapIcon: {
    width: 18,
    height: 18,
    alignItems: 'center',
    justifyContent: 'center',
  },
  swapIconRowTop: {
    position: 'absolute',
    top: 3,
    flexDirection: 'row',
    alignItems: 'center',
  },
  swapIconRowBottom: {
    position: 'absolute',
    bottom: 3,
    flexDirection: 'row',
    alignItems: 'center',
  },
  swapArrowShort: {
    width: 6,
    height: 2,
    borderRadius: 1,
    backgroundColor: COLORS.accent,
    transform: [{ rotate: '35deg' }],
  },
  swapArrowLong: {
    width: 8,
    height: 2,
    marginLeft: -1,
    borderRadius: 1,
    backgroundColor: COLORS.accent,
    transform: [{ rotate: '-35deg' }],
  },
  swapArrowLongReverse: {
    width: 8,
    height: 2,
    borderRadius: 1,
    backgroundColor: COLORS.accent,
    transform: [{ rotate: '35deg' }],
  },
  swapArrowShortReverse: {
    width: 6,
    height: 2,
    marginLeft: -1,
    borderRadius: 1,
    backgroundColor: COLORS.accent,
    transform: [{ rotate: '-35deg' }],
  },
  voiceSection: {
    alignItems: 'center',
    marginBottom: 28,
  },
  voiceButtonWrap: {
    width: 198,
    height: 198,
    alignItems: 'center',
    justifyContent: 'center',
  },
  voiceButton: {
    width: '100%',
    height: '100%',
    borderRadius: 95,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: 'rgba(255,255,255,0.98)',
    borderWidth: 1,
    borderColor: 'rgba(79, 123, 255, 0.16)',
    shadowColor: COLORS.accent,
    shadowOpacity: 0.16,
    shadowRadius: 26,
    shadowOffset: {
      width: 0,
      height: 14,
    },
    elevation: 7,
  },
  voiceButtonPressed: {
    transform: [{ scale: 0.99 }],
  },
  voiceButtonRecording: {
    borderColor: 'rgba(239, 68, 68, 0.34)',
    shadowColor: 'rgba(239, 68, 68, 0.9)',
    shadowOpacity: 0.42,
    shadowRadius: 36,
    elevation: 8,
  },
  recordingRing: {
    position: 'absolute',
    width: 196,
    height: 196,
    borderRadius: 98,
    borderWidth: 1,
    borderColor: 'rgba(239, 68, 68, 0.36)',
    backgroundColor: 'transparent',
  },
  recordingRingActive: {
    borderColor: 'rgba(239, 68, 68, 0.42)',
  },
  recordingGlow: {
    position: 'absolute',
    width: 176,
    height: 176,
    borderRadius: 88,
    backgroundColor: COLORS.recordingSoft,
  },
  voiceGlow: {
    position: 'absolute',
    width: 156,
    height: 156,
    borderRadius: 78,
    backgroundColor: COLORS.accentSoft,
  },
  voiceButtonInner: {
    position: 'relative',
    width: 130,
    height: 130,
    borderRadius: 65,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: COLORS.accent,
    overflow: 'hidden',
    shadowOpacity: 0.3,
    shadowRadius: 20,
    shadowOffset: {
      width: 0,
      height: 10,
    },
    elevation: 4,
  },
  voiceButtonRecordingOverlay: {
    ...StyleSheet.absoluteFill,
    backgroundColor: COLORS.recording,
  },
  recordingHint: {
    marginTop: 14,
    color: COLORS.muted,
    fontSize: 13,
    fontWeight: '500',
    letterSpacing: 0.1,
  },
  recordingHintActive: {
    color: COLORS.accent,
  },
  micIcon: {
    width: 30,
    height: 50,
    alignItems: 'center',
    justifyContent: 'flex-start',
  },
  micHead: {
    width: 18,
    height: 24,
    borderRadius: 9,
    backgroundColor: COLORS.surface,
  },
  micStem: {
    width: 7,
    height: 15,
    marginTop: 3,
    borderRadius: 3.5,
    backgroundColor: COLORS.surface,
  },
  micBase: {
    width: 20,
    height: 6,
    marginTop: 4,
    borderRadius: 3,
    backgroundColor: COLORS.surface,
  },
  micStand: {
    width: 28,
    height: 2,
    marginTop: 5,
    borderRadius: 1,
    backgroundColor: COLORS.surface,
    opacity: 0.85,
  },
  card: {
    borderRadius: 24,
    paddingHorizontal: 18,
    paddingVertical: 17,
    marginBottom: 15,
    borderWidth: 1,
    borderColor: COLORS.border,
    shadowColor: '#000000',
    shadowOpacity: 0.05,
    shadowRadius: 14,
    shadowOffset: {
      width: 0,
      height: 7,
    },
    elevation: 1,
  },
  cardSurface: {
    backgroundColor: 'rgba(255, 255, 255, 0.96)',
  },
  cardHighlighted: {
    backgroundColor: 'rgba(234, 240, 255, 0.96)',
    borderColor: 'rgba(79, 123, 255, 0.14)',
  },
  cardHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginBottom: 14,
  },
  cardTitle: {
    color: COLORS.muted,
    fontSize: 12,
    fontWeight: '600',
    letterSpacing: 0.8,
    textTransform: 'uppercase',
  },
  cardAction: {
    marginLeft: 12,
  },
  cardActionRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
  },
  cardBody: {
    width: '100%',
    alignSelf: 'stretch',
  },
  cardHelperText: {
    marginBottom: 10,
    color: COLORS.muted,
    fontSize: 13,
    lineHeight: 19,
    fontWeight: '500',
  },
  outputBody: {
    minHeight: 112,
    justifyContent: 'flex-start',
    gap: 12,
  },
  statusBadge: {
    alignSelf: 'flex-start',
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: 999,
    borderWidth: 1,
  },
  statusBadgeIdle: {
    backgroundColor: 'rgba(79, 123, 255, 0.08)',
    borderColor: 'rgba(79, 123, 255, 0.18)',
  },
  statusBadgeLoading: {
    backgroundColor: 'rgba(79, 123, 255, 0.12)',
    borderColor: 'rgba(79, 123, 255, 0.28)',
  },
  statusBadgeReady: {
    backgroundColor: 'rgba(16, 185, 129, 0.10)',
    borderColor: 'rgba(16, 185, 129, 0.22)',
  },
  statusBadgeError: {
    backgroundColor: 'rgba(239, 68, 68, 0.10)',
    borderColor: 'rgba(239, 68, 68, 0.22)',
  },
  statusBadgeText: {
    fontSize: 12,
    lineHeight: 16,
    fontWeight: '700',
    letterSpacing: 0.4,
  },
  statusBadgeTextIdle: {
    color: COLORS.accent,
  },
  statusBadgeTextLoading: {
    color: COLORS.accent,
  },
  statusBadgeTextReady: {
    color: '#059669',
  },
  statusBadgeTextError: {
    color: COLORS.recording,
  },
  downloadModelButton: {
    minHeight: 36,
    paddingHorizontal: 12,
    borderRadius: 18,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: COLORS.accentSoft,
    borderWidth: 1,
    borderColor: COLORS.accentBorder,
  },
  downloadModelButtonPressed: {
    transform: [{ scale: 0.98 }],
    backgroundColor: 'rgba(79, 123, 255, 0.18)',
  },
  downloadModelButtonLoading: {
    opacity: 0.72,
  },
  downloadModelButtonText: {
    color: COLORS.accent,
    fontSize: 12,
    lineHeight: 16,
    fontWeight: '700',
    letterSpacing: 0.2,
  },
  inputText: {
    color: COLORS.text,
    fontSize: 17,
    lineHeight: 27,
    fontWeight: '500',
    letterSpacing: -0.1,
    minHeight: 120,
    paddingVertical: 0,
    paddingHorizontal: 0,
    width: '100%',
    textAlignVertical: 'top',
  },
  readOnlyTextInput: {
    paddingTop: 2,
  },
  translationText: {
    color: COLORS.text,
    fontSize: 19,
    lineHeight: 30,
    fontWeight: '600',
    letterSpacing: -0.15,
    width: '100%',
    flexShrink: 1,
  },
  translationSpelling: {
    marginTop: 8,
    color: COLORS.muted,
    fontSize: 12,
    lineHeight: 16,
    fontWeight: '500',
    letterSpacing: 0.2,
    width: '100%',
    flexShrink: 1,
  },
  downloadProgressSection: {
    width: '100%',
    marginTop: 12,
  },
  downloadProgressText: {
    marginBottom: 8,
    color: COLORS.muted,
    fontSize: 12,
    lineHeight: 16,
    fontWeight: '600',
    letterSpacing: 0.2,
  },
  downloadProgressPercent: {
    marginTop: 8,
    color: COLORS.accent,
    fontSize: 12,
    lineHeight: 16,
    fontWeight: '700',
    letterSpacing: 0.2,
  },
  downloadProgressTrack: {
    width: '100%',
    height: 8,
    borderRadius: 999,
    backgroundColor: 'rgba(79, 123, 255, 0.10)',
    overflow: 'hidden',
  },
  downloadProgressFill: {
    width: '100%',
    height: '100%',
    borderRadius: 999,
    backgroundColor: COLORS.accent,
  },
  placeholderText: {
    color: COLORS.placeholder,
  },
  speakerButton: {
    width: 42,
    height: 42,
    borderRadius: 21,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: 'rgba(255,255,255,0.98)',
    borderWidth: 1,
    borderColor: '#DCE3F0',
  },
  speakerButtonPressed: {
    transform: [{ scale: 0.96 }],
    borderColor: COLORS.accentBorder,
    backgroundColor: '#F4F7FF',
  },
  speakerButtonSpeaking: {
    borderColor: 'rgba(79, 123, 255, 0.42)',
    backgroundColor: 'rgba(75, 122, 246, 0.16)',
  },
  clearTranslationButton: {
    width: 36,
    height: 36,
    borderRadius: 18,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: 'rgba(255,255,255,0.98)',
    borderWidth: 1,
    borderColor: '#DCE3F0',
  },
  clearTranslationButtonPressed: {
    transform: [{ scale: 0.96 }],
    borderColor: COLORS.accentBorder,
    backgroundColor: '#F4F7FF',
  },
  clearTranslationIcon: {
    color: COLORS.text,
    fontSize: 21,
    lineHeight: 21,
    marginTop: -1,
    fontWeight: '500',
  },
  speakerIcon: {
    width: 22,
    height: 20,
    justifyContent: 'center',
    alignItems: 'flex-start',
  },
  speakerBody: {
    width: 7,
    height: 12,
    backgroundColor: COLORS.accent,
    borderTopLeftRadius: 2,
    borderBottomLeftRadius: 2,
    borderTopRightRadius: 1,
    borderBottomRightRadius: 1,
  },
  speakerCone: {
    position: 'absolute',
    left: 6,
    width: 0,
    height: 0,
    borderTopWidth: 6,
    borderBottomWidth: 6,
    borderLeftWidth: 8,
    borderTopColor: 'transparent',
    borderBottomColor: 'transparent',
    borderLeftColor: COLORS.accent,
  },
  speakerWaveSmall: {
    position: 'absolute',
    left: 14,
    width: 7,
    height: 7,
    borderRadius: 3.5,
    borderWidth: 1.5,
    borderColor: COLORS.accent,
    borderLeftColor: 'transparent',
    borderTopColor: 'transparent',
    borderBottomColor: 'transparent',
    transform: [{ scaleY: 1.1 }],
  },
  speakerWaveLarge: {
    position: 'absolute',
    left: 18,
    width: 10,
    height: 10,
    borderRadius: 5,
    borderWidth: 1.5,
    borderColor: COLORS.accent,
    borderLeftColor: 'transparent',
    borderTopColor: 'transparent',
    borderBottomColor: 'transparent',
    transform: [{ scaleY: 1.2 }],
  },
  actionRow: {
    flexDirection: 'row',
    gap: 12,
    marginTop: 8,
  },
  actionButton: {
    flex: 1,
    minHeight: 54,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: 19,
    borderWidth: 1,
    paddingHorizontal: 16,
  },
  actionButtonNeutral: {
    borderColor: '#DDE4EE',
    backgroundColor: 'rgba(255,255,255,0.95)',
  },
  actionButtonAccent: {
    borderColor: 'rgba(79, 123, 255, 0.20)',
    backgroundColor: '#F4F7FF',
  },
  actionButtonPressed: {
    transform: [{ scale: 0.98 }],
  },
  actionButtonText: {
    fontSize: 16,
    fontWeight: '600',
  },
  actionButtonTextNeutral: {
    color: COLORS.text,
  },
  actionButtonTextAccent: {
    color: COLORS.accent,
  },
  copyHint: {
    alignSelf: 'center',
    marginTop: 12,
    paddingHorizontal: 14,
    paddingVertical: 9,
    borderRadius: 999,
    backgroundColor: 'rgba(17, 17, 17, 0.92)',
  },
  copyHintText: {
    color: COLORS.surface,
    fontSize: 13,
    fontWeight: '600',
  },
  speechHint: {
    alignSelf: 'center',
    marginTop: 10,
    paddingHorizontal: 14,
    paddingVertical: 9,
    borderRadius: 999,
    backgroundColor: 'rgba(75, 122, 246, 0.12)',
  },
  speechHintText: {
    color: COLORS.accent,
    fontSize: 13,
    fontWeight: '600',
  },
  modalOverlay: {
    flex: 1,
    justifyContent: 'flex-end',
    backgroundColor: 'rgba(10, 14, 20, 0.34)',
  },
  modalBackdrop: {
    ...StyleSheet.absoluteFill,
  },
  modalSheet: {
    paddingTop: 10,
    paddingHorizontal: 18,
    paddingBottom: 22,
    borderTopLeftRadius: 30,
    borderTopRightRadius: 30,
    backgroundColor: COLORS.surface,
    borderTopWidth: 1,
    borderColor: 'rgba(220, 228, 238, 0.8)',
    maxHeight: '82%',
  },
  modalHandle: {
    alignSelf: 'center',
    width: 46,
    height: 5,
    borderRadius: 999,
    backgroundColor: '#D9DEE8',
    marginBottom: 14,
  },
  modalTitle: {
    color: COLORS.text,
    fontSize: 22,
    fontWeight: '700',
    letterSpacing: -0.4,
  },
  modalSubtitle: {
    marginTop: 6,
    color: COLORS.muted,
    fontSize: 14,
    lineHeight: 20,
  },
  searchField: {
    marginTop: 16,
    marginBottom: 14,
    minHeight: 52,
    paddingHorizontal: 14,
    flexDirection: 'row',
    alignItems: 'center',
    borderRadius: 18,
    borderWidth: 1,
    borderColor: COLORS.border,
    backgroundColor: COLORS.surfaceSoft,
  },
  searchIcon: {
    marginRight: 10,
    color: COLORS.muted,
    fontSize: 18,
    fontWeight: '600',
  },
  searchInput: {
    flex: 1,
    color: COLORS.text,
    fontSize: 16,
    paddingVertical: 0,
  },
  searchClearButton: {
    width: 30,
    height: 30,
    borderRadius: 15,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: COLORS.surface,
  },
  searchClearText: {
    color: COLORS.muted,
    fontSize: 21,
    lineHeight: 21,
    marginTop: -1,
  },
  languageList: {
    paddingBottom: 12,
  },
  languageOption: {
    minHeight: 54,
    paddingHorizontal: 14,
    borderRadius: 16,
    marginBottom: 10,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    borderWidth: 1,
    borderColor: 'transparent',
    backgroundColor: COLORS.surfaceSoft,
  },
  languageOptionContent: {
    flex: 1,
    paddingRight: 12,
  },
  languageOptionPressed: {
    transform: [{ scale: 0.99 }],
  },
  languageOptionSelected: {
    borderColor: COLORS.accentBorder,
    backgroundColor: '#FBFCFF',
  },
  languageOptionUnavailable: {
    opacity: 0.55,
  },
  languageOptionText: {
    color: COLORS.text,
    fontSize: 16,
    fontWeight: '500',
  },
  languageOptionTextSelected: {
    color: COLORS.accent,
    fontWeight: '700',
  },
  languageOptionTextUnavailable: {
    color: COLORS.muted,
  },
  languageAvailability: {
    marginTop: 4,
    alignSelf: 'flex-start',
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: 999,
    backgroundColor: 'rgba(17, 24, 39, 0.06)',
    color: COLORS.muted,
    fontSize: 11,
    fontWeight: '600',
    letterSpacing: 0.2,
    textTransform: 'uppercase',
  },
  languageCheck: {
    color: COLORS.accent,
    fontSize: 16,
    fontWeight: '700',
  },
  emptyState: {
    alignItems: 'center',
    paddingVertical: 30,
  },
  emptyStateTitle: {
    color: COLORS.text,
    fontSize: 16,
    fontWeight: '600',
  },
  emptyStateText: {
    marginTop: 6,
    color: COLORS.muted,
    fontSize: 14,
  },
});

export default App;



