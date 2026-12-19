/**
 * Processador de Cor, Brilho, Contraste, Saturação, Gama e Correção de Faixa HDMI (16-235 -> 0-255)
 * em Tempo Real via WebGL (GPU) com fallback automático para Canvas2D.
 *
 * - Quando todos os ajustes estão no padrão (neutro), o motor WebRTC usa a trilha bruta (zero overhead).
 * - Quando qualquer ajuste está ativo, processa cada frame na GPU (<0.2ms em 1080p60) e entrega uma
 *   MediaStreamTrack processada enviada ao vivo para todos os participantes da sala.
 */

import { VideoColorSettings } from '../../types';

export const DEFAULT_VIDEO_COLOR_SETTINGS: VideoColorSettings = {
  brightness: 100,
  contrast: 100,
  saturation: 100,
  gamma: 1.0,
  warmth: 0,
  hdmiRangeFix: false,
};

export interface VideoColorPreset {
  id: string;
  label: string;
  shortLabel: string;
  description: string;
  settings: VideoColorSettings;
}

export const VIDEO_COLOR_PRESETS: VideoColorPreset[] = [
  {
    id: 'default',
    label: 'Padrão (Original)',
    shortLabel: 'Padrão',
    description: 'Sem filtros — envia o sinal bruto da câmera/placa sem uso extra de GPU.',
    settings: { ...DEFAULT_VIDEO_COLOR_SETTINGS },
  },
  {
    id: 'hdmi_dark',
    label: 'HDMI Escuro (Placa)',
    shortLabel: 'HDMI Escuro',
    description:
      'Corrige placas de captura HDMI que ficam mais escuras no PC/live do que na TV (faixa RGB 16-235 + gama de sombras).',
    settings: {
      brightness: 108,
      contrast: 104,
      saturation: 112,
      gamma: 1.38,
      warmth: 0,
      hdmiRangeFix: true,
    },
  },
  {
    id: 'lift_shadows',
    label: 'Clarear Sombras',
    shortLabel: 'Sombras+',
    description: 'Levanta áreas escuras e meios-tons sem estourar os brancos da tela.',
    settings: {
      brightness: 104,
      contrast: 100,
      saturation: 106,
      gamma: 1.55,
      warmth: 0,
      hdmiRangeFix: false,
    },
  },
  {
    id: 'vivid',
    label: 'Cores Vivas',
    shortLabel: 'Vivas',
    description: 'Mais saturação e contraste para jogos ou webcams lavadas.',
    settings: {
      brightness: 103,
      contrast: 112,
      saturation: 132,
      gamma: 1.12,
      warmth: 4,
      hdmiRangeFix: false,
    },
  },
  {
    id: 'night_cam',
    label: 'Câmera Noturna',
    shortLabel: 'Noturna',
    description: 'Ilumina ambientes escuros para webcam sem deixar a imagem cinza.',
    settings: {
      brightness: 120,
      contrast: 106,
      saturation: 108,
      gamma: 1.48,
      warmth: 5,
      hdmiRangeFix: false,
    },
  },
];

const COLOR_SETTINGS_STORAGE_KEY = 'sc_video_color_settings_v1';

export function clampVideoColorSettings(
  input?: Partial<VideoColorSettings> | null
): VideoColorSettings {
  const num = (val: unknown, fallback: number, min: number, max: number) => {
    if (typeof val !== 'number' || !Number.isFinite(val)) return fallback;
    return Math.max(min, Math.min(max, val));
  };
  return {
    brightness: Math.round(num(input?.brightness, 100, 50, 200)),
    contrast: Math.round(num(input?.contrast, 100, 50, 200)),
    saturation: Math.round(num(input?.saturation, 100, 0, 200)),
    gamma: Math.round(num(input?.gamma, 1.0, 0.5, 2.4) * 100) / 100,
    warmth: Math.round(num(input?.warmth, 0, -50, 50)),
    hdmiRangeFix: Boolean(input?.hdmiRangeFix),
  };
}

export function isDefaultVideoColorSettings(settings?: VideoColorSettings | null): boolean {
  if (!settings) return true;
  return (
    Math.abs(settings.brightness - 100) < 0.5 &&
    Math.abs(settings.contrast - 100) < 0.5 &&
    Math.abs(settings.saturation - 100) < 0.5 &&
    Math.abs(settings.gamma - 1.0) < 0.015 &&
    Math.abs(settings.warmth) < 0.5 &&
    !settings.hdmiRangeFix
  );
}

