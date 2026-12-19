/**
 * Motor WebRTC P2P com Suporte a Modo On-Demand, Keep-Alive Anti-Queda,
 * Reconexão Automática Transparente de Sala, Auto-Reset de Túnel P2P,
 * Aceleração de Hardware H.264 (720p/1080p/1440p High-Bitrate) e Áudio Opus Estéreo 160kbps CBR.
 */

import { wasapiAudioBridge } from './AudioBridge';
import { androidAudioEngine } from './AndroidAudioEngine';
import { MeshRoomSignaling } from './MeshRoomSignaling';
import {
  isTauriEnvironment,
  isAndroidEnvironment,
  startNativeProcessAudio,
  startNativeMultiProcessAudio,
  stopNativeProcessAudio,
  findWindowPid,
  findWindowInfo,
  getAntiBlackScreenPreference,
  setNativeAntiBlackScreen,
} from '../tauriBridge';
import {
  hasNativeAndroidScreenBridge,
  startNativeAndroidScreenCapture,
  stopNativeAndroidScreenCapture,
  ensureAndroidStreamHasAudio,
  captureQuestPassthroughPovStream,
  isMetaQuestDevice,
} from './AndroidScreenCaptureBridge';

import {
  ChatMessage,
  ChatAttachment,
  VideoInputDeviceInfo,
  AudioInputDeviceInfo,
  LocalMediaSource,
  RemoteMediaSourceMeta,
  VideoColorSettings,
  NetworkBandwidthProfile,
  WindowItem,
} from '../../types';
import {
  VideoColorProcessor,
  clampVideoColorSettings,
  isDefaultVideoColorSettings,
  loadSavedVideoColorSettings,
  saveVideoColorSettings,
} from './VideoColorProcessor';

export const RTC_CONFIGURATION: RTCConfiguration = {
  iceServers: [
    { urls: 'stun:stun.l.google.com:19302' },
    { urls: 'stun:stun1.l.google.com:19302' },
    { urls: 'stun:stun2.l.google.com:19302' },
    { urls: 'stun:stun.cloudflare.com:3478' },
  ],
  iceCandidatePoolSize: 6,
  bundlePolicy: 'max-bundle',
  rtcpMuxPolicy: 'require',
};

export interface VideoQualityProfile {
  width: number;
  height: number;
  fps: 30 | 60;
  maxBitrate: number; // bps para RTCRtpSender.setParameters (teto por peer)
  minBitrateKbps: number; // kbps suave para SDP x-google-min-bitrate (permite GCC recuar sem travar fila)
  startBitrateKbps: number; // kbps suave para SDP x-google-start-bitrate (evita burst UDP inicial)
  maxBitrateKbps: number; // kbps para SDP x-google-max-bitrate
}

const NETWORK_PROFILE_STORAGE_KEY = 'sc_network_bandwidth_profile_v2';

export function getTotalUploadBudgetBps(profile: NetworkBandwidthProfile): number {
  switch (profile) {
    case 'lan_max':
      return 45_000_000; // 45 Mbps total (Qualidade máxima / Fibra simétrica / LAN)
    case 'gaming_anti_lag':
      return 10_000_000; // 10 Mbps total compartilhado (upload limitado / Wi-Fi / 4G)
    case 'balanced':
    default:
      return 18_000_000; // 18 Mbps total compartilhado: 1080p60 cristalino sem saturar upload nos jogos
  }
}

export function getVideoQualityProfile(
  resolution: '720p' | '1080p' | '1440p',
  fps: 30 | 60,
  networkProfile: NetworkBandwidthProfile = 'balanced'
): VideoQualityProfile {
  if (networkProfile === 'lan_max') {
    switch (resolution) {
      case '1440p':
        return {
          width: 2560,
          height: 1440,
          fps,
          maxBitrate: fps === 60 ? 25_000_000 : 16_000_000,
          minBitrateKbps: 2000,
          startBitrateKbps: 6000,
          maxBitrateKbps: fps === 60 ? 25000 : 16000,
        };
      case '1080p':
        return {
          width: 1920,
          height: 1080,
          fps,
          maxBitrate: fps === 60 ? 14_000_000 : 9_000_000,
          minBitrateKbps: 1500,
          startBitrateKbps: 4500,
          maxBitrateKbps: fps === 60 ? 14000 : 9000,
        };
      case '720p':
      default:
        return {
          width: 1280,
          height: 720,
          fps,
          maxBitrate: fps === 60 ? 6_000_000 : 4_500_000,
          minBitrateKbps: 1000,
          startBitrateKbps: 3000,
          maxBitrateKbps: fps === 60 ? 6000 : 4500,
        };
    }
  }

  if (networkProfile === 'gaming_anti_lag') {
    switch (resolution) {
      case '1440p':
        return {
          width: 2560,
          height: 1440,
          fps,
          maxBitrate: fps === 60 ? 8_500_000 : 6_500_000,
          minBitrateKbps: 800,
          startBitrateKbps: 2600,
          maxBitrateKbps: fps === 60 ? 8500 : 6500,
        };
      case '1080p':
        return {
          width: 1920,
          height: 1080,
          fps,
          maxBitrate: fps === 60 ? 6_500_000 : 4_800_000,
          minBitrateKbps: 650,
          startBitrateKbps: 2200,
          maxBitrateKbps: fps === 60 ? 6500 : 4800,
        };
      case '720p':
      default:
        return {
          width: 1280,
          height: 720,
          fps,
          maxBitrate: fps === 60 ? 4_200_000 : 2_800_000,
          minBitrateKbps: 450,
          startBitrateKbps: 1500,
          maxBitrateKbps: fps === 60 ? 4200 : 2800,
        };
    }
  }

  // Padrão: balanced (60 FPS liso e nítido + orçamento total de 18 Mbps evitando bufferbloat em jogos)
  switch (resolution) {
    case '1440p':
      return {
        width: 2560,
        height: 1440,
        fps,
        maxBitrate: fps === 60 ? 14_000_000 : 10_000_000,
        minBitrateKbps: 1200,
        startBitrateKbps: 4000,
        maxBitrateKbps: fps === 60 ? 14000 : 10000,
      };
    case '1080p':
      return {
        width: 1920,
        height: 1080,
        fps,
        maxBitrate: fps === 60 ? 10_000_000 : 7_000_000,
        minBitrateKbps: 900,
        startBitrateKbps: 3000,
        maxBitrateKbps: fps === 60 ? 10000 : 7000,
      };
    case '720p':
    default:
      return {
        width: 1280,
        height: 720,
        fps,
        maxBitrate: fps === 60 ? 5_500_000 : 4_000_000,
        minBitrateKbps: 600,
        startBitrateKbps: 2200,
        maxBitrateKbps: fps === 60 ? 5500 : 4000,
      };
  }
}

/**
 * Otimiza o SDP WebRTC para garantir que o áudio da stream saia em Estéreo Real (stereo=1;sprop-stereo=1),
 * 160kbps CBR constante e sem cortes em momentos silenciosos (usedtx=0), além de configurar o bitrate de vídeo.
 */
export function enhanceSdpForHighQualityStream(
  sdpStr: string,
  resolution: '720p' | '1080p' | '1440p' = '1080p',
  fps: 30 | 60 = 60
): string {
  if (!sdpStr) return sdpStr;
  const profile = getVideoQualityProfile(resolution, fps);
  const lines = sdpStr.split(/\r?\n/);
  const outLines: string[] = [];
  let currentMediaSection: 'none' | 'audio' | 'video' | 'application' = 'none';

  for (let i = 0; i < lines.length; i++) {
    let line = lines[i];

    if (line.startsWith('m=audio')) {
      currentMediaSection = 'audio';
    } else if (line.startsWith('m=video')) {
      currentMediaSection = 'video';
    } else if (line.startsWith('m=application')) {
      currentMediaSection = 'application';
    }

    if (currentMediaSection === 'audio' && line.startsWith('a=fmtp:') && line.includes('minptime=')) {
      const base = line.split(' ')[0];
      line = `${base} minptime=10;useinbandfec=1;stereo=1;sprop-stereo=1;maxaveragebitrate=160000;cbr=1;usedtx=0`;
    }

    if (
      currentMediaSection === 'video' &&
      line.startsWith('a=fmtp:') &&
      !line.includes('apt=') &&
      !line.includes('x-google-max-bitrate')
    ) {
      line = `${line};x-google-min-bitrate=${profile.minBitrateKbps};x-google-start-bitrate=${profile.startBitrateKbps};x-google-max-bitrate=${profile.maxBitrateKbps}`;
    }

    outLines.push(line);
  }

  return outLines.join('\r\n');
}

export interface PeerNetworkStats {
  rttMs: number; // Ping P2P direto (Round Trip Time) em milissegundos
  packetLossPct: number; // Perda de pacotes em porcentagem (0% a 100%)
  bitrateKbps: number; // Taxa combinada (Download + Upload)
  inboundKbps: number; // Taxa de recebimento deste peer
  outboundKbps: number; // Taxa de envio para este peer
  fps: number; // Taxa de quadros de vídeo
  framesDropped: number; // Quadros descartados
  lastUpdated: number; // Timestamp da última medição
  health: 'excellent' | 'good' | 'warning' | 'poor' | 'offline'; // Diagnóstico de saúde P2P
}

/**
 * Evita re-renderizar toda a árvore React da aplicação quando as métricas de rede
 * de um peer não mudaram de forma perceptível entre os ciclos de telemetria.
 */
export function hasPeerNetworkStatsChanged(
  prev: PeerNetworkStats | undefined,
  next: PeerNetworkStats
): boolean {
  if (!prev) return true;
  if (prev.health !== next.health) return true;
  if (Math.abs(prev.rttMs - next.rttMs) >= 3) return true;
  if (Math.abs(prev.packetLossPct - next.packetLossPct) >= 0.2) return true;
  if (Math.abs(prev.fps - next.fps) >= 2) return true;
  if (Math.abs(prev.inboundKbps - next.inboundKbps) >= 25) return true;
  if (Math.abs(prev.outboundKbps - next.outboundKbps) >= 25) return true;
  return false;
}

/**
 * Remove transferências de arquivo incompletas presas na memória após maxAgeMs.
 */
export function pruneExpiredIncomingChunks<T extends { createdAt: number }>(
  map: Map<string, T>,
  now: number,
  maxAgeMs = 60_000
): number {
  let removed = 0;
  for (const [key, value] of map.entries()) {
    if (now - value.createdAt > maxAgeMs) {
      map.delete(key);
      removed++;
    }
  }
  return removed;
}

export interface RemotePeer {
  id: string;
  nickname: string;
  isHost: boolean;
  connectionState: RTCPeerConnectionState;
  hasScreen: boolean;
  screenTitle?: string;
  screenResolution?: '720p' | '1080p' | '1440p';
  screenFps?: 30 | 60;
  hasWebcam: boolean;
  hasIsolatedAudio: boolean;
  screenStream?: MediaStream;
  webcamStream?: MediaStream;
  mediaSources?: RemoteMediaSourceMeta[];
  mediaStreams?: Record<string, MediaStream>;
  networkStats?: PeerNetworkStats;
}

export interface PerformanceLogEntry {
  id: string;
  timestamp: number;
  peerId: string;
  userName: string;
  type: 'info' | 'warning' | 'error';
  message: string;
  metric?: {
    fps?: number;
    rttMs?: number;
    packetLossPct?: number;
    bitrateKbps?: number;
  };
}

export interface P2PTelemetryPoint {
  timestamp: number;
  timeLabel: string;
  bitrateKbps: number;
  inboundKbps: number;
  outboundKbps: number;
  packetLossPct: number;
  rttMs: number;
  fps: number;
  activePeers: number;
}

export type EngineEventCallback = {
  onPeersChange?: (peers: RemotePeer[]) => void;
  onSelfConnected?: (peerId: string, isHost: boolean) => void;
  onDisconnected?: () => void;
  onReconnectingChange?: (isReconnecting: boolean, attempt: number) => void;
  onError?: (err: string) => void;
  onRemoteStream?: (peerId: string, type: 'screen' | 'webcam', stream: MediaStream) => void;
  onStatsUpdate?: (stats: P2PTelemetryPoint) => void;
  onChatMessage?: (msg: ChatMessage) => void;
  onPerformanceLog?: (entry: PerformanceLogEntry) => void;
  onDetectedWindowChange?: (win: WindowItem | null) => void;
  onNetworkAdaptiveChange?: (state: {
    profile: NetworkBandwidthProfile;
    isThrottling: boolean;
    scaleFactor: number;
  }) => void;
};

interface InternalPeerEntry {
  pc: RTCPeerConnection;
  pcGeneration: number;
  info: RemotePeer;
  dc?: RTCDataChannel;
  sendersMap: Map<string, RTCRtpSender>;
  pendingCandidates: RTCIceCandidateInit[];
  makingOffer: boolean;
  ignoreOffer: boolean;
  isSettingRemoteAnswerPending: boolean;
  initialHandshakeDone: boolean;
  pendingNegotiation: boolean;
  isFreshJoinOffer: boolean;
  resetTimer?: any;
  handshakeTimer?: any;
  iceRestartTimer?: any;
  resetOfferTimer?: any;
  requestRetryTimers: Map<string, any>;
  lastIceRestartAt: number;
  recoveryAttempts: number;
  watchedScreen: boolean;
  watchedWebcam: boolean;
  watchedSources: Set<string>;
  remotePausedStreams: Set<string>; // Streams locais que ESTE peer remoto pediu para pausar (economiza 100% do upload)
  baselineRttMs: number;
  receivedTracks: Map<string, { track: MediaStreamTrack; streamId: string }>;
}

export class WebRtcEngine {
  private ws: WebSocket | null = null;
  private meshSignaling: MeshRoomSignaling | null = null;
  private myPeerId: string | null = null;
  private clientId: string;
  private isHost = false;
  private peers: Map<string, InternalPeerEntry> = new Map();
  private peerSignalQueues: Map<string, Promise<void>> = new Map();
  private peerLastResetAt: Map<string, number> = new Map();
  private pcGenerationSeq = 0;
  private incomingChunksMap = new Map<
    string,
    {
      chunks: string[];
      total: number;
      createdAt: number;
      msg: { id: string; senderName: string; text: string; timestamp: number; attachmentMeta: any };
    }
  >();
  private callbacks: EngineEventCallback = {};

  // Parâmetros da última conexão para reconexão automática em caso de queda
  private lastWsUrl: string | null = null;
  private lastToken: string | null = null;
  private lastNickname: string | null = null;
  private manualDisconnect = false;
  private reconnectTimer: any = null;
  private reconnectAttempts = 0;
  private pingInterval: any = null;

  // Streams locais e configuração de qualidade ativa
  private localScreenStream: MediaStream | null = null;
  private localWebcamStream: MediaStream | null = null;
  private localMediaSources: Map<string, LocalMediaSource> = new Map();
  private mediaSourceColorProcessors: Map<
    string,
    {
      rawVideoTrack: MediaStreamTrack;
      processor: VideoColorProcessor | null;
      settings: VideoColorSettings;
      storageKeys: string[];
    }
  > = new Map();
  private screenTitle: string = '';
  private currentResolution: '720p' | '1080p' | '1440p' = '1080p';
  private currentFps: 30 | 60 = 60;
  private nativeCaptureHeight: number = 0;
  private detectedWindowPid: number = 0;
  private detectedWindowInfo: WindowItem | null = null;
  private isBroadcastingScreen = false;
  private isBroadcastingWebcam = false;
  private networkProfile: NetworkBandwidthProfile = (() => {
    try {
      const saved = localStorage.getItem(NETWORK_PROFILE_STORAGE_KEY);
      if (saved === 'gaming_anti_lag' || saved === 'balanced' || saved === 'lan_max') {
        return saved;
      }
    } catch {}
    return 'balanced';
  })();
  private congestionScaleFactor = 1.0;
  private calmRttTicks = 0;
  private cameraFacingMode: 'user' | 'environment' = (() => {
    try {
      return localStorage.getItem('sc_camera_facing_mode') === 'environment'
        ? 'environment'
        : 'user';
    } catch {
      return 'user';
    }
  })();

  public getNetworkProfile(): NetworkBandwidthProfile {
    return this.networkProfile;
  }

  public isAntiLagThrottling(): boolean {
    return this.congestionScaleFactor < 0.98;
  }

  public setNetworkProfile(profile: NetworkBandwidthProfile): void {
    this.networkProfile = profile;
    this.congestionScaleFactor = 1.0;
    this.calmRttTicks = 0;
    try {
      localStorage.setItem(NETWORK_PROFILE_STORAGE_KEY, profile);
    } catch {}
    this.rebalanceAllPeerSenderParameters();
    this.callbacks.onNetworkAdaptiveChange?.({
      profile: this.networkProfile,
      isThrottling: false,
      scaleFactor: 1.0,
    });
  }

  public getCameraFacingMode(): 'user' | 'environment' {
    return this.cameraFacingMode;
  }

  public getDetectedWindowPid(): number {
    return this.detectedWindowPid;
  }

  public getDetectedWindowInfo(): WindowItem | null {
    return this.detectedWindowInfo;
  }

  public getScreenTitle(): string {
    return this.screenTitle;
  }

  public getLocalMediaSources(): LocalMediaSource[] {
    return Array.from(this.localMediaSources.values()).map((src) => ({ ...src }));
  }

