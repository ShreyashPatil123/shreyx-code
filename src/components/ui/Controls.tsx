import React, { useEffect, useRef, useState } from 'react';
import { Check, ChevronDown, ChevronRight } from 'lucide-react';

/* ============================================================================
   1. Button Hierarchy
   Primary | Secondary | Tertiary | Icon | Danger
   ============================================================================ */

export type ButtonVariant = 'primary' | 'secondary' | 'tertiary' | 'icon' | 'danger';
export type ButtonSize = 'sm' | 'md';

export interface ButtonProps extends React.ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: ButtonVariant;
  size?: ButtonSize;
}

const VARIANT_CLASSES: Record<ButtonVariant, string> = {
  primary:
    'bg-[var(--sx-accent)] text-[var(--sx-accent-ink)] font-medium hover:bg-[var(--sx-accent-hover)] border border-transparent shadow-[0_1px_2px_rgba(0,0,0,0.2)]',
  secondary:
    'bg-[var(--sx-raised)] text-[var(--sx-text-primary)] font-medium border border-[var(--sx-border-subtle)] hover:bg-[var(--sx-hover)] hover:border-[var(--sx-border-strong)]',
  tertiary:
    'bg-transparent text-[var(--sx-text-secondary)] border border-transparent hover:bg-[var(--sx-hover)] hover:text-[var(--sx-text-primary)]',
  icon:
    'bg-transparent text-[var(--sx-text-muted)] border border-transparent hover:bg-[var(--sx-hover)] hover:text-[var(--sx-text-primary)]',
  danger:
    'bg-transparent text-[var(--sx-danger)] font-medium border border-[var(--sx-danger)]/35 hover:bg-[var(--sx-danger)]/10',
};

const SIZE_CLASSES: Record<ButtonSize, string> = {
  sm: 'h-7 px-2.5 text-[11.5px] gap-1.5',
  md: 'h-8 px-3 text-[12.5px] gap-1.5',
};

const ICON_SIZE_CLASSES: Record<ButtonSize, string> = {
  sm: 'h-7 w-7 p-0',
  md: 'h-8 w-8 p-0',
};

export const Button: React.FC<ButtonProps> = ({
  variant = 'secondary',
  size = 'md',
  className = '',
  type = 'button',
  ...rest
}) => {
  const sizeClass = variant === 'icon' ? ICON_SIZE_CLASSES[size] : SIZE_CLASSES[size];
  return (
    <button
      type={type}
      className={`inline-flex shrink-0 items-center justify-center rounded-[var(--sx-radius-sm)] transition-colors focus:outline-none focus-visible:ring-1 focus-visible:ring-[var(--sx-border-strong)] disabled:pointer-events-none disabled:opacity-40 ${VARIANT_CLASSES[variant]} ${sizeClass} ${className}`}
      {...rest}
    />
  );
};

/* ============================================================================
   2. ActionMenu (Contextual / Overflow / Grouped Dropdown Menu)
   ============================================================================ */

export interface ActionMenuItem {
  id: string;
  label: string;
  description?: string;
  shortcut?: string;
  icon?: React.ComponentType<{ className?: string }>;
  checked?: boolean;
  danger?: boolean;
  disabled?: boolean;
  onSelect: () => void;
}

export interface ActionMenuSection {
  id: string;
  label?: string;
  items: ActionMenuItem[];
}

interface ActionMenuProps {
  trigger: React.ReactNode;
  triggerLabel: string;
  triggerClassName?: string;
  sections: ActionMenuSection[];
  align?: 'left' | 'right';
  side?: 'bottom' | 'top';
  widthClassName?: string;
}