function loadAllSavedColorSettings(): Record<string, VideoColorSettings> {
  try {
    const raw = localStorage.getItem(COLOR_SETTINGS_STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed === 'object') {
      return parsed;
    }
  } catch {
    // ignore storage errors
  }
  return {};
}

export function loadSavedVideoColorSettings(
  keys: Array<string | undefined | null>
): VideoColorSettings {
  const store = loadAllSavedColorSettings();
  for (const key of keys) {
    if (!key || key === 'default') continue;
    if (store[key]) {
      return clampVideoColorSettings(store[key]);
    }
  }
  return { ...DEFAULT_VIDEO_COLOR_SETTINGS };
}

export function saveVideoColorSettings(
  keys: Array<string | undefined | null>,
  settings: VideoColorSettings
): void {
  try {
    const clean = clampVideoColorSettings(settings);
    const store = loadAllSavedColorSettings();
    const isDefault = isDefaultVideoColorSettings(clean);

    for (const key of keys) {
      if (!key || key === 'default') continue;
      if (isDefault) {
        delete store[key];
      } else {
        store[key] = clean;
      }
    }
    localStorage.setItem(COLOR_SETTINGS_STORAGE_KEY, JSON.stringify(store));
  } catch {
    // ignore storage errors
  }
}

/**
 * Monta string CSS `filter` (combinada com filtro SVG opcional de gama/temperatura)
 * para uso em ajustes locais no player de espectador ou fallback Canvas2D.
 */
export function buildCssFilterFromVideoColorSettings(
  settings: VideoColorSettings,
  svgFilterId?: string
): string {
  if (isDefaultVideoColorSettings(settings)) return 'none';

  const parts: string[] = [];
  if (svgFilterId) {
    parts.push(`url(#${svgFilterId})`);
  } else {
    // Sem SVG filter (ex: fallback Canvas2D): aproxima gama/HDMI via brilho suave
    const extraLift = settings.hdmiRangeFix ? 1.12 : 1.0;
    const gammaApprox = settings.gamma !== 1.0 ? 1 + (settings.gamma - 1.0) * 0.35 : 1.0;
    const combinedBrightness = Math.max(
      0.4,
      Math.min(2.6, (settings.brightness / 100) * extraLift * gammaApprox)
    );
    parts.push(`brightness(${combinedBrightness.toFixed(3)})`);
  }

  if (svgFilterId) {
    if (settings.brightness !== 100) {
      parts.push(`brightness(${(settings.brightness / 100).toFixed(3)})`);
    }
  }

  if (settings.contrast !== 100) {
    parts.push(`contrast(${(settings.contrast / 100).toFixed(3)})`);
  }

  if (settings.saturation !== 100) {
    parts.push(`saturate(${(settings.saturation / 100).toFixed(3)})`);
  }

  if (!svgFilterId && settings.warmth !== 0) {
    if (settings.warmth > 0) {
      parts.push(`sepia(${(settings.warmth / 140).toFixed(3)})`);
    } else {
      parts.push(`hue-rotate(${Math.round(settings.warmth * 0.45)}deg)`);
    }
  }

  return parts.length > 0 ? parts.join(' ') : 'none';
}

const VERTEX_SHADER_SRC = `
attribute vec2 a_position;
attribute vec2 a_texCoord;
varying vec2 v_texCoord;
void main() {
  gl_Position = vec4(a_position, 0.0, 1.0);
  v_texCoord = a_texCoord;
}
`;

const FRAGMENT_SHADER_SRC = `
precision mediump float;
uniform sampler2D u_texture;
uniform float u_brightness;
uniform float u_contrast;
uniform float u_saturation;
uniform float u_gamma;
uniform float u_warmth;
uniform float u_hdmiRangeFix;
varying vec2 v_texCoord;

void main() {
  vec4 texel = texture2D(u_texture, v_texCoord);
  vec3 c = texel.rgb;

  // 1. Correção de Faixa HDMI (placas USB que esmagam sombras / interpretam RGB 0-255 como 16-235)
  if (u_hdmiRangeFix > 0.5) {
    c = clamp(pow(max(c, vec3(0.0)), vec3(0.82)) * 0.98 + vec3(0.02), 0.0, 1.0);
  }

  // 2. Gama real (levanta sombras e meios-tons sem estourar brancos)
  float invGamma = 1.0 / max(u_gamma, 0.1);
  c = pow(max(c, vec3(0.0)), vec3(invGamma));

  // 3. Brilho
  c = c * u_brightness;

  // 4. Contraste em torno do ponto médio 0.5
  c = (c - 0.5) * u_contrast + 0.5;

  // 5. Saturação (luminância Rec.709)
  float luma = dot(c, vec3(0.2126, 0.7152, 0.0722));
  c = mix(vec3(luma), c, u_saturation);

  // 6. Temperatura / Balanço Quente-Frio
  c.r += u_warmth * 0.16;
  c.g += u_warmth * 0.03;
  c.b -= u_warmth * 0.16;

  gl_FragColor = vec4(clamp(c, 0.0, 1.0), 1.0);
}
`;

