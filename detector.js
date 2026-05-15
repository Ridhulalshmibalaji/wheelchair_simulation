const COMMANDS = {
  forward: "MOVING FORWARD",
  left: "STEER RIGHT",
  center: "TURNING RIGHT",
  right: "STEER LEFT",
};

const ZONE_KEYS = ["left", "center", "right"];
const DETECT_BAND_START = 0.35;

const video = document.getElementById("video");
const overlay = document.getElementById("overlay");
const motionCanvas = document.getElementById("motion");
const commandEl = document.getElementById("command");
const statusEl = document.getElementById("status");
const btnStart = document.getElementById("btnStart");
const btnStop = document.getElementById("btnStop");
const btnCalibrate = document.getElementById("btnCalibrate");
const showMotion = document.getElementById("showMotion");
const sensitivityInput = document.getElementById("sensitivity");
const minAreaInput = document.getElementById("minArea");

const overlayCtx = overlay.getContext("2d", { willReadFrequently: true });
const motionCtx = motionCanvas.getContext("2d", { willReadFrequently: true });

let stream = null;
let running = false;
let animationId = null;
let background = null;
let calibrating = false;
let calibrationFrames = 0;
const CALIBRATION_COUNT = 30;
let activeZone = null;
let stableZone = null;
let stableCount = 0;
const STABLE_FRAMES = 4;

const captureCanvas = document.createElement("canvas");
const captureCtx = captureCanvas.getContext("2d", { willReadFrequently: true });

function setStatus(text) {
  statusEl.textContent = text;
}

function setCommand(zoneKey) {
  const text = COMMANDS[zoneKey];
  commandEl.textContent = text;
  commandEl.className = "command " + zoneKey;
}

function stopCamera() {
  running = false;
  if (animationId) {
    cancelAnimationFrame(animationId);
    animationId = null;
  }
  if (stream) {
    stream.getTracks().forEach((track) => track.stop());
    stream = null;
  }
  video.srcObject = null;
  background = null;
  activeZone = null;
  stableZone = null;
  stableCount = 0;
  overlayCtx.clearRect(0, 0, overlay.width, overlay.height);
  motionCtx.clearRect(0, 0, motionCanvas.width, motionCanvas.height);
  btnStart.disabled = false;
  btnStop.disabled = true;
  btnCalibrate.disabled = true;
  setStatus('Stopped. Click "Start camera" to run again.');
  setCommand("forward");
}

async function startCamera() {
  try {
    stream = await navigator.mediaDevices.getUserMedia({
      video: { facingMode: "user", width: { ideal: 640 }, height: { ideal: 480 } },
      audio: false,
    });
  } catch (err) {
    setStatus("Camera blocked or unavailable. Allow webcam access and use localhost.");
    console.error(err);
    return;
  }

  video.srcObject = stream;
  await video.play();

  const { videoWidth, videoHeight } = video;
  captureCanvas.width = videoWidth;
  captureCanvas.height = videoHeight;
  overlay.width = videoWidth;
  overlay.height = videoHeight;
  motionCanvas.width = videoWidth;
  motionCanvas.height = videoHeight;

  background = null;
  running = true;
  btnStart.disabled = true;
  btnStop.disabled = false;
  btnCalibrate.disabled = false;
  setStatus("Running — wave an object or step into each zone to test.");
  setCommand("forward");
  tick();
}

function beginCalibration() {
  calibrating = true;
  calibrationFrames = 0;
  background = null;
  setStatus("Calibrating background… hold still for a moment.");
}

function updateBackground(imageData) {
  const data = imageData.data;
  if (!background) {
    background = new Float32Array(data.length);
    for (let i = 0; i < data.length; i += 1) {
      background[i] = data[i];
    }
    return;
  }

  const alpha = calibrating ? 0.35 : 0.04;
  for (let i = 0; i < data.length; i += 1) {
    background[i] += alpha * (data[i] - background[i]);
  }
}

function buildMotionMask(imageData, threshold) {
  const { data, width, height } = imageData;
  const mask = new Uint8Array(width * height);
  const gray = new Uint8Array(width * height);

  for (let i = 0, p = 0; i < data.length; i += 4, p += 1) {
    const g = (data[i] + data[i + 1] + data[i + 2]) / 3;
    gray[p] = g;
    const diff = Math.abs(g - background[i]);
    mask[p] = diff > threshold ? 1 : 0;
  }

  const bandTop = Math.floor(height * DETECT_BAND_START);
  const zoneWidth = Math.floor(width / 3);
  const minRatio = Number(minAreaInput.value) / 100;
  const zoneScores = [0, 0, 0];
  const zonePixels = [0, 0, 0];

  for (let y = bandTop; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const zone = Math.min(2, Math.floor(x / zoneWidth));
      const idx = y * width + x;
      zonePixels[zone] += 1;
      if (mask[idx]) {
        zoneScores[zone] += 1;
      }
    }
  }

  let bestZone = null;
  let bestRatio = 0;

  for (let z = 0; z < 3; z += 1) {
    const ratio = zoneScores[z] / zonePixels[z];
    if (ratio >= minRatio && ratio > bestRatio) {
      bestRatio = ratio;
      bestZone = ZONE_KEYS[z];
    }
  }

  return { mask, gray, width, height, bestZone, zoneScores, zonePixels };
}

