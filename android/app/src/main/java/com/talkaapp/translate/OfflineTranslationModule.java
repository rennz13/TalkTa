package com.talkaapp.translate;

import androidx.annotation.NonNull;

import com.facebook.react.bridge.Promise;
import com.facebook.react.bridge.ReactApplicationContext;
import com.facebook.react.bridge.ReactContextBaseJavaModule;
import com.facebook.react.bridge.ReactMethod;
import com.google.android.gms.tasks.Task;
import com.google.android.gms.tasks.Tasks;
import com.google.mlkit.common.model.DownloadConditions;
import com.google.mlkit.common.model.RemoteModelManager;
import com.google.mlkit.nl.languageid.LanguageIdentifier;
import com.google.mlkit.nl.languageid.LanguageIdentification;
import com.google.mlkit.nl.translate.Translation;
import com.google.mlkit.nl.translate.TranslateLanguage;
import com.google.mlkit.nl.translate.TranslateRemoteModel;
import com.google.mlkit.nl.translate.Translator;
import com.google.mlkit.nl.translate.TranslatorOptions;

import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

public class OfflineTranslationModule extends ReactContextBaseJavaModule {
  private static final String DETECT_LANGUAGE_LABEL = "Detect language";

  private final ExecutorService executor = Executors.newSingleThreadExecutor();
  private final Map<String, Translator> translatorCache = new ConcurrentHashMap<>();
  private final LanguageIdentifier languageIdentifier = LanguageIdentification.getClient();

  public OfflineTranslationModule(ReactApplicationContext reactContext) {
    super(reactContext);
  }

  @NonNull
  @Override
  public String getName() {
    return "OfflineTranslationModule";
  }

  @ReactMethod
  public void addListener(String eventName) {
    // Required for NativeEventEmitter compatibility.
  }

  @ReactMethod
  public void removeListeners(double count) {
    // Required for NativeEventEmitter compatibility.
  }

  @ReactMethod
  public void isModelDownloaded(final String targetLanguage, final Promise promise) {
    final String target = targetLanguage == null ? "" : targetLanguage.trim();

    if (target.isEmpty()) {
      promise.reject("E_TARGET", "A target language is required.");
      return;
    }

    executor.execute(() -> {
      try {
        String resolvedTargetTag = resolveTargetLanguageTag(target);
        if (resolvedTargetTag == null) {
          promise.reject("E_TARGET", "Unsupported target language: " + target);
          return;
        }

        String resolvedTarget = TranslateLanguage.fromLanguageTag(resolvedTargetTag);
        if (resolvedTarget == null) {
          promise.reject("E_TARGET", "Unsupported target language tag: " + resolvedTargetTag);
          return;
        }

        TranslateRemoteModel remoteModel = new TranslateRemoteModel.Builder(resolvedTarget).build();
        Task<Boolean> task = RemoteModelManager.getInstance()
          .isModelDownloaded(remoteModel);
        promise.resolve(Tasks.await(task));
      } catch (Exception exception) {
        promise.reject("E_MODEL_CHECK", exception);
      }
    });
  }

  @ReactMethod
  public void downloadModel(
    final String targetLanguage,
    final boolean requireWifi,
    final Promise promise
  ) {
    final String target = targetLanguage == null ? "" : targetLanguage.trim();

    if (target.isEmpty()) {
      promise.reject("E_TARGET", "A target language is required.");
      return;
    }

    executor.execute(() -> {
      try {
        String resolvedTargetTag = resolveTargetLanguageTag(target);
        if (resolvedTargetTag == null) {
          promise.reject("E_TARGET", "Unsupported target language: " + target);
          return;
        }

        String resolvedTarget = TranslateLanguage.fromLanguageTag(resolvedTargetTag);
        if (resolvedTarget == null) {
          promise.reject("E_TARGET", "Unsupported target language tag: " + resolvedTargetTag);
          return;
        }

        TranslateRemoteModel remoteModel = new TranslateRemoteModel.Builder(resolvedTarget).build();
        DownloadConditions.Builder builder = new DownloadConditions.Builder();
        if (requireWifi) {
          builder.requireWifi();
        }

        Tasks.await(
          RemoteModelManager.getInstance().download(remoteModel, builder.build())
        );
        promise.resolve(true);
      } catch (Exception exception) {
        promise.reject("E_MODEL_DOWNLOAD", exception);
      }
    });
  }

