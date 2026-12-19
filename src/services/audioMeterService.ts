/**
 * Serviço Singleton de Medição de Áudio (Shared AudioContext)
 * Evita criar um AudioContext (e thread de áudio do SO) separado para cada card de stream,
 * suspendendo automaticamente quando a janela está oculta/desfocada ou sem medidores ativos.
 */

export interface SharedAudioMeterHandle {
  analyser: AnalyserNode;
  freqData: Uint8Array<ArrayBuffer>;
  timeData: Uint8Array<ArrayBuffer>;
  resumeIfNeeded: () => void;
  release: () => void;
}

let sharedCtx: AudioContext | null = null;
let activeMeterCount = 0;
let suspendTimer: ReturnType<typeof setTimeout> | null = null;

/**
 * Calcula o RMS normalizado (0..1) a partir de amostras 8-bit centradas em 128.
 */
export function computeTimeDomainRms(timeData: Uint8Array): number {
  if (timeData.length === 0) return 0;
  let sumSquares = 0;
  for (let i = 0; i < timeData.length; i++) {
    const centered = (timeData[i] - 128) / 128;
    sumSquares += centered * centered;
  }
  return Math.sqrt(sumSquares / timeData.length);
}

/**
 * Decide se o visualizador deve permanecer pausado para economizar CPU/GPU.
 */
export function shouldPauseVisualWork(isDocumentHidden: boolean, isWindowFocused: boolean): boolean {
  return isDocumentHidden || !isWindowFocused;
}

function getOrCreateSharedContext(): AudioContext | null {
  if (typeof window === 'undefined') return null;
  const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (!AudioCtx) return null;

  if (!sharedCtx || sharedCtx.state === 'closed') {
    sharedCtx = new AudioCtx({ latencyHint: 'playback' });
  }
  return sharedCtx;
}

export function suspendSharedAudioMeterContext(): void {
  if (sharedCtx && sharedCtx.state === 'running') {
    sharedCtx.suspend().catch(() => {});
  }
}

export function acquireSharedAudioMeter(audioTracks: MediaStreamTrack[]): SharedAudioMeterHandle | null {
  if (!audioTracks || audioTracks.length === 0) return null;

  const ctx = getOrCreateSharedContext();
  if (!ctx) return null;

  if (suspendTimer) {
    clearTimeout(suspendTimer);
    suspendTimer = null;
  }

  let sourceNode: MediaStreamAudioSourceNode | null = null;
  let analyser: AnalyserNode | null = null;

  try {
    const audioOnlyStream = new MediaStream(audioTracks);
    sourceNode = ctx.createMediaStreamSource(audioOnlyStream);
    analyser = ctx.createAnalyser();
    analyser.fftSize = 64;
    analyser.smoothingTimeConstant = 0.74;
    // Conecta apenas ao AnalyserNode (NUNCA ao destination para evitar eco/duplicação)
    sourceNode.connect(analyser);
  } catch {
    return null;
  }

  activeMeterCount += 1;
  const freqData = new Uint8Array(new ArrayBuffer(analyser.frequencyBinCount));
  const timeData = new Uint8Array(new ArrayBuffer(analyser.fftSize));
  let released = false;

  return {
    analyser,
    freqData,
    timeData,
    resumeIfNeeded: () => {
      if (sharedCtx && sharedCtx.state === 'suspended' && activeMeterCount > 0) {
        sharedCtx.resume().catch(() => {});
      }
    },
    release: () => {
      if (released) return;
      released = true;
      try {
        sourceNode?.disconnect();
        analyser?.disconnect();
      } catch {}
      activeMeterCount = Math.max(0, activeMeterCount - 1);
      if (activeMeterCount === 0 && sharedCtx && sharedCtx.state === 'running') {
        suspendTimer = setTimeout(() => {
          suspendTimer = null;
          if (activeMeterCount === 0 && sharedCtx && sharedCtx.state === 'running') {
            sharedCtx.suspend().catch(() => {});
          }
        }, 400);
      }
    },
  };
}