function applyStability(zone) {
  if (zone === activeZone) {
    stableCount += 1;
  } else {
    activeZone = zone;
    stableCount = 1;
  }

  if (stableCount >= STABLE_FRAMES) {
    stableZone = zone;
  }
}

function drawMotionPreview(mask, width, height) {
  const imageData = motionCtx.createImageData(width, height);
  const out = imageData.data;
  for (let i = 0; i < mask.length; i += 1) {
    const o = i * 4;
    if (mask[i]) {
      out[o] = 80;
      out[o + 1] = 220;
      out[o + 2] = 120;
      out[o + 3] = 200;
    } else {
      out[o + 3] = 0;
    }
  }
  motionCtx.putImageData(imageData, 0, 0);
}

function drawOverlay(width, height, zoneScores, zonePixels) {
  overlayCtx.drawImage(video, 0, 0, width, height);

  const third = width / 3;
  const bandTop = height * DETECT_BAND_START;

  overlayCtx.save();
  overlayCtx.fillStyle = "rgba(0, 0, 0, 0.25)";
  overlayCtx.fillRect(0, 0, width, bandTop);

  const labels = ["LEFT", "CENTER", "RIGHT"];
  const colors = ["#22c55e", "#eab308", "#ef4444"];

  for (let z = 0; z < 3; z += 1) {
    const x = z * third;
    const ratio = zoneScores[z] / zonePixels[z];
    const active = stableZone === ZONE_KEYS[z];

    overlayCtx.strokeStyle = active ? colors[z] : "rgba(255,255,255,0.45)";
    overlayCtx.lineWidth = active ? 4 : 2;
    overlayCtx.strokeRect(x + 2, bandTop + 2, third - 4, height - bandTop - 4);

    overlayCtx.fillStyle = active ? colors[z] : "rgba(255,255,255,0.75)";
    overlayCtx.font = "bold 16px Segoe UI, sans-serif";
    overlayCtx.fillText(labels[z], x + 12, bandTop + 28);

    overlayCtx.font = "12px Segoe UI, sans-serif";
    overlayCtx.fillText(`${(ratio * 100).toFixed(1)}% motion`, x + 12, bandTop + 48);
  }

  const cmd = COMMANDS[stableZone || "forward"];
  overlayCtx.fillStyle = "rgba(15, 20, 25, 0.75)";
  overlayCtx.fillRect(0, height - 56, width, 56);
  overlayCtx.fillStyle = "#fff";
  overlayCtx.font = "bold 22px Segoe UI, sans-serif";
  overlayCtx.textAlign = "center";
  overlayCtx.fillText(cmd, width / 2, height - 20);
  overlayCtx.textAlign = "left";
  overlayCtx.restore();
}

function tick() {
  if (!running) {
    return;
  }

  captureCtx.drawImage(video, 0, 0, captureCanvas.width, captureCanvas.height);
  const frame = captureCtx.getImageData(0, 0, captureCanvas.width, captureCanvas.height);

  if (calibrating) {
    updateBackground(frame);
    calibrationFrames += 1;
    if (calibrationFrames >= CALIBRATION_COUNT) {
      calibrating = false;
      setStatus("Background calibrated. Move to test zones.");
    }
  } else if (!background) {
    updateBackground(frame);
  } else {
    updateBackground(frame);
    const threshold = Number(sensitivityInput.value);
    const { mask, width, height, bestZone, zoneScores, zonePixels } = buildMotionMask(
      frame,
      threshold
    );

    applyStability(bestZone || "forward");
    setCommand(stableZone || "forward");
    drawOverlay(width, height, zoneScores, zonePixels);

    if (showMotion.checked) {
      motionCanvas.hidden = false;
      drawMotionPreview(mask, width, height);
    } else {
      motionCanvas.hidden = true;
    }
  }

  animationId = requestAnimationFrame(tick);
}

btnStart.addEventListener("click", startCamera);
btnStop.addEventListener("click", stopCamera);
btnCalibrate.addEventListener("click", beginCalibration);
showMotion.addEventListener("change", () => {
  if (!showMotion.checked) {
    motionCtx.clearRect(0, 0, motionCanvas.width, motionCanvas.height);
  }
});

document.addEventListener("keydown", (event) => {
  if (event.key === "q" || event.key === "Q") {
    if (running) {
      stopCamera();
    }
  }
});

setCommand("forward");
