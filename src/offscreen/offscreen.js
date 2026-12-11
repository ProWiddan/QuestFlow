/**
 * QuestFlow Offscreen Keep-Alive
 * Plays a locally generated silent WAV loop to prevent browser throttling
 * of background Discord tabs during active quest automation.
 */

let audio = null;
let audioObjectUrl = null;
let retryTimer = null;
let explicitStop = false;

/**
 * Build a minimal 1-second 8kHz 8-bit mono silent PCM WAV Blob URL.
 * Requires zero network requests or external assets.
 */
function createSilentWavUrl() {
  const sampleRate = 8000;
  const numSamples = sampleRate;
  const buffer = new ArrayBuffer(44 + numSamples);
  const view = new DataView(buffer);

  const writeStr = (offset, str) => {
    for (let i = 0; i < str.length; i += 1) {
      view.setUint8(offset + i, str.charCodeAt(i));
    }
  };

  writeStr(0, "RIFF");
  view.setUint32(4, 36 + numSamples, true);
  writeStr(8, "WAVE");
  writeStr(12, "fmt ");
  view.setUint32(16, 16, true); // PCM chunk size
  view.setUint16(20, 1, true); // PCM format
  view.setUint16(22, 1, true); // Mono
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate, true); // Byte rate
  view.setUint16(32, 1, true); // Block align
  view.setUint16(34, 8, true); // Bits per sample
  writeStr(36, "data");
  view.setUint32(40, numSamples, true);

  // 8-bit unsigned PCM silence is 128
  new Uint8Array(buffer, 44).fill(128);
  const blob = new Blob([buffer], { type: "audio/wav" });
  return URL.createObjectURL(blob);
}

function updateMetadata(metadata) {
  if (!("mediaSession" in navigator) || !metadata) return;
  try {
    navigator.mediaSession.metadata = new MediaMetadata({
      title: metadata.title || "QuestFlow",
      artist: metadata.artist || "Discord Quest Automation",
      album: metadata.album || "QuestFlow"
    });
    navigator.mediaSession.playbackState = audio ? "playing" : "none";
  } catch {
    // Ignore mediaSession errors in restricted contexts
  }
}

function scheduleRetry() {
  if (!audio || explicitStop || retryTimer) return;
  retryTimer = setTimeout(() => {
    retryTimer = null;
    if (audio && !explicitStop) {
      audio.play().catch(scheduleRetry);
    }
  }, 2000);
}

async function startKeepAlive(metadata) {
  explicitStop = false;
  if (!audio) {
    audioObjectUrl = createSilentWavUrl();
    audio = new Audio(audioObjectUrl);
    audio.loop = true;
    audio.volume = 0.001;
    audio.preload = "auto";
    audio.addEventListener("pause", scheduleRetry);
    audio.addEventListener("stalled", scheduleRetry);
    audio.addEventListener("error", scheduleRetry);
  }
  updateMetadata(metadata);
  try {
    await audio.play();
    return true;
  } catch {
    scheduleRetry();
    return false;
  }
}

function stopKeepAlive() {
  explicitStop = true;
  if (retryTimer) {
    clearTimeout(retryTimer);
    retryTimer = null;
  }
  if (audio) {
    audio.removeEventListener("pause", scheduleRetry);
    audio.removeEventListener("stalled", scheduleRetry);
    audio.removeEventListener("error", scheduleRetry);
    audio.pause();
    audio.removeAttribute("src");
    audio.load();
    audio = null;
  }
  if (audioObjectUrl) {
    URL.revokeObjectURL(audioObjectUrl);
    audioObjectUrl = null;
  }
  if ("mediaSession" in navigator) {
    try {
      navigator.mediaSession.playbackState = "none";
      navigator.mediaSession.metadata = null;
    } catch {
      // Ignore
    }
  }
}

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  if (message?.target !== "questflow-offscreen") return false;

  if (message.type === "start") {
    startKeepAlive(message.metadata).then((ok) => sendResponse({ ok }));
    return true;
  }
  if (message.type === "metadata") {
    updateMetadata(message.metadata);
    sendResponse({ ok: true });
    return false;
  }
  if (message.type === "stop") {
    stopKeepAlive();
    sendResponse({ ok: true });
    return false;
  }
  return false;
});