  /**
   * Lista todas as Webcams, Placas de Captura USB/HDMI e Entradas de Áudio conectadas ao PC.
   * Se os rótulos estiverem ocultos por falta de permissão inicial, solicita permissão rápida.
   */
  public async enumerateMediaDevices(
    requestPermissionIfNeeded = false
  ): Promise<{ videoDevices: VideoInputDeviceInfo[]; audioDevices: AudioInputDeviceInfo[] }> {
    if (!navigator.mediaDevices || !navigator.mediaDevices.enumerateDevices) {
      return { videoDevices: [], audioDevices: [] };
    }

    let devices = await navigator.mediaDevices.enumerateDevices();

    if (requestPermissionIfNeeded && !isAndroidEnvironment()) {
      try {
        const probe = await Promise.race([
          navigator.mediaDevices.getUserMedia({ video: true, audio: false }),
          new Promise<never>((_, rej) =>
            setTimeout(() => rej(new Error('Timeout na sondagem de câmera')), 3500)
          ),
        ]);
        probe.getTracks().forEach((t) => t.stop());
        await new Promise((r) => setTimeout(r, 150));
        devices = await navigator.mediaDevices.enumerateDevices();
      } catch {
        // segue com os dispositivos disponíveis
      }
    }

    const captureKeywords = [
      'capture',
      'placa',
      'hdmi',
      'elgato',
      'cam link',
      'camlink',
      'usb video',
      'usb3',
      'avermedia',
      'ezcap',
      'mirabox',
      'genki',
      'evga',
      'obs virtual',
      'game capture',
      ' FHD ',
      'streaming',
    ];

    const isPlainAndroid = isAndroidEnvironment() && !isMetaQuestDevice();
    const videoDevices: VideoInputDeviceInfo[] = [];
    const audioDevices: AudioInputDeviceInfo[] = [];

    devices.forEach((d, idx) => {
      if (d.kind === 'videoinput') {
        const label = d.label || `Câmera #${videoDevices.length + 1}`;
        const lower = label.toLowerCase();
        const isCapture =
          !isPlainAndroid && captureKeywords.some((kw) => lower.includes(kw.toLowerCase()));
        videoDevices.push({
          deviceId: d.deviceId || `default-video-${idx}`,
          label,
          groupId: d.groupId || '',
          kind: isCapture ? 'capture_card' : 'webcam',
        });
      } else if (d.kind === 'audioinput') {
        audioDevices.push({
          deviceId: d.deviceId || `default-audio-${idx}`,
          label: d.label || `Entrada de Áudio #${audioDevices.length + 1}`,
          groupId: d.groupId || '',
        });
      }
    });

    return { videoDevices, audioDevices };
  }

  constructor(callbacks: EngineEventCallback) {
    this.callbacks = callbacks;
    this.clientId = this.getOrCreateClientId();
  }

  private getOrCreateClientId(): string {
    try {
      const existing = sessionStorage.getItem('sc_client_instance_id');
      if (existing) return existing;
      const created = `cid_${Math.random().toString(36).substring(2, 10)}_${Date.now().toString(36)}`;
      sessionStorage.setItem('sc_client_instance_id', created);
      return created;
    } catch {
      return `cid_${Math.random().toString(36).substring(2, 10)}`;
    }
  }

  /**
   * Conecta ao WebSocket do Host (via LAN ou Cloudflare Tunnel) e envia o Token
   */
  public connect(
    wsUrl: string,
    token: string,
    nickname: string,
    retryCount = 0,
    isAutoReconnect = false
  ): Promise<void> {
    return new Promise((resolve, reject) => {
      this.manualDisconnect = false;
      this.lastWsUrl = wsUrl;
      this.lastToken = token;
      this.lastNickname = nickname;

      if (this.reconnectTimer) {
        clearTimeout(this.reconnectTimer);
        this.reconnectTimer = null;
      }

      this.closeWsOnly();

      if (!isAutoReconnect) {
        this.cleanupPeersOnly();
      }

      // Modo Sala Fixa Mesh P2P (Nome da Sala + Senha Criptografada)
      if (wsUrl.startsWith('mesh://')) {
        const roomName = decodeURIComponent(wsUrl.slice('mesh://'.length));
        const password = token;
        console.log(`[WebRTC Engine] Conectando à Sala Fixa Mesh P2P: "${roomName}"`);
        this.meshSignaling = new MeshRoomSignaling(
          this.clientId,
          (msg) => {
            this.handleSignalingMessage(msg, resolve, reject).catch((err) =>
              console.error('[WebRTC Engine] Erro no sinal Mesh:', err)
            );
          },
          (errMsg) => {
            this.callbacks.onError?.(errMsg);
          }
        );
        this.meshSignaling
          .connect(roomName, password, nickname)
          .catch((err) => {
            const msg = `Falha ao inicializar Sala Mesh: ${err?.message || err}`;
            this.callbacks.onError?.(msg);
            reject(msg);
          });
        return;
      }

      if (typeof window !== 'undefined' && window.location.protocol === 'https:' && wsUrl.startsWith('ws://')) {
        const errorMsg =
          'Bloqueado pelo Navegador (Mixed Content): Páginas HTTPS não podem conectar em ws:// inseguro. Para conexões LAN locais por IP, utilize o aplicativo desktop compilado (StreamCompanion.exe), ou no navegador utilize uma sala com WSS seguro (Cloudflare Tunnel ou Servidor Web).';
        this.callbacks.onError?.(errorMsg);
        return reject(errorMsg);
      }

      console.log(
        `[WebRTC Engine] Conectando a: ${wsUrl} (tentativa ${retryCount + 1}, autoReconnect=${isAutoReconnect})`
      );
      try {
        this.ws = new WebSocket(wsUrl);
      } catch (e: any) {
        return reject(`Falha ao abrir WebSocket: ${e.message}`);
      }

      let connected = false;
      let attemptFailureHandled = false;

      const handleInitialConnectFailure = () => {
        if (attemptFailureHandled || connected || this.manualDisconnect) return;
        attemptFailureHandled = true;

        if (retryCount < 6 && wsUrl.includes('trycloudflare')) {
          console.log(
            `[WebRTC Engine] Aguardando propagação do túnel Cloudflare... Tentativa ${retryCount + 1}/6`
          );
          this.callbacks.onReconnectingChange?.(true, retryCount + 1);
          if (this.reconnectTimer) {
            clearTimeout(this.reconnectTimer);
          }
          this.reconnectTimer = setTimeout(() => {
            this.reconnectTimer = null;
            if (this.manualDisconnect) return;
            this.connect(wsUrl, token, nickname, retryCount + 1, isAutoReconnect)
              .then(resolve)
              .catch(reject);
          }, 1500);
        } else if (!isAutoReconnect) {
          this.callbacks.onReconnectingChange?.(false, 0);
          let detailedMsg = `Não foi possível conectar ao servidor (${wsUrl}).`;
          if (wsUrl.includes('trycloudflare')) {
            detailedMsg +=
              ' O túnel Cloudflare pode ter sido encerrado ou o código é de uma sessão antiga. Peça um código novo ao Host ou use uma Sala Fixa.';
          } else if (wsUrl.includes('127.0.0.1') || wsUrl.includes('localhost')) {
            detailedMsg +=
              ' Servidor local não respondeu. Certifique-se de que o Host iniciou a sala antes de tentar entrar.';
          } else {
            detailedMsg +=
              ' Verifique se o Host está com a sala aberta, se o código digitado está correto e se o firewall permite a conexão.';
          }
          this.callbacks.onError?.(detailedMsg);
          reject(detailedMsg);
        } else {
          reject('Falha na tentativa de reconexão automática');
        }
      };

      this.ws.onopen = () => {
        connected = true;
        this.reconnectAttempts = 0;
        this.callbacks.onReconnectingChange?.(false, 0);
        console.log('[WebRTC Engine] WebSocket aberto. Enviando autenticação...');
        this.startPingHeartbeat();

        this.sendWsMessage({
          type: 'auth',
          token: token.trim(),
          nickname: nickname.trim(),
          client_id: this.clientId,
        });
      };

      this.ws.onmessage = async (event) => {
        try {
          const msg = JSON.parse(event.data);
          await this.handleSignalingMessage(msg, resolve, reject);
        } catch (err) {
          console.error('[WebRTC Engine] Erro ao processar mensagem do servidor:', err);
        }
      };

      this.ws.onerror = (e) => {
        console.error('[WebRTC Engine] Erro no WebSocket:', e);
        if (!connected) {
          handleInitialConnectFailure();
        }
      };

      this.ws.onclose = () => {
        console.log('[WebRTC Engine] WebSocket desconectado.');
        this.stopPingHeartbeat();

        if (!connected) {
          handleInitialConnectFailure();
          return;
        }

        if (!this.manualDisconnect && this.lastWsUrl && this.lastToken && this.lastNickname) {
          this.scheduleWsReconnect();
        } else {
          this.cleanup();
        }
      };
    });
  }

  private startPingHeartbeat() {
    this.stopPingHeartbeat();
    this.pingInterval = setInterval(() => {
      if (this.ws && this.ws.readyState === WebSocket.OPEN) {
        this.sendWsMessage({ type: 'ping' });
      }
    }, 8000);
  }

  private stopPingHeartbeat() {
    if (this.pingInterval) {
      clearInterval(this.pingInterval);
      this.pingInterval = null;
    }
  }