export const ActionMenu: React.FC<ActionMenuProps> = ({
  trigger,
  triggerLabel,
  triggerClassName = '',
  sections,
  align = 'right',
  side = 'bottom',
  widthClassName = 'w-56',
}) => {
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (e: MouseEvent) => {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    document.addEventListener('mousedown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('mousedown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [open]);

  const nonEmptySections = sections.filter((s) => s.items.length > 0);

  return (
    <div ref={rootRef} className="relative inline-flex">
      <button
        type="button"
        aria-label={triggerLabel}
        aria-expanded={open}
        aria-haspopup="menu"
        onClick={(e) => {
          e.stopPropagation();
          setOpen((v) => !v);
        }}
        className={triggerClassName}
      >
        {trigger}
      </button>

      {open && (
        <div
          role="menu"
          className={`absolute z-40 ${widthClassName} ${
            align === 'right' ? 'right-0' : 'left-0'
          } ${
            side === 'top' ? 'bottom-full mb-1.5' : 'top-full mt-1.5'
          } overflow-hidden rounded-[var(--sx-radius-md)] border border-[var(--sx-border-strong)] bg-[var(--sx-panel)] py-1`}
          style={{ boxShadow: 'var(--sx-shadow-floating)' }}
          onClick={(e) => e.stopPropagation()}
        >
          {nonEmptySections.map((section, sIdx) => (
            <div
              key={section.id}
              className={sIdx > 0 ? 'mt-1 border-t border-[var(--sx-border-subtle)] pt-1' : ''}
            >
              {section.label && (
                <div className="px-3 py-1 text-[10.5px] font-medium text-[var(--sx-text-muted)]">
                  {section.label}
                </div>
              )}
              {section.items.map((item) => {
                const Icon = item.icon;
                return (
                  <button
                    key={item.id}
                    type="button"
                    role="menuitem"
                    disabled={item.disabled}
                    onClick={() => {
                      setOpen(false);
                      item.onSelect();
                    }}
                    className={`flex w-full items-center justify-between gap-2.5 px-3 py-1.5 text-left text-[12px] transition-colors disabled:pointer-events-none disabled:opacity-40 ${
                      item.danger
                        ? 'text-[var(--sx-danger)] hover:bg-[var(--sx-danger)]/10'
                        : 'text-[var(--sx-text-secondary)] hover:bg-[var(--sx-hover)] hover:text-[var(--sx-text-primary)]'
                    }`}
                  >
                    <span className="flex min-w-0 items-center gap-2">
                      {Icon ? (
                        <Icon
                          className={`h-3.5 w-3.5 shrink-0 ${
                            item.danger ? 'text-[var(--sx-danger)]' : 'text-[var(--sx-text-muted)]'
                          }`}
                          aria-hidden="true"
                        />
                      ) : item.checked !== undefined ? (
                        <span className="flex h-3.5 w-3.5 shrink-0 items-center justify-center">
                          {item.checked && <Check className="h-3.5 w-3.5 text-[var(--sx-text-primary)]" aria-hidden="true" />}
                        </span>
                      ) : null}
                      <span className="min-w-0">
                        <span className="block truncate">{item.label}</span>
                        {item.description && (
                          <span className="block truncate text-[10.5px] text-[var(--sx-text-muted)]">
                            {item.description}
                          </span>
                        )}
                      </span>
                    </span>
                    <span className="flex shrink-0 items-center gap-1.5">
                      {item.checked && Icon && (
                        <Check className="h-3.5 w-3.5 text-[var(--sx-text-primary)]" aria-hidden="true" />
                      )}
                      {item.shortcut && (
                        <span className="font-mono text-[10.5px] text-[var(--sx-text-muted)]">{item.shortcut}</span>
                      )}
                    </span>
                  </button>
                );
              })}
            </div>
          ))}
        </div>
      )}
    </div>
  );
};

/* ============================================================================
   3. SplitButton (Primary/Secondary Action + Attached Contextual Menu)
   ============================================================================ */

interface SplitButtonProps {
  label: string;
  icon?: React.ComponentType<{ className?: string }>;
  onPrimaryClick: () => void;
  primaryDisabled?: boolean;
  variant?: 'primary' | 'secondary';
  menuLabel: string;
  menuSections: ActionMenuSection[];
}

export const SplitButton: React.FC<SplitButtonProps> = ({
  label,
  icon: Icon,
  onPrimaryClick,
  primaryDisabled = false,
  variant = 'secondary',
  menuLabel,
  menuSections,
}) => {
  const isPrimary = variant === 'primary';
  return (
    <div
      className={`inline-flex h-7 items-stretch rounded-[var(--sx-radius-sm)] border ${
        isPrimary
          ? 'border-transparent bg-[var(--sx-accent)] text-[var(--sx-accent-ink)]'
          : 'border-[var(--sx-border-subtle)] bg-[var(--sx-raised)] text-[var(--sx-text-primary)]'
      }`}
    >
      <button
        type="button"
        disabled={primaryDisabled}
        onClick={onPrimaryClick}
        className={`inline-flex items-center gap-1.5 rounded-l-[var(--sx-radius-sm)] px-2.5 text-[11.5px] font-medium transition-colors disabled:opacity-40 ${
          isPrimary ? 'hover:bg-[var(--sx-accent-hover)]' : 'hover:bg-[var(--sx-hover)]'
        }`}
      >
        {Icon && <Icon className="h-3.5 w-3.5" aria-hidden="true" />}
        <span>{label}</span>
      </button>
      <span
        className={`my-1 w-px ${
          isPrimary ? 'bg-[var(--sx-accent-ink)]/20' : 'bg-[var(--sx-border-subtle)]'
        }`}
      />
      <ActionMenu
        trigger={<ChevronDown className="h-3 w-3" aria-hidden="true" />}
        triggerLabel={menuLabel}
        triggerClassName={`inline-flex h-full items-center justify-center rounded-r-[var(--sx-radius-sm)] px-1.5 transition-colors ${
          isPrimary ? 'hover:opacity-90' : 'text-[var(--sx-text-muted)] hover:bg-[var(--sx-hover)] hover:text-[var(--sx-text-primary)]'
        }`}
        sections={menuSections}
        align="right"
      />
    </div>
  );
};

/* ============================================================================
   4. SegmentedTabs (Unified View Switcher)
   ============================================================================ */

export interface SegmentedTabItem<T extends string> {
  id: T;
  label: string;
  icon?: React.ComponentType<{ className?: string }>;
  badge?: number | string | null;
  hideLabelOnCompact?: boolean;
}

interface SegmentedTabsProps<T extends string> {
  items: Array<SegmentedTabItem<T>>;
  value: T;
  onChange: (next: T) => void;
  ariaLabel: string;
  size?: 'xs' | 'sm';
}

export function SegmentedTabs<T extends string>({
  items,
  value,
  onChange,
  ariaLabel,
  size = 'sm',
}: SegmentedTabsProps<T>) {
  return (
    <div
      role="tablist"
      aria-label={ariaLabel}
      className="inline-flex items-center rounded-[var(--sx-radius-sm)] border border-[var(--sx-border-subtle)] bg-[var(--sx-sidebar)] p-0.5"
    >
      {items.map((item) => {
        const Icon = item.icon;
        const active = value === item.id;
        return (
          <button
            key={item.id}
            type="button"
            role="tab"
            aria-selected={active}
            title={item.label}
            onClick={() => onChange(item.id)}
            className={`inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-[5px] transition-colors ${
              size === 'xs' ? 'h-6 px-2 text-[11px]' : 'h-7 px-2.5 text-[12px]'
            } ${
              active
                ? 'bg-[var(--sx-surface)] font-medium text-[var(--sx-text-primary)] shadow-[0_1px_2px_rgba(0,0,0,0.18)]'
                : 'text-[var(--sx-text-muted)] hover:text-[var(--sx-text-primary)]'
            }`}
          >
            {Icon && <Icon className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />}
            <span className={item.hideLabelOnCompact ? 'hidden xl:inline' : ''}>{item.label}</span>
            {item.badge !== undefined &&
              item.badge !== null &&
              (typeof item.badge === 'number' ? item.badge > 0 : item.badge.length > 0) && (
                <span className="font-mono text-[10px] text-[var(--sx-accent)] tabular-nums">{item.badge}</span>
              )}
          </button>
        );
      })}
    </div>
  );
}

/* ============================================================================
   5. CollapsibleNavGroup (Sidebar Section Group)
   ============================================================================ */

interface CollapsibleNavGroupProps {
  label: string;
  defaultCollapsed?: boolean;
  rightSlot?: React.ReactNode;
  children: React.ReactNode;
}

export const CollapsibleNavGroup: React.FC<CollapsibleNavGroupProps> = ({
  label,
  defaultCollapsed = false,
  rightSlot,
  children,
}) => {
  const [collapsed, setCollapsed] = useState(defaultCollapsed);

  return (
    <section className="space-y-0.5">
      <div className="flex items-center justify-between px-2 py-1">
        <button
          type="button"
          onClick={() => setCollapsed((v) => !v)}
          aria-expanded={!collapsed}
          className="inline-flex items-center gap-1 text-[11px] font-medium tracking-[0.01em] text-[var(--sx-text-muted)] hover:text-[var(--sx-text-secondary)]"
        >
          {collapsed ? (
            <ChevronRight className="h-3 w-3 shrink-0" aria-hidden="true" />
          ) : (
            <ChevronDown className="h-3 w-3 shrink-0" aria-hidden="true" />
          )}
          <span>{label}</span>
        </button>
        {rightSlot}
      </div>
      {!collapsed && <div className="space-y-0.5">{children}</div>}
    </section>
  );
};

/* ============================================================================
   6. VerticalSectionNav (Settings & Connections Secondary Vertical Navigation)
   ============================================================================ */

export interface VerticalNavItem<T extends string> {
  id: T;
  label: string;
  icon?: React.ComponentType<{ className?: string }>;
  meta?: string | number | null;
  statusDot?: 'ok' | 'warn' | 'error' | null;
  group?: string;
}

interface VerticalSectionNavProps<T extends string> {
  items: Array<VerticalNavItem<T>>;
  value: T;
  onChange: (next: T) => void;
  ariaLabel: string;
  heading?: string;
}

export function VerticalSectionNav<T extends string>({
  items,
  value,
  onChange,
  ariaLabel,
  heading,
}: VerticalSectionNavProps<T>) {
  // Group items while preserving original order
  const groups: Array<{ name: string | null; items: Array<VerticalNavItem<T>> }> = [];
  for (const item of items) {
    const gName = item.group ?? null;
    const last = groups[groups.length - 1];
    if (last && last.name === gName) {
      last.items.push(item);
    } else {
      groups.push({ name: gName, items: [item] });
    }
  }

  return (
    <>
      {/* Mobile / Narrow Screen Compact Selector */}
      <div className="mb-4 md:hidden">
        <label className="block">
          <span className="sr-only">{ariaLabel}</span>
          <select
            aria-label={ariaLabel}
            value={value}
            onChange={(e) => onChange(e.target.value as T)}
            className="h-9 w-full rounded-[var(--sx-radius-sm)] border border-[var(--sx-border-subtle)] bg-[var(--sx-panel)] px-3 text-[13px] font-medium text-[var(--sx-text-primary)] focus:border-[var(--sx-border-strong)] focus:outline-none"
          >
            {items.map((item) => (
              <option key={item.id} value={item.id}>
                {item.label}
                {item.meta !== undefined && item.meta !== null && item.meta !== '' ? ` (${item.meta})` : ''}
              </option>
            ))}
          </select>
        </label>
      </div>

      {/* Desktop Compact Vertical Rail */}
      <nav aria-label={ariaLabel} className="hidden w-[212px] shrink-0 md:block">
        <div className="sticky top-0 space-y-4">
          {heading && (
            <div className="px-2.5 text-[11px] font-medium text-[var(--sx-text-muted)]">{heading}</div>
          )}
          {groups.map((grp, gIdx) => (
            <div
              key={grp.name ?? `group_${gIdx}`}
              className={gIdx > 0 ? 'border-t border-[var(--sx-border-subtle)] pt-3' : ''}
            >
              {grp.name && (
                <div className="mb-1 px-2.5 text-[10.5px] font-medium text-[var(--sx-text-muted)]">
                  {grp.name}
                </div>
              )}
              <div className="space-y-0.5" role="tablist" aria-orientation="vertical">
                {grp.items.map((item) => {
                  const Icon = item.icon;
                  const active = value === item.id;
                  return (
                    <button
                      key={item.id}
                      type="button"
                      role="tab"
                      aria-selected={active}
                      onClick={() => onChange(item.id)}
                      className={`flex w-full items-center justify-between gap-2 rounded-[var(--sx-radius-sm)] px-2.5 py-1.5 text-left text-[12.5px] transition-colors ${
                        active
                          ? 'bg-[var(--sx-surface)] font-medium text-[var(--sx-text-primary)]'
                          : 'text-[var(--sx-text-secondary)] hover:bg-[var(--sx-hover)] hover:text-[var(--sx-text-primary)]'
                      }`}
                    >
                      <span className="flex min-w-0 items-center gap-2">
                        {Icon && (
                          <Icon
                            className={`h-3.5 w-3.5 shrink-0 ${
                              active ? 'text-[var(--sx-text-primary)]' : 'text-[var(--sx-text-muted)]'
                            }`}
                            aria-hidden="true"
                          />
                        )}
                        <span className="truncate">{item.label}</span>
                      </span>
                      <span className="flex shrink-0 items-center gap-1.5">
                        {item.statusDot && (
                          <span
                            className={`h-1.5 w-1.5 rounded-full ${
                              item.statusDot === 'ok'
                                ? 'bg-[var(--sx-success)]'
                                : item.statusDot === 'warn'
                                  ? 'bg-[var(--sx-warning)]'
                                  : 'bg-[var(--sx-danger)]'
                            }`}
                          />
                        )}
                        {item.meta !== undefined && item.meta !== null && item.meta !== '' && (
                          <span className="font-mono text-[11px] text-[var(--sx-text-muted)] tabular-nums">
                            {item.meta}
                          </span>
                        )}
                      </span>
                    </button>
                  );
                })}
              </div>
            </div>
          ))}
        </div>
      </nav>
    </>
  );
}