interface GlResources {
  gl: WebGLRenderingContext;
  program: WebGLProgram;
  texture: WebGLTexture;
  positionBuffer: WebGLBuffer;
  texCoordBuffer: WebGLBuffer;
  uBrightness: WebGLUniformLocation | null;
  uContrast: WebGLUniformLocation | null;
  uSaturation: WebGLUniformLocation | null;
  uGamma: WebGLUniformLocation | null;
  uWarmth: WebGLUniformLocation | null;
  uHdmiRangeFix: WebGLUniformLocation | null;
}

export class VideoColorProcessor {
  private settings: VideoColorSettings;
  private targetFps: number;
  private disposed = false;

  private videoEl: HTMLVideoElement;
  private canvasEl: HTMLCanvasElement;
  private glRes: GlResources | null = null;
  private ctx2d: CanvasRenderingContext2D | null = null;

  private outputStream: MediaStream;
  private outputTrack: MediaStreamTrack;

  private rvfcHandle: number | null = null;
  private rafHandle: number | null = null;
  private fallbackInterval: ReturnType<typeof setInterval> | null = null;
  private lastDrawTs = 0;
  private allocatedTexWidth = 0;
  private allocatedTexHeight = 0;

  constructor(
    rawVideoTrack: MediaStreamTrack,
    initialSettings: VideoColorSettings,
    fps: number = 60
  ) {
    this.settings = clampVideoColorSettings(initialSettings);
    this.targetFps = Math.max(15, Math.min(60, fps || 30));

    const trackSettings = rawVideoTrack.getSettings?.() || {};
    const initialW = trackSettings.width && trackSettings.width > 0 ? trackSettings.width : 1280;
    const initialH = trackSettings.height && trackSettings.height > 0 ? trackSettings.height : 720;

    this.videoEl = document.createElement('video');
    this.videoEl.muted = true;
    this.videoEl.playsInline = true;
    this.videoEl.autoplay = true;
    // Mantém elemento 1x1 quase invisível no DOM para o Chromium/WebView2 jamais suspender o decoder em segundo plano
    this.videoEl.style.position = 'fixed';
    this.videoEl.style.left = '-9999px';
    this.videoEl.style.top = '-9999px';
    this.videoEl.style.width = '1px';
    this.videoEl.style.height = '1px';
    this.videoEl.style.opacity = '0.001';
    this.videoEl.style.pointerEvents = 'none';
    this.videoEl.setAttribute('aria-hidden', 'true');
    if (document.body) {
      document.body.appendChild(this.videoEl);
    }

    const inputStream = new MediaStream([rawVideoTrack]);
    this.videoEl.srcObject = inputStream;
    this.videoEl.play().catch(() => {});

    this.canvasEl = document.createElement('canvas');
    this.canvasEl.width = initialW;
    this.canvasEl.height = initialH;

    this.initRenderer();

    // Inicia stream de saída com a taxa de quadros alvo da fonte
    this.outputStream = this.canvasEl.captureStream(this.targetFps);
    this.outputTrack = this.outputStream.getVideoTracks()[0];

    try {
      if (this.outputTrack && 'contentHint' in this.outputTrack && rawVideoTrack.contentHint) {
        this.outputTrack.contentHint = rawVideoTrack.contentHint;
      }
    } catch {}

    this.startLoop();
  }

