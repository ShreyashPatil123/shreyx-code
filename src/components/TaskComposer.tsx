import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  ArrowUp,
  Check,
  ChevronDown,
  Cloud,
  FileCode2,
  GitBranch,
  HardDrive,
  Image as ImageIcon,
  Loader2,
  Mic,
  MicOff,
  Plus,
  Server,
  Shield,
  SlidersHorizontal,
  Sparkles,
  Square,
  X,
} from 'lucide-react';
import type { AgentRole, ExecutionEnvironment, PermissionMode, ReasoningEffort } from '../core/types';
import { api, type WorkspaceFileEntry } from '../api/client';
import {
  computeFloatingPopoverPosition,
  extractMentionToken,
  formatRunConfigSummary,
  matchSlashCommands,
  replaceTrailingMention,
  type FloatingPopoverPosition,
  type SlashCommandDef,
} from '../utils/workspaceUtils';
import { Button } from './ui/Controls';

export interface ComposerModelOption {
  id: string;
  label: string;
  providerName: string;
  locality: 'local' | 'cloud';
  ready: boolean;
  reasoning: boolean;
}

export interface UploadedAttachment {
  id: string;
  name: string;
  kind: 'image' | 'file';
  previewUrl?: string;
}

interface TaskComposerProps {
  prompt: string;
  onPromptChange: (val: string) => void;
  runMode: 'autonomous' | 'plan_only';
  onRunModeChange: (mode: 'autonomous' | 'plan_only') => void;
  permissionMode: PermissionMode;
  onPermissionModeChange: (mode: PermissionMode) => void;
  selectedRole: AgentRole;
  onRoleChange: (role: AgentRole) => void;
  selectedModelOverride: string;
  onModelOverrideChange: (modelId: string) => void;
  activeAutoModelLabel?: string;
  reasoningEffort: ReasoningEffort;
  onReasoningEffortChange: (effort: ReasoningEffort) => void;
  environment: ExecutionEnvironment;
  onEnvironmentChange: (env: ExecutionEnvironment) => void;
  availableModels: ComposerModelOption[];
  workspaceFiles: WorkspaceFileEntry[];
  attachedFiles: string[];
  onAttachFile: (relPath: string) => void;
  onRemoveAttachedFile: (relPath: string) => void;
  isRunning: boolean;
  submitting: boolean;
  onSubmit: (e: React.FormEvent) => void;
  onCancelRun?: () => void;
  onSlashAction?: (action: SlashCommandDef['action']) => void;
  onOpenFreeFinder?: () => void;
  onNotify?: (msg: string, tone?: 'info' | 'error' | 'success') => void;
  variant?: 'hero' | 'docked';
}

const COMPOSER_ROLES: Array<{ id: AgentRole; label: string; desc: string }> = [
  { id: 'orchestrator', label: 'Orchestrator', desc: 'Plans, delegates & executes end-to-end' },
  { id: 'developer', label: 'Developer', desc: 'Focused feature & refactor implementation' },
  { id: 'debugger', label: 'Debugger', desc: 'Root-cause diagnosis & verification' },
  { id: 'planner', label: 'Planner', desc: 'Architecture & step-by-step plans' },
  { id: 'code_reviewer', label: 'Code Reviewer', desc: 'Diff audit & regression detection' },
  { id: 'security_reviewer', label: 'Security Reviewer', desc: 'Threat & boundary inspection' },
  { id: 'tester', label: 'Tester', desc: 'Unit, integration & UI verification' },
];

const ENVIRONMENTS: Array<{
  id: ExecutionEnvironment;
  label: string;
  icon: React.ComponentType<{ className?: string }>;
}> = [
  { id: 'local', label: 'Local', icon: HardDrive },
  { id: 'worktree', label: 'Worktree', icon: GitBranch },
  { id: 'cloud', label: 'Cloud', icon: Cloud },
  { id: 'ssh', label: 'SSH', icon: Server },
];

const REASONING_LEVELS: Array<{ id: ReasoningEffort; label: string }> = [
  { id: 'auto', label: 'Auto' },
  { id: 'low', label: 'Low' },
  { id: 'medium', label: 'Medium' },
  { id: 'high', label: 'High' },
];

const PERMISSION_MODES: Array<{ id: PermissionMode; label: string; desc: string }> = [
  { id: 'default', label: 'Default', desc: 'Search, read & write run; terminal asks' },
  { id: 'auto', label: 'Auto', desc: 'Routine actions run; risky & blocked stay guarded' },
  { id: 'turbo', label: 'Turbo', desc: 'Every tool & command executes directly' },
];

type PopoverKind = 'attach' | 'config' | 'permission' | null;

