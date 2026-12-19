import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { computeTimeDomainRms, shouldPauseVisualWork } from './audioMeterService';
import { getAntiBlackScreenPreference } from './tauriBridge';
import {
  getVideoQualityProfile,
  hasPeerNetworkStatsChanged,
  pruneExpiredIncomingChunks,
  type PeerNetworkStats,
} from './webrtc/WebRtcEngine';
import {
  decodeAndDeinterleaveStreamAudioChunk,
  simulateStreamJitterTimeline,
} from './webrtc/AudioBridge';
import {
  createPopupIceCandidateQueue,
  shouldIgnoreStalePopupClose,
} from '../components/FloatingStreamPopup';

test('audioMeterService computes RMS accurately and gates visual work when hidden/unfocused', () => {
  const silent = new Uint8Array(64).fill(128);
  assert.equal(computeTimeDomainRms(silent), 0);

  const loud = new Uint8Array(64).fill(255);
  assert.ok(computeTimeDomainRms(loud) > 0.95);

  assert.equal(computeTimeDomainRms(new Uint8Array(0)), 0);

  assert.equal(shouldPauseVisualWork(true, true), true);
  assert.equal(shouldPauseVisualWork(false, false), true);
  assert.equal(shouldPauseVisualWork(false, true), false);
});

test('getAntiBlackScreenPreference defaults to false to preserve Windows Direct Flip / MPO in games', () => {
  const prevStorage = (globalThis as any).localStorage;
  const store = new Map<string, string>();
  (globalThis as any).localStorage = {
    getItem: (k: string) => (store.has(k) ? store.get(k)! : null),
    setItem: (k: string, v: string) => store.set(k, v),
    removeItem: (k: string) => store.delete(k),
  };

  try {
    assert.equal(getAntiBlackScreenPreference(), false);

    store.set('sc_anti_black_screen', 'true');
    assert.equal(getAntiBlackScreenPreference(), true);

    store.set('sc_anti_black_screen', 'false');
    assert.equal(getAntiBlackScreenPreference(), false);
  } finally {
    if (prevStorage === undefined) {
      delete (globalThis as any).localStorage;
    } else {
      (globalThis as any).localStorage = prevStorage;
    }
  }
});

test('hasPeerNetworkStatsChanged filters noise to prevent pointless full-app React re-renders', () => {
  const base: PeerNetworkStats = {
    rttMs: 25,
    packetLossPct: 0.0,
    bitrateKbps: 6000,
    inboundKbps: 3000,
    outboundKbps: 3000,
    fps: 60,
    framesDropped: 0,
    lastUpdated: 1000,
    health: 'excellent',
  };

  assert.equal(hasPeerNetworkStatsChanged(undefined, base), true);

  // Tiny jitter within thresholds should NOT trigger a React state push
  const minorJitter: PeerNetworkStats = {
    ...base,
    rttMs: 26,
    inboundKbps: 3010,
    outboundKbps: 2990,
    fps: 59,
    lastUpdated: 3500,
  };
  assert.equal(hasPeerNetworkStatsChanged(base, minorJitter), false);

  // Meaningful change in RTT, bitrate, fps, packet loss, or health MUST trigger update
  assert.equal(hasPeerNetworkStatsChanged(base, { ...base, rttMs: 30 }), true);
  assert.equal(hasPeerNetworkStatsChanged(base, { ...base, inboundKbps: 3100 }), true);
  assert.equal(hasPeerNetworkStatsChanged(base, { ...base, health: 'warning' }), true);
  assert.equal(hasPeerNetworkStatsChanged(base, { ...base, packetLossPct: 0.5 }), true);
});

test('pruneExpiredIncomingChunks removes stale incomplete file transfers without touching active ones', () => {
  const map = new Map<string, { createdAt: number; payload: string }>([
    ['stale', { createdAt: 10_000, payload: 'a' }],
    ['fresh', { createdAt: 85_000, payload: 'b' }],
  ]);

  const removed = pruneExpiredIncomingChunks(map, 100_000, 60_000);
  assert.equal(removed, 1);
  assert.equal(map.has('stale'), false);
  assert.equal(map.has('fresh'), true);
});

test('getVideoQualityProfile honors network bandwidth profile caps', () => {
  const antiLag = getVideoQualityProfile('1080p', 60, 'gaming_anti_lag');
  const balanced = getVideoQualityProfile('1080p', 60, 'balanced');
  const lanMax = getVideoQualityProfile('1080p', 60, 'lan_max');

  assert.ok(antiLag.maxBitrate < balanced.maxBitrate);
  assert.ok(balanced.maxBitrate < lanMax.maxBitrate);
  assert.equal(balanced.width, 1920);
  assert.equal(balanced.height, 1080);
});

