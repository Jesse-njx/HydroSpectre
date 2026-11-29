// Gesture mode: webcam hand tracking with MediaPipe HandLandmarker, entirely in the browser.
// The model, the WASM runtime and this file are served locally; no frame leaves the page.
// The module only reports what the hands do (palm movement, pinch, two-hand spread); the caller
// decides what that means. Mouse and keyboard keep working, and Escape always switches it off.

const SMOOTH = 0.6; // exponential smoothing on landmarks: raw output jitters
const PINCH_ON = 0.35; // thumb tip to index tip, over hand size
const PINCH_OFF = 0.55;
const LOST_MS = 1000;
const BONES = [[0, 1], [1, 2], [2, 3], [3, 4], [0, 5], [5, 6], [6, 7], [7, 8], [5, 9], [9, 10], [10, 11], [11, 12], [9, 13], [13, 14], [14, 15], [15, 16], [13, 17], [17, 18], [18, 19], [19, 20], [0, 17]];

export const gestureSupported = () =>
  typeof navigator !== "undefined" &&
  Boolean(navigator.mediaDevices?.getUserMedia) &&
  !/Android|iPhone|iPad|iPod|Mobile/i.test(navigator.userAgent) &&
  !(navigator.maxTouchPoints > 1 && /Macintosh/.test(navigator.userAgent) && "ontouchend" in document);

const CSS = `
.gm-pip { position: fixed; right: 16px; bottom: 16px; z-index: 60; width: 220px; border-radius: 10px; overflow: hidden; background: #0b0b0b; border: 1px solid var(--gm-line, rgba(255,255,255,.25)); box-shadow: 0 10px 40px rgba(0,0,0,.45); font: 500 11px/1.35 var(--gm-font, ui-monospace, Menlo, monospace); color: #fff; }
.gm-pip video, .gm-pip canvas { display: block; width: 100%; aspect-ratio: 4 / 3; transform: scaleX(-1); object-fit: cover; }
.gm-pip canvas { position: absolute; inset: 0 0 auto 0; }
.gm-pip .gm-state { position: absolute; left: 8px; top: 8px; padding: 2px 7px; border-radius: 999px; background: rgba(0,0,0,.6); letter-spacing: .06em; text-transform: uppercase; font-size: 10px; }
.gm-pip .gm-state.lost { background: #b3261e; }
.gm-pip .gm-state.pinch { background: var(--gm-accent, #f5a623); color: #111; }
.gm-pip .gm-privacy { padding: 6px 9px; background: rgba(255,255,255,.07); display: flex; gap: 6px; align-items: center; }
.gm-pip .gm-privacy i { width: 6px; height: 6px; border-radius: 50%; background: #3fb37f; flex: none; }
.gm-pip .gm-legend { margin: 0; padding: 6px 9px 8px; list-style: none; display: grid; gap: 3px; opacity: .85; }
.gm-pip .gm-legend b { color: var(--gm-accent, #f5a623); font-weight: 600; }
.gm-pip .gm-x { position: absolute; right: 6px; top: 6px; width: 22px; height: 22px; border-radius: 50%; border: 0; background: rgba(0,0,0,.6); color: #fff; cursor: pointer; font-size: 13px; line-height: 1; }
`;

const dist = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);

/**
 * @param {{
 *   loadVision: () => Promise<any>,   // resolves the @mediapipe/tasks-vision module
 *   wasmUrl: string, modelUrl: string,
 *   legend: [string, string][],        // [gesture, what it does]
 *   privacy?: string,
 *   onFrame: (f: any) => void,         // called every video frame while hands are tracked
 *   onStop?: (reason?: string) => void,
 * }} opts
 */