export const TaskComposer: React.FC<TaskComposerProps> = ({
  prompt,
  onPromptChange,
  runMode,
  onRunModeChange,
  permissionMode,
  onPermissionModeChange,
  selectedRole,
  onRoleChange,
  selectedModelOverride,
  onModelOverrideChange,
  activeAutoModelLabel,
  reasoningEffort,
  onReasoningEffortChange,
  environment,
  onEnvironmentChange,
  availableModels,
  workspaceFiles,
  attachedFiles,
  onAttachFile,
  onRemoveAttachedFile,
  isRunning,
  submitting,
  onSubmit,
  onCancelRun,
  onSlashAction,
  onOpenFreeFinder,
  onNotify,
  variant = 'docked',
}) => {
  const [openPopover, setOpenPopover] = useState<PopoverKind>(null);
  const [popoverPos, setPopoverPos] = useState<FloatingPopoverPosition | null>(null);
  const [providerFilter, setProviderFilter] = useState<string>('all');
  const [uploadedItems, setUploadedItems] = useState<UploadedAttachment[]>([]);
  const [listening, setListening] = useState(false);
  const [transcribing, setTranscribing] = useState(false);
  const [voiceBars, setVoiceBars] = useState<[number, number, number]>([0.25, 0.4, 0.25]);

  const containerRef = useRef<HTMLDivElement>(null);
  const popoverZoneRef = useRef<HTMLDivElement>(null);
  const popoverPanelRef = useRef<HTMLDivElement>(null);
  const attachBtnRef = useRef<HTMLDivElement>(null);
  const configBtnRef = useRef<HTMLButtonElement>(null);
  const permissionBtnRef = useRef<HTMLButtonElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const recorderCleanupRef = useRef<(() => Promise<void>) | null>(null);
  const promptRef = useRef(prompt);
  promptRef.current = prompt;

  const updatePopoverPosition = useCallback((kind: PopoverKind) => {
    if (!kind || typeof window === 'undefined') {
      setPopoverPos(null);
      return;
    }
    const triggerEl =
      kind === 'config'
        ? configBtnRef.current
        : kind === 'permission'
          ? permissionBtnRef.current
          : attachBtnRef.current;
    if (!triggerEl) return;
    const rect = triggerEl.getBoundingClientRect();
    setPopoverPos(
      computeFloatingPopoverPosition({
        triggerRect: {
          top: rect.top,
          bottom: rect.bottom,
          left: rect.left,
          right: rect.right,
          width: rect.width,
          height: rect.height,
        },
        viewportWidth: window.innerWidth,
        viewportHeight: window.innerHeight,
        preferredWidth: kind === 'config' ? 360 : kind === 'permission' ? 276 : 256,
        preferredHeight: kind === 'config' ? 468 : kind === 'permission' ? 190 : 280,
        gap: 8,
        margin: 10,
      })
    );
  }, []);

  useLayoutEffect(() => {
    if (!openPopover) {
      setPopoverPos(null);
      return;
    }
    updatePopoverPosition(openPopover);
    const handleReposition = () => updatePopoverPosition(openPopover);
    window.addEventListener('resize', handleReposition);
    window.addEventListener('scroll', handleReposition, true);
    return () => {
      window.removeEventListener('resize', handleReposition);
      window.removeEventListener('scroll', handleReposition, true);
    };
  }, [openPopover, updatePopoverPosition]);

  useEffect(() => {
    const onPointerDown = (e: MouseEvent) => {
      const target = e.target as Node | null;
      if (!target) return;
      const inTriggerZone = Boolean(popoverZoneRef.current?.contains(target));
      const inPortalPanel = Boolean(popoverPanelRef.current?.contains(target));
      if (!inTriggerZone && !inPortalPanel) {
        setOpenPopover(null);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpenPopover(null);
    };
    document.addEventListener('mousedown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('mousedown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, []);

  // Auto-grow textarea height smoothly
  useEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = 'auto';
    const maxH = variant === 'hero' ? 220 : 168;
    const minH = variant === 'hero' ? 76 : 46;
    el.style.height = `${Math.max(minH, Math.min(el.scrollHeight, maxH))}px`;
  }, [prompt, variant]);

  // Slash command & @ file mention autocomplete
  const slashMatches = useMemo(() => matchSlashCommands(prompt), [prompt]);
  const mentionToken = useMemo(() => extractMentionToken(prompt), [prompt]);

  const mentionMatches = useMemo(() => {
    if (mentionToken === null) return [];
    const needle = mentionToken.toLowerCase();
    return workspaceFiles
      .filter((f) => f.type === 'file' && f.path.toLowerCase().includes(needle))
      .slice(0, 8);
  }, [mentionToken, workspaceFiles]);

  // Unique provider names for provider filtering inside Run Configuration
  const providerNames = useMemo(() => {
    const set = new Set<string>();
    for (const m of availableModels) set.add(m.providerName);
    return Array.from(set);
  }, [availableModels]);

  const filteredModels = useMemo(() => {
    if (providerFilter === 'all') return availableModels;
    return availableModels.filter((m) => m.providerName === providerFilter);
  }, [availableModels, providerFilter]);

  const selectedModelObj = useMemo(
    () => availableModels.find((m) => m.id === selectedModelOverride) ?? null,
    [availableModels, selectedModelOverride]
  );

  // Show reasoning effort controls when the selected model (or any ready auto model) supports reasoning
  const supportsReasoning = useMemo(() => {
    if (selectedModelObj) return selectedModelObj.reasoning;
    return availableModels.some((m) => m.ready && m.reasoning);
  }, [selectedModelObj, availableModels]);

  const runConfigSummary = useMemo(() => {
    const rawModelLabel = selectedModelObj
      ? selectedModelObj.label
      : activeAutoModelLabel || 'Auto';
    return formatRunConfigSummary({
      modelLabel: rawModelLabel,
      environment,
      runMode,
      role: selectedRole,
    });
  }, [selectedModelObj, activeAutoModelLabel, environment, runMode, selectedRole]);

  useEffect(() => {
    return () => {
      void recorderCleanupRef.current?.();
    };
  }, []);

  const encodeMono16kWavBase64 = async (chunks: Float32Array[], inputSampleRate: number): Promise<string> => {
    let totalLen = 0;
    for (const c of chunks) totalLen += c.length;
    const merged = new Float32Array(totalLen);
    let offset = 0;
    for (const c of chunks) {
      merged.set(c, offset);
      offset += c.length;
    }

    const targetRate = 16000;
    let resampled: Float32Array;
    if (inputSampleRate === targetRate || merged.length === 0) {
      resampled = merged;
    } else if (typeof OfflineAudioContext !== 'undefined') {
      try {
        const targetLen = Math.max(1, Math.round((merged.length * targetRate) / inputSampleRate));
        const offline = new OfflineAudioContext(1, targetLen, targetRate);
        const buffer = offline.createBuffer(1, merged.length, inputSampleRate);
        buffer.copyToChannel(merged, 0);
        const src = offline.createBufferSource();
        src.buffer = buffer;
        src.connect(offline.destination);
        src.start(0);
        const rendered = await offline.startRendering();
        resampled = rendered.getChannelData(0);
      } catch {
        const outLen = Math.max(1, Math.round((merged.length * targetRate) / inputSampleRate));
        resampled = new Float32Array(outLen);
        const ratio = (merged.length - 1) / Math.max(1, outLen - 1);
        for (let i = 0; i < outLen; i += 1) {
          const idx = i * ratio;
          const lo = Math.floor(idx);
          const hi = Math.min(merged.length - 1, lo + 1);
          const frac = idx - lo;
          resampled[i] = merged[lo] * (1 - frac) + merged[hi] * frac;
        }
      }
    } else {
      const outLen = Math.max(1, Math.round((merged.length * targetRate) / inputSampleRate));
      resampled = new Float32Array(outLen);
      const ratio = (merged.length - 1) / Math.max(1, outLen - 1);
      for (let i = 0; i < outLen; i += 1) {
        const idx = i * ratio;
        const lo = Math.floor(idx);
        const hi = Math.min(merged.length - 1, lo + 1);
        const frac = idx - lo;
        resampled[i] = merged[lo] * (1 - frac) + merged[hi] * frac;
      }
    }

    const pcm = new Int16Array(resampled.length);
    for (let i = 0; i < resampled.length; i += 1) {
      const clamped = Math.max(-1, Math.min(1, resampled[i]));
      pcm[i] = clamped < 0 ? clamped * 0x8000 : clamped * 0x7fff;
    }

    const byteLen = pcm.length * 2;
    const wav = new ArrayBuffer(44 + byteLen);
    const view = new DataView(wav);
    const writeStr = (pos: number, s: string) => {
      for (let i = 0; i < s.length; i += 1) view.setUint8(pos + i, s.charCodeAt(i));
    };
    writeStr(0, 'RIFF');
    view.setUint32(4, 36 + byteLen, true);
    writeStr(8, 'WAVE');
    writeStr(12, 'fmt ');
    view.setUint32(16, 16, true);
    view.setUint16(20, 1, true);
    view.setUint16(22, 1, true);
    view.setUint32(24, targetRate, true);
    view.setUint32(28, targetRate * 2, true);
    view.setUint16(32, 2, true);
    view.setUint16(34, 16, true);
    writeStr(36, 'data');
    view.setUint32(40, byteLen, true);
    new Int16Array(wav, 44).set(pcm);

    const bytes = new Uint8Array(wav);
    let bin = '';
    for (let i = 0; i < bytes.length; i += 8192) {
      bin += String.fromCharCode(...bytes.subarray(i, i + 8192));
    }
    return btoa(bin);
  };

  const toggleVoiceInput = async () => {
    if (transcribing) return;

    if (listening) {
      await recorderCleanupRef.current?.();
      return;
    }

    if (!navigator.mediaDevices?.getUserMedia) {
      onNotify?.('Microphone access is unavailable in this browser context.', 'error');
      return;
    }

    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
      });
      const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      const audioCtx = new AudioCtx();
      const source = audioCtx.createMediaStreamSource(stream);
      const processor = audioCtx.createScriptProcessor(4096, 1, 1);
      const zeroGain = audioCtx.createGain();
      zeroGain.gain.value = 0;

      const chunks: Float32Array[] = [];
      const basePrompt = promptRef.current.trimEnd();
      const hardwareRate = audioCtx.sampleRate || 16000;
      let stopped = false;
      let lastMeterAt = 0;
      let liveSpeechProducedText = false;

      const applyTranscriptToBox = (spoken: string) => {
        const clean = spoken.trim();
        if (!clean) return;
        onPromptChange(basePrompt ? `${basePrompt} ${clean}` : clean);
      };

      // 1. Start instant word-by-word browser SpeechRecognition when available (zero-lag live words)
      const SpeechRec =
        (window as unknown as { SpeechRecognition?: new () => unknown; webkitSpeechRecognition?: new () => unknown })
          .SpeechRecognition ??
        (window as unknown as { webkitSpeechRecognition?: new () => unknown }).webkitSpeechRecognition;

      interface SpeechRecLike {
        continuous: boolean;
        interimResults: boolean;
        lang: string;
        onresult: (e: { results: ArrayLike<{ isFinal?: boolean; 0?: { transcript?: string } }> }) => void;
        onerror: () => void;
        start: () => void;
        stop: () => void;
      }

      let recognition: SpeechRecLike | null = null;

      if (SpeechRec) {
        try {
          recognition = new SpeechRec() as SpeechRecLike;
          recognition.continuous = true;
          recognition.interimResults = true;
          recognition.lang = navigator.language || 'en-US';
          recognition.onresult = (e) => {
            if (stopped) return;
            const combined = Array.from(e.results)
              .map((r) => r[0]?.transcript ?? '')
              .join(' ')
              .replace(/\s+/g, ' ')
              .trim();
            if (combined) {
              liveSpeechProducedText = true;
              applyTranscriptToBox(combined);
            }
          };
          recognition.onerror = () => {
            // Silently allow offline Whisper Base.en fallback on stop
          };
          recognition.start();
        } catch {
          recognition = null;
        }
      }

      // 2. Record clean audio in parallel for waveform animation + offline Whisper fallback
      processor.onaudioprocess = (ev) => {
        if (stopped) return;
        const input = ev.inputBuffer.getChannelData(0);
        chunks.push(new Float32Array(input));

        const now = Date.now();
        if (now - lastMeterAt >= 80) {
          lastMeterAt = now;
          let sum = 0;
          for (let i = 0; i < input.length; i += 8) {
            sum += input[i] * input[i];
          }
          const rms = Math.sqrt(sum / Math.max(1, Math.ceil(input.length / 8)));
          const amp = Math.min(1, Math.max(0.18, rms * 14));
          setVoiceBars([
            Math.max(0.2, Math.min(1, amp * 0.78)),
            Math.max(0.32, Math.min(1, amp * 1.12)),
            Math.max(0.2, Math.min(1, amp * 0.85)),
          ]);
        }
      };

      source.connect(processor);
      processor.connect(zeroGain);
      zeroGain.connect(audioCtx.destination);

      recorderCleanupRef.current = async () => {
        if (stopped) return;
        stopped = true;
        recorderCleanupRef.current = null;
        setListening(false);
        setVoiceBars([0.25, 0.4, 0.25]);
        try {
          try {
            recognition?.stop();
          } catch {
            // ignore
          }
          processor.disconnect();
          source.disconnect();
          zeroGain.disconnect();
          stream.getTracks().forEach((t) => t.stop());
          await audioCtx.close().catch(() => {});

          // If instant live SpeechRecognition already captured text, finish immediately (0ms delay).
          // Otherwise run Whisper Base.en over the crystal-clear OfflineAudioContext-resampled audio.
          if (liveSpeechProducedText || chunks.length === 0) return;

          setTranscribing(true);
          const b64 = await encodeMono16kWavBase64(chunks, hardwareRate);
          const res = await api.transcribeAudio(b64);
          if (res.text) {
            applyTranscriptToBox(res.text);
          } else if (promptRef.current.trimEnd() === basePrompt) {
            onNotify?.('No speech detected. Please try speaking closer to the mic.', 'info');
          }
        } catch (err) {
          onNotify?.(err instanceof Error ? err.message : 'Speech-to-text transcription failed.', 'error');
        } finally {
          setTranscribing(false);
        }
      };

      setListening(true);
    } catch (err) {
      setListening(false);
      const msg = err instanceof Error ? err.message : 'Microphone permission denied.';
      onNotify?.(`Microphone error: ${msg}`, 'error');
    }
  };

  const handleFileUpload = (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = e.target.files;
    if (!files || files.length === 0) return;
    Array.from(files).forEach((file) => {
      const isImage = file.type.startsWith('image/');
      const id = `${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
      if (isImage) {
        const reader = new FileReader();
        reader.onload = () => {
          setUploadedItems((prev) => [
            ...prev,
            { id, name: file.name, kind: 'image', previewUrl: String(reader.result ?? '') },
          ]);
        };
        reader.readAsDataURL(file);
      } else {
        setUploadedItems((prev) => [...prev, { id, name: file.name, kind: 'file' }]);
      }
    });
    setOpenPopover(null);
    e.target.value = '';
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      if (slashMatches.length > 0 && prompt.trimStart().startsWith('/')) {
        e.preventDefault();
        const first = slashMatches[0];
        onPromptChange('');
        onSlashAction?.(first.action);
        return;
      }
      if (mentionMatches.length > 0 && mentionToken !== null) {
        e.preventDefault();
        const file = mentionMatches[0];
        onPromptChange(replaceTrailingMention(prompt, file.path));
        onAttachFile(file.path);
        return;
      }
      if (prompt.trim() && !submitting) {
        e.preventDefault();
        onSubmit(e as unknown as React.FormEvent);
      }
    }
  };

  const hasAttachments = attachedFiles.length > 0 || uploadedItems.length > 0;
  const selectableFiles = workspaceFiles.filter((f) => f.type === 'file').slice(0, 12);

  return (
    <div ref={containerRef} className="relative w-full">
      {/* Live / Slash Command Autocomplete */}
      {slashMatches.length > 0 && (
        <div
          className="absolute bottom-full left-0 z-30 mb-2 w-full max-w-md overflow-hidden rounded-[var(--sx-radius-md)] border border-[var(--sx-border-strong)] bg-[var(--sx-panel)] py-1"
          style={{ boxShadow: 'var(--sx-shadow-floating)' }}
        >
          <div className="px-3 py-1 text-[10.5px] font-medium text-[var(--sx-text-muted)]">Actions</div>
          {slashMatches.map((cmd) => (
            <button
              key={cmd.command}
              type="button"
              onClick={() => {
                onPromptChange('');
                onSlashAction?.(cmd.action);
              }}
              className="flex w-full items-center justify-between gap-3 px-3 py-1.5 text-left text-[12px] hover:bg-[var(--sx-hover)]"
            >
              <span className="font-mono text-[var(--sx-text-primary)]">{cmd.command}</span>
              <span className="truncate text-[var(--sx-text-muted)]">{cmd.description}</span>
            </button>
          ))}
        </div>
      )}

      {/* Live @ File Mention Autocomplete */}
      {mentionMatches.length > 0 && slashMatches.length === 0 && (
        <div
          className="absolute bottom-full left-0 z-30 mb-2 w-full max-w-md overflow-hidden rounded-[var(--sx-radius-md)] border border-[var(--sx-border-strong)] bg-[var(--sx-panel)] py-1"
          style={{ boxShadow: 'var(--sx-shadow-floating)' }}
        >
          <div className="px-3 py-1 text-[10.5px] font-medium text-[var(--sx-text-muted)]">Attach workspace file</div>
          {mentionMatches.map((f) => (
            <button
              key={f.path}
              type="button"
              onClick={() => {
                onPromptChange(replaceTrailingMention(prompt, f.path));
                onAttachFile(f.path);
                textareaRef.current?.focus();
              }}
              className="flex w-full items-center gap-2 px-3 py-1.5 text-left font-mono text-[12px] text-[var(--sx-text-secondary)] hover:bg-[var(--sx-hover)] hover:text-[var(--sx-text-primary)]"
            >
              <FileCode2 className="h-3.5 w-3.5 shrink-0 text-[var(--sx-text-muted)]" aria-hidden="true" />
              <span className="truncate">{f.path}</span>
            </button>
          ))}
        </div>
      )}

      {/* Unified Floating Composer Surface */}
      <form
        onSubmit={onSubmit}
        className="rounded-[var(--sx-radius-xl)] border border-[var(--sx-border-strong)] bg-[var(--sx-composer)] transition-colors focus-within:border-[var(--sx-text-muted)]"
        style={{ boxShadow: variant === 'hero' ? 'var(--sx-shadow-composer)' : 'none' }}
      >
        {/* Attached Files / Images Strip (Progressive Disclosure — only shown when attachments exist) */}
        {hasAttachments && (
          <div className="flex flex-wrap items-center gap-1.5 border-b border-[var(--sx-border-subtle)] px-3.5 pt-2.5 pb-2">
            {attachedFiles.map((relPath) => (
              <span
                key={relPath}
                className="inline-flex items-center gap-1.5 rounded-[var(--sx-radius-sm)] border border-[var(--sx-border-subtle)] bg-[var(--sx-surface)] px-2 py-0.5 font-mono text-[11px] text-[var(--sx-text-secondary)]"
              >
                <FileCode2 className="h-3 w-3 text-[var(--sx-text-muted)]" aria-hidden="true" />
                <span className="max-w-[180px] truncate">{relPath}</span>
                <button
                  type="button"
                  onClick={() => onRemoveAttachedFile(relPath)}
                  aria-label={`Remove ${relPath}`}
                  className="text-[var(--sx-text-muted)] hover:text-[var(--sx-text-primary)]"
                >
                  <X className="h-3 w-3" aria-hidden="true" />
                </button>
              </span>
            ))}
            {uploadedItems.map((item) => (
              <span
                key={item.id}
                className="inline-flex items-center gap-1.5 rounded-[var(--sx-radius-sm)] border border-[var(--sx-border-subtle)] bg-[var(--sx-surface)] px-2 py-0.5 text-[11px] text-[var(--sx-text-secondary)]"
              >
                {item.kind === 'image' && item.previewUrl ? (
                  <img src={item.previewUrl} alt="" className="h-4 w-4 rounded object-cover" />
                ) : (
                  <ImageIcon className="h-3 w-3 text-[var(--sx-text-muted)]" aria-hidden="true" />
                )}
                <span className="max-w-[160px] truncate">{item.name}</span>
                <button
                  type="button"
                  onClick={() => setUploadedItems((prev) => prev.filter((u) => u.id !== item.id))}
                  aria-label={`Remove ${item.name}`}
                  className="text-[var(--sx-text-muted)] hover:text-[var(--sx-text-primary)]"
                >
                  <X className="h-3 w-3" aria-hidden="true" />
                </button>
              </span>
            ))}
          </div>
        )}

        {/* Dominant Prompt Input */}
        <div className="px-4 pt-3.5 pb-2">
          <label htmlFor={`composer-input-${variant}`} className="sr-only">
            Ask ShreyX Code to build, inspect, or review
          </label>
          <textarea
            ref={textareaRef}
            id={`composer-input-${variant}`}
            rows={variant === 'hero' ? 3 : 2}
            value={prompt}
            onChange={(e) => onPromptChange(e.target.value)}
            onKeyDown={handleKeyDown}
            placeholder="Describe a task, @ to reference files, / for actions..."
            className="w-full resize-none bg-transparent text-[14px] leading-[1.6] text-[var(--sx-text-primary)] placeholder:text-[var(--sx-text-muted)] focus:outline-none"
          />
        </div>

        {/* Unified Composer Toolbar: Attach + Single Run Config Summary | Voice + Primary Run Task */}
        <div className="relative flex items-center justify-between gap-2 px-3 pb-2.5 pt-0.5">
          {/* Left: Context Attachment + Unified Run Configuration */}
          <div ref={popoverZoneRef} className="flex min-w-0 items-center gap-1">
            {/* 1. Attach / Context Trigger */}
            <div ref={attachBtnRef} className="relative">
              <Button
                variant="icon"
                size="sm"
                title="Add file or image context"
                aria-label="Add attachment or workspace context"
                aria-expanded={openPopover === 'attach'}
                onClick={() => setOpenPopover((cur) => (cur === 'attach' ? null : 'attach'))}
              >
                <Plus className="h-4 w-4" aria-hidden="true" />
              </Button>

              {openPopover === 'attach' &&
                popoverPos &&
                typeof document !== 'undefined' &&
                createPortal(
                  <div
                    ref={popoverPanelRef}
                    role="dialog"
                    aria-label="Attach workspace context"
                    className="fixed z-50 flex flex-col overflow-hidden rounded-[var(--sx-radius-md)] border border-[var(--sx-border-strong)] bg-[var(--sx-panel)] py-1.5"
                    style={{
                      left: popoverPos.left,
                      width: popoverPos.width,
                      maxHeight: popoverPos.maxHeight,
                      top: popoverPos.top,
                      bottom: popoverPos.bottom,
                      boxShadow: 'var(--sx-shadow-floating)',
                    }}
                  >
                    <button
                      type="button"
                      onClick={() => fileInputRef.current?.click()}
                      className="flex shrink-0 w-full items-center gap-2 px-3 py-1.5 text-left text-[12px] text-[var(--sx-text-primary)] hover:bg-[var(--sx-hover)]"
                    >
                      <ImageIcon className="h-3.5 w-3.5 text-[var(--sx-text-muted)]" aria-hidden="true" />
                      Upload file or image...
                    </button>

                    {selectableFiles.length > 0 && (
                      <div className="mt-1 flex min-h-0 flex-1 flex-col border-t border-[var(--sx-border-subtle)] pt-1">
                        <div className="shrink-0 px-3 py-1 text-[10.5px] font-medium text-[var(--sx-text-muted)]">
                          Workspace files
                        </div>
                        <div className="min-h-0 flex-1 overflow-y-auto">
                          {selectableFiles.map((f) => {
                            const attached = attachedFiles.includes(f.path);
                            return (
                              <button
                                key={f.path}
                                type="button"
                                onClick={() => {
                                  if (attached) onRemoveAttachedFile(f.path);
                                  else onAttachFile(f.path);
                                  setOpenPopover(null);
                                }}
                                className="flex w-full items-center justify-between gap-2 px-3 py-1.5 text-left font-mono text-[11.5px] text-[var(--sx-text-secondary)] hover:bg-[var(--sx-hover)] hover:text-[var(--sx-text-primary)]"
                              >
                                <span className="truncate">{f.path}</span>
                                {attached && <Check className="h-3 w-3 shrink-0 text-[var(--sx-text-primary)]" />}
                              </button>
                            );
                          })}
                        </div>
                      </div>
                    )}
                  </div>,
                  document.body
                )}
              <input
                ref={fileInputRef}
                type="file"
                multiple
                className="hidden"
                onChange={handleFileUpload}
              />
            </div>

            {/* 2. Single Unified Run Configuration Summary Trigger */}
            <div className="min-w-0">
              <button
                ref={configBtnRef}
                type="button"
                aria-label={`Run configuration: ${runConfigSummary}`}
                aria-expanded={openPopover === 'config'}
                aria-haspopup="dialog"
                onClick={() => setOpenPopover((cur) => (cur === 'config' ? null : 'config'))}
                className={`inline-flex h-7 max-w-full items-center gap-1.5 rounded-[var(--sx-radius-sm)] px-2 text-[12px] transition-colors ${
                  openPopover === 'config'
                    ? 'bg-[var(--sx-hover)] text-[var(--sx-text-primary)]'
                    : 'text-[var(--sx-text-secondary)] hover:bg-[var(--sx-hover)] hover:text-[var(--sx-text-primary)]'
                }`}
              >
                <SlidersHorizontal className="h-3.5 w-3.5 shrink-0 text-[var(--sx-text-muted)]" aria-hidden="true" />
                <span className="truncate">{runConfigSummary}</span>
                <ChevronDown className="h-3 w-3 shrink-0 text-[var(--sx-text-muted)]" aria-hidden="true" />
              </button>

              {/* Unified Run Configuration Popover (viewport-aware portal so short windows never clip) */}
              {openPopover === 'config' &&
                popoverPos &&
                typeof document !== 'undefined' &&
                createPortal(
                  <div
                    ref={popoverPanelRef}
                    role="dialog"
                    aria-label="Run configuration"
                    data-popover-placement={popoverPos.placement}
                    className="fixed z-50 flex flex-col overflow-hidden rounded-[var(--sx-radius-lg)] border border-[var(--sx-border-strong)] bg-[var(--sx-panel)]"
                    style={{
                      left: popoverPos.left,
                      width: popoverPos.width,
                      maxHeight: popoverPos.maxHeight,
                      top: popoverPos.top,
                      bottom: popoverPos.bottom,
                      boxShadow: 'var(--sx-shadow-floating)',
                    }}
                  >
                    <div className="flex shrink-0 items-center justify-between border-b border-[var(--sx-border-subtle)] px-3.5 py-2.5">
                      <span className="text-[12px] font-medium text-[var(--sx-text-primary)]">Run configuration</span>
                      <span className="font-mono text-[10.5px] text-[var(--sx-text-muted)]">
                        {selectedRole.replace('_', ' ')}
                      </span>
                    </div>

                    <div className="min-h-0 flex-1 space-y-4 overflow-y-auto p-3.5">
                    {/* Model & Provider Selection */}
                    <div className="space-y-2">
                      <div className="flex items-center justify-between gap-2">
                        <label
                          htmlFor={`cfg-model-${variant}`}
                          className="text-[11px] font-medium text-[var(--sx-text-muted)]"
                        >
                          Model &amp; provider
                        </label>
                        {providerNames.length > 1 && (
                          <select
                            aria-label="Filter by provider"
                            value={providerFilter}
                            onChange={(e) => setProviderFilter(e.target.value)}
                            className="rounded border border-[var(--sx-border-subtle)] bg-[var(--sx-surface)] px-1.5 py-0.5 text-[11px] text-[var(--sx-text-secondary)] focus:outline-none"
                          >
                            <option value="all">All providers</option>
                            {providerNames.map((pn) => (
                              <option key={pn} value={pn}>
                                {pn}
                              </option>
                            ))}
                          </select>
                        )}
                      </div>

                      <select
                        id={`cfg-model-${variant}`}
                        value={selectedModelOverride}
                        onChange={(e) => onModelOverrideChange(e.target.value)}
                        className="h-8 w-full rounded-[var(--sx-radius-sm)] border border-[var(--sx-border-subtle)] bg-[var(--sx-surface)] px-2.5 text-[12px] text-[var(--sx-text-primary)] focus:border-[var(--sx-border-strong)] focus:outline-none"
                      >
                        <option value="">
                          Auto ({activeAutoModelLabel || 'routing policy'})
                        </option>
                        {filteredModels.map((m) => (
                          <option key={m.id} value={m.id}>
                            {m.label} · {m.providerName} ({m.locality})
                          </option>
                        ))}
                      </select>

                      {onOpenFreeFinder && (
                        <button
                          type="button"
                          onClick={() => {
                            setOpenPopover(null);
                            onOpenFreeFinder();
                          }}
                          className="flex h-8 w-full items-center justify-between gap-2 rounded-[var(--sx-radius-sm)] border border-[var(--sx-border-subtle)] bg-[var(--sx-raised)] px-2.5 text-[12px] font-medium text-[var(--sx-text-primary)] transition-colors hover:border-[var(--sx-accent)]/60 hover:bg-[var(--sx-hover)]"
                        >
                          <span className="inline-flex items-center gap-1.5">
                            <Sparkles className="h-3.5 w-3.5 text-[var(--sx-accent)]" aria-hidden="true" />
                            <span>Find Free Models</span>
                          </span>
                          <span className="font-mono text-[10.5px] text-[var(--sx-text-muted)]">$0 tiers</span>
                        </button>
                      )}
                    </div>

                    {/* Execution Environment */}
                    <div className="space-y-1.5">
                      <div className="text-[11px] font-medium text-[var(--sx-text-muted)]">
                        Execution environment
                      </div>
                      <div className="grid grid-cols-4 gap-1 rounded-[var(--sx-radius-sm)] border border-[var(--sx-border-subtle)] bg-[var(--sx-sidebar)] p-0.5">
                        {ENVIRONMENTS.map((env) => {
                          const Icon = env.icon;
                          const active = environment === env.id;
                          return (
                            <button
                              key={env.id}
                              type="button"
                              onClick={() => onEnvironmentChange(env.id)}
                              className={`inline-flex h-7 items-center justify-center gap-1 rounded-[5px] text-[11.5px] transition-colors ${
                                active
                                  ? 'bg-[var(--sx-surface)] font-medium text-[var(--sx-text-primary)]'
                                  : 'text-[var(--sx-text-muted)] hover:text-[var(--sx-text-primary)]'
                              }`}
                            >
                              <Icon className="h-3 w-3 shrink-0" aria-hidden="true" />
                              <span>{env.label}</span>
                            </button>
                          );
                        })}
                      </div>
                    </div>

                    {/* Execution Mode */}
                    <div className="space-y-1.5">
                      <div className="text-[11px] font-medium text-[var(--sx-text-muted)]">Execution mode</div>
                      <div className="grid grid-cols-2 gap-1 rounded-[var(--sx-radius-sm)] border border-[var(--sx-border-subtle)] bg-[var(--sx-sidebar)] p-0.5">
                        {(
                          [
                            { id: 'autonomous', label: 'Autonomous' },
                            { id: 'plan_only', label: 'Plan First' },
                          ] as const
                        ).map((m) => {
                          const active = runMode === m.id;
                          return (
                            <button
                              key={m.id}
                              type="button"
                              onClick={() => onRunModeChange(m.id)}
                              className={`h-7 rounded-[5px] text-[11.5px] transition-colors ${
                                active
                                  ? 'bg-[var(--sx-surface)] font-medium text-[var(--sx-text-primary)]'
                                  : 'text-[var(--sx-text-muted)] hover:text-[var(--sx-text-primary)]'
                              }`}
                            >
                              {m.label}
                            </button>
                          );
                        })}
                      </div>
                    </div>

                    {/* Agent Orchestration Role */}
                    <div className="space-y-1.5">
                      <label
                        htmlFor={`cfg-role-${variant}`}
                        className="block text-[11px] font-medium text-[var(--sx-text-muted)]"
                      >
                        Agent orchestration
                      </label>
                      <select
                        id={`cfg-role-${variant}`}
                        value={selectedRole}
                        onChange={(e) => onRoleChange(e.target.value as AgentRole)}
                        className="h-8 w-full rounded-[var(--sx-radius-sm)] border border-[var(--sx-border-subtle)] bg-[var(--sx-surface)] px-2.5 text-[12px] text-[var(--sx-text-primary)] focus:border-[var(--sx-border-strong)] focus:outline-none"
                      >
                        {COMPOSER_ROLES.map((r) => (
                          <option key={r.id} value={r.id}>
                            {r.label} — {r.desc}
                          </option>
                        ))}
                      </select>
                    </div>

                    {/* Reasoning Effort (shown only when supported) */}
                    {supportsReasoning && (
                      <div className="space-y-1.5">
                        <div className="text-[11px] font-medium text-[var(--sx-text-muted)]">Reasoning effort</div>
                        <div className="grid grid-cols-4 gap-1 rounded-[var(--sx-radius-sm)] border border-[var(--sx-border-subtle)] bg-[var(--sx-sidebar)] p-0.5">
                          {REASONING_LEVELS.map((lvl) => {
                            const active = reasoningEffort === lvl.id;
                            return (
                              <button
                                key={lvl.id}
                                type="button"
                                onClick={() => onReasoningEffortChange(lvl.id)}
                                className={`h-7 rounded-[5px] text-[11.5px] transition-colors ${
                                  active
                                    ? 'bg-[var(--sx-surface)] font-medium text-[var(--sx-text-primary)]'
                                    : 'text-[var(--sx-text-muted)] hover:text-[var(--sx-text-primary)]'
                                }`}
                              >
                                {lvl.label}
                              </button>
                            );
                          })}
                        </div>
                      </div>
                    )}
                  </div>
                  </div>,
                  document.body
                )}
            </div>

            {/* 3. Permission Mode Dropdown (Default / Auto / Turbo) */}
            <div className="shrink-0">
              <button
                ref={permissionBtnRef}
                type="button"
                aria-label={`Permission mode: ${PERMISSION_MODES.find((m) => m.id === permissionMode)?.label ?? 'Auto'}`}
                aria-expanded={openPopover === 'permission'}
                aria-haspopup="listbox"
                onClick={() => setOpenPopover((cur) => (cur === 'permission' ? null : 'permission'))}
                className={`inline-flex h-7 items-center gap-1.5 rounded-[var(--sx-radius-sm)] px-2 text-[12px] transition-colors ${
                  openPopover === 'permission'
                    ? 'bg-[var(--sx-hover)] text-[var(--sx-text-primary)]'
                    : 'text-[var(--sx-text-secondary)] hover:bg-[var(--sx-hover)] hover:text-[var(--sx-text-primary)]'
                }`}
              >
                <Shield className="h-3.5 w-3.5 shrink-0 text-[var(--sx-text-muted)]" aria-hidden="true" />
                <span>{PERMISSION_MODES.find((m) => m.id === permissionMode)?.label ?? 'Auto'}</span>
                <ChevronDown className="h-3 w-3 shrink-0 text-[var(--sx-text-muted)]" aria-hidden="true" />
              </button>

              {openPopover === 'permission' &&
                popoverPos &&
                typeof document !== 'undefined' &&
                createPortal(
                  <div
                    ref={popoverPanelRef}
                    role="listbox"
                    aria-label="Permission mode"
                    data-popover-placement={popoverPos.placement}
                    className="fixed z-50 flex flex-col overflow-hidden rounded-[var(--sx-radius-md)] border border-[var(--sx-border-strong)] bg-[var(--sx-panel)] py-1"
                    style={{
                      left: popoverPos.left,
                      width: popoverPos.width,
                      maxHeight: popoverPos.maxHeight,
                      top: popoverPos.top,
                      bottom: popoverPos.bottom,
                      boxShadow: 'var(--sx-shadow-floating)',
                    }}
                  >
                    {PERMISSION_MODES.map((m) => {
                      const active = permissionMode === m.id;
                      return (
                        <button
                          key={m.id}
                          type="button"
                          role="option"
                          aria-selected={active}
                          onClick={() => {
                            onPermissionModeChange(m.id);
                            setOpenPopover(null);
                          }}
                          className={`flex w-full items-start justify-between gap-2 px-3 py-2 text-left transition-colors ${
                            active
                              ? 'bg-[var(--sx-hover)] text-[var(--sx-text-primary)]'
                              : 'text-[var(--sx-text-secondary)] hover:bg-[var(--sx-hover)] hover:text-[var(--sx-text-primary)]'
                          }`}
                        >
                          <div className="min-w-0">
                            <div className="text-[12px] font-medium leading-tight text-[var(--sx-text-primary)]">
                              {m.label}
                            </div>
                            <div className="mt-0.5 text-[11px] leading-snug text-[var(--sx-text-muted)]">
                              {m.desc}
                            </div>
                          </div>
                          {active && (
                            <Check className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[var(--sx-text-primary)]" aria-hidden="true" />
                          )}
                        </button>
                      );
                    })}
                  </div>,
                  document.body
                )}
            </div>
          </div>

          {/* Right: Optional Voice + One Clear Primary Run Task CTA */}
          <div className="flex shrink-0 items-center gap-1.5">
            {listening ? (
              <button
                type="button"
                onClick={() => void toggleVoiceInput()}
                title="Listening — click to stop & finalize"
                aria-label="Stop voice dictation"
                className="relative inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-[var(--sx-danger)] text-white shadow-sm transition-transform hover:scale-105 active:scale-95"
              >
                <span className="inline-flex h-3.5 items-center gap-[2px]" aria-hidden="true">
                  {voiceBars.map((lvl, idx) => (
                    <span
                      key={idx}
                      className="w-[2px] rounded-full bg-white transition-all duration-75"
                      style={{ height: `${Math.round(4 + lvl * 10)}px` }}
                    />
                  ))}
                </span>
              </button>
            ) : (
              <Button
                variant="icon"
                size="sm"
                disabled={transcribing}
                onClick={() => void toggleVoiceInput()}
                title={transcribing ? 'Finalizing transcription...' : 'Voice dictation (Whisper Base.en)'}
                aria-label="Start voice dictation"
              >
                {transcribing ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin text-[var(--sx-accent)]" aria-hidden="true" />
                ) : (
                  <Mic className="h-3.5 w-3.5" aria-hidden="true" />
                )}
              </Button>
            )}

            {isRunning && onCancelRun ? (
              <Button variant="danger" size="sm" onClick={onCancelRun} aria-label="Stop running task">
                <Square className="h-3 w-3 fill-current" aria-hidden="true" />
                <span>Stop</span>
              </Button>
            ) : (
              <Button
                type="submit"
                variant="primary"
                size="sm"
                disabled={!prompt.trim() || submitting}
                aria-label="Run task"
              >
                <span className="hidden sm:inline">{submitting ? 'Running...' : 'Run task'}</span>
                <ArrowUp className="h-3.5 w-3.5" aria-hidden="true" />
              </Button>
            )}
          </div>
        </div>
      </form>
    </div>
  );
};