  @ReactMethod
  public void translate(final String text, final String sourceLanguage, final String targetLanguage, final Promise promise) {
    final String source = sourceLanguage == null ? "" : sourceLanguage.trim();
    final String target = targetLanguage == null ? "" : targetLanguage.trim();
    final String input = text == null ? "" : text.trim();

    if (input.isEmpty()) {
      promise.resolve("");
      return;
    }

    if (target.isEmpty()) {
      promise.reject("E_TARGET", "A target language is required.");
      return;
    }

    if (source.equalsIgnoreCase(target)) {
      promise.resolve(input);
      return;
    }

    executor.execute(() -> {
      try {
        String resolvedSourceTag = resolveSourceLanguageTag(input, source);
        String resolvedTargetTag = resolveTargetLanguageTag(target);

        if (resolvedSourceTag == null) {
          promise.reject("E_SOURCE", "Unsupported source language: " + source);
          return;
        }

        if (resolvedTargetTag == null) {
          promise.reject("E_TARGET", "Unsupported target language: " + target);
          return;
        }

        String resolvedSource = TranslateLanguage.fromLanguageTag(resolvedSourceTag);
        String resolvedTarget = TranslateLanguage.fromLanguageTag(resolvedTargetTag);

        if (resolvedSource == null) {
          promise.reject("E_SOURCE", "Unsupported source language tag: " + resolvedSourceTag);
          return;
        }

        if (resolvedTarget == null) {
          promise.reject("E_TARGET", "Unsupported target language tag: " + resolvedTargetTag);
          return;
        }

        if (resolvedSource.equals(resolvedTarget)) {
          promise.resolve(input);
          return;
        }

        Translator translator = getTranslator(resolvedSource, resolvedTarget);
        Tasks.await(translator.downloadModelIfNeeded());
        String translated = Tasks.await(translator.translate(input));
        promise.resolve(translated);
      } catch (Exception exception) {
        promise.reject("E_TRANSLATE", exception);
      }
    });
  }

  @Override
  public void invalidate() {
    for (Translator translator : translatorCache.values()) {
      try {
        translator.close();
      } catch (Exception ignored) {
      }
    }

    try {
      languageIdentifier.close();
    } catch (Exception ignored) {
    }

    translatorCache.clear();
    executor.shutdownNow();
    super.invalidate();
  }

  private Translator getTranslator(String sourceLanguage, String targetLanguage) {
    String key = sourceLanguage + "->" + targetLanguage;
    Translator cached = translatorCache.get(key);
    if (cached != null) {
      return cached;
    }

    TranslatorOptions options = new TranslatorOptions.Builder()
      .setSourceLanguage(sourceLanguage)
      .setTargetLanguage(targetLanguage)
      .build();

    Translator created = Translation.getClient(options);
    Translator existing = translatorCache.putIfAbsent(key, created);
    return existing != null ? existing : created;
  }

  private String resolveSourceLanguageTag(String input, String sourceLanguage) throws Exception {
    if (DETECT_LANGUAGE_LABEL.equals(sourceLanguage)) {
      String detected = Tasks.await(languageIdentifier.identifyLanguage(input));
      if (detected == null || "und".equals(detected)) {
        return "en";
      }
      return detected;
    }

    return resolveTargetLanguageTag(sourceLanguage);
  }

  private String resolveTargetLanguageTag(String languageName) {
    switch (languageName) {
      case "Arabic":
        return "ar";
      case "Bengali":
        return "bn";
      case "Chinese (Simplified)":
        return "zh";
      case "Chinese (Traditional)":
        return "zh-TW";
      case "Danish":
        return "da";
      case "Dutch":
        return "nl";
      case "English":
        return "en";
      case "Filipino":
        return "tl";
      case "French":
        return "fr";
      case "German":
        return "de";
      case "Hindi":
        return "hi";
      case "Indonesian":
        return "id";
      case "Italian":
        return "it";
      case "Japanese":
        return "ja";
      case "Korean":
        return "ko";
      case "Malay":
        return "ms";
      case "Norwegian":
        return "nb";
      case "Polish":
        return "pl";
      case "Portuguese":
        return "pt";
      case "Russian":
        return "ru";
      case "Spanish":
        return "es";
      case "Swedish":
        return "sv";
      case "Thai":
        return "th";
      case "Turkish":
        return "tr";
      case "Ukrainian":
        return "uk";
      case "Vietnamese":
        return "vi";
      case DETECT_LANGUAGE_LABEL:
        return "en";
      default:
        return null;
    }
  }
}