export async function startGestures(opts) {
  if (!document.getElementById("gm-css")) {
    const st = document.createElement("style");
    st.id = "gm-css";
    st.textContent = CSS;
    document.head.append(st);
  }
  // Camera first: an explicit permission prompt, and nothing else loads if it is refused.
  const stream = await navigator.mediaDevices.getUserMedia({ video: { width: 640, height: 480, facingMode: "user" }, audio: false });
  let stopped = false;
  let raf = 0;
  const pip = document.createElement("div");
  pip.className = "gm-pip";
  pip.innerHTML = `<video playsinline muted></video><canvas width="320" height="240"></canvas><span class="gm-state">loading model…</span><button class="gm-x" title="Turn gesture mode off (Esc)" aria-label="Turn gesture mode off">×</button>
    <div class="gm-privacy"><i></i><span></span></div><ul class="gm-legend"></ul>`;
  pip.querySelector(".gm-privacy span").textContent = opts.privacy ?? "Camera processed locally — nothing is uploaded.";
  pip.querySelector(".gm-legend").innerHTML = opts.legend.map(([g, d]) => `<li><b>${g}</b> · ${d}</li>`).join("");
  document.body.append(pip);
  const video = pip.querySelector("video");
  const canvas = pip.querySelector("canvas");
  const stateEl = pip.querySelector(".gm-state");
  const g2 = canvas.getContext("2d");
  video.srcObject = stream;

  const stop = (reason) => {
    if (stopped) return;
    stopped = true;
    cancelAnimationFrame(raf);
    stream.getTracks().forEach((t) => t.stop());
    document.removeEventListener("keydown", onKey, true);
    pip.remove();
    try {
      landmarker?.close();
    } catch {
      /* already closed */
    }
    opts.onStop?.(reason);
  };
  const onKey = (e) => {
    if (e.key === "Escape") stop("escape");
  };
  document.addEventListener("keydown", onKey, true);
  pip.querySelector(".gm-x").addEventListener("click", () => stop("button"));
  stream.getVideoTracks()[0].addEventListener("ended", () => stop("camera off")); // camera off = mode off

  let landmarker;
  try {
    await video.play();
    const vision = await opts.loadVision();
    const files = await vision.FilesetResolver.forVisionTasks(opts.wasmUrl);
    const make = (delegate) => vision.HandLandmarker.createFromOptions(files, { baseOptions: { modelAssetPath: opts.modelUrl, delegate }, runningMode: "VIDEO", numHands: 2 });
    try {
      landmarker = await make("GPU");
    } catch {
      landmarker = await make("CPU");
    }
  } catch (err) {
    stop("error");
    throw err;
  }
  if (stopped) return { stop };

  const tracks = []; // smoothed state per hand slot
  let lastSeen = performance.now();
  let lost = false;
  let lastT = -1;
  let prevSpread = null;
  const say = (text, cls = "") => {
    stateEl.textContent = text;
    stateEl.className = `gm-state ${cls}`;
  };
  say("show a hand");

  const loop = () => {
    if (stopped) return;
    raf = requestAnimationFrame(loop);
    if (video.readyState < 2 || video.currentTime === lastT) return;
    lastT = video.currentTime;
    const now = performance.now();
    let res;
    try {
      res = landmarker.detectForVideo(video, now);
    } catch {
      return;
    }
    const found = res.landmarks ?? [];
    g2.clearRect(0, 0, canvas.width, canvas.height);
    if (!found.length) {
      if (!lost && now - lastSeen > LOST_MS) {
        lost = true;
        tracks.length = 0;
        prevSpread = null;
        say("hand lost", "lost");
        opts.onFrame({ lost: true, hands: [] }); // freeze: the caller never gets a jump
      }
      return;
    }
    const reacquired = lost || now - lastSeen > 250;
    lastSeen = now;
    lost = false;
    // Keep slot order stable by x so two hands do not swap.
    const order = [...found].sort((a, b) => a[0].x - b[0].x);
    tracks.length = order.length;
    const hands = order.map((raw, i) => {
      let t = tracks[i];
      if (!t || reacquired) t = tracks[i] = { lm: raw.map((p) => ({ x: p.x, y: p.y })), pinch: false, cx: null, cy: null };
      else for (let k = 0; k < 21; k++) {
        t.lm[k].x = t.lm[k].x * SMOOTH + raw[k].x * (1 - SMOOTH);
        t.lm[k].y = t.lm[k].y * SMOOTH + raw[k].y * (1 - SMOOTH);
      }
      const lm = t.lm;
      const size = dist(lm[0], lm[9]) || 1e-6;
      const ratio = dist(lm[4], lm[8]) / size;
      const was = t.pinch;
      if (!t.pinch && ratio < PINCH_ON) t.pinch = true;
      else if (t.pinch && ratio > PINCH_OFF) t.pinch = false;
      const cx = 1 - (lm[0].x + lm[5].x + lm[9].x + lm[13].x + lm[17].x) / 5; // mirrored, like the preview
      const cy = (lm[0].y + lm[5].y + lm[9].y + lm[13].y + lm[17].y) / 5;
      const dx = t.cx == null ? 0 : cx - t.cx;
      const dy = t.cy == null ? 0 : cy - t.cy;
      t.cx = cx;
      t.cy = cy;
      const open = [8, 12, 16, 20].filter((tip) => dist(lm[tip], lm[0]) > dist(lm[tip - 2], lm[0]) * 1.08).length >= 3 && !t.pinch;
      // Where the pinch points on screen: midway between thumb and index tips.
      const px = 1 - (lm[4].x + lm[8].x) / 2;
      const py = (lm[4].y + lm[8].y) / 2;
      return { x: cx, y: cy, dx, dy, px, py, open, pinch: t.pinch, pinchStart: t.pinch && !was, pinchEnd: !t.pinch && was, ratio };
    });
    let spread = null;
    let dSpread = 0;
    if (hands.length === 2) {
      spread = Math.hypot(hands[0].x - hands[1].x, hands[0].y - hands[1].y);
      if (prevSpread != null) dSpread = spread - prevSpread;
    }
    prevSpread = spread;

    // Skeleton on the preview.
    const accent = getComputedStyle(pip).getPropertyValue("--gm-accent").trim() || "#f5a623";
    tracks.forEach((t, i) => {
      g2.strokeStyle = hands[i].pinch ? accent : "rgba(255,255,255,.9)";
      g2.lineWidth = 2;
      g2.beginPath();
      for (const [a, b] of BONES) {
        g2.moveTo(t.lm[a].x * canvas.width, t.lm[a].y * canvas.height);
        g2.lineTo(t.lm[b].x * canvas.width, t.lm[b].y * canvas.height);
      }
      g2.stroke();
      g2.fillStyle = accent;
      for (const p of t.lm) g2.fillRect(p.x * canvas.width - 1.5, p.y * canvas.height - 1.5, 3, 3);
    });
    const mode = hands.length === 2 ? "two hands · zoom" : hands[0].pinch ? "pinch" : hands[0].open ? "open palm" : "tracking";
    say(mode, hands.some((h) => h.pinch) ? "pinch" : "");
    opts.onFrame({ lost: false, hands, spread, dSpread, reacquired });
  };
  raf = requestAnimationFrame(loop);
  return { stop };
}
