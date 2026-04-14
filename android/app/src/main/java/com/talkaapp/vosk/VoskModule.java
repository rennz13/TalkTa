package com.talkaapp.vosk;

import android.content.res.AssetManager;
import android.media.AudioFormat;
import android.media.AudioRecord;
import android.media.MediaRecorder;
import android.os.Process;
import android.util.Log;

import androidx.annotation.NonNull;

import com.facebook.react.bridge.Arguments;
import com.facebook.react.bridge.Promise;
import com.facebook.react.bridge.ReactApplicationContext;
import com.facebook.react.bridge.ReactContextBaseJavaModule;
import com.facebook.react.bridge.ReactMethod;
import com.facebook.react.bridge.WritableMap;
import com.facebook.react.modules.core.DeviceEventManagerModule;

import org.json.JSONObject;
import org.vosk.Model;
import org.vosk.Recognizer;

import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.atomic.AtomicBoolean;

public class VoskModule extends ReactContextBaseJavaModule {
  private static final String TAG = "VoskModule";
  private static final int SAMPLE_RATE = 16000;
  private static final String EVENT_PARTIAL = "onPartial";
  private static final String EVENT_RESULT = "onResult";
  private static final String EVENT_ERROR = "onError";

  private final ReactApplicationContext reactContext;
  private final ExecutorService executor = Executors.newSingleThreadExecutor();
  private final Map<String, Model> modelCache = new ConcurrentHashMap<>();
  private final AtomicBoolean isListening = new AtomicBoolean(false);
  private final AtomicBoolean stopRequested = new AtomicBoolean(false);
  private final AtomicBoolean cancelRequested = new AtomicBoolean(false);

  private volatile Thread recognitionThread;
  private volatile AudioRecord audioRecord;
  private volatile Recognizer recognizer;
  private volatile String activeModelName;
  private volatile String lastFinalText = "";

  public VoskModule(ReactApplicationContext reactContext) {
    super(reactContext);
    this.reactContext = reactContext;
  }

  @NonNull
  @Override
  public String getName() {
    return "VoskModule";
  }

  @ReactMethod
  public void addListener(String eventName) {
    // Required for NativeEventEmitter on Android.
  }

  @ReactMethod
  public void removeListeners(double count) {
    // Required for NativeEventEmitter on Android.
  }

  @ReactMethod
  public void startListening(final String modelName, final Promise promise) {
    final String requestedModel = modelName == null ? "" : modelName.trim();
    if (requestedModel.isEmpty()) {
      promise.reject("E_MODEL", "A Vosk model name is required.");
      return;
    }

    if (!isListening.compareAndSet(false, true)) {
      promise.reject("E_BUSY", "Vosk is already listening.");
      return;
    }

    stopRequested.set(false);
    cancelRequested.set(false);
    lastFinalText = "";

    executor.execute(new Runnable() {
      @Override
      public void run() {
        try {
          Model model = loadModel(requestedModel);
          Recognizer localRecognizer = new Recognizer(model, SAMPLE_RATE);
          int minBufferSize = AudioRecord.getMinBufferSize(
            SAMPLE_RATE,
            AudioFormat.CHANNEL_IN_MONO,
            AudioFormat.ENCODING_PCM_16BIT
          );

          if (minBufferSize <= 0) {
            throw new IllegalStateException("Unable to determine a valid audio buffer size.");
          }

          int bufferSize = Math.max(minBufferSize, SAMPLE_RATE);
          AudioRecord localAudioRecord = new AudioRecord(
            MediaRecorder.AudioSource.VOICE_RECOGNITION,
            SAMPLE_RATE,
            AudioFormat.CHANNEL_IN_MONO,
            AudioFormat.ENCODING_PCM_16BIT,
            bufferSize
          );

          if (localAudioRecord.getState() != AudioRecord.STATE_INITIALIZED) {
            localAudioRecord.release();
            throw new IllegalStateException("AudioRecord could not be initialized.");
          }

          recognizer = localRecognizer;
          audioRecord = localAudioRecord;
          activeModelName = requestedModel;

          localAudioRecord.startRecording();
          startRecognitionLoop(localAudioRecord, localRecognizer, bufferSize);
          promise.resolve(null);
        } catch (Exception exception) {
          cleanupSession();
          isListening.set(false);
          promise.reject("E_START", exception);
        }
      }
    });
  }

  @ReactMethod
  public void stopListening(final Promise promise) {
    requestStop(false);
    promise.resolve(null);
  }

  @ReactMethod
  public void cancelListening(final Promise promise) {
    cancelRequested.set(true);
    requestStop(true);
    promise.resolve(null);
  }

  @Override
  public void invalidate() {
    requestStop(true);
    cleanupSession();
    executor.shutdownNow();
    super.invalidate();
  }

  private void startRecognitionLoop(final AudioRecord localAudioRecord, final Recognizer localRecognizer, final int bufferSize) {
    recognitionThread = new Thread(new Runnable() {
      @Override
      public void run() {
        Process.setThreadPriority(Process.THREAD_PRIORITY_AUDIO);

        byte[] buffer = new byte[bufferSize];
        try {
          while (!stopRequested.get()) {
            int read = localAudioRecord.read(buffer, 0, buffer.length);
            if (read <= 0) {
              continue;
            }

            boolean isFinalSegment = localRecognizer.acceptWaveForm(buffer, read);
            if (isFinalSegment) {
              String resultJson = localRecognizer.getResult();
              emitRecognitionEvent(EVENT_RESULT, resultJson, true);
            } else {
              emitRecognitionEvent(EVENT_PARTIAL, localRecognizer.getPartialResult(), false);
            }
          }

          if (!cancelRequested.get()) {
            String finalJson = localRecognizer.getFinalResult();
            if (finalJson != null && !finalJson.isEmpty()) {
              emitRecognitionEvent(EVENT_RESULT, finalJson, true);
            }
          }
        } catch (Exception exception) {
          emitError("Recognition failed: " + exception.getMessage());
        } finally {
          cleanupAudioOnly(localAudioRecord);
          isListening.set(false);
          stopRequested.set(false);
          cancelRequested.set(false);
          recognitionThread = null;
          recognizer = null;
          audioRecord = null;
          activeModelName = null;
        }
      }
    }, "VoskRecognitionThread");
    recognitionThread.start();
  }

