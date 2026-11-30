import React from 'react';
import {
  SunMedium,
  Contrast,
  Droplets,
  Sparkles,
  Thermometer,
  RotateCcw,
  Tv,
  X,
  Radio,
  Eye,
} from 'lucide-react';
import { VideoColorSettings } from '../types';
import {
  DEFAULT_VIDEO_COLOR_SETTINGS,
  VIDEO_COLOR_PRESETS,
  isDefaultVideoColorSettings,
} from '../services/webrtc/VideoColorProcessor';

interface VideoColorControlsPanelProps {
  settings: VideoColorSettings;
  onChange: (next: VideoColorSettings) => void;
  mode: 'broadcast' | 'local';
  sourceKind?: 'screen' | 'webcam' | 'capture_card';
  onClose?: () => void;
  compact?: boolean;
}

function presetsMatch(a: VideoColorSettings, b: VideoColorSettings): boolean {
  return (
    Math.abs(a.brightness - b.brightness) < 0.5 &&
    Math.abs(a.contrast - b.contrast) < 0.5 &&
    Math.abs(a.saturation - b.saturation) < 0.5 &&
    Math.abs(a.gamma - b.gamma) < 0.02 &&
    Math.abs(a.warmth - b.warmth) < 0.5 &&
    a.hdmiRangeFix === b.hdmiRangeFix
  );
}