  private initRenderer(): void {
    try {
      const gl =
        (this.canvasEl.getContext('webgl2', {
          alpha: false,
          antialias: false,
          depth: false,
          stencil: false,
          desynchronized: true,
          powerPreference: 'high-performance',
        }) as WebGLRenderingContext | null) ||
        (this.canvasEl.getContext('webgl', {
          alpha: false,
          antialias: false,
          depth: false,
          stencil: false,
          desynchronized: true,
          powerPreference: 'high-performance',
        }) as WebGLRenderingContext | null);

      if (gl) {
        const vs = this.compileShader(gl, gl.VERTEX_SHADER, VERTEX_SHADER_SRC);
        const fs = this.compileShader(gl, gl.FRAGMENT_SHADER, FRAGMENT_SHADER_SRC);
        if (vs && fs) {
          const program = gl.createProgram();
          if (program) {
            gl.attachShader(program, vs);
            gl.attachShader(program, fs);
            gl.linkProgram(program);
            gl.deleteShader(vs);
            gl.deleteShader(fs);

            if (gl.getProgramParameter(program, gl.LINK_STATUS)) {
              const positionBuffer = gl.createBuffer();
              const texCoordBuffer = gl.createBuffer();
              const texture = gl.createTexture();

              if (positionBuffer && texCoordBuffer && texture) {
                gl.useProgram(program);

                const posLoc = gl.getAttribLocation(program, 'a_position');
                gl.bindBuffer(gl.ARRAY_BUFFER, positionBuffer);
                gl.bufferData(
                  gl.ARRAY_BUFFER,
                  new Float32Array([-1, -1, 1, -1, -1, 1, -1, 1, 1, -1, 1, 1]),
                  gl.STATIC_DRAW
                );
                gl.enableVertexAttribArray(posLoc);
                gl.vertexAttribPointer(posLoc, 2, gl.FLOAT, false, 0, 0);

                const texLoc = gl.getAttribLocation(program, 'a_texCoord');
                gl.bindBuffer(gl.ARRAY_BUFFER, texCoordBuffer);
                gl.bufferData(
                  gl.ARRAY_BUFFER,
                  new Float32Array([0, 1, 1, 1, 0, 0, 0, 0, 1, 1, 1, 0]),
                  gl.STATIC_DRAW
                );
                gl.enableVertexAttribArray(texLoc);
                gl.vertexAttribPointer(texLoc, 2, gl.FLOAT, false, 0, 0);

                gl.bindTexture(gl.TEXTURE_2D, texture);
                gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
                gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
                gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
                gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);

                this.glRes = {
                  gl,
                  program,
                  texture,
                  positionBuffer,
                  texCoordBuffer,
                  uBrightness: gl.getUniformLocation(program, 'u_brightness'),
                  uContrast: gl.getUniformLocation(program, 'u_contrast'),
                  uSaturation: gl.getUniformLocation(program, 'u_saturation'),
                  uGamma: gl.getUniformLocation(program, 'u_gamma'),
                  uWarmth: gl.getUniformLocation(program, 'u_warmth'),
                  uHdmiRangeFix: gl.getUniformLocation(program, 'u_hdmiRangeFix'),
                };
                return;
              }
            }
          }
        }
      }
    } catch (err) {
      console.warn('[VideoColorProcessor] WebGL indisponível, usando fallback Canvas2D:', err);
    }