  private scheduleWsReconnect() {
    if (this.manualDisconnect || !this.lastWsUrl || !this.lastToken || !this.lastNickname) return;
    if (this.reconnectTimer) return;

    this.reconnectAttempts += 1;
    if (this.reconnectAttempts > 15) {
      this.callbacks.onReconnectingChange?.(false, 0);
      this.callbacks.onError?.(
        'Conexão com a sala perdida após várias tentativas de reconexão automática.'
      );
      this.cleanup();
      this.callbacks.onDisconnected?.();
      return;
    }

    this.callbacks.onReconnectingChange?.(true, this.reconnectAttempts);
    const delayMs = Math.min(6000, 1200 * this.reconnectAttempts);
    console.log(
      `[WebRTC Engine] Tentando reconexão automática com a sala em ${delayMs}ms (tentativa ${this.reconnectAttempts})...`
    );

    this.callbacks.onPerformanceLog?.({
      id: Math.random().toString(36).substring(2, 9),
      timestamp: Date.now(),
      peerId: 'system',
      userName: 'Sistema',
      type: 'warning',
      message: `Oscilação na conexão da sala. Reconectando automaticamente (tentativa ${this.reconnectAttempts})...`,
    });

    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      if (this.manualDisconnect || !this.lastWsUrl || !this.lastToken || !this.lastNickname) return;
      this.connect(this.lastWsUrl, this.lastToken, this.lastNickname, 0, true).catch(() => {
        this.scheduleWsReconnect();
      });
    }, delayMs);
  }

  private clearPeerTimers(entry: InternalPeerEntry) {
    if (entry.resetTimer) {
      clearTimeout(entry.resetTimer);
      entry.resetTimer = null;
    }
    if (entry.handshakeTimer) {
      clearTimeout(entry.handshakeTimer);
      entry.handshakeTimer = null;
    }
    if (entry.iceRestartTimer) {
      clearTimeout(entry.iceRestartTimer);
      entry.iceRestartTimer = null;
    }
    if (entry.resetOfferTimer) {
      clearTimeout(entry.resetOfferTimer);
      entry.resetOfferTimer = null;
    }
    entry.requestRetryTimers.forEach((t) => clearTimeout(t));
    entry.requestRetryTimers.clear();
  }

  private extractIceUfrag(sdp?: string | null): string {
    if (!sdp) return '';
    const match = sdp.match(/a=ice-ufrag:([^\r\n]+)/);
    return match ? match[1].trim() : '';
  }

  /**
   * Força o reset completo de todas as conexões P2P ou reconecta à sala sem fechar lives locais
   */
  public reconnectAllPeers(): void {
    if (!this.meshSignaling && (!this.ws || this.ws.readyState !== WebSocket.OPEN)) {
      if (this.lastWsUrl && this.lastToken && this.lastNickname) {
        this.connect(this.lastWsUrl, this.lastToken, this.lastNickname, 0, true).catch(() => {});
      }
      return;
    }

    for (const [peerId] of Array.from(this.peers.entries())) {
      this.resetPeerConnection(peerId, true, true);
    }
  }

  /**
   * Reconstrói do zero a RTCPeerConnection com um peer específico quando há falha ICE / P2P
   */
  public resetPeerConnection(peerId: string, notifyRemote = true, forceManual = false): void {
    const existing = this.peers.get(peerId);
    if (!existing) return;

    const now = Date.now();
    const lastReset = this.peerLastResetAt.get(peerId) || 0;
    if (!forceManual && notifyRemote && now - lastReset < 3000) {
      console.log(
        `[WebRTC] Cooldown de reset ativo para ${existing.info.nickname} (${peerId}), ignorando reset duplicado.`
      );
      return;
    }
    this.peerLastResetAt.set(peerId, now);

    const {
      nickname,
      isHost,
      hasScreen,
      screenTitle,
      screenResolution,
      screenFps,
      hasWebcam,
      hasIsolatedAudio,
      mediaSources,
    } = existing.info;
    const screenTrackId = (existing.info as any).screenTrackId;
    const screenAudioTrackId = (existing.info as any).screenAudioTrackId;
    const screenStreamId = (existing.info as any).screenStreamId;
    const webcamTrackId = (existing.info as any).webcamTrackId;
    const watchedScreen = existing.watchedScreen || !!existing.info.screenStream;
    const watchedWebcam = existing.watchedWebcam || !!existing.info.webcamStream;
    const watchedSources = new Set<string>(existing.watchedSources);
    const nextRecoveryAttempts = forceManual ? 0 : Math.min(existing.recoveryAttempts + 1, 8);

    console.log(
      `[WebRTC] Resetando conexão P2P com ${nickname} (${peerId}), notifyRemote=${notifyRemote}, forceManual=${forceManual}`
    );

    this.clearPeerTimers(existing);
    try {
      existing.pc.onconnectionstatechange = null;
      existing.pc.oniceconnectionstatechange = null;
      existing.pc.onicegatheringstatechange = null;
      existing.pc.ontrack = null;
      existing.pc.onicecandidate = null;
      existing.pc.onnegotiationneeded = null;
      existing.pc.ondatachannel = null;
      existing.pc.close();
    } catch {}

    this.peers.delete(peerId);

    if (notifyRemote) {
      this.sendWsMessage({
        type: 'webrtc_signal',
        to_peer_id: peerId,
        payload: { reset: true },
      });
    }

    // Cria a nova RTCPeerConnection em modo passivo primeiro e, quando notifyRemote=true,
    // aguarda 350ms antes de enviar a oferta SDP para garantir que { reset: true } chegue
    // e seja processado pelo peer remoto antes da nova oferta (evita corrida entre brokers MQTT).
    this.createPeerConnection(peerId, nickname, isHost, false, {
      hasScreen,
      screenTitle,
      screenResolution,
      screenFps,
      screenTrackId,
      screenAudioTrackId,
      screenStreamId,
      hasWebcam,
      webcamTrackId,
      mediaSources,
      hasIsolatedAudio,
      watchedScreen,
      watchedWebcam,
      watchedSources,
      recoveryAttempts: nextRecoveryAttempts,
    });

    if (notifyRemote) {
      const freshEntry = this.peers.get(peerId);
      if (freshEntry) {
        const gen = freshEntry.pcGeneration;
        freshEntry.resetOfferTimer = setTimeout(() => {
          const current = this.peers.get(peerId);
          if (!current || current.pcGeneration !== gen) return;
          current.resetOfferTimer = null;
          // Se o outro lado já iniciou a oferta durante os 350ms, deixa o handshake seguir naturalmente
          if (current.pc.remoteDescription || current.pc.signalingState !== 'stable' || current.makingOffer) {
            return;
          }
          if (!current.dc) {
            try {
              const dc = current.pc.createDataChannel('streamcompanion-chat', { ordered: true });
              this.setupDataChannel(dc, peerId, current);
            } catch {}
          }
          current.isFreshJoinOffer = true;
          this.renegotiatePeer(peerId);
        }, 350);
      }
    }

    this.emitPeersChange();
  }

  private async handleSignalingMessage(
    msg: any,
    onAuthSuccess?: () => void,
    onAuthFail?: (err: string) => void
  ) {
    switch (msg.type) {
      case 'pong':
        break;

      case 'auth_ok': {
        this.myPeerId = msg.peer_id;
        this.isHost = msg.is_host;
        console.log(`[WebRTC Engine] Autenticado! Meu ID: ${this.myPeerId}, Host: ${this.isHost}`);
        this.callbacks.onSelfConnected?.(this.myPeerId!, this.isHost);
        onAuthSuccess?.();

        const serverPeerIds = new Set<string>();

        if (Array.isArray(msg.peers)) {
          for (const p of msg.peers) {
            serverPeerIds.add(p.id);
            const existing = this.peers.get(p.id);

            if (existing) {
              existing.info.nickname = p.nickname;
              existing.info.isHost = p.is_host;
              existing.info.hasScreen = !!p.has_screen;
              existing.info.screenTitle = p.screen_title || existing.info.screenTitle;
              if (p.screen_resolution) existing.info.screenResolution = p.screen_resolution;
              if (p.screen_fps) existing.info.screenFps = p.screen_fps;
              existing.info.hasWebcam = !!p.has_webcam;
              existing.info.hasIsolatedAudio = !!p.has_isolated_audio;
              if (Array.isArray(p.media_sources)) {
                existing.info.mediaSources = p.media_sources;
              }
              (existing.info as any).screenTrackId = p.screen_track_id;
              (existing.info as any).screenAudioTrackId = p.screen_audio_track_id;
              (existing.info as any).screenStreamId = p.screen_stream_id;
              (existing.info as any).webcamTrackId = p.webcam_track_id;

              const st = existing.pc.connectionState;
              if (st === 'failed' || st === 'disconnected' || st === 'closed') {
                this.resetPeerConnection(p.id, true);
              }
            } else {
              this.createPeerConnection(p.id, p.nickname, p.is_host, true, {
                hasScreen: !!p.has_screen,
                screenTitle: p.screen_title,
                screenResolution: p.screen_resolution,
                screenFps: p.screen_fps,
                screenTrackId: p.screen_track_id,
                screenAudioTrackId: p.screen_audio_track_id,
                screenStreamId: p.screen_stream_id,
                hasWebcam: !!p.has_webcam,
                webcamTrackId: p.webcam_track_id,
                mediaSources: Array.isArray(p.media_sources) ? p.media_sources : [],
                hasIsolatedAudio: !!p.has_isolated_audio,
                watchedScreen: false,
                watchedWebcam: false,
              });
            }
          }
        }

        for (const [existingId] of Array.from(this.peers.entries())) {
          if (!serverPeerIds.has(existingId)) {
            this.removePeer(existingId);
          }
        }

        this.emitPeersChange();

        if (this.isBroadcastingScreen || this.isBroadcastingWebcam || this.localMediaSources.size > 0) {
          setTimeout(() => this.broadcastStreamStatus(), 150);
        }
        break;
      }

      case 'auth_failed':
        console.error('[WebRTC Engine] Falha na autenticação:', msg.reason);
        this.manualDisconnect = true;
        this.callbacks.onError?.(msg.reason || 'Token da Sala inválido.');
        onAuthFail?.(msg.reason);
        this.disconnect();
        this.callbacks.onDisconnected?.();
        break;

      case 'peer_joined': {
        const p = msg.peer;
        console.log('[WebRTC Engine] Peer entrou/reconectou:', p.nickname, p.id);

        const existing = this.peers.get(p.id);
        const isBrandNew = !existing;
        if (existing) {
          existing.info.nickname = p.nickname;
          existing.info.isHost = p.is_host;
          if (typeof p.has_screen === 'boolean') existing.info.hasScreen = p.has_screen;
          if (p.screen_title) existing.info.screenTitle = p.screen_title;
          if (p.screen_resolution) existing.info.screenResolution = p.screen_resolution;
          if (p.screen_fps) existing.info.screenFps = p.screen_fps;
          if (p.screen_track_id) (existing.info as any).screenTrackId = p.screen_track_id;
          if (p.screen_audio_track_id) (existing.info as any).screenAudioTrackId = p.screen_audio_track_id;
          if (p.screen_stream_id) (existing.info as any).screenStreamId = p.screen_stream_id;
          if (typeof p.has_webcam === 'boolean') existing.info.hasWebcam = p.has_webcam;
          if (p.webcam_track_id) (existing.info as any).webcamTrackId = p.webcam_track_id;
          if (Array.isArray(p.media_sources)) existing.info.mediaSources = p.media_sources;
          if (typeof p.has_isolated_audio === 'boolean') {
            existing.info.hasIsolatedAudio = p.has_isolated_audio;
          }

          const st = existing.pc.connectionState;
          if (st === 'closed') {
            // Apenas recria se o PC foi realmente encerrado; 'disconnected'/'failed' são tratados pelo ICE Restart
            this.resetPeerConnection(p.id, this.myPeerId !== null && this.myPeerId > p.id);
          } else if (
            msg.initiator === true &&
            !existing.initialHandshakeDone &&
            !existing.pc.remoteDescription &&
            existing.pc.signalingState === 'stable' &&
            !existing.makingOffer
          ) {
            if (!existing.dc) {
              try {
                const dc = existing.pc.createDataChannel('streamcompanion-chat', {
                  ordered: true,
                });
                this.setupDataChannel(dc, p.id, existing);
              } catch {}
            }
            this.renegotiatePeer(p.id);
          }
          this.reconcileRemoteTracks(p.id, existing);
        } else {
          const shouldInitiate = typeof msg.initiator === 'boolean' ? msg.initiator : false;
          this.createPeerConnection(p.id, p.nickname, p.is_host, shouldInitiate, {
            hasScreen: !!p.has_screen,
            screenTitle: p.screen_title,
            screenResolution: p.screen_resolution,
            screenFps: p.screen_fps,
            screenTrackId: p.screen_track_id,
            screenAudioTrackId: p.screen_audio_track_id,
            screenStreamId: p.screen_stream_id,
            hasWebcam: !!p.has_webcam,
            webcamTrackId: p.webcam_track_id,
            mediaSources: Array.isArray(p.media_sources) ? p.media_sources : [],
            hasIsolatedAudio: !!p.has_isolated_audio,
          });
        }

        this.emitPeersChange();
        if (
          isBrandNew &&
          (this.isBroadcastingScreen ||
            this.isBroadcastingWebcam ||
            this.localMediaSources.size > 0)
        ) {
          this.broadcastStreamStatus();
        }
        break;
      }

      case 'peer_left':
        console.log('[WebRTC Engine] Peer saiu:', msg.peer_id);
        this.removePeer(msg.peer_id);
        break;

      case 'webrtc_signal':
        await this.enqueuePeerSignal(msg.from_peer_id, msg.payload);
        break;

      case 'stream_status': {
        const peer = this.peers.get(msg.peer_id);
        if (peer) {
          peer.info.hasScreen = !!msg.has_screen;
          peer.info.screenTitle = msg.screen_title;
          if (msg.screen_resolution) peer.info.screenResolution = msg.screen_resolution;
          if (msg.screen_fps) peer.info.screenFps = msg.screen_fps;
          peer.info.hasWebcam = !!msg.has_webcam;
          peer.info.hasIsolatedAudio = !!msg.has_isolated_audio;
          (peer.info as any).webcamTrackId = msg.webcam_track_id;
          (peer.info as any).screenTrackId = msg.screen_track_id;
          (peer.info as any).screenAudioTrackId = msg.screen_audio_track_id;
          (peer.info as any).screenStreamId = msg.screen_stream_id;

          const incomingSources: RemoteMediaSourceMeta[] = Array.isArray(msg.media_sources)
            ? msg.media_sources
            : [];
          peer.info.mediaSources = incomingSources;

          if (!peer.info.mediaStreams) {
            peer.info.mediaStreams = {};
          }
          const activeSourceIds = new Set(incomingSources.map((s) => s.source_id));
          for (const existingSid of Object.keys(peer.info.mediaStreams)) {
            if (!activeSourceIds.has(existingSid)) {
              delete peer.info.mediaStreams[existingSid];
            }
          }

          // Só limpa todas as tracks recebidas se o peer encerrou 100% das transmissões;
          // caso contrário remove apenas faixas realmente finalizadas (readyState === 'ended')
          // para nunca apagar vídeo vivo após replaceTrack ou reuso de transceiver!
          if (!msg.has_screen && !msg.has_webcam && incomingSources.length === 0) {
            peer.receivedTracks.clear();
          } else {
            for (const [tid, entry] of Array.from(peer.receivedTracks.entries())) {
              if (entry.track.readyState === 'ended') {
                peer.receivedTracks.delete(tid);
              }
            }
          }

          if (!msg.has_screen) {
            peer.info.hasScreen = false;
            peer.info.screenStream = undefined;
          }

          if (!msg.has_webcam && incomingSources.length === 0) {
            peer.info.hasWebcam = false;
            peer.info.webcamStream = undefined;
            peer.info.mediaStreams = {};
          }

          this.reconcileRemoteTracks(msg.peer_id, peer);

          if (msg.has_screen && peer.watchedScreen && !peer.info.screenStream) {
            this.requestPeerStream(msg.peer_id, 'screen');
          }
          if (incomingSources.length > 0) {
            for (const src of incomingSources) {
              if (
                peer.watchedSources.has(src.source_id) &&
                !peer.info.mediaStreams?.[src.source_id]
              ) {
                this.requestPeerStream(msg.peer_id, `source:${src.source_id}`);
              }
            }
          } else if (msg.has_webcam && peer.watchedWebcam && !peer.info.webcamStream) {
            this.requestPeerStream(msg.peer_id, 'webcam');
          }

          this.emitPeersChange();
        }
        break;
      }

      case 'request_stream':
        console.log(
          `[WebRTC Engine] Peer ${msg.from_peer_id} solicitou stream: ${msg.stream_type}`
        );
        if (msg.from_peer_id) {
          this.attachTracksForPeer(msg.from_peer_id, msg.stream_type);
        }
        break;
    }
  }

  /**
   * Cria e gerencia a RTCPeerConnection para um peer remoto sem conflito de m-lines (Unified Plan puro)
   */
  private createPeerConnection(
    peerId: string,
    nickname: string,
    isHost: boolean,
    initiator: boolean,
    preservedState?: {
      hasScreen?: boolean;
      screenTitle?: string;
      screenResolution?: '720p' | '1080p' | '1440p';
      screenFps?: 30 | 60;
      screenTrackId?: string;
      screenAudioTrackId?: string;
      screenStreamId?: string;
      hasWebcam?: boolean;
      webcamTrackId?: string;
      mediaSources?: RemoteMediaSourceMeta[];
      hasIsolatedAudio?: boolean;
      watchedScreen?: boolean;
      watchedWebcam?: boolean;
      watchedSources?: Set<string>;
      recoveryAttempts?: number;
    }
  ): RTCPeerConnection {
    if (this.peers.has(peerId)) {
      return this.peers.get(peerId)!.pc;
    }

    const pc = new RTCPeerConnection(RTC_CONFIGURATION);
    const pcGeneration = ++this.pcGenerationSeq;

    const info: RemotePeer = {
      id: peerId,
      nickname,
      isHost,
      connectionState: pc.connectionState,
      hasScreen: preservedState?.hasScreen ?? false,
      screenTitle: preservedState?.screenTitle,
      screenResolution: preservedState?.screenResolution ?? '1080p',
      screenFps: preservedState?.screenFps ?? 60,
      hasWebcam: preservedState?.hasWebcam ?? false,
      hasIsolatedAudio: preservedState?.hasIsolatedAudio ?? false,
      mediaSources: preservedState?.mediaSources ?? [],
      mediaStreams: {},
    };
    if (preservedState?.screenTrackId) (info as any).screenTrackId = preservedState.screenTrackId;
    if (preservedState?.screenAudioTrackId) (info as any).screenAudioTrackId = preservedState.screenAudioTrackId;
    if (preservedState?.screenStreamId) (info as any).screenStreamId = preservedState.screenStreamId;
    if (preservedState?.webcamTrackId) (info as any).webcamTrackId = preservedState.webcamTrackId;

    const peerEntry: InternalPeerEntry = {
      pc,
      pcGeneration,
      info,
      dc: undefined,
      sendersMap: new Map<string, RTCRtpSender>(),
      pendingCandidates: [],
      makingOffer: false,
      ignoreOffer: false,
      isSettingRemoteAnswerPending: false,
      initialHandshakeDone: false,
      pendingNegotiation: false,
      isFreshJoinOffer: initiator,
      requestRetryTimers: new Map(),
      lastIceRestartAt: 0,
      recoveryAttempts: preservedState?.recoveryAttempts ?? 0,
      watchedScreen: preservedState?.watchedScreen ?? false,
      watchedWebcam: preservedState?.watchedWebcam ?? false,
      watchedSources: preservedState?.watchedSources ?? new Set<string>(),
      remotePausedStreams: new Set<string>(),
      baselineRttMs: 0,
      receivedTracks: new Map(),
    };
    this.peers.set(peerId, peerEntry);

    const isCurrentGeneration = () => this.peers.get(peerId)?.pcGeneration === pcGeneration;
    const isDeterministicInitiator = () =>
      this.myPeerId !== null ? this.myPeerId > peerId : initiator;

    if (initiator) {
      try {
        const dc = pc.createDataChannel('streamcompanion-chat', { ordered: true });
        this.setupDataChannel(dc, peerId, peerEntry);
      } catch (err) {
        console.error(`[WebRTC] Falha ao criar DataChannel para peer ${peerId}:`, err);
      }
    }

    pc.ondatachannel = (event) => {
      if (!isCurrentGeneration()) return;
      console.log(`[WebRTC] DataChannel recebido do peer ${peerId}:`, event.channel.label);
      this.setupDataChannel(event.channel, peerId, peerEntry);
    };

    pc.onicecandidate = (event) => {
      if (!isCurrentGeneration()) return;
      if (event.candidate) {
        this.sendWsMessage({
          type: 'webrtc_signal',
          to_peer_id: peerId,
          payload: { candidate: event.candidate },
        });
      }
    };

    const triggerAutoRecovery = (stateLabel: string) => {
      if (!isCurrentGeneration()) return;
      if (peerEntry.resetTimer) {
        clearTimeout(peerEntry.resetTimer);
        peerEntry.resetTimer = null;
      }
      if (peerEntry.iceRestartTimer) {
        clearTimeout(peerEntry.iceRestartTimer);
        peerEntry.iceRestartTimer = null;
      }

      const amInitiator = isDeterministicInitiator();

      if (stateLabel === 'disconnected') {
        // 1. Primeiro tenta um ICE Restart suave (não derruba o túnel nem limpa faixas) após 4.5s
        const iceDelay = amInitiator ? 4500 : 7000;
        peerEntry.iceRestartTimer = setTimeout(() => {
          if (!isCurrentGeneration()) return;
          peerEntry.iceRestartTimer = null;
          if (pc.connectionState !== 'disconnected') return;

          const now = Date.now();
          if (pc.signalingState === 'stable' && !peerEntry.makingOffer && now - peerEntry.lastIceRestartAt > 6000) {
            console.log(`[WebRTC] Tentando ICE Restart suave com ${info.nickname} (${peerId})...`);
            this.renegotiatePeer(peerId, { iceRestart: true });
          }
        }, iceDelay);

        // 2. Só faz reset completo se continuar desconectado por mais de 13s
        const fullResetDelay = amInitiator ? 12500 : 15500;
        peerEntry.resetTimer = setTimeout(() => {
          if (!isCurrentGeneration()) return;
          peerEntry.resetTimer = null;
          if (pc.connectionState === 'disconnected' || pc.connectionState === 'failed') {
            this.callbacks.onPerformanceLog?.({
              id: Math.random().toString(36).substring(2, 9),
              timestamp: Date.now(),
              peerId,
              userName: info.nickname || 'Amigo',
              type: 'warning',
              message: `Instabilidade P2P prolongada com ${info.nickname}. Reconstruindo conexão automaticamente...`,
            });
            this.resetPeerConnection(peerId, true, false);
          }
        }, fullResetDelay);
      } else if (stateLabel === 'failed') {
        const now = Date.now();
        // Em 1ª falha com signaling estável, tenta ICE Restart rápido antes de destruir o PC
        if (
          peerEntry.recoveryAttempts === 0 &&
          pc.signalingState === 'stable' &&
          !peerEntry.makingOffer &&
          now - peerEntry.lastIceRestartAt > 5000
        ) {
          peerEntry.recoveryAttempts += 1;
          const quickIceDelay = amInitiator ? 400 : 1800;
          peerEntry.iceRestartTimer = setTimeout(() => {
            if (!isCurrentGeneration()) return;
            peerEntry.iceRestartTimer = null;
            if (pc.connectionState === 'failed' || pc.connectionState === 'disconnected') {
              console.log(`[WebRTC] Falha ICE com ${info.nickname}: tentando ICE Restart...`);
              this.renegotiatePeer(peerId, { iceRestart: true });
            }
          }, quickIceDelay);

          // Se o ICE Restart não recuperar em 6s, faz reset completo com backoff
          peerEntry.resetTimer = setTimeout(() => {
            if (!isCurrentGeneration()) return;
            peerEntry.resetTimer = null;
            if (pc.connectionState === 'failed' || pc.connectionState === 'disconnected') {
              this.resetPeerConnection(peerId, true, false);
            }
          }, quickIceDelay + 6000);
          return;
        }

        const backoffBase = Math.min(10000, 1800 * Math.pow(1.6, Math.min(peerEntry.recoveryAttempts, 5)));
        const delay = backoffBase + (amInitiator ? 0 : 2500);
        this.callbacks.onPerformanceLog?.({
          id: Math.random().toString(36).substring(2, 9),
          timestamp: Date.now(),
          peerId,
          userName: info.nickname || 'Amigo',
          type: 'warning',
          message: `Recuperando conexão P2P com ${info.nickname} em ${(delay / 1000).toFixed(1)}s...`,
        });

        peerEntry.resetTimer = setTimeout(() => {
          if (!isCurrentGeneration()) return;
          peerEntry.resetTimer = null;
          if (pc.connectionState === 'failed' || pc.connectionState === 'disconnected') {
            this.resetPeerConnection(peerId, true, false);
          }
        }, delay);
      }
    };

    pc.onconnectionstatechange = () => {
      if (!isCurrentGeneration()) return;
      info.connectionState = pc.connectionState;
      this.emitPeersChange();
      console.log(`[WebRTC] Peer ${peerId} (${info.nickname}) estado de conexão:`, pc.connectionState);

      if (pc.connectionState === 'connected') {
        if (peerEntry.resetTimer) {
          clearTimeout(peerEntry.resetTimer);
          peerEntry.resetTimer = null;
        }
        if (peerEntry.iceRestartTimer) {
          clearTimeout(peerEntry.iceRestartTimer);
          peerEntry.iceRestartTimer = null;
        }
        if (peerEntry.handshakeTimer) {
          clearTimeout(peerEntry.handshakeTimer);
          peerEntry.handshakeTimer = null;
        }
        if (peerEntry.resetOfferTimer) {
          clearTimeout(peerEntry.resetOfferTimer);
          peerEntry.resetOfferTimer = null;
        }
        peerEntry.recoveryAttempts = 0;

        // Reequilibra o orçamento de upload entre todos os peers ativos assim que o transporte DTLS/SRTP conectar
        this.rebalanceAllPeerSenderParameters();

        // Garante que qualquer faixa já recebida seja vinculada imediatamente à UI
        this.reconcileRemoteTracks(peerId, peerEntry);

        this.callbacks.onPerformanceLog?.({
          id: Math.random().toString(36).substring(2, 9),
          timestamp: Date.now(),
          peerId,
          userName: info.nickname || 'Amigo',
          type: 'info',
          message: 'Túnel P2P direto WebRTC estabelecido.',
        });

        if (peerEntry.watchedScreen && info.hasScreen && !info.screenStream) {
          this.requestPeerStream(peerId, 'screen');
        }
        if (peerEntry.watchedSources.size > 0 && info.mediaSources) {
          for (const src of info.mediaSources) {
            if (
              peerEntry.watchedSources.has(src.source_id) &&
              !info.mediaStreams?.[src.source_id]
            ) {
              this.requestPeerStream(peerId, `source:${src.source_id}`);
            }
          }
        }
        if (peerEntry.watchedWebcam && info.hasWebcam && !info.webcamStream) {
          this.requestPeerStream(peerId, 'webcam');
        }
      } else if (pc.connectionState === 'failed' || pc.connectionState === 'disconnected') {
        triggerAutoRecovery(pc.connectionState);
      }
    };

    pc.ontrack = (event) => {
      if (!isCurrentGeneration()) return;
      console.log(
        `[WebRTC] Faixa recebida do peer ${peerId}: ${event.track.kind} (${event.track.id})`
      );

      // Configura o jitter buffer do receptor (NetEq / Video Playout) para eliminar cortes de áudio e micro-travadas
      try {
        const receiver = event.receiver as any;
        if (receiver && 'playoutDelayHint' in receiver) {
          receiver.playoutDelayHint = event.track.kind === 'audio' ? 0.055 : 0.025;
        }
      } catch {}

      const streamId = event.streams[0]?.id || '';
      peerEntry.receivedTracks.set(event.track.id, { track: event.track, streamId });

      event.track.onended = () => {
        if (!isCurrentGeneration()) return;
        peerEntry.receivedTracks.delete(event.track.id);
        this.reconcileRemoteTracks(peerId, peerEntry);
        this.emitPeersChange();
      };

      this.reconcileRemoteTracks(peerId, peerEntry, event.track, streamId);
      this.emitPeersChange();
    };

    if (initiator) {
      this.renegotiatePeer(peerId);
    }

    // Watchdog de Handshake Inicial suave (8.5s): nunca destrói uma negociação ICE em andamento ('checking'),
    // apenas reenvia a oferta perdida se continuar preso em 'new' ou 'have-local-offer'.
    const scheduleHandshakeWatchdog = (delayMs: number, attempt: number) => {
      if (peerEntry.handshakeTimer) clearTimeout(peerEntry.handshakeTimer);
      peerEntry.handshakeTimer = setTimeout(() => {
        if (!isCurrentGeneration()) return;
        peerEntry.handshakeTimer = null;
        if (pc.connectionState === 'connected') return;

        // Se ICE já está checando candidatos ou o resetOfferTimer ainda vai disparar, dá mais tempo sem destruir!
        if ((pc.iceConnectionState === 'checking' || peerEntry.resetOfferTimer) && attempt < 2) {
          scheduleHandshakeWatchdog(7500, attempt + 1);
          return;
        }

        const shouldWeInitiate = isDeterministicInitiator();
        if (pc.signalingState === 'have-local-offer' && pc.localDescription && attempt === 0) {
          // A oferta pode ter se perdido no broker MQTT antes do outro peer entrar: reenvia o mesmo SDP sem destruir o PC!
          console.log(`[WebRTC] Reenviando oferta SDP pendente para ${info.nickname} (${peerId})...`);
          this.sendWsMessage({
            type: 'webrtc_signal',
            to_peer_id: peerId,
            payload: {
              sdp: {
                type: pc.localDescription.type,
                sdp: this.enhanceSdpForHighQuality(pc.localDescription.sdp || ''),
              },
            },
          });
          scheduleHandshakeWatchdog(7500, attempt + 1);
          return;
        }

        if (shouldWeInitiate && pc.signalingState === 'stable' && !pc.remoteDescription && !peerEntry.makingOffer) {
          if (!peerEntry.dc) {
            try {
              const dc = pc.createDataChannel('streamcompanion-chat', { ordered: true });
              this.setupDataChannel(dc, peerId, peerEntry);
            } catch {}
          }
          this.renegotiatePeer(peerId);
          if (attempt < 2) {
            scheduleHandshakeWatchdog(8500, attempt + 1);
          }
          return;
        }

        // Último recurso somente se travou de vez após > 16s sem conectar
        if (shouldWeInitiate && attempt >= 1) {
          this.resetPeerConnection(peerId, true, false);
        }
      }, delayMs);
    };

    scheduleHandshakeWatchdog(8500, 0);

    return pc;
  }

  /**
   * Associa cada MediaStreamTrack recebido à sua fonte exata (Tela ou múltiplas Webcams / Placas de Captura)
   */
  private reconcileRemoteTracks(
    peerId: string,
    peerEntry: InternalPeerEntry,
    _latestTrack?: MediaStreamTrack,
    _latestStreamId?: string
  ) {
    const { info, pc } = peerEntry;
    if (!info.mediaStreams) {
      info.mediaStreams = {};
    }

    // 0. Sincroniza com pc.getTransceivers() usando currentDirection já negociado para recuperar faixas vivas e limpar faixas inativas
    try {
      const inactiveTrackIds = new Set<string>();
      for (const transceiver of pc.getTransceivers()) {
        const track = transceiver.receiver?.track;
        if (!track) continue;
        const curDir = transceiver.currentDirection;
        if (curDir === 'inactive' || curDir === 'sendonly' || curDir === 'stopped' || track.readyState === 'ended') {
          inactiveTrackIds.add(track.id);
        } else if (
          (curDir === 'recvonly' || curDir === 'sendrecv') &&
          !track.muted &&
          !peerEntry.receivedTracks.has(track.id)
        ) {
          peerEntry.receivedTracks.set(track.id, { track, streamId: '' });
        }
      }
      for (const [tid, entry] of Array.from(peerEntry.receivedTracks.entries())) {
        if (entry.track.readyState === 'ended' || inactiveTrackIds.has(tid)) {
          peerEntry.receivedTracks.delete(tid);
        }
      }
    } catch {}

    const sources = info.mediaSources || [];
    const matchedTrackIds = new Set<string>();

    const screenVideoId = (info as any).screenTrackId;
    const screenAudioId = (info as any).screenAudioTrackId;
    const screenStreamId = (info as any).screenStreamId;

    const isExplicitScreenEntry = (entry: { track: MediaStreamTrack; streamId: string }) =>
      Boolean(
        (screenVideoId && entry.track.id === screenVideoId) ||
          (screenAudioId && entry.track.id === screenAudioId) ||
          (screenStreamId && entry.streamId && entry.streamId === screenStreamId)
      );

    // 1. Vincula pelos metadados exatos de mediaSources (múltiplas webcams e placas de captura c/ vídeo + áudio)
    const unmatchedSources: RemoteMediaSourceMeta[] = [];
    for (const src of sources) {
      const matchingEntries: MediaStreamTrack[] = [];
      for (const [, entry] of peerEntry.receivedTracks.entries()) {
        if (entry.track.readyState === 'ended') continue;
        if (
          entry.track.id === src.video_track_id ||
          entry.track.id === src.audio_track_id ||
          (src.stream_id && entry.streamId && entry.streamId === src.stream_id)
        ) {
          entry.track.enabled = true;
          matchingEntries.push(entry.track);
          matchedTrackIds.add(entry.track.id);
        }
      }

      if (matchingEntries.length > 0) {
        const currentStream = info.mediaStreams[src.source_id];
        const currentIds = currentStream
          ? currentStream.getTracks().map((t) => t.id).sort().join(',')
          : '';
        const newIds = matchingEntries.map((t) => t.id).sort().join(',');

        if (!currentStream || currentIds !== newIds) {
          info.mediaStreams[src.source_id] = new MediaStream(matchingEntries);
        }
        peerEntry.watchedSources.add(src.source_id);
        info.hasWebcam = true;
        if (!info.webcamStream) {
          info.webcamStream = info.mediaStreams[src.source_id];
        }
      } else {
        unmatchedSources.push(src);
      }
    }

    // 1b. Fallback inteligente para Placa de Captura / Webcam caso o ID da faixa tenha mudado (ex: após replaceTrack ou reuso de transceiver)
    if (unmatchedSources.length > 0) {
      const fallbackCandidates = Array.from(peerEntry.receivedTracks.values()).filter(
        (entry) =>
          entry.track.readyState !== 'ended' &&
          !matchedTrackIds.has(entry.track.id) &&
          !isExplicitScreenEntry(entry)
      );

      // Se o peer NÃO está transmitindo Tela, todas as faixas vivas restantes pertencem às fontes ativas (ex: Placa de Captura USB Video)
      if (!info.hasScreen && fallbackCandidates.length > 0) {
        const targetSrc = unmatchedSources[0];
        const tracksForSrc: MediaStreamTrack[] = [];
        for (const entry of fallbackCandidates) {
          entry.track.enabled = true;
          tracksForSrc.push(entry.track);
          matchedTrackIds.add(entry.track.id);
        }
        if (tracksForSrc.length > 0) {
          const currentStream = info.mediaStreams[targetSrc.source_id];
          const currentIds = currentStream
            ? currentStream.getTracks().map((t) => t.id).sort().join(',')
            : '';
          const newIds = tracksForSrc.map((t) => t.id).sort().join(',');
          if (!currentStream || currentIds !== newIds) {
            info.mediaStreams[targetSrc.source_id] = new MediaStream(tracksForSrc);
          }
          peerEntry.watchedSources.add(targetSrc.source_id);
          info.hasWebcam = true;
          if (!info.webcamStream) {
            info.webcamStream = info.mediaStreams[targetSrc.source_id];
          }
        }
      } else if (info.hasScreen && fallbackCandidates.length > 0) {
        // Se há Tela E também há uma fonte não vinculada, caso haja mais vídeos do que 1 (a tela), vincula os extras à fonte
        const extraVideos = fallbackCandidates.filter((e) => e.track.kind === 'video');
        const hasExplicitScreenVideo = Array.from(peerEntry.receivedTracks.values()).some(
          (e) => e.track.kind === 'video' && isExplicitScreenEntry(e)
        );
        const startIdx = hasExplicitScreenVideo ? 0 : 1;
        for (let i = startIdx; i < extraVideos.length && i - startIdx < unmatchedSources.length; i++) {
          const targetSrc = unmatchedSources[i - startIdx];
          const vEntry = extraVideos[i];
          vEntry.track.enabled = true;
          matchedTrackIds.add(vEntry.track.id);
          info.mediaStreams[targetSrc.source_id] = new MediaStream([vEntry.track]);
          peerEntry.watchedSources.add(targetSrc.source_id);
          info.hasWebcam = true;
        }
      }
    }

    // Se alguma track de Placa de Captura/Webcam caiu temporariamente em screenStream antes de stream_status chegar, remove-a de screenStream
    if (info.screenStream && matchedTrackIds.size > 0) {
      const remainingScreenTracks = info.screenStream
        .getTracks()
        .filter((t) => !matchedTrackIds.has(t.id) && t.readyState !== 'ended');
      if (remainingScreenTracks.length !== info.screenStream.getTracks().length) {
        info.screenStream =
          remainingScreenTracks.length > 0 ? new MediaStream(remainingScreenTracks) : undefined;
      }
    }

    // 2. Vincula qualquer webcam legada (sem mediaSources estruturado)
    const legacyWebcamTrackId = (info as any).webcamTrackId;
    if (sources.length === 0 && (legacyWebcamTrackId || (info.hasWebcam && !info.hasScreen))) {
      for (const [, entry] of peerEntry.receivedTracks.entries()) {
        if (entry.track.readyState === 'ended' || matchedTrackIds.has(entry.track.id)) continue;
        if (
          entry.track.id === legacyWebcamTrackId ||
          (entry.streamId && entry.streamId.toLowerCase().includes('webcam')) ||
          (!info.hasScreen && info.hasWebcam && entry.track.kind === 'video')
        ) {
          entry.track.enabled = true;
          matchedTrackIds.add(entry.track.id);
          if (!info.webcamStream || !info.webcamStream.getTracks().some((t) => t.id === entry.track.id)) {
            info.webcamStream = new MediaStream([entry.track]);
          }
          info.hasWebcam = true;
          peerEntry.watchedWebcam = true;
          this.callbacks.onRemoteStream?.(peerId, 'webcam', info.webcamStream);
        }
      }
    }

    // 3. Vincula tracks da transmissão de Tela (vídeo + áudio isolado WASAPI)
    // Garante que a faixa de áudio da tela NUNCA seja descartada quando stream_status chega
    let chosenScreenVideo: MediaStreamTrack | null = null;
    let chosenScreenAudio: MediaStreamTrack | null = null;

    for (const [, entry] of peerEntry.receivedTracks.entries()) {
      if (entry.track.readyState === 'ended' || matchedTrackIds.has(entry.track.id)) continue;

      const isExplicitScreenTrack = isExplicitScreenEntry(entry);

      // Só vincula tracks genéricas à tela se o peer realmente declarou que está transmitindo a tela (info.hasScreen)
      if (!isExplicitScreenTrack && !info.hasScreen) continue;

      if (entry.track.kind === 'video') {
        if (isExplicitScreenTrack || !chosenScreenVideo) {
          chosenScreenVideo = entry.track;
        }
      } else if (entry.track.kind === 'audio') {
        if (isExplicitScreenTrack || !chosenScreenAudio) {
          chosenScreenAudio = entry.track;
        }
      }
    }

    const screenTracks: MediaStreamTrack[] = [];
    if (chosenScreenVideo) {
      chosenScreenVideo.enabled = true;
      screenTracks.push(chosenScreenVideo);
      matchedTrackIds.add(chosenScreenVideo.id);
    }
    if (chosenScreenAudio) {
      chosenScreenAudio.enabled = true;
      screenTracks.push(chosenScreenAudio);
      matchedTrackIds.add(chosenScreenAudio.id);
    }

    if (screenTracks.length > 0 && info.hasScreen) {
      const currentIds = info.screenStream
        ? info.screenStream.getTracks().map((t) => t.id).sort().join(',')
        : '';
      const newIds = screenTracks.map((t) => t.id).sort().join(',');

      if (!info.screenStream || currentIds !== newIds) {
        info.screenStream = new MediaStream(screenTracks);
      }
      if (chosenScreenAudio) {
        info.hasIsolatedAudio = true;
      }
      peerEntry.watchedScreen = true;
      this.callbacks.onRemoteStream?.(peerId, 'screen', info.screenStream);
    } else if (!info.hasScreen) {
      info.screenStream = undefined;
    }
  }

  /**
   * Prioriza H.264 de alto nível (Level >= 4.0) com aceleração de hardware (NVENC / AMF / QuickSync),
   * evitando perfis Level 3.1 (42001f/42e01f) que travam a resolução máxima em 720p.
   */
  private preferHardwareH264OnTransceiver(pc: RTCPeerConnection, sender: RTCRtpSender) {
    try {
      if (typeof RTCRtpSender.getCapabilities !== 'function') return;
      const caps = RTCRtpSender.getCapabilities('video');
      if (!caps || !caps.codecs) return;

      const transceiver = pc.getTransceivers().find((t) => t.sender === sender);
      if (!transceiver || typeof transceiver.setCodecPreferences !== 'function') return;

      const highLevelH264 = caps.codecs.filter((c) => {
        if (c.mimeType.toLowerCase() !== 'video/h264') return false;
        const fmtp = c.sdpFmtpLine || '';
        if (fmtp && !fmtp.includes('packetization-mode=1')) return false;
        const match = fmtp.match(/profile-level-id=([0-9a-fA-F]{6})/);
        if (match) {
          const levelHex = parseInt(match[1].slice(4, 6), 16);
          // Level 4.0 é 0x28 (40 decimal). Níveis menores como 0x1f (3.1) limitam o vídeo a 720p!
          return levelHex >= 0x28;
        }
        return false;
      });

      if (highLevelH264.length > 0) {
        const otherCodecs = caps.codecs.filter((c) => !highLevelH264.includes(c));
        transceiver.setCodecPreferences([...highLevelH264, ...otherCodecs]);
      }
    } catch (err) {
      console.warn('[WebRTC] Aviso ao definir preferência de codec:', err);
    }
  }

  /**
   * Conta quantas faixas de vídeo ativas (não pausadas pelo receptor) estamos enviando no momento
   * para dividir o orçamento total de upload de forma justa sem saturar o roteador (evita bufferbloat).
   */
  private countActiveVideoUploadSlots(): number {
    let slots = 0;
    for (const peerEntry of this.peers.values()) {
      if (peerEntry.pc.connectionState === 'closed' || peerEntry.pc.connectionState === 'failed') {
        continue;
      }
      if (
        peerEntry.sendersMap.has('screen_video') &&
        !peerEntry.remotePausedStreams.has('screen')
      ) {
        slots += 1;
      }
      for (const [sourceId] of this.localMediaSources.entries()) {
        const key = `source:${sourceId}`;
        if (
          peerEntry.sendersMap.has(`${key}_video`) &&
          !peerEntry.remotePausedStreams.has(key) &&
          !peerEntry.remotePausedStreams.has('webcam')
        ) {
          slots += 1;
        }
      }
    }
    return Math.max(1, slots);
  }

  private rebalanceAllPeerSenderParameters(): void {
    for (const peerEntry of this.peers.values()) {
      if (peerEntry.pc.connectionState !== 'closed') {
        this.applySenderQualityParameters(peerEntry);
      }
    }
  }

  /**
   * Aplica maxBitrate (dividido pelo orçamento total de upload do perfil escolhido),
   * maxFramerate, scaleResolutionDownBy, degradationPreference = 'maintain-framerate'
   * (evita re-inicialização do encoder NVENC/AMF que causa quedas de FPS em jogos)
   * e só chama setParameters() quando algum valor realmente muda (zero engasgos de GPU!).
   */
  private applySenderQualityParameters(peerEntry: InternalPeerEntry) {
    const profile = getVideoQualityProfile(
      this.currentResolution,
      this.currentFps,
      this.networkProfile
    );
    const activeSlots = this.countActiveVideoUploadSlots();
    const totalBudgetBps = getTotalUploadBudgetBps(this.networkProfile);
    const minPeerFloorBps =
      this.networkProfile === 'gaming_anti_lag'
        ? this.currentResolution === '720p'
          ? 1_200_000
          : 1_800_000
        : this.currentResolution === '720p'
        ? 1_500_000
        : 2_200_000;
    const fairShareBps = Math.max(minPeerFloorBps, Math.round(totalBudgetBps / activeSlots));

    // Mantém priority='medium' para nunca matar o BWE/pacer interno do Chromium (evita vídeo travado),
    // enquanto evita networkPriority='high' (que fazia o vídeo furar a fila DSCP/WMM de jogos online).
    const videoNetPriority = this.networkProfile === 'gaming_anti_lag' ? 'low' : 'medium';
    // SEMPRE 'maintain-framerate': evita que o WebRTC redimensione a resolução no meio do jogo,
    // o que forçava o NVENC/AMF/QuickSync a recriar a sessão de hardware causando quedas de FPS no jogo!
    const degradationPref = 'maintain-framerate';

    const screenPaused = peerEntry.remotePausedStreams.has('screen');
    const screenVideoSender = peerEntry.sendersMap.get('screen_video');
    if (screenVideoSender) {
      try {
        const params = screenVideoSender.getParameters();
        if (!params.encodings || params.encodings.length === 0) {
          params.encodings = [{}];
        }

        let scaleDown = 1.0;
        const vTrack = this.localScreenStream?.getVideoTracks()[0];
        const actualHeight =
          vTrack?.getSettings?.().height || this.nativeCaptureHeight || profile.height;
        if (actualHeight > profile.height) {
          scaleDown = Number((actualHeight / profile.height).toFixed(2));
        }

        const effectiveScreenBitrate = Math.max(
          minPeerFloorBps,
          Math.min(profile.maxBitrate, fairShareBps)
        );
        const targetActive = !screenPaused;
        const targetScale = Math.max(1.0, scaleDown);
        const enc = params.encodings[0];

        const changed =
          (params as any).degradationPreference !== degradationPref ||
          enc.active !== targetActive ||
          enc.maxBitrate !== effectiveScreenBitrate ||
          enc.maxFramerate !== profile.fps ||
          (enc.scaleResolutionDownBy ?? 1.0) !== targetScale ||
          (enc as any).priority !== 'medium' ||
          (enc as any).networkPriority !== videoNetPriority;

        if (changed) {
          (params as any).degradationPreference = degradationPref;
          enc.active = targetActive;
          enc.maxBitrate = effectiveScreenBitrate;
          enc.maxFramerate = profile.fps;
          enc.scaleResolutionDownBy = targetScale;
          (enc as any).priority = 'medium';
          (enc as any).networkPriority = videoNetPriority;

          screenVideoSender.setParameters(params).catch((err) => {
            console.warn('[WebRTC] Aviso ao aplicar setParameters no vídeo:', err);
          });
        }
      } catch (err) {
        console.warn('[WebRTC] Erro ao configurar parâmetros do sender de vídeo:', err);
      }
    }

    const screenAudioSender = peerEntry.sendersMap.get('screen_audio');
    if (screenAudioSender) {
      try {
        const aParams = screenAudioSender.getParameters();
        if (!aParams.encodings || aParams.encodings.length === 0) {
          aParams.encodings = [{}];
        }
        const aEnc = aParams.encodings[0];
        const targetActive = !screenPaused;
        const changed =
          aEnc.active !== targetActive ||
          aEnc.maxBitrate !== 160_000 ||
          (aEnc as any).priority !== 'high' ||
          (aEnc as any).networkPriority !== 'medium';

        if (changed) {
          aEnc.active = targetActive;
          aEnc.maxBitrate = 160_000; // 160 kbps CBR Estéreo
          (aEnc as any).priority = 'high';
          (aEnc as any).networkPriority = 'medium';
          screenAudioSender.setParameters(aParams).catch(() => {});
        }
      } catch {}
    }

    for (const [sourceId, src] of this.localMediaSources.entries()) {
      const srcKey = `source:${sourceId}`;
      const srcPaused =
        peerEntry.remotePausedStreams.has(srcKey) ||
        peerEntry.remotePausedStreams.has('webcam');
      const srcProfile = getVideoQualityProfile(src.resolution, src.fps, this.networkProfile);
      const srcMinFloor = src.resolution === '720p' ? 1_200_000 : 1_800_000;
      const effectiveSrcBitrate = Math.max(
        srcMinFloor,
        Math.min(srcProfile.maxBitrate, fairShareBps)
      );

      const vSender = peerEntry.sendersMap.get(`${srcKey}_video`);
      if (vSender) {
        try {
          const params = vSender.getParameters();
          if (!params.encodings || params.encodings.length === 0) {
            params.encodings = [{}];
          }
          const enc = params.encodings[0];
          const targetActive = !srcPaused;
          const changed =
            (params as any).degradationPreference !== degradationPref ||
            enc.active !== targetActive ||
            enc.maxBitrate !== effectiveSrcBitrate ||
            enc.maxFramerate !== srcProfile.fps ||
            (enc as any).priority !== 'medium' ||
            (enc as any).networkPriority !== videoNetPriority;

          if (changed) {
            (params as any).degradationPreference = degradationPref;
            enc.active = targetActive;
            enc.maxBitrate = effectiveSrcBitrate;
            enc.maxFramerate = srcProfile.fps;
            (enc as any).priority = 'medium';
            (enc as any).networkPriority = videoNetPriority;
            vSender.setParameters(params).catch(() => {});
          }
        } catch {}
      }
      const aSender = peerEntry.sendersMap.get(`${srcKey}_audio`);
      if (aSender) {
        try {
          const aParams = aSender.getParameters();
          if (!aParams.encodings || aParams.encodings.length === 0) {
            aParams.encodings = [{}];
          }
          const aEnc = aParams.encodings[0];
          const targetActive = !srcPaused;
          const changed =
            aEnc.active !== targetActive ||
            aEnc.maxBitrate !== 160_000 ||
            (aEnc as any).priority !== 'high' ||
            (aEnc as any).networkPriority !== 'medium';

          if (changed) {
            aEnc.active = targetActive;
            aEnc.maxBitrate = 160_000;
            (aEnc as any).priority = 'high';
            (aEnc as any).networkPriority = 'medium';
            aSender.setParameters(aParams).catch(() => {});
          }
        } catch {}
      }
    }
  }

  /**
   * Otimiza as linhas a=fmtp do SDP para:
   * 1. Áudio Opus Estéreo 160kbps CBR com usedtx=0 (elimina cortes em sons baixos/música)
   * 2. Vídeo com rampa inicial suave (sem burst UDP que derruba ping de jogos) e teto compatível com o perfil Anti-Ping
   */
  private enhanceSdpForHighQuality(sdpStr: string): string {
    if (!sdpStr) return sdpStr;
    const profile = getVideoQualityProfile(
      this.currentResolution,
      this.currentFps,
      this.networkProfile
    );
    const lines = sdpStr.split(/\r?\n/);
    const outLines: string[] = [];
    let currentMediaSection: 'none' | 'audio' | 'video' | 'application' = 'none';

    for (let i = 0; i < lines.length; i++) {
      let line = lines[i];

      if (line.startsWith('m=audio')) {
        currentMediaSection = 'audio';
      } else if (line.startsWith('m=video')) {
        currentMediaSection = 'video';
      } else if (line.startsWith('m=application')) {
        currentMediaSection = 'application';
      }

      if (currentMediaSection === 'audio' && line.startsWith('a=fmtp:') && line.includes('minptime=')) {
        const base = line.split(' ')[0];
        line = `${base} minptime=10;useinbandfec=1;stereo=1;sprop-stereo=1;maxaveragebitrate=160000;cbr=1;usedtx=0`;
      }

      if (
        currentMediaSection === 'video' &&
        line.startsWith('a=fmtp:') &&
        !line.includes('apt=') &&
        !line.includes('x-google-max-bitrate')
      ) {
        line = `${line};x-google-min-bitrate=${profile.minBitrateKbps};x-google-start-bitrate=${profile.startBitrateKbps};x-google-max-bitrate=${profile.maxBitrateKbps}`;
      }

      outLines.push(line);
    }

    return outLines.join('\r\n');
  }

  private addTracksOnly(peerEntry: InternalPeerEntry, streamType: string): boolean {
    if (streamType === 'webcam' && this.localMediaSources.size > 0) {
      let anyAdded = false;
      for (const [sourceId] of this.localMediaSources.entries()) {
        if (this.addTracksOnly(peerEntry, `source:${sourceId}`)) {
          anyAdded = true;
        }
      }
      return anyAdded;
    }

    let stream: MediaStream | null = null;
    let isHighMotionVideo = false;

    if (streamType.startsWith('source:')) {
      const sourceId = streamType.slice('source:'.length);
      const src = this.localMediaSources.get(sourceId);
      stream = src?.stream || null;
      isHighMotionVideo = src?.kind === 'capture_card' || src?.fps === 60;
    } else if (streamType === 'webcam') {
      stream = this.localWebcamStream;
    } else {
      stream = this.localScreenStream;
      isHighMotionVideo = true;
    }

    if (!stream) return false;

    let added = false;
    stream.getTracks().forEach((track) => {
      track.enabled = true;
      try {
        if (track.kind === 'video' && isHighMotionVideo && 'contentHint' in track) {
          track.contentHint = 'motion';
        } else if (track.kind === 'audio' && 'contentHint' in track) {
          track.contentHint = 'music';
        }
      } catch {}

      const key = `${streamType}_${track.kind}`;
      const existingSender = peerEntry.sendersMap.get(key);
      const activeSenders = peerEntry.pc.getSenders();

      if (existingSender && activeSenders.includes(existingSender)) {
        existingSender.replaceTrack(track).catch((err) => {
          console.warn(`[WebRTC] replaceTrack falhou para ${key}:`, err);
        });
      } else {
        if (existingSender) {
          peerEntry.sendersMap.delete(key);
        }
        try {
          const sender = peerEntry.pc.addTrack(track, stream!);
          peerEntry.sendersMap.set(key, sender);
          if (track.kind === 'video' && isHighMotionVideo) {
            this.preferHardwareH264OnTransceiver(peerEntry.pc, sender);
          }
          added = true;
        } catch (err) {
          console.warn(`[WebRTC] pc.addTrack falhou para ${key}:`, err);
        }
      }
    });

    this.applySenderQualityParameters(peerEntry);
    return added;
  }

  private setupDataChannel(
    dc: RTCDataChannel,
    peerId: string,
    peerEntry: InternalPeerEntry
  ) {
    peerEntry.dc = dc;

    dc.onopen = () => {
      console.log(`[WebRTC DataChannel] Canal de texto P2P ABERTO com peer ${peerId}`);
    };

    dc.onclose = () => {
      console.log(`[WebRTC DataChannel] Canal fechado com peer ${peerId}`);
      if (peerEntry.dc === dc) {
        peerEntry.dc = undefined;
      }
    };

    dc.onerror = (err) => {
      console.error(`[WebRTC DataChannel] Erro no canal com peer ${peerId}:`, err);
    };

    dc.onmessage = (event) => {
      try {
        const data = JSON.parse(event.data);
        if (data.type === 'chat') {
          const chatMsg: ChatMessage = {
            id: data.id || Math.random().toString(36).substring(2),
            senderId: peerId,
            senderName: data.senderName || peerEntry.info.nickname || 'Amigo',
            text: data.text || '',
            timestamp: data.timestamp || Date.now(),
            isSelf: false,
            attachment: data.attachment,
          };
          this.callbacks.onChatMessage?.(chatMsg);
        } else if (data.type === 'chat_chunk') {
          const {
            msgId,
            chunkIndex,
            totalChunks,
            chunkData,
            senderName,
            text,
            timestamp,
            attachmentMeta,
          } = data;
          if (!this.incomingChunksMap.has(msgId)) {
            pruneExpiredIncomingChunks(this.incomingChunksMap, Date.now());
            this.incomingChunksMap.set(msgId, {
              chunks: new Array(totalChunks),
              total: totalChunks,
              createdAt: Date.now(),
              msg: { id: msgId, senderName, text, timestamp, attachmentMeta },
            });
          }
          const item = this.incomingChunksMap.get(msgId)!;
          item.chunks[chunkIndex] = chunkData;

          let received = 0;
          for (let i = 0; i < item.total; i++) {
            if (item.chunks[i] !== undefined) received++;
          }

          if (received === item.total) {
            const fullDataUrl = item.chunks.join('');
            const chatMsg: ChatMessage = {
              id: item.msg.id,
              senderId: peerId,
              senderName: item.msg.senderName || peerEntry.info.nickname || 'Amigo',
              text: item.msg.text || '',
              timestamp: item.msg.timestamp || Date.now(),
              isSelf: false,
              attachment: {
                name: item.msg.attachmentMeta.name,
                type: item.msg.attachmentMeta.type,
                size: item.msg.attachmentMeta.size,
                isImage: item.msg.attachmentMeta.isImage,
                dataUrl: fullDataUrl,
              },
            };
            this.incomingChunksMap.delete(msgId);
            this.callbacks.onChatMessage?.(chatMsg);
          }
        } else if (data.type === 'stream_subscription' && typeof data.streamType === 'string') {
          // Controle real de pausa/retomada no transmissor (zera upload para quem clicou em "Pausar")
          if (data.active === false) {
            peerEntry.remotePausedStreams.add(data.streamType);
          } else {
            peerEntry.remotePausedStreams.delete(data.streamType);
          }
          this.rebalanceAllPeerSenderParameters();
        }
      } catch (e) {
        console.error('[WebRTC DataChannel] Erro ao decodificar mensagem de texto:', e);
      }
    };
  }

  public sendChatMessage(
    text: string,
    senderName: string,
    attachment?: ChatAttachment
  ): ChatMessage {
    const trimmed = text.trim();
    if (!trimmed && !attachment) {
      throw new Error('A mensagem ou o arquivo anexado não pode ser vazio.');
    }

    if (this.peers.size === 0) {
      throw new Error(
        'Não há outros participantes na sala no momento. Aguarde alguém entrar com o Código da Sala.'
      );
    }

    const chatMsg: ChatMessage = {
      id: Math.random().toString(36).substring(2, 10),
      senderId: this.myPeerId || 'self',
      senderName,
      text: trimmed,
      timestamp: Date.now(),
      isSelf: true,
      attachment,
    };

    let sentCount = 0;
    let failedPeers: string[] = [];

    if (attachment && attachment.dataUrl) {
      const CHUNK_SIZE = 16 * 1024;
      const dataUrl = attachment.dataUrl;
      const totalChunks = Math.ceil(dataUrl.length / CHUNK_SIZE);

      for (const [, peerEntry] of this.peers.entries()) {
        if (peerEntry.dc && peerEntry.dc.readyState === 'open') {
          sentCount++;
          this.sendChunksToChannel(peerEntry.dc, {
            msgId: chatMsg.id,
            senderName: chatMsg.senderName,
            text: chatMsg.text,
            timestamp: chatMsg.timestamp,
            attachmentMeta: {
              name: attachment.name,
              type: attachment.type,
              size: attachment.size,
              isImage: attachment.isImage,
            },
            dataUrl,
            totalChunks,
            chunkSize: CHUNK_SIZE,
          });
        } else {
          failedPeers.push(peerEntry.info.nickname);
        }
      }
    } else {
      const payload = JSON.stringify({
        type: 'chat',
        id: chatMsg.id,
        text: chatMsg.text,
        senderName: chatMsg.senderName,
        timestamp: chatMsg.timestamp,
      });

      for (const [peerId, peerEntry] of this.peers.entries()) {
        if (peerEntry.dc && peerEntry.dc.readyState === 'open') {
          try {
            peerEntry.dc.send(payload);
            sentCount++;
          } catch (e: any) {
            console.error(`[WebRTC DataChannel] Falha ao enviar para ${peerId}:`, e);
            failedPeers.push(peerEntry.info.nickname);
          }
        } else {
          failedPeers.push(peerEntry.info.nickname);
        }
      }
    }

    if (sentCount === 0) {
      throw new Error(
        `Nenhum canal P2P direto está pronto ainda (status: conectando com ${failedPeers.join(', ')}). Aguarde o handshake WebRTC.`
      );
    }

    return chatMsg;
  }

  private async sendChunksToChannel(dc: RTCDataChannel, payload: any) {
    const {
      msgId,
      senderName,
      text,
      timestamp,
      attachmentMeta,
      dataUrl,
      totalChunks,
      chunkSize,
    } = payload;
    for (let i = 0; i < totalChunks; i++) {
      if (dc.readyState !== 'open') break;

      const chunkData = dataUrl.substring(i * chunkSize, (i + 1) * chunkSize);
      const chunkMsg = JSON.stringify({
        type: 'chat_chunk',
        msgId,
        chunkIndex: i,
        totalChunks,
        chunkData,
        senderName,
        text,
        timestamp,
        attachmentMeta,
      });

      while (dc.bufferedAmount > 64 * 1024 && dc.readyState === 'open') {
        await new Promise((r) => setTimeout(r, 20));
      }

      try {
        dc.send(chunkMsg);
      } catch (err) {
        console.error('[WebRTC DataChannel] Erro ao enviar chunk de arquivo:', err);
        break;
      }
    }
  }

  private enqueuePeerSignal(fromPeerId: string, payload: any): Promise<void> {
    const prev = this.peerSignalQueues.get(fromPeerId) || Promise.resolve();
    const next = prev
      .catch(() => {})
      .then(() => this.handleRemoteSignal(fromPeerId, payload));
    this.peerSignalQueues.set(fromPeerId, next);
    return next;
  }

  private async handleRemoteSignal(fromPeerId: string, payload: any) {
    if (payload?.reset) {
      const existing = this.peers.get(fromPeerId);
      const lastReset = this.peerLastResetAt.get(fromPeerId) || 0;
      const recentlyResetWithoutRemote =
        existing &&
        Date.now() - lastReset < 1500 &&
        !existing.pc.remoteDescription &&
        existing.pc.signalingState === 'stable';

      if (recentlyResetWithoutRemote) {
        // Ambos clicaram em Reset simultaneamente: usa regra determinística para apenas 1 enviar a oferta
        const amInitiator = this.myPeerId !== null && this.myPeerId > fromPeerId;
        if (!amInitiator && existing.resetOfferTimer) {
          clearTimeout(existing.resetOfferTimer);
          existing.resetOfferTimer = null;
        }
        console.log(
          `[WebRTC] Reset simultâneo resolvido deterministicamente com ${fromPeerId} (amInitiator=${amInitiator}).`
        );
        return;
      }

      console.log(`[WebRTC] Pedido de reset P2P recebido de ${fromPeerId}. Recriando conexão...`);
      this.resetPeerConnection(fromPeerId, false, false);
      return;
    }

    let peerEntry = this.peers.get(fromPeerId);
    if (!peerEntry) {
      this.createPeerConnection(fromPeerId, 'Participante', false, false);
      peerEntry = this.peers.get(fromPeerId);
      if (!peerEntry) return;
    }

    if (payload?.fresh_join && payload?.sdp?.type === 'offer' && peerEntry.pc.remoteDescription !== null) {
      const currentUfrag = this.extractIceUfrag(peerEntry.pc.remoteDescription.sdp);
      const incomingUfrag = this.extractIceUfrag(payload.sdp.sdp);
      const isDifferentSession = !currentUfrag || !incomingUfrag || currentUfrag !== incomingUfrag;
      if (isDifferentSession) {
        console.log(
          `[WebRTC] Peer ${fromPeerId} iniciou nova sessão (fresh_join). Recriando RTCPeerConnection local limpa...`
        );
        this.resetPeerConnection(fromPeerId, false, false);
        peerEntry = this.peers.get(fromPeerId);
        if (!peerEntry) return;
      }
    }

    // Se recebemos uma oferta enquanto aguardávamos o timer de pós-reset, cancela o timer para evitar colisão
    if (payload?.sdp?.type === 'offer' && peerEntry.resetOfferTimer) {
      clearTimeout(peerEntry.resetOfferTimer);
      peerEntry.resetOfferTimer = null;
    }

    const { pc } = peerEntry;

    try {
      if (payload.sdp) {
        const sdp = new RTCSessionDescription(payload.sdp);

        // Ignora answers atrasados/duplicados quando não estamos aguardando resposta de oferta
        if (sdp.type === 'answer' && pc.signalingState !== 'have-local-offer') {
          console.warn(
            `[WebRTC] Answer atrasado/duplicado ignorado de ${fromPeerId} (signalingState=${pc.signalingState})`
          );
          return;
        }

        const polite = this.myPeerId ? this.myPeerId > fromPeerId : !this.isHost;
        const readyForOffer =
          !peerEntry.makingOffer &&
          (pc.signalingState === 'stable' || peerEntry.isSettingRemoteAnswerPending);
        const offerCollision = sdp.type === 'offer' && !readyForOffer;

        peerEntry.ignoreOffer = !polite && offerCollision;
        if (peerEntry.ignoreOffer) {
          console.warn(`[WebRTC] Colisão de offer ignorada (impolite peer) para ${fromPeerId}`);
          return;
        }

        peerEntry.isSettingRemoteAnswerPending = sdp.type === 'answer';
        if (offerCollision) {
          try {
            await pc.setLocalDescription({ type: 'rollback' });
          } catch {}
        }

        try {
          const enhancedRemote = new RTCSessionDescription({
            type: sdp.type,
            sdp: this.enhanceSdpForHighQuality(sdp.sdp || ''),
          });
          await pc.setRemoteDescription(enhancedRemote);
        } catch {
          await pc.setRemoteDescription(sdp);
        }
        peerEntry.isSettingRemoteAnswerPending = false;

        while (peerEntry.pendingCandidates.length > 0) {
          const cand = peerEntry.pendingCandidates.shift()!;
          try {
            await pc.addIceCandidate(new RTCIceCandidate(cand));
          } catch {}
        }

        if (sdp.type === 'offer') {
          const answer = await pc.createAnswer();
          await pc.setLocalDescription(answer);
          this.applySenderQualityParameters(peerEntry);

          this.sendWsMessage({
            type: 'webrtc_signal',
            to_peer_id: fromPeerId,
            payload: {
              sdp: {
                type: pc.localDescription?.type || 'answer',
                sdp: this.enhanceSdpForHighQuality(pc.localDescription?.sdp || ''),
              },
            },
          });

          let added = false;
          if (!peerEntry.initialHandshakeDone) {
            peerEntry.initialHandshakeDone = true;
            if (this.isBroadcastingScreen && this.localScreenStream) {
              if (this.addTracksOnly(peerEntry, 'screen')) added = true;
            }
            if (this.localMediaSources.size > 0) {
              for (const [sourceId] of this.localMediaSources.entries()) {
                if (this.addTracksOnly(peerEntry, `source:${sourceId}`)) added = true;
              }
            } else if (this.isBroadcastingWebcam && this.localWebcamStream) {
              if (this.addTracksOnly(peerEntry, 'webcam')) added = true;
            }
          }
          // Sempre drena pendingNegotiation mesmo após o handshake inicial (evita pedidos On-Demand perdidos)
          if (added || peerEntry.pendingNegotiation) {
            peerEntry.pendingNegotiation = false;
            this.renegotiatePeer(fromPeerId);
          }
        } else if (sdp.type === 'answer') {
          const wasFirstHandshake = !peerEntry.initialHandshakeDone;
          peerEntry.initialHandshakeDone = true;
          let added = false;
          if (wasFirstHandshake) {
            if (this.isBroadcastingScreen && this.localScreenStream) {
              if (this.addTracksOnly(peerEntry, 'screen')) added = true;
            }
            if (this.localMediaSources.size > 0) {
              for (const [sourceId] of this.localMediaSources.entries()) {
                if (this.addTracksOnly(peerEntry, `source:${sourceId}`)) added = true;
              }
            } else if (this.isBroadcastingWebcam && this.localWebcamStream) {
              if (this.addTracksOnly(peerEntry, 'webcam')) added = true;
            }
          }
          this.applySenderQualityParameters(peerEntry);
          if (added || peerEntry.pendingNegotiation) {
            peerEntry.pendingNegotiation = false;
            this.renegotiatePeer(fromPeerId);
          }
        }
      } else if (payload.candidate) {
        if (peerEntry.ignoreOffer) return;
        if (pc.remoteDescription && pc.remoteDescription.type) {
          try {
            await pc.addIceCandidate(new RTCIceCandidate(payload.candidate));
          } catch (err) {
            console.warn('[WebRTC] Aviso ao adicionar ICE Candidate:', err);
          }
        } else {
          peerEntry.pendingCandidates.push(payload.candidate);
        }
      }
    } catch (err) {
      peerEntry.isSettingRemoteAnswerPending = false;
      console.error(`[WebRTC] Erro em handleRemoteSignal com ${fromPeerId}:`, err);
      // Nunca dispara tempestade de resets em erros transitórios de sinalização;
      // só reconstrói se o túnel realmente falhou/fechou ou se estamos no lado iniciador travado fora de 'stable'.
      if (pc.connectionState === 'failed' || pc.connectionState === 'closed') {
        this.resetPeerConnection(fromPeerId, true, false);
      } else if (pc.signalingState !== 'stable') {
        try {
          await pc.setLocalDescription({ type: 'rollback' });
        } catch {}
      }
    }
  }

  public requestPeerStream(targetPeerId: string, streamType: string): void {
    const peerEntry = this.peers.get(targetPeerId);
    if (peerEntry) {
      if (streamType === 'screen') peerEntry.watchedScreen = true;
      else if (streamType.startsWith('source:')) {
        peerEntry.watchedSources.add(streamType.slice('source:'.length));
        peerEntry.watchedWebcam = true;
      } else if (streamType === 'webcam') {
        peerEntry.watchedWebcam = true;
      }

      // Se as faixas já chegaram no RTCPeerConnection, reconcilia imediatamente na UI
      this.reconcileRemoteTracks(targetPeerId, peerEntry);
      this.emitPeersChange();

      const hasRequestedNow =
        streamType === 'screen'
          ? Boolean(peerEntry.info.screenStream)
          : streamType.startsWith('source:')
          ? Boolean(peerEntry.info.mediaStreams?.[streamType.slice('source:'.length)])
          : Boolean(peerEntry.info.webcamStream);

      if (hasRequestedNow) {
        return;
      }

      if (peerEntry.pc.connectionState === 'failed' || peerEntry.pc.connectionState === 'closed') {
        this.resetPeerConnection(targetPeerId, true, false);
        return;
      }
      if (peerEntry.pc.connectionState === 'disconnected') {
        this.renegotiatePeer(targetPeerId, { iceRestart: true });
      }

      // Reenvia 1 vez após 2.2s caso o pacote request_stream tenha se perdido em oscilação de sinalização
      const prevRetry = peerEntry.requestRetryTimers.get(streamType);
      if (prevRetry) clearTimeout(prevRetry);
      const gen = peerEntry.pcGeneration;
      const retryTimer = setTimeout(() => {
        const current = this.peers.get(targetPeerId);
        if (!current || current.pcGeneration !== gen) return;
        current.requestRetryTimers.delete(streamType);
        this.reconcileRemoteTracks(targetPeerId, current);
        const alreadyArrived =
          streamType === 'screen'
            ? Boolean(current.info.screenStream)
            : streamType.startsWith('source:')
            ? Boolean(current.info.mediaStreams?.[streamType.slice('source:'.length)])
            : Boolean(current.info.webcamStream);
        if (!alreadyArrived && current.pc.connectionState !== 'closed') {
          this.sendWsMessage({
            type: 'request_stream',
            target_peer_id: targetPeerId,
            stream_type: streamType,
          });
        }
      }, 2200);
      peerEntry.requestRetryTimers.set(streamType, retryTimer);
    }

    if (peerEntry?.dc && peerEntry.dc.readyState === 'open') {
      try {
        peerEntry.dc.send(
          JSON.stringify({
            type: 'stream_subscription',
            streamType,
            active: true,
          })
        );
      } catch {}
    }

    console.log(`[WebRTC Engine] Solicitando stream sob demanda (${streamType}) do peer ${targetPeerId}`);
    this.sendWsMessage({
      type: 'request_stream',
      target_peer_id: targetPeerId,
      stream_type: streamType,
    });
  }

  /**
   * Avisa o transmissor via DataChannel que pausamos a visualização desta stream,
   * permitindo que ele zere imediatamente o envio de vídeo/upload para nós (economiza banda e reduz ping).
   */
  public pausePeerStream(targetPeerId: string, streamType: string): void {
    const peerEntry = this.peers.get(targetPeerId);
    if (peerEntry?.dc && peerEntry.dc.readyState === 'open') {
      try {
        peerEntry.dc.send(
          JSON.stringify({
            type: 'stream_subscription',
            streamType,
            active: false,
          })
        );
      } catch {}
    }
  }

  /**
   * Atualiza dinamicamente a resolução (720p / 1080p / 1440p), o FPS (30 / 60) e o Bitrate
   * em tempo real sem precisar fechar a transmissão ativa!
   */
  public async updateStreamQuality(
    resolution: '720p' | '1080p' | '1440p',
    fps: 30 | 60
  ): Promise<void> {
    this.currentResolution = resolution;
    this.currentFps = fps;

    if (!this.isBroadcastingScreen || !this.localScreenStream) {
      return;
    }

    const profile = getVideoQualityProfile(resolution, fps, this.networkProfile);
    const videoTrack = this.localScreenStream.getVideoTracks()[0];

    if (videoTrack) {
      try {
        if ('contentHint' in videoTrack) {
          videoTrack.contentHint = 'motion';
        }
        await videoTrack.applyConstraints({
          width: { ideal: profile.width, max: profile.width },
          height: { ideal: profile.height, max: profile.height },
          frameRate: { ideal: fps, max: fps },
        });
      } catch (err) {
        console.warn('[WebRTC] applyConstraints parcial no vídeo (usando scaleResolutionDownBy):', err);
      }
    }

    for (const [peerId, peerEntry] of this.peers.entries()) {
      this.applySenderQualityParameters(peerEntry);
      if (peerEntry.sendersMap.has('screen_video')) {
        this.renegotiatePeer(peerId);
      }
    }

    this.broadcastStreamStatus();
  }

  /**
   * Inicia o compartilhamento de tela com injeção do áudio isolado WASAPI (no PC)
   * ou gravação direta de Tela + Áudio (no Android APK / Meta Quest 3).
   */
  public async startScreenShare(
    screenTitle: string,
    fps: 30 | 60 = 60,
    resolution: '720p' | '1080p' | '1440p' = '1080p',
    useWasapiAudio = true,
    explicitAudioPids?: number[]
  ): Promise<MediaStream> {
    this.stopScreenShare();
    wasapiAudioBridge.resetClock();
    this.screenTitle = screenTitle;
    this.currentResolution = resolution;
    this.currentFps = fps;

    const profile = getVideoQualityProfile(resolution, fps, this.networkProfile);
    const isAndroidOrQuest = isAndroidEnvironment() || isMetaQuestDevice();

    let stream: MediaStream;

    if (isAndroidOrQuest && hasNativeAndroidScreenBridge()) {
      // 1. No APK Android / Meta Quest 3: usa a ponte nativa Kotlin MediaProjection + AudioPlaybackCapture (Tela + Áudio em 1 toque)
      stream = await startNativeAndroidScreenCapture(
        profile.width,
        profile.height,
        fps,
        () => this.stopScreenShare()
      );
      this.screenTitle = isMetaQuestDevice()
        ? 'Visão do Quest 3 (Com Áudio)'
        : 'Tela do Android (Com Áudio)';
    } else if (isAndroidOrQuest) {
      // 2. Em navegadores no Android ou Meta Quest Browser ("Compartilhar sua visão")
      if (navigator.mediaDevices && typeof navigator.mediaDevices.getDisplayMedia === 'function') {
        try {
          stream = await navigator.mediaDevices.getDisplayMedia({
            video: {
              width: { ideal: profile.width, max: profile.width },
              height: { ideal: profile.height, max: profile.height },
              frameRate: { ideal: fps, max: fps },
            } as any,
            audio: true,
          });
        } catch (firstErr: any) {
          if (firstErr?.name === 'NotAllowedError' || firstErr?.name === 'PermissionDeniedError') {
            throw firstErr;
          }
          try {
            stream = await navigator.mediaDevices.getDisplayMedia({
              video: true,
              audio: true,
            });
          } catch (secondErr: any) {
            if (secondErr?.name === 'NotAllowedError' || secondErr?.name === 'PermissionDeniedError') {
              throw secondErr;
            }
            stream = await navigator.mediaDevices.getDisplayMedia({
              video: true,
            });
          }
        }
        await ensureAndroidStreamHasAudio(stream);
        this.screenTitle = isMetaQuestDevice()
          ? 'Visão do Quest 3 (Com Áudio)'
          : 'Tela do Android (Com Áudio)';
      } else {
        // Fallback automático para câmera POV / Passthrough com áudio caso o navegador mobile não possua getDisplayMedia
        const pov = await captureQuestPassthroughPovStream(profile.width, profile.height, fps);
        stream = pov.stream;
        this.screenTitle = pov.label;
      }
    } else {
      // 3. Desktop (Windows / PC Browser)
      if (!navigator.mediaDevices || !navigator.mediaDevices.getDisplayMedia) {
        throw new Error('API navigator.mediaDevices.getDisplayMedia não suportada pelo navegador.');
      }

      // No Windows Tauri com WASAPI ativo, pede audio: false ao Chromium para não
      // instanciar um segundo loopback de sistema operacional descartado logo em seguida.
      const shouldRequestBrowserAudio = !(isTauriEnvironment() && useWasapiAudio);

      stream = await navigator.mediaDevices.getDisplayMedia({
        video: {
          width: { ideal: profile.width, max: profile.width },
          height: { ideal: profile.height, max: profile.height },
          frameRate: { ideal: fps, max: fps },
          cursor: 'motion',
        } as any,
        audio: shouldRequestBrowserAudio
          ? ({
              echoCancellation: false,
              noiseSuppression: false,
              autoGainControl: false,
              channelCount: 2,
              sampleRate: 48000,
            } as any)
          : false,
      });
    }

    const videoTrack = stream.getVideoTracks()[0];
    if (videoTrack) {
      try {
        if ('contentHint' in videoTrack) {
          videoTrack.contentHint = 'motion';
        }
      } catch {}
    }

    const settings = (videoTrack?.getSettings?.() || {}) as any;
    this.nativeCaptureHeight = settings.height || profile.height;
    const displaySurface = settings.displaySurface;
    const label = (videoTrack?.label || '').trim();
    const lowerLabel = label.toLowerCase();

    const isMonitorSurface =
      displaySurface === 'monitor' ||
      lowerLabel.startsWith('screen:') ||
      lowerLabel.startsWith('monitor') ||
      lowerLabel.startsWith('display') ||
      lowerLabel === 'entire screen' ||
      lowerLabel === 'tela inteira';

    const isWindowCandidate =
      !isMonitorSurface &&
      (displaySurface === 'window' || lowerLabel.startsWith('window:') || lowerLabel.length > 0);

    this.detectedWindowPid = 0;
    this.detectedWindowInfo = null;

    if (isTauriEnvironment() && !isAndroidOrQuest) {
      if (isWindowCandidate) {
        try {
          const matchedWin = await findWindowInfo(label);
          if (matchedWin && matchedWin.pid > 0) {
            this.detectedWindowPid = matchedWin.pid;
            this.detectedWindowInfo = matchedWin;
            this.screenTitle = matchedWin.title || screenTitle;
          } else {
            const matchedPid = await findWindowPid(label);
            if (matchedPid && matchedPid > 0) {
              this.detectedWindowPid = matchedPid;
              const fallbackTitle = !lowerLabel.startsWith('window:') && label ? label : screenTitle;
              this.screenTitle = fallbackTitle;
              this.detectedWindowInfo = {
                hwnd: 0,
                pid: matchedPid,
                title: fallbackTitle,
                process_name: `PID ${matchedPid}`,
                category: 'other',
              };
            }
          }
        } catch {}
      } else if (isMonitorSurface) {
        this.screenTitle = 'Tela Inteira (PC)';
      }
    } else if (!isAndroidOrQuest && !lowerLabel.startsWith('window:') && !lowerLabel.startsWith('screen:') && label) {
      this.screenTitle = label;
    }

    this.callbacks.onDetectedWindowChange?.(this.detectedWindowInfo);

    if (isTauriEnvironment() && !isAndroidOrQuest) {
      const antiBlackEnabled = getAntiBlackScreenPreference();
      if (antiBlackEnabled) {
        setNativeAntiBlackScreen(true, this.detectedWindowInfo?.hwnd || 0).catch(() => {});
      }
    }

    if (isAndroidOrQuest) {
      // No Android / Meta Quest 3: se não for a projeção nativa (que já está ligada no wasapiAudioBridge),
      // garante que o áudio da gravação da tela esteja ativo e processado
      if (!(stream as any).__isNativeAndroidProjection) {
        await ensureAndroidStreamHasAudio(stream);
      }
    } else if (isTauriEnvironment() && useWasapiAudio) {
      if (explicitAudioPids && explicitAudioPids.length > 0) {
        try {
          await startNativeMultiProcessAudio(explicitAudioPids);
        } catch {
          await startNativeProcessAudio(0);
        }
      } else if (this.detectedWindowPid > 0) {
        try {
          console.log(
            `[WASAPI] MODO JANELA DA LIVE AUTOMÁTICO: Capturando áudio da janela transmitida (${this.screenTitle} · PID: ${this.detectedWindowPid})`
          );
          await startNativeProcessAudio(this.detectedWindowPid);
        } catch {
          await startNativeProcessAudio(0);
        }
      } else {
        try {
          console.log(
            '[WASAPI] MODO TELA INTEIRA AUTOMÁTICO: Capturando áudio da tela transmitida (Sem Discord)'
          );
          await startNativeProcessAudio(0);
        } catch (e) {
          console.warn('[WASAPI] Erro ao iniciar captura global sem Discord:', e);
        }
      }

      stream.getAudioTracks().forEach((track) => {
        track.stop();
        stream.removeTrack(track);
      });

      const wasapiAudioTrack = wasapiAudioBridge.getAudioTrack();
      if (wasapiAudioTrack) {
        wasapiAudioTrack.enabled = true;
        stream.addTrack(wasapiAudioTrack);
      }
    } else {
      // Caso utilize o áudio do navegador, desativa supressão de ruído e marca como música
      stream.getAudioTracks().forEach((track) => {
        try {
          if ('contentHint' in track) track.contentHint = 'music';
          track
            .applyConstraints({
              echoCancellation: false,
              noiseSuppression: false,
              autoGainControl: false,
            } as any)
            .catch(() => {});
        } catch {}
      });
    }

    stream.getAudioTracks().forEach((track) => {
      track.enabled = true;
    });

    if (videoTrack) {
      videoTrack.onended = () => {
        this.stopScreenShare();
      };
    }

    this.localScreenStream = stream;
    this.isBroadcastingScreen = true;

    // Envia os IDs das faixas antes da renegociação SDP para que ontrack remoto já conheça os IDs
    this.broadcastStreamStatus();

    for (const [peerId] of this.peers.entries()) {
      this.attachTracksForPeer(peerId, 'screen');
    }

    return stream;
  }

  /**
   * Inicia a gravação/transmissão da Visão em 1ª Pessoa (POV) para o Meta Quest 3 / 3S / Pro:
   * - 'vr_screen': Captura a visão VR/MR completa do headset + áudio interno (jogos VR + interface)
   * - 'passthrough_camera': Captura a Câmera Passthrough Frontal RGB (`horizonos.permission.HEADSET_CAMERA`) + microfone estéreo
   */
  public async startQuestPovShare(
    mode: 'vr_screen' | 'passthrough_camera' = 'vr_screen',
    fps: 30 | 60 = 60,
    resolution: '720p' | '1080p' | '1440p' = '1080p'
  ): Promise<MediaStream> {
    if (mode === 'vr_screen') {
      return await this.startScreenShare('Visão do Quest 3 (VR + Áudio)', fps, resolution, false);
    }

    this.stopScreenShare();
    wasapiAudioBridge.resetClock();
    this.currentResolution = resolution;
    this.currentFps = fps;
    const profile = getVideoQualityProfile(resolution, fps, this.networkProfile);

    const { stream, label } = await captureQuestPassthroughPovStream(
      profile.width,
      profile.height,
      fps
    );

    this.screenTitle = label || 'Visão POV Quest 3 (Passthrough + Áudio)';
    const videoTrack = stream.getVideoTracks()[0];
    if (videoTrack) {
      try {
        if ('contentHint' in videoTrack) {
          videoTrack.contentHint = 'motion';
        }
      } catch {}
      videoTrack.onended = () => {
        this.stopScreenShare();
      };
    }

    stream.getAudioTracks().forEach((t) => {
      t.enabled = true;
    });

    this.localScreenStream = stream;
    this.isBroadcastingScreen = true;
    this.broadcastStreamStatus();

    for (const [peerId] of this.peers.entries()) {
      this.attachTracksForPeer(peerId, 'screen');
    }

    return stream;
  }

  public stopScreenShare(): void {
    stopNativeAndroidScreenCapture();
    if (this.localScreenStream) {
      this.localScreenStream.getTracks().forEach((t) => t.stop());
      this.localScreenStream = null;
    }
    this.nativeCaptureHeight = 0;
    this.detectedWindowPid = 0;
    this.detectedWindowInfo = null;
    this.callbacks.onDetectedWindowChange?.(null);
    wasapiAudioBridge.suspend();
    androidAudioEngine.stop();
    if (isTauriEnvironment()) {
      stopNativeProcessAudio().catch(() => {});
      if (!isAndroidEnvironment()) {
        setNativeAntiBlackScreen(false, 0).catch(() => {});
      }
    }
    this.isBroadcastingScreen = false;

    for (const [peerId, peerEntry] of this.peers.entries()) {
      let changed = false;
      const vSender = peerEntry.sendersMap.get('screen_video');
      if (vSender) {
        try {
          peerEntry.pc.removeTrack(vSender);
        } catch (_) {}
        peerEntry.sendersMap.delete('screen_video');
        changed = true;
      }
      const aSender = peerEntry.sendersMap.get('screen_audio');
      if (aSender) {
        try {
          peerEntry.pc.removeTrack(aSender);
        } catch (_) {}
        peerEntry.sendersMap.delete('screen_audio');
        changed = true;
      }
      if (changed) {
        this.renegotiatePeer(peerId);
      }
    }

    this.broadcastStreamStatus();
  }

  /**
   * Inicia uma fonte de vídeo específica (Webcam ou Placa de Captura USB/HDMI).
   * Permite transmitir MÚLTIPLAS fontes ao mesmo tempo (ex: Placa de Captura + Webcam + Tela).
   */
  public async startMediaSource(options: {
    deviceId: string;
    facingMode?: 'user' | 'environment';
    audioDeviceId?: string;
    title?: string;
    kind?: 'webcam' | 'capture_card';
    resolution?: '720p' | '1080p' | '1440p';
    fps?: 30 | 60;
  }): Promise<LocalMediaSource> {
    const cleanId = (options.deviceId || 'default').replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 28);
    const sourceId = `src_${cleanId || 'cam'}`;

    // Se esta mesma fonte já estiver aberta, fecha apenas ela antes de reabrir com novas configs
    if (this.localMediaSources.has(sourceId)) {
      this.stopMediaSource(sourceId);
    }

    const kind = options.kind || 'webcam';
    const resolution = options.resolution || (kind === 'capture_card' ? '1080p' : '720p');
    const fps = options.fps || (kind === 'capture_card' ? 60 : 30);
    const profile = getVideoQualityProfile(resolution, fps, this.networkProfile);

    // Webcams nunca capturam áudio (apenas vídeo). Placas de captura permitem enviar áudio HDMI/USB junto com o vídeo.
    let audioDeviceId =
      kind === 'webcam' ? 'none' : options.audioDeviceId ?? 'default';

    // Se um facingMode (user = Frontal, environment = Traseira) foi solicitado no Android,
    // também verifica se enumerateDevices já conhece o deviceId exato da lente correspondente
    let resolvedDeviceId =
      options.deviceId &&
      !options.deviceId.startsWith('default') &&
      !options.deviceId.startsWith('android_')
        ? options.deviceId
        : '';

    if (!resolvedDeviceId && options.facingMode && navigator.mediaDevices?.enumerateDevices) {
      try {
        const rawDevices = await navigator.mediaDevices.enumerateDevices();
        const videoInputs = rawDevices.filter((d) => d.kind === 'videoinput' && d.deviceId);
        if (options.facingMode === 'environment') {
          const backCam = videoInputs.find((d) =>
            /back|rear|traseira|environment|camera2 0|0,\s*facing back/i.test(d.label || '')
          );
          if (backCam?.deviceId) resolvedDeviceId = backCam.deviceId;
        } else {
          const frontCam = videoInputs.find((d) =>
            /front|frontal|user|selfie|camera2 1|1,\s*facing front/i.test(d.label || '')
          );
          if (frontCam?.deviceId) resolvedDeviceId = frontCam.deviceId;
        }
      } catch {}
    }

    const videoConstraints: MediaTrackConstraints = {
      ...(resolvedDeviceId
        ? { deviceId: { exact: resolvedDeviceId } }
        : options.facingMode
        ? { facingMode: { exact: options.facingMode } }
        : {}),
      width: { ideal: profile.width },
      height: { ideal: profile.height },
      frameRate: { ideal: fps },
    };

    if (typeof window !== 'undefined' && (window as any).DisCrabAndroidBridge?.requestCameraAndMicPermissions) {
      try {
        (window as any).DisCrabAndroidBridge.requestCameraAndMicPermissions();
      } catch {}
    }

    // Primeiro abre o fluxo de vídeo da Webcam ou Placa de Captura com timeout de segurança para nunca travar infinitamente
    const getMediaWithTimeout = (constraints: MediaStreamConstraints, timeoutMs = 10000) =>
      Promise.race([
        navigator.mediaDevices.getUserMedia(constraints),
        new Promise<never>((_, reject) =>
          setTimeout(
            () =>
              reject(
                new Error(
                  'Tempo limite excedido ao abrir a câmera/fonte. Verifique a permissão de câmera.'
                )
              ),
            timeoutMs
          )
        ),
      ]);

    let stream: MediaStream;
    try {
      stream = await getMediaWithTimeout({
        video: videoConstraints,
        audio: false,
      });
    } catch {
      if (options.facingMode) {
        try {
          stream = await getMediaWithTimeout({
            video: {
              facingMode: { ideal: options.facingMode },
              width: { ideal: profile.width },
              height: { ideal: profile.height },
              frameRate: { ideal: fps },
            },
            audio: false,
          });
        } catch {
          stream = await getMediaWithTimeout({
            video: { facingMode: options.facingMode },
            audio: false,
          });
        }
      } else {
        stream = await getMediaWithTimeout({
          video: true,
          audio: false,
        });
      }
    }

    // Se for Placa de Captura e o envio de áudio estiver ativado, captura o áudio estéreo de alta fidelidade da placa
    if (kind === 'capture_card' && audioDeviceId !== 'none') {
      try {
        let targetAudioDeviceId = audioDeviceId;

        // Se estiver em 'default' (Automático da Placa), procura a interface de áudio que compartilha o mesmo groupId USB da placa de captura ou palavras-chave HDMI/USB
        if (targetAudioDeviceId === 'default' || targetAudioDeviceId.startsWith('default-')) {
          const vTrackSettings = stream.getVideoTracks()[0]?.getSettings?.() || {};
          const videoGroupId = vTrackSettings.groupId;
          const allDevices = await navigator.mediaDevices.enumerateDevices();
          const audioInputs = allDevices.filter((d) => d.kind === 'audioinput');

          const sameGroupAudio = videoGroupId
            ? audioInputs.find((a) => a.groupId && a.groupId === videoGroupId)
            : undefined;
          const keywordAudio = audioInputs.find((a) =>
            /capture|placa|hdmi|usb|digital audio|interface|elgato|avermedia|cam link|camlink|ezcap|mirabox|game/i.test(
              a.label
            )
          );

          if (sameGroupAudio?.deviceId) {
            targetAudioDeviceId = sameGroupAudio.deviceId;
          } else if (keywordAudio?.deviceId) {
            targetAudioDeviceId = keywordAudio.deviceId;
          }
        }

        const captureAudioConstraints: MediaTrackConstraints = {
          ...(targetAudioDeviceId &&
          targetAudioDeviceId !== 'default' &&
          !targetAudioDeviceId.startsWith('default-')
            ? { deviceId: { exact: targetAudioDeviceId } }
            : {}),
          echoCancellation: false,
          noiseSuppression: false,
          autoGainControl: false,
          channelCount: 2,
          sampleRate: 48000,
        };

        const audioStream = await navigator.mediaDevices.getUserMedia({
          video: false,
          audio: captureAudioConstraints,
        });

        audioStream.getAudioTracks().forEach((aTrack) => {
          aTrack.enabled = true;
          try {
            if ('contentHint' in aTrack) {
              aTrack.contentHint = 'music';
            }
          } catch {}
          stream.addTrack(aTrack);
        });
        audioDeviceId = targetAudioDeviceId;
      } catch (audioErr) {
        console.warn(
          '[WebRTC] Aviso ao abrir áudio dedicado da Placa de Captura (seguindo apenas com vídeo):',
          audioErr
        );
      }
    }

    const vTrack = stream.getVideoTracks()[0];
    if (vTrack) {
      if (kind === 'capture_card' || fps === 60) {
        try {
          if ('contentHint' in vTrack) vTrack.contentHint = 'motion';
        } catch {}
      }
      vTrack.onended = () => {
        this.stopMediaSource(sourceId);
      };
    }

    const actualTitle =
      options.title ||
      vTrack?.label ||
      (kind === 'capture_card' ? 'Placa de Captura' : 'Webcam');

    const storageKeys = [
      options.deviceId,
      sourceId,
      actualTitle ? `title:${actualTitle.trim().toLowerCase()}` : '',
    ].filter((k): k is string => Boolean(k && k !== 'default'));

    const savedColorSettings = loadSavedVideoColorSettings(storageKeys);
    let activeProcessor: VideoColorProcessor | null = null;

    if (vTrack && !isDefaultVideoColorSettings(savedColorSettings)) {
      try {
        activeProcessor = new VideoColorProcessor(vTrack, savedColorSettings, fps);
        const processedTrack = activeProcessor.getOutputTrack();
        if (kind === 'capture_card' || fps === 60) {
          try {
            if ('contentHint' in processedTrack) processedTrack.contentHint = 'motion';
          } catch {}
        }
        stream.addTrack(processedTrack);
        stream.removeTrack(vTrack);
      } catch (procErr) {
        console.warn('[WebRTC] Falha ao iniciar processador de cor GPU (usando vídeo bruto):', procErr);
        activeProcessor?.dispose();
        activeProcessor = null;
      }
    }

    if (vTrack) {
      this.mediaSourceColorProcessors.set(sourceId, {
        rawVideoTrack: vTrack,
        processor: activeProcessor,
        settings: savedColorSettings,
        storageKeys,
      });
    }

    const localSource: LocalMediaSource = {
      sourceId,
      deviceId: options.deviceId,
      audioDeviceId,
      title: actualTitle,
      kind,
      resolution,
      fps,
      stream,
      colorSettings: savedColorSettings,
    };

    this.localMediaSources.set(sourceId, localSource);
    this.localWebcamStream = Array.from(this.localMediaSources.values())[0]?.stream || null;
    this.isBroadcastingWebcam = this.localMediaSources.size > 0;

    // Envia stream_status antes de renegociar os tracks para que o peer remoto já tenha video_track_id e audio_track_id
    this.broadcastStreamStatus();

    for (const [peerId] of this.peers.entries()) {
      this.attachTracksForPeer(peerId, `source:${sourceId}`);
    }

    return { ...localSource };
  }

  /**
   * Atualiza brilho, contraste, saturação, gama, temperatura e correção de faixa HDMI em tempo real
   * para uma webcam ou placa de captura ativa, aplicando diretamente no vídeo transmitido via WebRTC.
   * Quando volta ao padrão, desliga o shader GPU e retorna para a trilha bruta (zero overhead).
   */
  public updateMediaSourceColorSettings(
    sourceId: string,
    nextSettings: VideoColorSettings
  ): LocalMediaSource | null {
    const localSource = this.localMediaSources.get(sourceId);
    const procEntry = this.mediaSourceColorProcessors.get(sourceId);
    if (!localSource || !procEntry) return null;

    const clean = clampVideoColorSettings(nextSettings);
    saveVideoColorSettings(procEntry.storageKeys, clean);
    procEntry.settings = clean;
    localSource.colorSettings = clean;

    const isDefault = isDefaultVideoColorSettings(clean);
    let swappedTrack: MediaStreamTrack | null = null;

    if (isDefault) {
      if (procEntry.processor) {
        const oldProcessed = procEntry.processor.getOutputTrack();
        const rawTrack = procEntry.rawVideoTrack;
        if (!localSource.stream.getTracks().includes(rawTrack)) {
          localSource.stream.addTrack(rawTrack);
        }
        try {
          localSource.stream.removeTrack(oldProcessed);
        } catch {}
        procEntry.processor.dispose();
        procEntry.processor = null;
        swappedTrack = rawTrack;
      }
    } else if (procEntry.processor) {
      // Já está com o shader GPU ligado: apenas atualiza os uniforms instantaneamente sem trocar track!
      procEntry.processor.updateSettings(clean);
    } else {
      // Transição de neutro -> ativo: cria o shader GPU e faz replaceTrack transparente nos peers
      try {
        const processor = new VideoColorProcessor(
          procEntry.rawVideoTrack,
          clean,
          localSource.fps
        );
        const processedTrack = processor.getOutputTrack();
        if (localSource.kind === 'capture_card' || localSource.fps === 60) {
          try {
            if ('contentHint' in processedTrack) processedTrack.contentHint = 'motion';
          } catch {}
        }
        localSource.stream.addTrack(processedTrack);
        try {
          localSource.stream.removeTrack(procEntry.rawVideoTrack);
        } catch {}
        procEntry.processor = processor;
        swappedTrack = processedTrack;
      } catch (err) {
        console.warn('[WebRTC] Erro ao ativar filtro de cor em tempo real:', err);
      }
    }

    if (swappedTrack) {
      const vKey = `source:${sourceId}_video`;
      for (const peerEntry of this.peers.values()) {
        const sender = peerEntry.sendersMap.get(vKey);
        if (sender && peerEntry.pc.getSenders().includes(sender)) {
          sender.replaceTrack(swappedTrack).catch((err) => {
            console.warn(`[WebRTC] replaceTrack de filtro de cor falhou (${vKey}):`, err);
          });
        }
      }
      this.broadcastStreamStatus();
    }

    return { ...localSource };
  }

  /**
   * Interrompe apenas uma fonte específica (ex: desligar a webcam mantendo a placa de captura e a tela ativas)
   */
  public stopMediaSource(sourceId: string): void {
    const existing = this.localMediaSources.get(sourceId);
    const procEntry = this.mediaSourceColorProcessors.get(sourceId);

    if (procEntry) {
      try {
        procEntry.processor?.dispose();
      } catch {}
      try {
        procEntry.rawVideoTrack.onended = null;
        procEntry.rawVideoTrack.stop();
      } catch {}
      this.mediaSourceColorProcessors.delete(sourceId);
    }

    if (!existing) return;

    existing.stream.getTracks().forEach((t) => {
      try {
        t.stop();
      } catch {}
    });
    this.localMediaSources.delete(sourceId);

    const remaining = Array.from(this.localMediaSources.values());
    this.localWebcamStream = remaining[0]?.stream || null;
    this.isBroadcastingWebcam = remaining.length > 0;

    for (const [peerId, peerEntry] of this.peers.entries()) {
      let changed = false;
      const vKey = `source:${sourceId}_video`;
      const vSender = peerEntry.sendersMap.get(vKey);
      if (vSender) {
        try {
          peerEntry.pc.removeTrack(vSender);
        } catch (_) {}
        peerEntry.sendersMap.delete(vKey);
        changed = true;
      }

      const aKey = `source:${sourceId}_audio`;
      const aSender = peerEntry.sendersMap.get(aKey);
      if (aSender) {
        try {
          peerEntry.pc.removeTrack(aSender);
        } catch (_) {}
        peerEntry.sendersMap.delete(aKey);
        changed = true;
      }

      if (changed) {
        this.renegotiatePeer(peerId);
      }
    }

    this.broadcastStreamStatus();
  }

  public async startWebcam(facingMode?: 'user' | 'environment'): Promise<MediaStream> {
    if (facingMode) {
      this.cameraFacingMode = facingMode;
      try {
        localStorage.setItem('sc_camera_facing_mode', facingMode);
      } catch {}
    }
    const targetFacing = facingMode || this.cameraFacingMode;

    // No Android comum (fora do Quest 3), abre diretamente a câmera escolhida (Frontal ou Traseira)
    if (isAndroidEnvironment() && !isMetaQuestDevice()) {
      const hadActive = this.localMediaSources.size > 0;
      this.stopWebcam();
      if (hadActive) {
        // Pequena pausa para o Camera2 HAL do Android liberar o sensor anterior antes de abrir a outra lente
        await new Promise((r) => setTimeout(r, 120));
      }
      const src = await this.startMediaSource({
        deviceId: `android_${targetFacing}`,
        facingMode: targetFacing,
        title:
          targetFacing === 'environment'
            ? 'Câmera Traseira'
            : 'Câmera Frontal',
        kind: 'webcam',
        resolution: '720p',
        fps: 30,
        audioDeviceId: 'none',
      });
      return src.stream;
    }

    const { videoDevices } = await this.enumerateMediaDevices(true);
    const preferred =
      videoDevices.find((d) => d.kind === 'webcam') || videoDevices[0];
    const kind = preferred?.kind || 'webcam';
    const src = await this.startMediaSource({
      deviceId: preferred?.deviceId || 'default',
      title: preferred?.label || (kind === 'capture_card' ? 'Placa de Captura' : 'Webcam'),
      kind,
      resolution: kind === 'capture_card' ? '1080p' : '720p',
      fps: kind === 'capture_card' ? 60 : 30,
      audioDeviceId: kind === 'capture_card' ? 'default' : 'none',
    });
    return src.stream;
  }

  public async switchCameraFacingMode(
    targetMode?: 'user' | 'environment'
  ): Promise<'user' | 'environment'> {
    const nextMode: 'user' | 'environment' =
      targetMode || (this.cameraFacingMode === 'user' ? 'environment' : 'user');
    this.cameraFacingMode = nextMode;
    try {
      localStorage.setItem('sc_camera_facing_mode', nextMode);
    } catch {}

    if (this.localMediaSources.size > 0) {
      await this.startWebcam(nextMode);
    }
    return nextMode;
  }

  public stopWebcam(): void {
    for (const sourceId of Array.from(this.localMediaSources.keys())) {
      this.stopMediaSource(sourceId);
    }
    if (this.localWebcamStream) {
      this.localWebcamStream.getTracks().forEach((t) => t.stop());
      this.localWebcamStream = null;
    }
    this.isBroadcastingWebcam = false;

    for (const [peerId, peerEntry] of this.peers.entries()) {
      let changed = false;
      const vSender = peerEntry.sendersMap.get('webcam_video');
      if (vSender) {
        try {
          peerEntry.pc.removeTrack(vSender);
        } catch (_) {}
        peerEntry.sendersMap.delete('webcam_video');
        changed = true;
      }
      const aSender = peerEntry.sendersMap.get('webcam_audio');
      if (aSender) {
        try {
          peerEntry.pc.removeTrack(aSender);
        } catch (_) {}
        peerEntry.sendersMap.delete('webcam_audio');
        changed = true;
      }
      if (changed) {
        this.renegotiatePeer(peerId);
      }
    }

    this.broadcastStreamStatus();
  }

  private renegotiatePeer(peerId: string, options?: { iceRestart?: boolean }) {
    const peerEntry = this.peers.get(peerId);
    if (!peerEntry) return;
    const { pc, pcGeneration } = peerEntry;

    if (pc.signalingState !== 'stable' || peerEntry.makingOffer) {
      peerEntry.pendingNegotiation = true;
      return;
    }

    peerEntry.makingOffer = true;
    const isFresh = peerEntry.isFreshJoinOffer;
    peerEntry.isFreshJoinOffer = false;
    if (options?.iceRestart) {
      peerEntry.lastIceRestartAt = Date.now();
    }

    this.applySenderQualityParameters(peerEntry);

    pc.createOffer(options?.iceRestart ? { iceRestart: true } : undefined)
      .then((offer) => {
        if (this.peers.get(peerId)?.pcGeneration !== pcGeneration) return;
        return pc.setLocalDescription(offer);
      })
      .then(() => {
        if (this.peers.get(peerId)?.pcGeneration !== pcGeneration) return;
        this.sendWsMessage({
          type: 'webrtc_signal',
          to_peer_id: peerId,
          payload: {
            sdp: {
              type: pc.localDescription?.type || 'offer',
              sdp: this.enhanceSdpForHighQuality(pc.localDescription?.sdp || ''),
            },
            ...(isFresh ? { fresh_join: true } : {}),
          },
        });
      })
      .catch((err) => console.error('[WebRTC] Erro ao renegociar:', err))
      .finally(() => {
        peerEntry.makingOffer = false;
        if (
          peerEntry.pendingNegotiation &&
          this.peers.get(peerId)?.pcGeneration === pcGeneration &&
          peerEntry.pc.signalingState === 'stable'
        ) {
          peerEntry.pendingNegotiation = false;
          setTimeout(() => this.renegotiatePeer(peerId), 30);
        }
      });
  }

  private attachTracksForPeer(peerId: string, streamType: string) {
    const peerEntry = this.peers.get(peerId);
    if (!peerEntry) return;

    if (!peerEntry.initialHandshakeDone) {
      peerEntry.pendingNegotiation = true;
      return;
    }

    const normalizedType =
      streamType === 'screen' || streamType.startsWith('source:') ? streamType : 'webcam';
    peerEntry.remotePausedStreams.delete(normalizedType);
    this.addTracksOnly(peerEntry, normalizedType);
    this.rebalanceAllPeerSenderParameters();
    this.broadcastStreamStatus();
    this.renegotiatePeer(peerId);
  }

  private broadcastStreamStatus() {
    if (!this.myPeerId) return;
    const mediaSourcesPayload: RemoteMediaSourceMeta[] = Array.from(
      this.localMediaSources.values()
    ).map((src) => ({
      source_id: src.sourceId,
      title: src.title,
      kind: src.kind,
      resolution: src.resolution,
      fps: src.fps,
      video_track_id: src.stream.getVideoTracks()[0]?.id,
      audio_track_id: src.stream.getAudioTracks()[0]?.id,
      stream_id: src.stream.id,
    }));

    const firstWebcamTrackId =
      mediaSourcesPayload[0]?.video_track_id ||
      this.localWebcamStream?.getVideoTracks()[0]?.id;

    this.sendWsMessage({
      type: 'stream_status',
      peer_id: this.myPeerId,
      has_screen: this.isBroadcastingScreen,
      screen_title: this.isBroadcastingScreen ? this.screenTitle : null,
      screen_resolution: this.currentResolution,
      screen_fps: this.currentFps,
      screen_track_id: this.localScreenStream?.getVideoTracks()[0]?.id,
      screen_audio_track_id: this.localScreenStream?.getAudioTracks()[0]?.id,
      screen_stream_id: this.localScreenStream?.id,
      has_webcam: this.isBroadcastingWebcam || mediaSourcesPayload.length > 0,
      webcam_track_id: firstWebcamTrackId,
      media_sources: mediaSourcesPayload,
      has_isolated_audio: this.isBroadcastingScreen,
    });
  }

  private sendWsMessage(msg: any) {
    if (this.meshSignaling) {
      this.meshSignaling.sendFromEngine(msg);
      return;
    }
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify(msg));
    }
  }

  private removePeer(peerId: string) {
    const entry = this.peers.get(peerId);
    if (entry) {
      this.clearPeerTimers(entry);
      try {
        entry.pc.close();
      } catch {}
      this.peers.delete(peerId);
      this.peerSignalQueues.delete(peerId);
      this.peerLastResetAt.delete(peerId);
      this.rebalanceAllPeerSenderParameters();
      this.emitPeersChange();
    }
  }

  private emitPeersChange() {
    const list: RemotePeer[] = Array.from(this.peers.values()).map((p) => ({ ...p.info }));
    this.callbacks.onPeersChange?.(list);
  }

  private statsInterval: any = null;
  private prevStatsMap: Map<
    string,
    {
      timestamp: number;
      bytesReceived: number;
      bytesSent: number;
      packetsLost: number;
      packetsTotal: number;
      framesDropped: number;
    }
  > = new Map();

  public startPerformanceMonitoring() {
    if (this.statsInterval) return;
    this.statsInterval = setInterval(async () => {
      const now = Date.now();
      if (this.incomingChunksMap.size > 0) {
        pruneExpiredIncomingChunks(this.incomingChunksMap, now);
      }

      // Quando não há nenhum peer conectado e a aba está oculta (ex: usuário dentro do jogo),
      // pula totalmente a coleta e evita re-renderizações desnecessárias no React.
      const isDocumentHidden = typeof document !== 'undefined' && document.hidden;
      if (this.peers.size === 0) {
        if (isDocumentHidden || !this.isBroadcastingScreen) {
          return;
        }
        const d = new Date(now);
        const timeLabel = `${String(d.getMinutes()).padStart(2, '0')}:${String(d.getSeconds()).padStart(2, '0')}`;
        this.callbacks.onStatsUpdate?.({
          timestamp: now,
          timeLabel,
          bitrateKbps: 0,
          inboundKbps: 0,
          outboundKbps: 0,
          packetLossPct: 0,
          rttMs: 0,
          fps: this.currentFps,
          activePeers: 0,
        });
        return;
      }

      let totalInboundKbps = 0;
      let totalOutboundKbps = 0;
      let maxPacketLossPct = 0;
      let maxRttMs = 0;
      let maxFps = 0;
      let connectedPeersCount = 0;
      let anyPeerStatsChanged = false;

      for (const [peerId, peerEntry] of this.peers.entries()) {
        try {
          if (peerEntry.pc.connectionState !== 'connected') continue;
          connectedPeersCount++;

          const stats = await peerEntry.pc.getStats();
          let rttMs = 0;
          let fps = 0;
          let bytesReceived = 0;
          let bytesSent = 0;
          let packetsLost = 0;
          let packetsTotal = 0;
          let framesDropped = 0;

          stats.forEach((report) => {
            if (
              report.type === 'candidate-pair' &&
              report.state === 'succeeded' &&
              typeof report.currentRoundTripTime === 'number'
            ) {
              rttMs = Math.round(report.currentRoundTripTime * 1000);
            }
            if (report.type === 'inbound-rtp') {
              bytesReceived += report.bytesReceived || 0;
              packetsLost += Math.max(0, report.packetsLost || 0);
              packetsTotal += report.packetsReceived || 0;
              if (report.kind === 'video') {
                if (report.framesPerSecond) fps = Math.max(fps, Math.round(report.framesPerSecond));
                framesDropped += report.framesDropped || 0;
              }
            }
            if (report.type === 'outbound-rtp') {
              bytesSent += report.bytesSent || 0;
              packetsTotal += report.packetsSent || 0;
              if (report.kind === 'video' && report.framesPerSecond) {
                fps = Math.max(fps, Math.round(report.framesPerSecond));
              }
            }
            if (report.type === 'remote-inbound-rtp') {
              packetsLost += Math.max(0, report.packetsLost || 0);
              if (typeof report.roundTripTime === 'number' && rttMs === 0) {
                rttMs = Math.round(report.roundTripTime * 1000);
              }
            }
          });

          const prev = this.prevStatsMap.get(peerId);
          let peerInboundKbps = 0;
          let peerOutboundKbps = 0;
          let packetLossPct = 0;
          let framesDroppedDelta = 0;

          if (prev) {
            const elapsedSec = Math.max(0.5, (now - prev.timestamp) / 1000);
            const deltaBytesRecv = Math.max(0, bytesReceived - prev.bytesReceived);
            const deltaBytesSent = Math.max(0, bytesSent - prev.bytesSent);

            peerInboundKbps = Math.round((deltaBytesRecv * 8) / 1000 / elapsedSec);
            peerOutboundKbps = Math.round((deltaBytesSent * 8) / 1000 / elapsedSec);

            const deltaLost = Math.max(0, packetsLost - prev.packetsLost);
            const deltaPackets = Math.max(0, packetsTotal - prev.packetsTotal);
            const totalWindowPackets = deltaLost + deltaPackets;
            if (totalWindowPackets > 0) {
              packetLossPct = Math.round((deltaLost / totalWindowPackets) * 1000) / 10;
            }
            framesDroppedDelta = Math.max(0, framesDropped - prev.framesDropped);
          }

          this.prevStatsMap.set(peerId, {
            timestamp: now,
            bytesReceived,
            bytesSent,
            packetsLost,
            packetsTotal,
            framesDropped,
          });

          // Classifica a qualidade e saúde da conexão com este peer específico
          let health: 'excellent' | 'good' | 'warning' | 'poor' | 'offline' = 'good';
          if (peerEntry.pc.connectionState !== 'connected') {
            health = 'offline';
          } else if (packetLossPct >= 7 || rttMs >= 220) {
            health = 'poor';
          } else if (packetLossPct >= 3 || rttMs >= 140) {
            health = 'warning';
          } else if (rttMs < 65 && packetLossPct < 0.8) {
            health = 'excellent';
          } else {
            health = 'good';
          }

          const peerBitrateKbps = peerInboundKbps + peerOutboundKbps;

          // Atualiza baseline de RTT (latência normal sem fila) para detecção de bufferbloat
          if (rttMs > 0) {
            if (peerEntry.baselineRttMs === 0) {
              peerEntry.baselineRttMs = rttMs;
            } else if (rttMs < peerEntry.baselineRttMs) {
              peerEntry.baselineRttMs = Math.round(peerEntry.baselineRttMs * 0.65 + rttMs * 0.35);
            } else if (rttMs < peerEntry.baselineRttMs + 12) {
              peerEntry.baselineRttMs = Math.round(peerEntry.baselineRttMs * 0.96 + rttMs * 0.04);
            }
          }

          const nextPeerStats: PeerNetworkStats = {
            rttMs,
            packetLossPct,
            bitrateKbps: peerBitrateKbps,
            inboundKbps: peerInboundKbps,
            outboundKbps: peerOutboundKbps,
            fps,
            framesDropped: framesDroppedDelta,
            lastUpdated: now,
            health,
          };

          if (hasPeerNetworkStatsChanged(peerEntry.info.networkStats, nextPeerStats)) {
            anyPeerStatsChanged = true;
          }
          peerEntry.info.networkStats = nextPeerStats;

          totalInboundKbps += peerInboundKbps;
          totalOutboundKbps += peerOutboundKbps;
          maxPacketLossPct = Math.max(maxPacketLossPct, packetLossPct);
          maxRttMs = Math.max(maxRttMs, rttMs);
          maxFps = Math.max(maxFps, fps);

          if (packetLossPct > 5) {
            this.callbacks.onPerformanceLog?.({
              id: Math.random().toString(36).substring(2, 9),
              timestamp: now,
              peerId,
              userName: peerEntry.info.nickname || 'Amigo',
              type: 'warning',
              message: `Perda de pacotes elevada (${packetLossPct}%)`,
              metric: { packetLossPct, rttMs, fps, bitrateKbps: peerBitrateKbps },
            });
          } else if (rttMs > 180) {
            this.callbacks.onPerformanceLog?.({
              id: Math.random().toString(36).substring(2, 9),
              timestamp: now,
              peerId,
              userName: peerEntry.info.nickname || 'Amigo',
              type: 'warning',
              message: `Latência de rede elevada (${rttMs}ms ping)`,
              metric: { rttMs, packetLossPct, fps, bitrateKbps: peerBitrateKbps },
            });
          } else if (framesDroppedDelta > 15) {
            this.callbacks.onPerformanceLog?.({
              id: Math.random().toString(36).substring(2, 9),
              timestamp: now,
              peerId,
              userName: peerEntry.info.nickname || 'Amigo',
              type: 'warning',
              message: `Queda de quadros de vídeo detectada (${framesDroppedDelta} frames descartados)`,
              metric: { rttMs, packetLossPct, fps, bitrateKbps: peerBitrateKbps },
            });
          }
        } catch {
          // ignore
        }
      }

      // O controle de congestionamento é feito nativamente pelo GCC/TWCC do WebRTC (em C++)
      // dentro do orçamento total de upload do perfil escolhido — sem chamar setParameters() em loop
      // durante jogos (evitando reinicialização do encoder NVENC/AMF e quedas de FPS).
      if (this.congestionScaleFactor !== 1.0) {
        this.congestionScaleFactor = 1.0;
        this.calmRttTicks = 0;
        this.callbacks.onNetworkAdaptiveChange?.({
          profile: this.networkProfile,
          isThrottling: false,
          scaleFactor: 1.0,
        });
      }

      // Só notifica o React quando algum peer teve variação real nas métricas e a janela não está oculta
      if (connectedPeersCount > 0 && anyPeerStatsChanged && !isDocumentHidden) {
        this.emitPeersChange();
      }

      if (isDocumentHidden) {
        return;
      }

      const d = new Date(now);
      const timeLabel = `${String(d.getMinutes()).padStart(2, '0')}:${String(d.getSeconds()).padStart(2, '0')}`;

      this.callbacks.onStatsUpdate?.({
        timestamp: now,
        timeLabel,
        bitrateKbps: totalInboundKbps + totalOutboundKbps,
        inboundKbps: totalInboundKbps,
        outboundKbps: totalOutboundKbps,
        packetLossPct: maxPacketLossPct,
        rttMs: maxRttMs,
        fps: maxFps || (this.isBroadcastingScreen ? this.currentFps : 0),
        activePeers: connectedPeersCount,
      });
    }, 2500);
  }

  private closeWsOnly() {
    this.stopPingHeartbeat();
    if (this.meshSignaling) {
      try {
        this.meshSignaling.close();
      } catch {}
      this.meshSignaling = null;
    }
    if (this.ws) {
      this.ws.onclose = null;
      this.ws.onerror = null;
      this.ws.onmessage = null;
      this.ws.onopen = null;
      try {
        this.ws.close();
      } catch {}
      this.ws = null;
    }
  }

  private cleanupPeersOnly() {
    this.prevStatsMap.clear();
    this.peers.forEach((p) => {
      this.clearPeerTimers(p);
      try {
        p.pc.close();
      } catch {}
    });
    this.peers.clear();
    this.peerSignalQueues.clear();
    this.peerLastResetAt.clear();
    this.emitPeersChange();
  }

  private cleanup() {
    if (this.statsInterval) {
      clearInterval(this.statsInterval);
      this.statsInterval = null;
    }
    this.incomingChunksMap.clear();
    this.cleanupPeersOnly();
    this.stopScreenShare();
    this.stopWebcam();
    wasapiAudioBridge.suspend();
    this.myPeerId = null;
    this.emitPeersChange();
  }

  public disconnect(): void {
    this.manualDisconnect = true;
    this.lastWsUrl = null;
    this.lastToken = null;
    this.lastNickname = null;
    this.callbacks.onReconnectingChange?.(false, 0);
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    this.closeWsOnly();
    this.cleanup();
  }
}
