import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowLeft,
  ArrowRight,
  Check,
  HelpCircle,
  Send,
} from 'lucide-react';
import type { QuestionAnswerItem, UserQuestionRequest } from '../core/types';
import { isRedundantOtherOption } from '../core/permissionScope';

interface WorkspaceQuestionDockProps {
  pendingQuestions: UserQuestionRequest[];
  onSubmitAnswers: (
    requestId: string,
    answers: QuestionAnswerItem[],
    options?: { skipped?: boolean }
  ) => Promise<void> | void;
}

interface QuestionDraft {
  selectedOptionIds: string[];
  customSelected: boolean;
  customText: string;
}

/**
 * Compact, minimal clarifying-question card anchored above the composer.
 * Strictly separated from permission approvals; supports single_select, multi_select,
 * short_text, long_text, config, and preference questions without duplicate "Other" options.
 */
export const WorkspaceQuestionDock: React.FC<WorkspaceQuestionDockProps> = ({
  pendingQuestions,
  onSubmitAnswers,
}) => {
  const activeRequest = pendingQuestions[0] ?? null;
  const [stepIndex, setStepIndex] = useState(0);
  const [drafts, setDrafts] = useState<Record<string, QuestionDraft>>({});
  const [submitting, setSubmitting] = useState(false);
  const customInputRef = useRef<HTMLInputElement>(null);
  const textAreaRef = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    setStepIndex(0);
    setDrafts({});
    setSubmitting(false);
  }, [activeRequest?.id]);

  // Defensive client-side deduplication so legacy persisted questions also never show duplicate "Other"
  const questions = useMemo(() => {
    if (!activeRequest) return [];
    return activeRequest.questions.map((q) => ({
      ...q,
      options: (q.options ?? []).filter((o) => !isRedundantOtherOption(o.label)),
    }));
  }, [activeRequest]);

  const totalSteps = questions.length;
  const currentQuestion = questions[Math.min(stepIndex, Math.max(0, totalSteps - 1))] ?? null;

  const getDraft = (questionId: string): QuestionDraft =>
    drafts[questionId] ?? { selectedOptionIds: [], customSelected: false, customText: '' };

  const isQuestionAnswered = (questionId: string): boolean => {
    const q = questions.find((item) => item.id === questionId);
    const d = getDraft(questionId);
    const isTextOnly =
      q?.questionType === 'short_text' ||
      q?.questionType === 'long_text' ||
      (q?.options.length ?? 0) === 0;
    if (isTextOnly) {
      return d.customText.trim().length > 0;
    }
    return d.selectedOptionIds.length > 0 || (d.customSelected && d.customText.trim().length > 0);
  };

  const answeredCount = useMemo(
    () => questions.filter((q) => isQuestionAnswered(q.id)).length,
    [questions, drafts]
  );

  if (!activeRequest || !currentQuestion) return null;

  const currentDraft = getDraft(currentQuestion.id);
  const isLastStep = stepIndex >= totalSteps - 1;
  const isTextOnly =
    currentQuestion.questionType === 'short_text' ||
    currentQuestion.questionType === 'long_text' ||
    currentQuestion.options.length === 0;
  const isLongText = currentQuestion.questionType === 'long_text';
  const isMulti =
    !isTextOnly && (currentQuestion.questionType === 'multi_select' || Boolean(currentQuestion.multiSelect));

  const updateCurrentDraft = (updater: (prev: QuestionDraft) => QuestionDraft) => {
    setDrafts((prev) => ({
      ...prev,
      [currentQuestion.id]: updater(getDraft(currentQuestion.id)),
    }));
  };

  const handleSelectOption = (optionId: string) => {
    updateCurrentDraft((prev) => {
      if (isMulti) {
        const exists = prev.selectedOptionIds.includes(optionId);
        return {
          ...prev,
          selectedOptionIds: exists
            ? prev.selectedOptionIds.filter((id) => id !== optionId)
            : [...prev.selectedOptionIds, optionId],
        };
      }
      return {
        ...prev,
        selectedOptionIds: [optionId],
        customSelected: false,
      };
    });
  };

  const handleActivateCustom = () => {
    updateCurrentDraft((prev) => ({
      ...prev,
      selectedOptionIds: isMulti ? prev.selectedOptionIds : [],
      customSelected: true,
    }));
    window.requestAnimationFrame(() => customInputRef.current?.focus());
  };

  const handleCustomTextChange = (value: string) => {
    updateCurrentDraft((prev) => ({
      ...prev,
      selectedOptionIds: isMulti ? prev.selectedOptionIds : value.trim() ? [] : prev.selectedOptionIds,
      customSelected: true,
      customText: value,
    }));
  };

  const buildPayload = (): QuestionAnswerItem[] =>
    questions.map((q) => {
      const d = getDraft(q.id);
      const labelMap = new Map(q.options.map((o) => [o.id, o.label]));
      const selectedLabels = d.selectedOptionIds
        .map((id) => labelMap.get(id))
        .filter((l): l is string => Boolean(l));
      const textOnly =
        q.questionType === 'short_text' || q.questionType === 'long_text' || q.options.length === 0;
      const customText =
        (textOnly || d.customSelected) && d.customText.trim() ? d.customText.trim() : undefined;
      return {
        questionId: q.id,
        question: q.question,
        selectedOptionIds: d.selectedOptionIds,
        selectedLabels,
        customText,
      };
    });

  const handleSubmitAll = async () => {
    if (submitting) return;
    setSubmitting(true);
    try {
      await onSubmitAnswers(activeRequest.id, buildPayload(), { skipped: false });
    } finally {
      setSubmitting(false);
    }
  };

  const handleSkipAll = async () => {
    if (submitting) return;
    setSubmitting(true);
    try {
      await onSubmitAnswers(activeRequest.id, [], { skipped: true });
    } finally {
      setSubmitting(false);
    }
  };

  const handleNextOrSubmit = () => {
    if (isLastStep) {
      void handleSubmitAll();
    } else {
      setStepIndex((i) => Math.min(totalSteps - 1, i + 1));
    }
  };

  const canAdvance = isQuestionAnswered(currentQuestion.id);

  return (
    <section
      role="region"
      aria-label={activeRequest.title || 'Clarifying question'}
      aria-live="polite"
      data-testid="workspace-question-dock"
      className="mb-2.5 overflow-hidden rounded-[var(--sx-radius-xl)] border border-[var(--sx-border-strong)] bg-[var(--sx-panel)]"
      style={{ boxShadow: 'var(--sx-shadow-raised)' }}
    >
      {/* Minimal Header */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--sx-border-subtle)] bg-[var(--sx-composer)] px-3.5 py-2">
        <div className="flex min-w-0 items-center gap-1.5 text-[12px]">
          <HelpCircle className="h-3.5 w-3.5 shrink-0 text-[var(--sx-text-muted)]" aria-hidden="true" />
          <span className="truncate font-medium text-[var(--sx-text-primary)]">
            {activeRequest.title || 'Clarification needed'}
          </span>
          {totalSteps > 1 && (
            <>
              <span aria-hidden="true" className="text-[var(--sx-text-muted)]">·</span>
              <span className="font-mono text-[11px] text-[var(--sx-text-muted)] tabular-nums">
                {stepIndex + 1} / {totalSteps}
              </span>
            </>
          )}
          {isMulti && (
            <>
              <span aria-hidden="true" className="text-[var(--sx-text-muted)]">·</span>
              <span className="text-[11px] text-[var(--sx-text-muted)]">Multi-select</span>
            </>
          )}
        </div>

        {totalSteps > 1 && (
          <div className="flex items-center gap-1" role="tablist" aria-label="Question steps">
            {questions.map((q, idx) => {
              const active = idx === stepIndex;
              const done = isQuestionAnswered(q.id);
              return (
                <button
                  key={q.id}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  aria-label={`Question ${idx + 1}${done ? ' (answered)' : ''}`}
                  onClick={() => setStepIndex(idx)}
                  className={`inline-flex h-5.5 min-w-[22px] items-center justify-center rounded-[var(--sx-radius-xs)] px-1 font-mono text-[11px] tabular-nums transition-colors ${
                    active
                      ? 'bg-[var(--sx-accent)] font-semibold text-[var(--sx-accent-ink)]'
                      : done
                        ? 'bg-[var(--sx-active)] text-[var(--sx-text-primary)] hover:bg-[var(--sx-hover)]'
                        : 'text-[var(--sx-text-muted)] hover:bg-[var(--sx-hover)] hover:text-[var(--sx-text-primary)]'
                  }`}
                >
                  {done && !active ? <Check className="h-3 w-3" aria-hidden="true" /> : idx + 1}
                </button>
              );
            })}
          </div>
        )}
      </div>

      {/* Compact Body */}
      <div className="px-3.5 py-2.5">
        <div className="mb-2">
          <h3 className="text-[13px] font-semibold leading-snug text-[var(--sx-text-primary)]">
            {currentQuestion.question}
          </h3>
          {currentQuestion.context && (
            <p className="mt-0.5 text-[11.5px] leading-snug text-[var(--sx-text-secondary)]">
              {currentQuestion.context}
            </p>
          )}
        </div>

        {isTextOnly ? (
          isLongText ? (
            <textarea
              ref={textAreaRef}
              rows={3}
              value={currentDraft.customText}
              onChange={(e) => handleCustomTextChange(e.target.value)}
              placeholder={currentQuestion.customPlaceholder || 'Enter your answer...'}
              aria-label={currentQuestion.question}
              className="w-full resize-none rounded-[var(--sx-radius-sm)] border border-[var(--sx-border-subtle)] bg-[var(--sx-canvas)] px-2.5 py-2 text-[12.5px] text-[var(--sx-text-primary)] placeholder:text-[var(--sx-text-muted)] focus:border-[var(--sx-text-muted)] focus:outline-none"
            />
          ) : (
            <input
              ref={customInputRef}
              type="text"
              value={currentDraft.customText}
              onChange={(e) => handleCustomTextChange(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.shiftKey) {
                  e.preventDefault();
                  if (canAdvance || (isLastStep && answeredCount > 0)) {
                    handleNextOrSubmit();
                  }
                }
              }}
              placeholder={currentQuestion.customPlaceholder || 'Enter your answer...'}
              aria-label={currentQuestion.question}
              className="w-full rounded-[var(--sx-radius-sm)] border border-[var(--sx-border-subtle)] bg-[var(--sx-canvas)] px-2.5 py-1.5 text-[12.5px] text-[var(--sx-text-primary)] placeholder:text-[var(--sx-text-muted)] focus:border-[var(--sx-text-muted)] focus:outline-none"
            />
          )
        ) : (
          <div
            role={isMulti ? 'group' : 'radiogroup'}
            aria-label={currentQuestion.question}
            className="max-h-[210px] space-y-1 overflow-y-auto pr-0.5"
          >
            {currentQuestion.options.map((opt) => {
              const selected = currentDraft.selectedOptionIds.includes(opt.id);
              return (
                <button
                  key={opt.id}
                  type="button"
                  role={isMulti ? 'checkbox' : 'radio'}
                  aria-checked={selected}
                  onClick={() => handleSelectOption(opt.id)}
                  className={`group flex w-full items-start gap-2.5 rounded-[var(--sx-radius-sm)] border px-2.5 py-1.5 text-left transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--sx-border-strong)] ${
                    selected
                      ? 'border-[var(--sx-text-muted)] bg-[var(--sx-active)]'
                      : 'border-[var(--sx-border-subtle)] bg-[var(--sx-canvas)]/40 hover:border-[var(--sx-border-strong)] hover:bg-[var(--sx-hover)]'
                  }`}
                >
                  <span
                    aria-hidden="true"
                    className={`mt-0.5 flex h-3.5 w-3.5 shrink-0 items-center justify-center border transition-colors ${
                      isMulti ? 'rounded-[3px]' : 'rounded-full'
                    } ${
                      selected
                        ? 'border-[var(--sx-accent)] bg-[var(--sx-accent)] text-[var(--sx-accent-ink)]'
                        : 'border-[var(--sx-border-strong)] bg-[var(--sx-canvas)] text-transparent group-hover:border-[var(--sx-text-muted)]'
                    }`}
                  >
                    {selected &&
                      (isMulti ? (
                        <Check className="h-2.5 w-2.5 stroke-[3]" />
                      ) : (
                        <span className="h-1.5 w-1.5 rounded-full bg-[var(--sx-accent-ink)]" />
                      ))}
                  </span>

                  <span className="min-w-0 flex-1">
                    <span className="flex flex-wrap items-baseline gap-x-1.5">
                      <span className="text-[12.5px] font-medium text-[var(--sx-text-primary)]">
                        {opt.label}
                      </span>
                      {opt.recommended && (
                        <span className="text-[11px] text-[var(--sx-text-muted)]">· Recommended</span>
                      )}
                    </span>
                    {opt.description && (
                      <span className="block text-[11.5px] leading-snug text-[var(--sx-text-secondary)]">
                        {opt.description}
                      </span>
                    )}
                  </span>
                </button>
              );
            })}

            {/* Single clean custom write-in input (never duplicated by an LLM "Other" row) */}
            {currentQuestion.allowCustom !== false && (
              <div
                onClick={handleActivateCustom}
                className={`flex items-center gap-2.5 rounded-[var(--sx-radius-sm)] border px-2.5 py-1.5 transition-colors cursor-text ${
                  currentDraft.customSelected
                    ? 'border-[var(--sx-text-muted)] bg-[var(--sx-active)]'
                    : 'border-[var(--sx-border-subtle)] bg-[var(--sx-canvas)]/40 hover:border-[var(--sx-border-strong)]'
                }`}
              >
                <span
                  aria-hidden="true"
                  className={`flex h-3.5 w-3.5 shrink-0 items-center justify-center border transition-colors ${
                    isMulti ? 'rounded-[3px]' : 'rounded-full'
                  } ${
                    currentDraft.customSelected
                      ? 'border-[var(--sx-accent)] bg-[var(--sx-accent)] text-[var(--sx-accent-ink)]'
                      : 'border-[var(--sx-border-strong)] bg-[var(--sx-canvas)] text-transparent'
                  }`}
                >
                  {currentDraft.customSelected &&
                    (isMulti ? (
                      <Check className="h-2.5 w-2.5 stroke-[3]" />
                    ) : (
                      <span className="h-1.5 w-1.5 rounded-full bg-[var(--sx-accent-ink)]" />
                    ))}
                </span>

                <input
                  ref={customInputRef}
                  type="text"
                  value={currentDraft.customText}
                  onFocus={handleActivateCustom}
                  onChange={(e) => handleCustomTextChange(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' && !e.shiftKey) {
                      e.preventDefault();
                      if (canAdvance || (isLastStep && answeredCount > 0)) {
                        handleNextOrSubmit();
                      }
                    }
                  }}
                  placeholder={currentQuestion.customPlaceholder || 'Other — type your own answer...'}
                  aria-label="Custom answer"
                  className="w-full bg-transparent text-[12.5px] text-[var(--sx-text-primary)] placeholder:text-[var(--sx-text-muted)] focus:outline-none"
                />
              </div>
            )}
          </div>
        )}
      </div>

      {/* Compact Footer */}
      <div className="flex items-center justify-between gap-2 border-t border-[var(--sx-border-subtle)] bg-[var(--sx-composer)]/70 px-3.5 py-2">
        <div className="flex items-center gap-1.5">
          {stepIndex > 0 && (
            <button
              type="button"
              disabled={submitting}
              onClick={() => setStepIndex((i) => Math.max(0, i - 1))}
              className="inline-flex h-7 items-center gap-1 whitespace-nowrap shrink-0 rounded-[var(--sx-radius-sm)] border border-[var(--sx-border-strong)] bg-[var(--sx-raised)] px-2.5 text-[11.5px] font-medium text-[var(--sx-text-primary)] transition-colors hover:bg-[var(--sx-hover)] disabled:opacity-50"
            >
              <ArrowLeft className="h-3 w-3 shrink-0" aria-hidden="true" />
              <span>Back</span>
            </button>
          )}
          <button
            type="button"
            disabled={submitting}
            onClick={() => void handleSkipAll()}
            className="inline-flex h-7 items-center whitespace-nowrap shrink-0 rounded-[var(--sx-radius-sm)] px-2 text-[11.5px] font-medium text-[var(--sx-text-muted)] transition-colors hover:bg-[var(--sx-hover)] hover:text-[var(--sx-text-primary)] disabled:opacity-50"
          >
            {totalSteps > 1 ? 'Skip all' : 'Skip'}
          </button>
        </div>

        <div className="flex items-center gap-2">
          {totalSteps > 1 && (
            <span className="hidden text-[11px] text-[var(--sx-text-muted)] sm:inline tabular-nums">
              {answeredCount}/{totalSteps} answered
            </span>
          )}
          <button
            type="button"
            disabled={submitting || (isLastStep ? answeredCount === 0 : !canAdvance)}
            onClick={handleNextOrSubmit}
            className="inline-flex h-7 items-center gap-1.5 whitespace-nowrap shrink-0 rounded-[var(--sx-radius-sm)] bg-[var(--sx-accent)] px-3 text-[12px] font-semibold text-[var(--sx-accent-ink)] transition-colors hover:bg-[var(--sx-accent-hover)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--sx-accent)] disabled:cursor-not-allowed disabled:opacity-45"
          >
            {isLastStep ? (
              <>
                <Send className="h-3 w-3 shrink-0" aria-hidden="true" />
                <span>{submitting ? 'Submitting...' : 'Submit'}</span>
              </>
            ) : (
              <>
                <span>Next</span>
                <ArrowRight className="h-3 w-3 shrink-0" aria-hidden="true" />
              </>
            )}
          </button>
        </div>
      </div>
    </section>
  );
};