  private void requestStop(boolean cancel) {
    stopRequested.set(true);
    if (cancel) {
      cancelRequested.set(true);
    }

    AudioRecord localAudioRecord = audioRecord;
    if (localAudioRecord != null) {
      try {
        localAudioRecord.stop();
      } catch (Exception ignored) {
      }
    }
  }

  private void cleanupSession() {
    cleanupAudioOnly(audioRecord);
    audioRecord = null;
    recognizer = null;
    recognitionThread = null;
    activeModelName = null;
    isListening.set(false);
    stopRequested.set(false);
    cancelRequested.set(false);
  }

  private void cleanupAudioOnly(AudioRecord localAudioRecord) {
    if (localAudioRecord == null) {
      return;
    }

    try {
      localAudioRecord.release();
    } catch (Exception ignored) {
    }
  }

  private Model loadModel(String modelName) throws IOException {
    Model cachedModel = modelCache.get(modelName);
    if (cachedModel != null) {
      return cachedModel;
    }

    File modelsRoot = new File(reactContext.getFilesDir(), "vosk-models");
    if (!modelsRoot.exists() && !modelsRoot.mkdirs()) {
      throw new IOException("Unable to create model cache directory.");
    }

    File modelRoot = new File(modelsRoot, modelName);
    File actualModelRoot = resolveActualModelRoot(modelRoot, modelName);

    if (!isValidModelRoot(actualModelRoot)) {
      copyAssetDirectory(reactContext.getAssets(), modelName, modelRoot);
      actualModelRoot = resolveActualModelRoot(modelRoot, modelName);
    }

    if (!isValidModelRoot(actualModelRoot)) {
      throw new IOException("Model directory not found after copying assets: " + modelName);
    }

    Model model = new Model(actualModelRoot.getAbsolutePath());
    modelCache.put(modelName, model);
    return model;
  }

  private File resolveActualModelRoot(File modelRoot, String modelName) {
    File nestedRoot = new File(modelRoot, modelName);
    if (nestedRoot.exists() && nestedRoot.isDirectory()) {
      return nestedRoot;
    }

    return modelRoot;
  }

  private boolean isValidModelRoot(File modelRoot) {
    if (modelRoot == null || !modelRoot.exists() || !modelRoot.isDirectory()) {
      return false;
    }

    return new File(modelRoot, "am").exists()
      || new File(modelRoot, "conf").exists()
      || new File(modelRoot, "model.conf").exists()
      || new File(modelRoot, "graph").exists();
  }

  private void copyAssetDirectory(AssetManager assetManager, String assetPath, File destinationDir) throws IOException {
    String[] children = assetManager.list(assetPath);

    if (children == null || children.length == 0) {
      File parent = destinationDir.getParentFile();
      if (parent != null && !parent.exists() && !parent.mkdirs()) {
        throw new IOException("Unable to create parent directory for " + destinationDir.getAbsolutePath());
      }

      try (InputStream inputStream = assetManager.open(assetPath);
           FileOutputStream outputStream = new FileOutputStream(destinationDir)) {
        byte[] buffer = new byte[8192];
        int bytesRead;
        while ((bytesRead = inputStream.read(buffer)) != -1) {
          outputStream.write(buffer, 0, bytesRead);
        }
      }
      return;
    }

    if (!destinationDir.exists() && !destinationDir.mkdirs()) {
      throw new IOException("Unable to create directory " + destinationDir.getAbsolutePath());
    }

    for (String child : children) {
      copyAssetDirectory(assetManager, assetPath + "/" + child, new File(destinationDir, child));
    }
  }

  private void emitRecognitionEvent(String eventName, String rawJson, boolean finalResult) {
    if (rawJson == null) {
      return;
    }

    String text = extractTextFromResult(rawJson, finalResult);
    if (text == null) {
      text = "";
    }

    if (text.isEmpty() && EVENT_PARTIAL.equals(eventName)) {
      return;
    }

    if (finalResult && text.equals(lastFinalText)) {
      return;
    }

    if (finalResult) {
      lastFinalText = text;
    }

    WritableMap payload = Arguments.createMap();
    payload.putString("value", text);
    payload.putString("raw", rawJson);
    payload.putString("modelName", activeModelName);
    payload.putBoolean("final", finalResult);

    reactContext
      .getJSModule(DeviceEventManagerModule.RCTDeviceEventEmitter.class)
      .emit(eventName, payload);
  }

  private String extractTextFromResult(String rawJson, boolean finalResult) {
    try {
      JSONObject jsonObject = new JSONObject(rawJson);
      if (finalResult) {
        return jsonObject.optString("text", "");
      }

      return jsonObject.optString("partial", "");
    } catch (Exception exception) {
      Log.w(TAG, "Unable to parse Vosk result JSON", exception);
      return rawJson;
    }
  }

  private void emitError(String message) {
    WritableMap payload = Arguments.createMap();
    payload.putString("message", message);
    payload.putString("code", "E_VOSK");
    payload.putString("modelName", activeModelName);

    reactContext
      .getJSModule(DeviceEventManagerModule.RCTDeviceEventEmitter.class)
      .emit(EVENT_ERROR, payload);
  }
}