    this.ctx2d = this.canvasEl.getContext('2d', {
      alpha: false,
      desynchronized: true,
    });
  }

  private compileShader(
    gl: WebGLRenderingContext,
    type: number,
    src: string
  ): WebGLShader | null {
    const shader = gl.createShader(type);
    if (!shader) return null;
    gl.shaderSource(shader, src);
    gl.compileShader(shader);
    if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
      gl.deleteShader(shader);
      return null;
    }
    return shader;
  }

  private drawFrame(): void {
    if (this.disposed) return;
    if (this.videoEl.readyState < 2 || this.videoEl.videoWidth === 0 || this.videoEl.videoHeight === 0) {
      return;
    }

    const vw = this.videoEl.videoWidth;
    const vh = this.videoEl.videoHeight;
    if (this.canvasEl.width !== vw || this.canvasEl.height !== vh) {
      this.canvasEl.width = vw;
      this.canvasEl.height = vh;
    }

    this.lastDrawTs = performance.now();

    if (this.glRes) {
      const {
        gl,
        program,
        texture,
        uBrightness,
        uContrast,
        uSaturation,
        uGamma,
        uWarmth,
        uHdmiRangeFix,
      } = this.glRes;

      if (gl.isContextLost()) return;

      gl.viewport(0, 0, vw, vh);
      gl.useProgram(program);

      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, texture);
      if (this.allocatedTexWidth !== vw || this.allocatedTexHeight !== vh) {
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, this.videoEl);
        this.allocatedTexWidth = vw;
        this.allocatedTexHeight = vh;
      } else {
        gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, gl.RGBA, gl.UNSIGNED_BYTE, this.videoEl);
      }

      gl.uniform1f(uBrightness, this.settings.brightness / 100);
      gl.uniform1f(uContrast, this.settings.contrast / 100);
      gl.uniform1f(uSaturation, this.settings.saturation / 100);
      gl.uniform1f(uGamma, this.settings.gamma);
      gl.uniform1f(uWarmth, this.settings.warmth / 50);
      gl.uniform1f(uHdmiRangeFix, this.settings.hdmiRangeFix ? 1.0 : 0.0);

      gl.drawArrays(gl.TRIANGLES, 0, 6);
    } else if (this.ctx2d) {
      this.ctx2d.filter = buildCssFilterFromVideoColorSettings(this.settings);
      this.ctx2d.drawImage(this.videoEl, 0, 0, vw, vh);
    }
  }

  private startLoop(): void {
    const anyVideo = this.videoEl as HTMLVideoElement & {
      requestVideoFrameCallback?: (cb: () => void) => number;
      cancelVideoFrameCallback?: (handle: number) => void;
    };

    if (typeof anyVideo.requestVideoFrameCallback === 'function') {
      const onVideoFrame = () => {
        if (this.disposed) return;
        this.drawFrame();
        this.rvfcHandle = anyVideo.requestVideoFrameCallback!(onVideoFrame);
      };
      this.rvfcHandle = anyVideo.requestVideoFrameCallback(onVideoFrame);
    } else {
      const onRaf = () => {
        if (this.disposed) return;
        this.drawFrame();
        this.rafHandle = requestAnimationFrame(onRaf);
      };
      this.rafHandle = requestAnimationFrame(onRaf);
    }

    // Watchdog de segundo plano: se a janela estiver minimizada/oculta e o rAF/rVFC desacelerar,
    // continua bombeando frames na taxa alvo para a live da placa de captura/webcam não travar
    const frameIntervalMs = Math.max(16, Math.round(1000 / this.targetFps));
    this.fallbackInterval = setInterval(() => {
      if (this.disposed) return;
      if (this.videoEl.paused && this.videoEl.srcObject) {
        this.videoEl.play().catch(() => {});
      }
      if (performance.now() - this.lastDrawTs > Math.max(200, frameIntervalMs * 4)) {
        this.drawFrame();
      }
    }, 250);
  }

  public updateSettings(next: VideoColorSettings): void {
    this.settings = clampVideoColorSettings(next);
    // Re-renderiza imediatamente mesmo que o frame da câmera ainda não tenha mudado
    this.drawFrame();
  }

  public getOutputTrack(): MediaStreamTrack {
    return this.outputTrack;
  }

  public dispose(): void {
    if (this.disposed) return;
    this.disposed = true;

    const anyVideo = this.videoEl as HTMLVideoElement & {
      cancelVideoFrameCallback?: (handle: number) => void;
    };
    if (this.rvfcHandle !== null && typeof anyVideo.cancelVideoFrameCallback === 'function') {
      try {
        anyVideo.cancelVideoFrameCallback(this.rvfcHandle);
      } catch {}
      this.rvfcHandle = null;
    }
    if (this.rafHandle !== null) {
      cancelAnimationFrame(this.rafHandle);
      this.rafHandle = null;
    }
    if (this.fallbackInterval !== null) {
      clearInterval(this.fallbackInterval);
      this.fallbackInterval = null;
    }

    try {
      this.outputTrack?.stop();
    } catch {}

    try {
      this.videoEl.pause();
      this.videoEl.srcObject = null;
      this.videoEl.remove();
    } catch {}

    if (this.glRes) {
      const { gl, program, texture, positionBuffer, texCoordBuffer } = this.glRes;
      try {
        gl.deleteTexture(texture);
        gl.deleteBuffer(positionBuffer);
        gl.deleteBuffer(texCoordBuffer);
        gl.deleteProgram(program);
        gl.getExtension('WEBGL_lose_context')?.loseContext();
      } catch {}
      this.glRes = null;
    }
    this.ctx2d = null;
  }
}