export const VideoColorControlsPanel: React.FC<VideoColorControlsPanelProps> = ({
  settings,
  onChange,
  mode,
  sourceKind = 'webcam',
  onClose,
  compact = false,
}) => {
  const isDefault = isDefaultVideoColorSettings(settings);

  const patch = (partial: Partial<VideoColorSettings>) => {
    onChange({
      ...settings,
      ...partial,
    });
  };

  return (
    <div
      className={`bg-neutral-950/95 border border-neutral-800 rounded-lg font-mono text-xs ${
        compact ? 'p-2.5 space-y-2.5' : 'p-3.5 space-y-3'
      }`}
    >
      {/* Cabeçalho */}
      <div className="flex items-center justify-between gap-2 flex-wrap border-b border-neutral-800/80 pb-2">
        <div className="flex items-center gap-2 flex-wrap">
          <span className="text-[11px] font-bold uppercase tracking-wider text-white flex items-center gap-1.5">
            <SunMedium className="w-3.5 h-3.5 text-amber-400" />
            Cor, Brilho & Gama
          </span>

          {mode === 'broadcast' ? (
            <span className="inline-flex items-center gap-1 text-[10px] px-1.5 py-0.5 rounded bg-emerald-950/80 border border-emerald-700/70 text-emerald-300">
              <Radio className="w-2.5 h-2.5" />
              Aplicado na Live (GPU)
            </span>
          ) : (
            <span className="inline-flex items-center gap-1 text-[10px] px-1.5 py-0.5 rounded bg-cyan-950/80 border border-cyan-700/70 text-cyan-300">
              <Eye className="w-2.5 h-2.5" />
              Ajuste Local (Só p/ Você)
            </span>
          )}
        </div>

        <div className="flex items-center gap-1.5">
          <button
            type="button"
            disabled={isDefault}
            onClick={() => onChange({ ...DEFAULT_VIDEO_COLOR_SETTINGS })}
            className={`inline-flex items-center gap-1 px-2 py-0.5 rounded text-[10px] border transition-colors ${
              isDefault
                ? 'bg-neutral-900/50 border-neutral-800 text-neutral-600 cursor-not-allowed'
                : 'bg-neutral-900 hover:bg-neutral-800 border-neutral-700 text-neutral-200 cursor-pointer'
            }`}
            title="Voltar todos os ajustes para o padrão original (zero uso de GPU)"
          >
            <RotateCcw className="w-3 h-3" />
            Resetar
          </button>

          {onClose && (
            <button
              type="button"
              onClick={onClose}
              className="p-1 rounded bg-neutral-900 hover:bg-neutral-800 border border-neutral-800 text-neutral-400 hover:text-white cursor-pointer"
              title="Fechar painel de imagem"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          )}
        </div>
      </div>

      {/* Presets Rápidos de 1 Clique */}
      <div className="space-y-1.5">
        <div className="flex items-center gap-1.5 flex-wrap">
          {VIDEO_COLOR_PRESETS.map((preset) => {
            const active = presetsMatch(settings, preset.settings);
            const isHdmiPreset = preset.id === 'hdmi_dark';
            return (
              <button
                key={preset.id}
                type="button"
                onClick={() => onChange({ ...preset.settings })}
                title={preset.description}
                className={`px-2 py-1 rounded text-[10px] font-bold border transition-all cursor-pointer ${
                  active
                    ? isHdmiPreset
                      ? 'bg-emerald-500 border-emerald-400 text-black'
                      : 'bg-amber-400 border-amber-300 text-black'
                    : isHdmiPreset && sourceKind === 'capture_card'
                    ? 'bg-emerald-950/60 hover:bg-emerald-900/70 border-emerald-700/80 text-emerald-200'
                    : 'bg-neutral-900 hover:bg-neutral-800 border-neutral-800 text-neutral-300'
                }`}
              >
                {preset.shortLabel}
              </button>
            );
          })}
        </div>
      </div>

      {/* Correção Dedicada de Faixa HDMI Escura (RGB 16-235 vs 0-255) */}
      <div className="flex items-center justify-between gap-2 px-2.5 py-2 rounded-lg bg-neutral-900/80 border border-neutral-800">
        <div className="min-w-0">
          <div className="text-[11px] font-bold text-neutral-200 flex items-center gap-1.5">
            <Tv className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
            <span className="truncate">Corrigir HDMI Escuro (Faixa RGB 16-235)</span>
          </div>
          <p className="text-[10px] text-neutral-400 leading-tight mt-0.5">
            Recupera sombras esmagadas em placas de captura que ficam mais escuras no PC do que na TV.
          </p>
        </div>

        <button
          type="button"
          onClick={() => patch({ hdmiRangeFix: !settings.hdmiRangeFix })}
          className={`shrink-0 px-2.5 py-1 rounded text-[10px] font-bold border transition-colors cursor-pointer ${
            settings.hdmiRangeFix
              ? 'bg-emerald-500 border-emerald-400 text-black'
              : 'bg-neutral-950 border-neutral-700 text-neutral-400 hover:text-white'
          }`}
        >
          {settings.hdmiRangeFix ? 'ATIVADO' : 'DESLIGADO'}
        </button>
      </div>

      {/* Sliders de Ajuste Fino */}
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-x-4 gap-y-2.5">
        {/* Gama (Sombras / Meios-Tons) */}
        <div className="space-y-1">
          <div className="flex items-center justify-between text-[10px]">
            <span className="text-neutral-300 flex items-center gap-1">
              <Sparkles className="w-3 h-3 text-emerald-400" />
              Gama (Clarear Sombras)
            </span>
            <button
              type="button"
              onClick={() => patch({ gamma: 1.0 })}
              title="Clique para voltar ao padrão (1.00)"
              className={`font-bold cursor-pointer ${
                Math.abs(settings.gamma - 1.0) >= 0.02 ? 'text-emerald-300' : 'text-neutral-400'
              }`}
            >
              {settings.gamma.toFixed(2)}
            </button>
          </div>
          <input
            type="range"
            min={0.5}
            max={2.4}
            step={0.02}
            value={settings.gamma}
            onChange={(e) => patch({ gamma: Number(e.target.value) })}
            onDoubleClick={() => patch({ gamma: 1.0 })}
            className="w-full accent-emerald-400 h-1.5 bg-neutral-800 rounded-lg cursor-pointer"
          />
        </div>

        {/* Brilho */}
        <div className="space-y-1">
          <div className="flex items-center justify-between text-[10px]">
            <span className="text-neutral-300 flex items-center gap-1">
              <SunMedium className="w-3 h-3 text-amber-400" />
              Brilho
            </span>
            <button
              type="button"
              onClick={() => patch({ brightness: 100 })}
              title="Clique para voltar ao padrão (100%)"
              className={`font-bold cursor-pointer ${
                settings.brightness !== 100 ? 'text-amber-300' : 'text-neutral-400'
              }`}
            >
              {settings.brightness}%
            </button>
          </div>
          <input
            type="range"
            min={50}
            max={200}
            step={1}
            value={settings.brightness}
            onChange={(e) => patch({ brightness: Number(e.target.value) })}
            onDoubleClick={() => patch({ brightness: 100 })}
            className="w-full accent-amber-400 h-1.5 bg-neutral-800 rounded-lg cursor-pointer"
          />
        </div>

        {/* Contraste */}
        <div className="space-y-1">
          <div className="flex items-center justify-between text-[10px]">
            <span className="text-neutral-300 flex items-center gap-1">
              <Contrast className="w-3 h-3 text-cyan-400" />
              Contraste
            </span>
            <button
              type="button"
              onClick={() => patch({ contrast: 100 })}
              title="Clique para voltar ao padrão (100%)"
              className={`font-bold cursor-pointer ${
                settings.contrast !== 100 ? 'text-cyan-300' : 'text-neutral-400'
              }`}
            >
              {settings.contrast}%
            </button>
          </div>
          <input
            type="range"
            min={50}
            max={200}
            step={1}
            value={settings.contrast}
            onChange={(e) => patch({ contrast: Number(e.target.value) })}
            onDoubleClick={() => patch({ contrast: 100 })}
            className="w-full accent-cyan-400 h-1.5 bg-neutral-800 rounded-lg cursor-pointer"
          />
        </div>

        {/* Saturação */}
        <div className="space-y-1">
          <div className="flex items-center justify-between text-[10px]">
            <span className="text-neutral-300 flex items-center gap-1">
              <Droplets className="w-3 h-3 text-pink-400" />
              Saturação (Cor)
            </span>
            <button
              type="button"
              onClick={() => patch({ saturation: 100 })}
              title="Clique para voltar ao padrão (100%)"
              className={`font-bold cursor-pointer ${
                settings.saturation !== 100 ? 'text-pink-300' : 'text-neutral-400'
              }`}
            >
              {settings.saturation}%
            </button>
          </div>
          <input
            type="range"
            min={0}
            max={200}
            step={1}
            value={settings.saturation}
            onChange={(e) => patch({ saturation: Number(e.target.value) })}
            onDoubleClick={() => patch({ saturation: 100 })}
            className="w-full accent-pink-400 h-1.5 bg-neutral-800 rounded-lg cursor-pointer"
          />
        </div>

        {/* Temperatura */}
        <div className="space-y-1 sm:col-span-2">
          <div className="flex items-center justify-between text-[10px]">
            <span className="text-neutral-300 flex items-center gap-1">
              <Thermometer className="w-3 h-3 text-orange-400" />
              Temperatura (Frio / Quente)
            </span>
            <button
              type="button"
              onClick={() => patch({ warmth: 0 })}
              title="Clique para voltar ao padrão (0)"
              className={`font-bold cursor-pointer ${
                settings.warmth !== 0 ? 'text-orange-300' : 'text-neutral-400'
              }`}
            >
              {settings.warmth > 0 ? `+${settings.warmth}` : settings.warmth}
            </button>
          </div>
          <input
            type="range"
            min={-50}
            max={50}
            step={1}
            value={settings.warmth}
            onChange={(e) => patch({ warmth: Number(e.target.value) })}
            onDoubleClick={() => patch({ warmth: 0 })}
            className="w-full accent-orange-400 h-1.5 bg-neutral-800 rounded-lg cursor-pointer"
          />
        </div>
      </div>

      <div className="flex items-center justify-between text-[10px] text-neutral-500 pt-0.5">
        <span>Salvo automaticamente para este dispositivo · Duplo clique no slider reseta</span>
      </div>
    </div>
  );
};