test('AudioBridge pure DSP decode and jitter timeline stay glitch-free', () => {
  const stereo = new Float32Array([0.5, -0.5, 0.25, -0.25]);
  const b64 = Buffer.from(stereo.buffer).toString('base64');
  const decoded = decodeAndDeinterleaveStreamAudioChunk(b64, 32, 2, false);
  assert.ok(decoded !== null);
  assert.equal(decoded!.frameCount, 2);
  assert.ok(Math.abs(decoded!.left[0] - 0.5) < 1e-6);
  assert.ok(Math.abs(decoded!.right[0] + 0.5) < 1e-6);

  const sim = simulateStreamJitterTimeline(
    [0.03, 0.03, 0.03, 0.03, 0.03],
    [0, 0.03, 0.06, 0.09, 0.12]
  );
  assert.equal(sim.resyncCount, 0);
  assert.ok(sim.maxGapMs < 0.01);
});

test('Native Windows WebView2 and Rust configs stay free of GPU/CPU regression flags & handle leaks', () => {
  const root = process.cwd();
  const tauriConf = fs.readFileSync(path.join(root, 'src-tauri', 'tauri.conf.json'), 'utf8');
  const libRs = fs.readFileSync(path.join(root, 'src-tauri', 'src', 'lib.rs'), 'utf8');
  const windowMgrRs = fs.readFileSync(
    path.join(root, 'src-tauri', 'src', 'window_manager.rs'),
    'utf8'
  );
  const wasapiRs = fs.readFileSync(
    path.join(root, 'src-tauri', 'src', 'wasapi_loopback.rs'),
    'utf8'
  );
  const themeCtx = fs.readFileSync(path.join(root, 'src', 'context', 'ThemeContext.tsx'), 'utf8');

  for (const forbidden of [
    '--disable-frame-rate-limit',
    '--disable-direct-composition-video-overlays',
    'CalculateNativeWinOcclusion',
    '--disable-backgrounding-occluded-windows',
    '--disable-renderer-backgrounding',
  ]) {
    assert.equal(
      tauriConf.includes(forbidden),
      false,
      `tauri.conf.json must not contain ${forbidden}`
    );
    assert.equal(libRs.includes(forbidden), false, `lib.rs must not contain ${forbidden}`);
  }

  assert.ok(libRs.includes('emit_to("main", "isolated-audio-chunk"'));
  assert.ok(libRs.includes('CloseHandle'));
  assert.ok(windowMgrRs.includes('CloseHandle'));
  assert.equal(windowMgrRs.includes('DwmFlush'), false);
  assert.equal(windowMgrRs.includes('timeBeginPeriod'), false);

  assert.ok(wasapiRs.includes('#[repr(C)]'));
  assert.ok(wasapiRs.includes('FreeLibrary'));
  assert.ok(wasapiRs.includes('Release)(async_op)'));

  assert.equal(themeCtx.includes('.bg-neutral-900/90'), false);
});

test('Popup WebRTC ICE queue buffers early candidates and stale close guard ignores old close events', () => {
  const queue = createPopupIceCandidateQueue<string>();
  const applied: string[] = [];

  queue.enqueueOrApply('cand-1', (c) => {
    applied.push(c);
  });
  queue.enqueueOrApply('cand-2', (c) => {
    applied.push(c);
  });
  assert.equal(applied.length, 0);
  assert.equal(queue.pendingCount(), 2);

  const flushed = queue.markRemoteReadyAndFlush((c) => {
    applied.push(c);
  });
  assert.equal(flushed, 2);
  assert.deepEqual(applied, ['cand-1', 'cand-2']);

  queue.enqueueOrApply('cand-3', (c) => {
    applied.push(c);
  });
  assert.deepEqual(applied, ['cand-1', 'cand-2', 'cand-3']);

  queue.reset();
  assert.equal(queue.pendingCount(), 0);

  assert.equal(shouldIgnoreStalePopupClose(1000, 1500), true);
  assert.equal(shouldIgnoreStalePopupClose(1600, 1500), false);
  assert.equal(shouldIgnoreStalePopupClose(undefined, 1500), false);
});

test('Popup WebView2 browser args match main window exactly and version is bumped to 1.2.4', () => {
  const root = process.cwd();
  const tauriConfRaw = fs.readFileSync(path.join(root, 'src-tauri', 'tauri.conf.json'), 'utf8');
  const tauriConf = JSON.parse(tauriConfRaw);
  const cargoToml = fs.readFileSync(path.join(root, 'src-tauri', 'Cargo.toml'), 'utf8');
  const pkgJson = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
  const libRs = fs.readFileSync(path.join(root, 'src-tauri', 'src', 'lib.rs'), 'utf8');

  assert.ok(cargoToml.includes('version = "1.2.4"'));
  assert.equal(tauriConf.version, '1.2.4');
  assert.equal(pkgJson.version, '1.2.4');

  const mainArgs: string = tauriConf.app.windows[0].additionalBrowserArgs;
  assert.ok(
    libRs.includes(`const WEBVIEW2_BROWSER_ARGS: &str = "${mainArgs}";`),
    'WEBVIEW2_BROWSER_ARGS in lib.rs must match tauri.conf.json additionalBrowserArgs byte-for-byte'
  );
  assert.ok(
    libRs.includes('.additional_browser_args(WEBVIEW2_BROWSER_ARGS)'),
    'open_stream_popup_window must pass .additional_browser_args(WEBVIEW2_BROWSER_ARGS) to prevent ERROR_INVALID_STATE'
  );
});
