/**
 * Client entry for dsh-session-recap.
 *
 * Mounts shared styles, bilingual locale dictionaries, slot error diagnostics,
 * and both feature modules (fork visibility + session recap).
 */

import { applyForkClient } from './fork/client.js'
import { applyRecapClient } from './recap/client.jsx'

export const inject = ['slots']

const LOCALE_NS = 'session-recap'
const STYLE_ATTR = 'dsh-session-recap'

const DICTS = {
  zh: {
    'recap.button': '回顾',
    'recap.buttonTitle': '查看当前会话回顾',
    'recap.buttonReadyTitle': '后台回顾已就绪，点击查看',
    'recap.menuItem': '回顾会话',
    'recap.title': '会话回顾',
    'recap.close': '收起',
    'recap.loading': '正在读取会话并生成回顾…',
    'recap.refreshing': '正在重新生成回顾…',
    'recap.keep': '收起',
    'recap.generate': '生成回顾',
    'recap.regenerate': '重新生成',
    'recap.retry': '重试',
    'recap.failed': '生成失败',
    'recap.empty': '暂无回顾内容',
    'recap.unsavedHint': '当前会话还没有生成回顾',
    'recap.pillIdle': '会话回顾',
    'recap.pillRecapped': '已回顾',
    'recap.pillStale': '回顾 · +{count}',
    'recap.pillReady': '回顾就绪',
    'recap.pillLoading': '回顾中…',
    'recap.pillExpandTitle': '展开右上角非模态回顾卡片',
    'recap.pillCollapseTitle': '收起回顾卡片',
    'recap.statusUnsaved': '尚未生成回顾',
    'recap.panelExpand': '展开',
    'recap.panelCollapse': '收起',
    'recap.panelGenerate': '生成会话回顾',
    'recap.untitled': '未命名会话',
    'recap.branchFamily': '分支关系',
    'recap.parentSession': '父会话',
    'recap.siblingBranches': '兄弟分支',
    'recap.copy': '复制',
    'recap.copied': '已复制',
    'recap.turnsTotal': '{count} 轮',
    'recap.turnsFork': '本支 {own} · 继承 {inherited} 轮',
    'recap.pillIdleTurns': '回顾 · {count} 轮',
    'recap.pillForkTurns': '本支 {own} / 继承 {inherited} 轮',
    'recap.lineageParent': '父',
    'recap.lineageSiblings': '兄弟',
    'recap.freshnessWithNew': '{time} · +{count} 动态',
    'recap.freshnessNoNew': '{time} · 最新',
    'recap.noNewTooltip': '自上次生成以来暂无新动态',
    'recap.inheritedNote': '继承 {count} 条父会话记录',
    'fork.hoverWithFamily': '分叉自：{parent} · 同族共 {count} 个',
    'fork.hoverSingle': '分叉自：{parent}',
    'fork.hoverFallback': '分叉会话',
    'fork.expand': '展开分支',
    'fork.collapse': '收起分支',
    'fork.orphanTitle': '父会话当前不在列表中',
    'fork.untitled': '未命名会话',
  },
  en: {
    'recap.button': 'Recap',
    'recap.buttonTitle': 'View session recap',
    'recap.buttonReadyTitle': 'Background recap ready — click to view',
    'recap.menuItem': 'Recap session',
    'recap.title': 'Session Recap',
    'recap.close': 'Collapse',
    'recap.loading': 'Reading session and generating recap…',
    'recap.refreshing': 'Regenerating recap…',
    'recap.keep': 'Collapse',
    'recap.generate': 'Generate recap',
    'recap.regenerate': 'Regenerate',
    'recap.retry': 'Retry',
    'recap.failed': 'Generation failed',
    'recap.empty': 'No recap available yet',
    'recap.unsavedHint': 'No recap saved for this session yet',
    'recap.pillIdle': 'Recap',
    'recap.pillRecapped': 'Recapped',
    'recap.pillStale': 'Recap · +{count}',
    'recap.pillReady': 'Recap ready',
    'recap.pillLoading': 'Recapping…',
    'recap.pillExpandTitle': 'Expand floating session recap card',
    'recap.pillCollapseTitle': 'Collapse session recap card',
    'recap.statusUnsaved': 'Not recapped yet',
    'recap.panelExpand': 'Expand',
    'recap.panelCollapse': 'Collapse',
    'recap.panelGenerate': 'Generate recap',
    'recap.untitled': 'Untitled session',
    'recap.branchFamily': 'Branch family',
    'recap.parentSession': 'Parent session',
    'recap.siblingBranches': 'Sibling branches',
    'recap.copy': 'Copy',
    'recap.copied': 'Copied',
    'recap.turnsTotal': '{count} turns',
    'recap.turnsFork': '{own} own · {inherited} inh',
    'recap.pillIdleTurns': 'Recap · {count}t',
    'recap.pillForkTurns': '{own} own / {inherited} inh',
    'recap.lineageParent': 'Parent',
    'recap.lineageSiblings': 'Siblings',
    'recap.freshnessWithNew': '{time} · +{count} new',
    'recap.freshnessNoNew': '{time} · up to date',
    'recap.noNewTooltip': 'No new events since last recap',
    'recap.inheritedNote': 'Inherited {count} events from parent',
    'fork.hoverWithFamily': 'Forked from: {parent} · {count} in family',
    'fork.hoverSingle': 'Forked from: {parent}',
    'fork.hoverFallback': 'Forked session',
    'fork.expand': 'Expand branches',
    'fork.collapse': 'Collapse branches',
    'fork.orphanTitle': 'Parent session is not in this list',
    'fork.untitled': 'Untitled session',
  },
}

const SHARED_STYLES = `
/* Composer recap button */
[data-dsh-recap-btn] {
  position: relative;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 32px;
  height: 32px;
  padding: 0;
  border: 1px solid transparent;
  border-radius: 999px;
  background: transparent;
  color: var(--dsw-alias-label-secondary, GrayText);
  cursor: pointer;
  flex: none;
  transition: background-color 0.15s ease, color 0.15s ease;
}
[data-dsh-recap-btn]:hover {
  background: var(--dsw-alias-interactive-bg-hover, color-mix(in srgb, currentColor 10%, transparent));
  color: var(--dsw-alias-label-primary, CanvasText);
}
[data-dsh-recap-btn]:active {
  background: var(--dsw-alias-interactive-bg-hover-solid, color-mix(in srgb, currentColor 16%, transparent));
}
[data-dsh-recap-btn]:focus-visible {
  outline: 2px solid var(--dsw-alias-brand-primary, Highlight);
  outline-offset: 1px;
}
[data-dsh-recap-btn][data-active="true"] {
  background: var(--dsw-alias-interactive-bg-hover, color-mix(in srgb, currentColor 12%, transparent));
  color: var(--dsw-alias-brand-primary, CanvasText);
}
[data-dsh-recap-dot] {
  position: absolute;
  top: 5px;
  right: 5px;
  width: 7px;
  height: 7px;
  border-radius: 999px;
  background: var(--dsw-alias-brand-primary-new-colorprimary-new-color, #4176e6);
  box-shadow: 0 0 0 1.5px var(--dsw-alias-bg-layer-1, Canvas);
  pointer-events: none;
}

/* Conversation top-right resident status pill (high-density glanceable summary) */
[data-dsh-recap-pill] {
  position: relative;
  display: inline-flex;
  align-items: center;
  gap: 5px;
  height: 26px;
  max-width: 320px;
  padding: 0 8px;
  border: 1px solid var(--dsw-alias-border-l2, color-mix(in srgb, currentColor 14%, transparent));
  border-radius: var(--dsw-radius-md, 7px);
  background: var(--dsw-alias-bg-layer-1, transparent);
  color: var(--dsw-alias-label-secondary, GrayText);
  font: inherit;
  font-size: 11.5px;
  font-weight: 500;
  line-height: 1;
  white-space: nowrap;
  cursor: pointer;
  flex: none;
  transition: background-color 0.14s ease, border-color 0.14s ease, color 0.14s ease;
}
[data-dsh-recap-pill]:hover {
  background: var(--dsw-alias-interactive-bg-hover, color-mix(in srgb, currentColor 8%, transparent));
  color: var(--dsw-alias-label-primary, CanvasText);
}
[data-dsh-recap-pill][aria-expanded="true"] {
  background: var(--dsw-alias-interactive-bg-hover, color-mix(in srgb, currentColor 10%, transparent));
  border-color: var(--dsw-alias-border-l3, color-mix(in srgb, currentColor 20%, transparent));
  color: var(--dsw-alias-label-primary, CanvasText);
}
[data-dsh-recap-pill]:focus-visible {
  outline: 2px solid var(--dsw-alias-brand-primary-new-colorprimary-new-color, #4176e6);
  outline-offset: 1px;
}
.dsh-recap-pill-dot {
  width: 6px;
  height: 6px;
  border-radius: 999px;
  background: var(--dsw-alias-brand-primary-new-colorprimary-new-color, #4176e6);
  flex: none;
}
.dsh-recap-pill-fork {
  font-size: 11px;
  line-height: 1;
  opacity: 0.78;
  flex: none;
}
.dsh-recap-pill-label {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  max-width: 215px;
}
.dsh-recap-pill-badge {
  flex: none;
  padding: 1px 5px;
  border-radius: 999px;
  font-size: 10.5px;
  font-weight: 600;
  line-height: 1.3;
  background: var(--dsw-alias-bg-module-platform, color-mix(in srgb, currentColor 8%, transparent));
  color: var(--dsw-alias-label-tertiary, var(--dsw-alias-label-secondary, GrayText));
}
.dsh-recap-pill-badge[data-stale="true"] {
  background: color-mix(in srgb, var(--dsw-alias-brand-primary-new-colorprimary-new-color, #4176e6) 14%, transparent);
  color: var(--dsw-alias-brand-primary-new-colorprimary-new-color, #4176e6);
}
.dsh-recap-pill-chevron {
  display: block;
  width: 11px;
  height: 11px;
  opacity: 0.65;
  flex: none;
  transition: transform 0.15s ease;
}
[data-dsh-recap-pill][aria-expanded="true"] .dsh-recap-pill-chevron {
  transform: rotate(180deg);
}

/* Sidebar "..." menu item */
[data-dsh-recap-menu-recap] {
  display: flex;
  align-items: center;
  gap: 8px;
  width: 100%;
  padding: 6px 10px;
  border: none;
  border-radius: var(--dsw-radius-sm, 6px);
  background: transparent;
  color: var(--dsw-alias-label-primary, inherit);
  font: inherit;
  font-size: 13px;
  line-height: 20px;
  text-align: left;
  cursor: pointer;
}
[data-dsh-recap-menu-recap]:hover {
  background: var(--dsw-alias-interactive-bg-hover, color-mix(in srgb, currentColor 10%, transparent));
}
[data-dsh-recap-menu-recap]:focus-visible {
  outline: 2px solid var(--dsw-alias-brand-primary, Highlight);
  outline-offset: -1px;
}

/* Standalone non-modal recap card (used on DSH 0.2.2 or when SessionPanel is disabled; shares SessionPanel tokens) */
[data-dsh-recap-card] {
  position: fixed;
  top: var(--dsh-recap-card-top, 50px);
  right: var(--dsh-recap-card-right, 16px);
  z-index: 900;
  box-sizing: border-box;
  width: clamp(300px, 24vw, 352px);
  max-width: calc(100vw - 24px);
  max-height: min(74vh, calc(100vh - var(--dsh-recap-card-top, 50px) - 16px));
  display: flex;
  flex-direction: column;
  overflow: hidden;
  background: var(--dsw-alias-bg-layer-1, var(--dsw-alias-bg-layer-2, Canvas));
  color: var(--dsw-alias-label-primary, CanvasText);
  border: 0.5px solid var(--dsw-alias-border-l2, color-mix(in srgb, currentColor 12%, transparent));
  border-radius: var(--dsw-radius-lg, 11px);
  box-shadow: var(--dsw-elevation-prominent, var(--dsw-elevation-panel, 0 12px 32px rgba(15, 23, 42, 0.12)));
  font: inherit;
}
[data-dsh-recap-card] * {
  box-sizing: border-box;
}
.dsh-recap-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
  width: 100%;
  padding: 6px 10px 6px 12px;
  border-bottom: 0.5px solid var(--dsw-alias-border-l1, color-mix(in srgb, currentColor 10%, transparent));
  flex: none;
}
.dsh-recap-head-left {
  display: flex;
  align-items: center;
  gap: 6px;
  flex: 1 1 auto;
  min-width: 0;
}
.dsh-recap-head-title {
  margin: 0;
  font-size: 12px;
  font-weight: 500;
  line-height: 18px;
  color: var(--dsw-alias-label-secondary, CanvasText);
  flex: none;
}
.dsh-recap-head-sub {
  flex: 0 1 auto;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: 11.5px;
  color: var(--dsw-alias-label-tertiary, var(--dsw-alias-label-secondary, GrayText));
}
.dsh-recap-telemetry {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  flex: none;
}
.dsh-recap-chip {
  display: inline-flex;
  align-items: center;
  padding: 1px 6px;
  border-radius: var(--dsw-radius-sm, 5px);
  background: var(--dsw-alias-bg-module-platform, color-mix(in srgb, currentColor 6%, transparent));
  border: 1px solid var(--dsw-alias-border-l1, transparent);
  color: var(--dsw-alias-label-secondary, GrayText);
  font-size: 11px;
  line-height: 16px;
  white-space: nowrap;
}
.dsh-recap-chip-mono {
  font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  font-size: 10.5px;
  max-width: 124px;
  overflow: hidden;
  text-overflow: ellipsis;
}
.dsh-recap-head-right {
  display: inline-flex;
  align-items: center;
  gap: 2px;
  flex: none;
}
.dsh-recap-icon-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 3px;
  height: 24px;
  padding: 0 6px;
  border: none;
  border-radius: var(--dsw-radius-sm, 5px);
  background: transparent;
  color: var(--dsw-alias-label-secondary, GrayText);
  font: inherit;
  font-size: 11px;
  line-height: 1;
  cursor: pointer;
  flex: none;
}
.dsh-recap-icon-btn:hover {
  background: var(--dsw-alias-interactive-bg-hover, color-mix(in srgb, currentColor 8%, transparent));
  color: var(--dsw-alias-label-primary, CanvasText);
}
.dsh-recap-close {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 24px;
  height: 24px;
  padding: 0;
  border: none;
  border-radius: var(--dsw-radius-sm, 5px);
  background: transparent;
  color: var(--dsw-alias-label-secondary, GrayText);
  font-size: 16px;
  line-height: 1;
  cursor: pointer;
  flex: none;
}
.dsh-recap-close:hover {
  background: var(--dsw-alias-interactive-bg-hover, color-mix(in srgb, currentColor 10%, transparent));
  color: var(--dsw-alias-label-primary, CanvasText);
}
.dsh-recap-close:focus-visible,
.dsh-recap-icon-btn:focus-visible {
  outline: 2px solid var(--dsw-alias-brand-primary-new-colorprimary-new-color, #4176e6);
  outline-offset: 1px;
}

/* Pinned compact branch lineage strip directly under header */
.dsh-recap-family {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 5px 8px;
  padding: 5px 12px;
  border-bottom: 1px solid var(--dsw-alias-border-l1, color-mix(in srgb, currentColor 10%, transparent));
  background: var(--dsw-alias-bg-module-platform, var(--dsw-alias-interactive-bg-hover, color-mix(in srgb, currentColor 4%, transparent)));
  flex: none;
}
.dsh-recap-family-group {
  display: inline-flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 4px;
  min-width: 0;
}
.dsh-recap-family-label {
  font-size: 11px;
  font-weight: 600;
  color: var(--dsw-alias-label-tertiary, var(--dsw-alias-label-secondary, GrayText));
  flex: none;
}
[data-dsh-recap-jump] {
  display: inline-flex;
  align-items: center;
  gap: 3px;
  max-width: 180px;
  padding: 1px 7px;
  border-radius: var(--dsw-radius-sm, 5px);
  border: 1px solid var(--dsw-alias-border-l2, color-mix(in srgb, currentColor 14%, transparent));
  background: var(--dsw-alias-bg-layer-1, Canvas);
  color: var(--dsw-alias-label-primary, CanvasText);
  font: inherit;
  font-size: 11.5px;
  line-height: 17px;
  cursor: pointer;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  transition: background-color 0.12s ease, border-color 0.12s ease;
}
[data-dsh-recap-jump]:hover {
  background: var(--dsw-alias-interactive-bg-hover, color-mix(in srgb, currentColor 8%, transparent));
  border-color: var(--dsw-alias-border-l3, color-mix(in srgb, currentColor 20%, transparent));
}
[data-dsh-recap-jump]:focus-visible {
  outline: 2px solid var(--dsw-alias-brand-primary-new-colorprimary-new-color, #4176e6);
  outline-offset: 1px;
}

.dsh-recap-body {
  flex: 1 1 auto;
  min-height: 0;
  overflow-y: auto;
  overscroll-behavior: contain;
  padding: 9px 12px;
  font-size: 12.5px;
  line-height: 1.5;
}
.dsh-recap-status {
  padding: 18px 10px;
  text-align: center;
  color: var(--dsw-alias-label-secondary, GrayText);
  font-size: 12.5px;
  line-height: 1.6;
}
.dsh-recap-refreshing {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 5px 9px;
  margin-bottom: 8px;
  border-radius: var(--dsw-radius-sm, 6px);
  background: var(--dsw-alias-interactive-bg-hover, color-mix(in srgb, currentColor 7%, transparent));
  color: var(--dsw-alias-label-secondary, GrayText);
  font-size: 11.5px;
}
.dsh-recap-md[data-refreshing="true"] {
  opacity: 0.72;
}
.dsh-recap-md h3 {
  display: flex;
  align-items: center;
  gap: 6px;
  margin: 8px 0 3px;
  font-size: 11.5px;
  font-weight: 600;
  line-height: 1.35;
  color: var(--dsw-alias-label-secondary, GrayText);
}
.dsh-recap-md h3::before {
  content: "";
  width: 2.5px;
  height: 11px;
  border-radius: 2px;
  background: var(--dsw-alias-brand-primary-new-colorprimary-new-color, #4176e6);
  flex: none;
}
.dsh-recap-md h3:first-child {
  margin-top: 0;
}
.dsh-recap-md h4 {
  margin: 6px 0 2px;
  font-size: 12px;
  font-weight: 600;
  line-height: 1.35;
  color: var(--dsw-alias-label-primary, CanvasText);
}
.dsh-recap-md p {
  margin: 2px 0 4px;
}
.dsh-recap-md ul,
.dsh-recap-md ol {
  margin: 2px 0 4px;
  padding-left: 16px;
}
.dsh-recap-md li {
  margin: 1.5px 0;
}
.dsh-recap-md strong {
  font-weight: 600;
  color: var(--dsw-alias-label-primary, CanvasText);
}
.dsh-recap-md code {
  padding: 0 4px;
  border-radius: var(--dsw-radius-sm, 4px);
  background: var(--dsw-alias-bg-module-platform, color-mix(in srgb, currentColor 8%, transparent));
  font-size: 11.5px;
  font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
}
.dsh-recap-md pre {
  margin: 5px 0;
  padding: 7px 9px;
  border-radius: var(--dsw-radius-md, 6px);
  background: var(--dsw-alias-bg-module-platform, color-mix(in srgb, currentColor 7%, transparent));
  font-size: 11.5px;
  line-height: 1.45;
  overflow-x: auto;
  white-space: pre-wrap;
  word-break: break-word;
}
.dsh-recap-md a {
  color: var(--dsw-alias-brand-primary-new-colorprimary-new-color, #4176e6);
  text-decoration: underline;
  text-underline-offset: 2px;
}

/* Inline failure bar (preserves old recap card) */
.dsh-recap-error-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 6px 12px;
  border-top: 1px solid color-mix(in srgb, var(--dsw-alias-status-danger, #dc2626) 28%, transparent);
  background: color-mix(in srgb, var(--dsw-alias-status-danger, #dc2626) 10%, transparent);
  color: var(--dsw-alias-label-primary, CanvasText);
  font-size: 11.5px;
  line-height: 1.4;
  flex: none;
}
.dsh-recap-error-text {
  flex: 1 1 auto;
  min-width: 0;
  word-break: break-word;
}

/* Compact resident footer status bar */
.dsh-recap-foot {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  flex-wrap: wrap;
  padding: 6px 10px 6px 12px;
  border-top: 0.5px solid var(--dsw-alias-border-l1, color-mix(in srgb, currentColor 10%, transparent));
  background: transparent;
  font-size: 11px;
  color: var(--dsw-alias-label-tertiary, var(--dsw-alias-label-secondary, GrayText));
  flex: none;
}
.dsh-recap-freshness {
  min-width: 0;
  flex: 1 1 auto;
}
.dsh-recap-actions {
  display: flex;
  align-items: center;
  gap: 6px;
  flex: none;
}
.dsh-recap-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  padding: 3px 10px;
  border-radius: var(--dsw-radius-sm, 6px);
  border: 1px solid var(--dsw-alias-border-l2, color-mix(in srgb, currentColor 14%, transparent));
  background: var(--dsw-alias-bg-layer-1, transparent);
  color: var(--dsw-alias-label-primary, CanvasText);
  font: inherit;
  font-size: 11.5px;
  line-height: 17px;
  cursor: pointer;
  white-space: nowrap;
  transition: background-color 0.12s ease, border-color 0.12s ease, color 0.12s ease;
}
.dsh-recap-btn:hover:not(:disabled) {
  background: var(--dsw-alias-interactive-bg-hover, color-mix(in srgb, currentColor 8%, transparent));
}
.dsh-recap-btn:disabled {
  background: var(--dsw-alias-interactive-bg-hover, color-mix(in srgb, currentColor 6%, transparent));
  border-color: var(--dsw-alias-border-l1, transparent);
  color: var(--dsw-alias-label-tertiary, var(--dsw-alias-label-secondary, GrayText));
  opacity: 0.8;
  cursor: not-allowed;
}
.dsh-recap-btn:focus-visible {
  outline: 2px solid var(--dsw-alias-brand-primary-new-colorprimary-new-color, #4176e6);
  outline-offset: 1px;
}
.dsh-recap-btn-primary {
  border-color: transparent;
  background: var(--dsw-alias-brand-primary-new-colorprimary-new-color, #4176e6);
  color: var(--dsw-alias-label-on-color, #ffffff);
  font-weight: 500;
}
.dsh-recap-btn-primary:hover:not(:disabled) {
  filter: brightness(1.06);
  background: var(--dsw-alias-brand-primary-new-colorprimary-new-color, #4176e6);
}
.dsh-recap-btn-primary:disabled {
  filter: none;
  background: var(--dsw-alias-interactive-bg-hover, color-mix(in srgb, currentColor 7%, transparent));
  border-color: var(--dsw-alias-border-l1, transparent);
  color: var(--dsw-alias-label-tertiary, var(--dsw-alias-label-secondary, GrayText));
  opacity: 0.85;
}

/* Native DSH 0.3.0+ SessionPanel embedded section (sits below Environment / PRs / Subagents) */
[data-dsh-recap-panel] {
  display: flex;
  flex-direction: column;
  gap: 2px;
  color: var(--dsw-alias-label-primary, CanvasText);
}
[data-dsh-recap-panel] * {
  box-sizing: border-box;
}
.dsh-recap-panel-count {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  font-size: 11px;
  font-weight: 500;
  font-variant-numeric: tabular-nums;
  line-height: 16px;
  color: var(--dsw-alias-label-tertiary, var(--dsw-alias-label-secondary, GrayText));
  white-space: nowrap;
}
.dsh-recap-panel-count[data-stale="true"] {
  color: var(--dsw-alias-brand-primary-new-colorprimary-new-color, #4176e6);
}
[data-dsh-recap-panel] [data-session-panel-row="fold"] {
  color: var(--dsw-alias-label-tertiary, var(--dsw-alias-label-secondary, GrayText));
  font: var(--dsw-font-xxs-12, 12px/16px inherit);
  font-variant-numeric: tabular-nums;
}
[data-dsh-recap-panel] [data-session-panel-row="fold"]:hover,
[data-dsh-recap-panel] [data-session-panel-row="fold"]:has(> button:focus-visible) {
  color: var(--dsw-alias-label-secondary, CanvasText);
}
[data-dsh-recap-panel] [data-session-panel-row="fold"] [data-row-part="icon"] svg {
  width: 14px;
  height: 14px;
}
[data-dsh-recap-panel] .dsh-recap-panel-detail[data-stale="true"] {
  color: var(--dsw-alias-brand-primary-new-colorprimary-new-color, #4176e6);
}
.dsh-recap-panel-loading {
  padding: 4px 6px;
  font-size: 12px;
  line-height: 1.4;
  color: var(--dsw-alias-label-tertiary, var(--dsw-alias-label-secondary, GrayText));
}
.dsh-recap-panel-lineage {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 4px 6px;
  padding: 2px 6px 3px;
}
.dsh-recap-panel-expanded {
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding: 2px 0 0;
}
.dsh-recap-panel-expanded .dsh-recap-md {
  padding: 2px 6px 0;
  font-size: 12px;
  line-height: 1.48;
}
.dsh-recap-panel-expanded .dsh-recap-md h3 {
  margin: 6px 0 2px;
  font-size: 11px;
}
.dsh-recap-panel-expanded .dsh-recap-md h3:first-child {
  margin-top: 0;
}
.dsh-recap-panel-expanded .dsh-recap-md ul,
.dsh-recap-panel-expanded .dsh-recap-md ol {
  padding-left: 14px;
}
.dsh-recap-panel-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
  flex-wrap: wrap;
  margin: 2px 6px 0;
  padding-top: 5px;
  border-top: 0.5px solid var(--dsw-alias-border-l1, color-mix(in srgb, currentColor 10%, transparent));
  font-size: 11px;
  color: var(--dsw-alias-label-tertiary, var(--dsw-alias-label-secondary, GrayText));
}
.dsh-recap-panel-btns {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  flex: none;
}
.dsh-recap-panel-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  height: 22px;
  padding: 0 7px;
  border-radius: var(--dsw-radius-xs, 5px);
  border: 1px solid var(--dsw-alias-border-l2, color-mix(in srgb, currentColor 14%, transparent));
  background: transparent;
  color: var(--dsw-alias-label-secondary, GrayText);
  font: inherit;
  font-size: 11px;
  line-height: 1;
  cursor: pointer;
  white-space: nowrap;
}
.dsh-recap-panel-btn:hover:not(:disabled) {
  background: var(--dsw-alias-interactive-bg-hover, color-mix(in srgb, currentColor 8%, transparent));
  color: var(--dsw-alias-label-primary, CanvasText);
}
.dsh-recap-panel-btn:disabled {
  opacity: 0.45;
  cursor: not-allowed;
}
.dsh-recap-panel-btn-primary {
  border-color: transparent;
  background: var(--dsw-alias-brand-primary-new-colorprimary-new-color, #4176e6);
  color: var(--dsw-alias-label-on-color, #ffffff);
  font-weight: 500;
}
.dsh-recap-panel-btn-primary:hover:not(:disabled) {
  filter: brightness(1.06);
  background: var(--dsw-alias-brand-primary-new-colorprimary-new-color, #4176e6);
  color: var(--dsw-alias-label-on-color, #ffffff);
}
.dsh-recap-panel-btn-primary:disabled {
  filter: none;
  background: var(--dsw-alias-interactive-bg-hover, color-mix(in srgb, currentColor 7%, transparent));
  color: var(--dsw-alias-label-tertiary, GrayText);
  opacity: 0.75;
}
.dsh-recap-panel-error {
  margin: 0 6px;
  padding: 4px 6px;
  border-radius: var(--dsw-radius-xs, 5px);
  background: color-mix(in srgb, var(--dsw-alias-status-danger, #dc2626) 10%, transparent);
  color: var(--dsw-alias-label-primary, CanvasText);
  font-size: 11px;
  line-height: 1.4;
  word-break: break-word;
}

/* Sidebar fork tree visibility */
.dsh-recap-fork-lead {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 14px;
  flex: none;
  margin-right: 4px;
  font-size: 12px;
  line-height: 1;
  color: var(--dsw-alias-label-tertiary, var(--dsw-alias-label-secondary, GrayText));
  user-select: none;
}
.dsh-recap-fork-lead[data-kind="orphan"] {
  color: var(--dsw-alias-brand-primary, var(--dsw-alias-label-secondary, GrayText));
}
.dsh-recap-fork-hover {
  display: inline-block;
  max-width: 240px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: 11px;
  line-height: 16px;
  color: var(--dsw-alias-label-tertiary, var(--dsw-alias-label-secondary, GrayText));
}
[data-row-key^="session:"][data-dsh-recap-child="true"] {
  position: relative;
  padding-left: calc(10px + var(--dsh-recap-depth, 1) * 16px) !important;
}
[data-row-key^="session:"][data-dsh-recap-child="true"]::before {
  content: '';
  position: absolute;
  left: calc(var(--dsh-recap-depth, 1) * 16px - 2px);
  top: 0;
  bottom: 0;
  width: 1px;
  background: var(--dsw-alias-border-l2, color-mix(in srgb, currentColor 20%, transparent));
  pointer-events: none;
}
[data-row-key^="session:"][data-dsh-recap-child="true"][data-dsh-recap-last-child="true"]::before {
  bottom: 50%;
}
[data-row-key^="session:"][data-dsh-recap-child="true"]::after {
  content: '';
  position: absolute;
  left: calc(var(--dsh-recap-depth, 1) * 16px - 2px);
  top: 50%;
  width: 8px;
  height: 1px;
  background: var(--dsw-alias-border-l2, color-mix(in srgb, currentColor 20%, transparent));
  pointer-events: none;
}
[data-dsh-recap-hidden="true"] {
  display: none !important;
}
.dsh-recap-toggle {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  align-self: center;
  vertical-align: middle;
  width: 20px;
  height: 20px;
  padding: 0;
  margin-left: 4px;
  flex: none;
  border: none;
  border-radius: var(--dsw-radius-sm, 6px);
  background: transparent;
  color: var(--dsw-alias-label-tertiary, var(--dsw-alias-label-secondary, GrayText));
  font-size: 13px;
  line-height: 1;
  cursor: pointer;
  transition: background-color 0.12s ease, color 0.12s ease;
}
.dsh-recap-toggle:hover {
  background: var(--dsw-alias-interactive-bg-hover, color-mix(in srgb, currentColor 10%, transparent));
  color: var(--dsw-alias-label-primary, CanvasText);
}
.dsh-recap-toggle:focus-visible {
  outline: 2px solid var(--dsw-alias-brand-primary, Highlight);
  outline-offset: 1px;
}
.dsh-recap-toggle svg {
  display: block;
  width: 12px;
  height: 12px;
  transition: transform 0.14s ease;
}
.dsh-recap-toggle[aria-expanded="false"] svg {
  transform: rotate(-90deg);
}

@media (prefers-reduced-motion: reduce) {
  [data-dsh-recap-btn],
  [data-dsh-recap-pill],
  .dsh-recap-pill-chevron,
  .dsh-recap-toggle,
  .dsh-recap-toggle svg {
    transition: none;
  }
}
`

/**
 * Same-origin POST helper honoring Electron Desktop cookie proxy and optional transport.
 * @param {string} path
 * @param {unknown} body
 * @param {AbortSignal} [signal]
 * @returns {Promise<Response>}
 */
function apiFetch(path, body, signal) {
  const transport = globalThis.__DSH_TRANSPORT__
  const init = {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body ?? {}),
    ...(signal ? { signal } : {}),
  }
  return typeof transport?.fetch === 'function' ? transport.fetch(path, init) : fetch(path, init)
}

/**
 * Resolve current UI language ('zh' | 'en').
 * @param {any} locale
 * @returns {'zh' | 'en'}
 */
function resolveLang(locale) {
  let active = ''
  try {
    active = locale?.getSnapshot?.()?.active ?? ''
  } catch {}
  const raw = active || globalThis.navigator?.language || 'zh'
  return /^zh(?:-|$)/i.test(String(raw)) ? 'zh' : 'en'
}

/**
 * Replace `{key}` placeholders in a template string.
 * @param {string} template
 * @param {Record<string, unknown>} [params]
 * @returns {string}
 */
function interpolate(template, params) {
  if (!params || typeof template !== 'string') return template
  return template.replace(/\{(\w+)\}/g, (_match, name) =>
    params[name] === undefined ? `{${name}}` : String(params[name]),
  )
}

/**
 * Try resolving a key through the bound DSH locale function.
 * @param {Function | undefined} bound
 * @param {string} key
 * @param {Record<string, unknown>} [params]
 * @returns {string | undefined}
 */
function tryBoundLookup(bound, key, params) {
  if (typeof bound !== 'function') return undefined
  try {
    const hit = bound(key, params)
    if (typeof hit === 'string' && hit && hit !== key) return interpolate(hit, params)
  } catch {}
  return undefined
}

/**
 * Build a safe bilingual translator backed by DSH locale when available.
 * @param {any} locale
 * @returns {(key: string, params?: Record<string, unknown>) => string}
 */
function createTranslator(locale) {
  let bound
  try {
    if (typeof locale?.bind === 'function') bound = locale.bind(LOCALE_NS)
  } catch {}

  return (key, params) => {
    const fromBound = tryBoundLookup(bound, key, params)
    if (fromBound !== undefined) return fromBound
    const code = resolveLang(locale)
    const fallback = DICTS[code]?.[key] ?? DICTS.en[key] ?? key
    return interpolate(fallback, params)
  }
}

/**
 * Register bilingual dictionaries using the 3-arg `(ns, lang, dict)` signature.
 * @param {any} locale
 * @returns {() => void}
 */
function registerByLanguage(locale) {
  const offZh = locale.register(LOCALE_NS, 'zh', DICTS.zh)
  const offEn = locale.register(LOCALE_NS, 'en', DICTS.en)
  return () => {
    offZh?.()
    offEn?.()
  }
}

/**
 * Register bilingual dictionaries cleanly against either DSH locale signature.
 * @param {any} ctx
 * @param {any} locale
 */
function registerDictionaries(ctx, locale) {
  if (typeof locale?.register !== 'function') return
  ctx.effect?.(() => {
    if (locale.register.length >= 3) return registerByLanguage(locale)
    try {
      return locale.register(LOCALE_NS, DICTS)
    } catch {
      return registerByLanguage(locale)
    }
  }, 'session-recap: dictionaries')
}

/**
 * Inject the shared stylesheet once and remove it on plugin dispose.
 * @param {any} ctx
 */
function installSharedStyles(ctx) {
  if (typeof document === 'undefined' || !document.head) return
  ctx.effect?.(() => {
    const prev = document.head.querySelector(`style[data-plugin="${STYLE_ATTR}"]`)
    if (prev) prev.remove()
    const styleEl = document.createElement('style')
    styleEl.setAttribute('data-plugin', STYLE_ATTR)
    styleEl.textContent = SHARED_STYLES
    document.head.appendChild(styleEl)
    return () => styleEl.remove()
  }, 'session-recap: shared styles')
}

/**
 * Mirror slot render errors to console.error so abdicated entries never fail silently.
 * @param {any} ctx
 */
function attachSlotErrorLogger(ctx) {
  if (typeof ctx.slots?.onEntryError !== 'function') return
  ctx.effect?.(
    () =>
      ctx.slots.onEntryError((slotKey, entry, error, info) => {
        console.error('[dsh-session-recap] slot entry error', {
          slot: slotKey,
          id: entry?.options?.id,
          abdicated: info?.abdicated,
          error,
        })
      }),
    'session-recap: slot entry error logger',
  )
}

/**
 * Safely retrieve an optional Cordis service via `ctx.get`.
 * @param {any} ctx
 * @param {string} name
 * @returns {any}
 */
function getOptionalService(ctx, name) {
  try {
    return typeof ctx?.get === 'function' ? ctx.get(name) : undefined
  } catch {
    return undefined
  }
}

const DEFAULT_CLIENT_CONFIG = {
  features: { fork: true, recap: true },
  autoRecap: true,
  autoRecapIdleMinutes: 3,
  language: 'auto',
}

/**
 * Parse a numeric idle-minutes setting, falling back to the default when unset or invalid.
 * @param {unknown} value
 * @returns {number}
 */
function parseIdleMinutes(value) {
  if (value === null || value === undefined || value === '') {
    return DEFAULT_CLIENT_CONFIG.autoRecapIdleMinutes
  }
  const num = Number(value)
  return Number.isFinite(num) ? num : DEFAULT_CLIENT_CONFIG.autoRecapIdleMinutes
}

/**
 * Normalize a Host `/api/session-recap/config` payload with safe defaults.
 * @param {any} data
 * @returns {typeof DEFAULT_CLIENT_CONFIG}
 */
function normalizeClientConfig(data) {
  if (!data || data.ok !== true) return DEFAULT_CLIENT_CONFIG
  const rawFeatures = data.features && typeof data.features === 'object' ? data.features : {}
  const language =
    typeof data.language === 'string' && data.language
      ? data.language
      : DEFAULT_CLIENT_CONFIG.language
  return {
    features: {
      fork: rawFeatures.fork !== false,
      recap: rawFeatures.recap !== false,
    },
    autoRecap: data.autoRecap !== false,
    autoRecapIdleMinutes: parseIdleMinutes(data.autoRecapIdleMinutes),
    language,
  }
}

/**
 * Fetch Host feature & auto-recap configuration once, falling back to defaults on error/404.
 * @param {AbortSignal | undefined} signal
 * @returns {Promise<typeof DEFAULT_CLIENT_CONFIG>}
 */
async function fetchClientConfig(signal) {
  try {
    const resp = await apiFetch('/api/session-recap/config', {}, signal)
    if (!resp?.ok) return DEFAULT_CLIENT_CONFIG
    const data = await resp.json().catch(() => null)
    return normalizeClientConfig(data)
  } catch {
    return DEFAULT_CLIENT_CONFIG
  }
}

/**
 * Mount enabled feature modules using resolved Host configuration.
 * @param {any} ctx
 * @param {typeof DEFAULT_CLIENT_CONFIG} cfg
 * @param {{ t: Function, lang: string, getLang: Function, apiFetch: Function }} baseShared
 */
function mountFeatures(ctx, cfg, baseShared) {
  const shared = {
    ...baseShared,
    autoRecap: cfg.autoRecap !== false,
    autoRecapIdleMinutes: Number(cfg.autoRecapIdleMinutes ?? 3),
    language: cfg.language,
  }
  if (cfg.features.fork === true) applyForkClient(ctx, shared)
  if (cfg.features.recap === true) applyRecapClient(ctx, shared)
}

/**
 * Mount the Client half.
 * @param {any} ctx - Client context.
 */
export function apply(ctx) {
  const locale = getOptionalService(ctx, 'locale')
  registerDictionaries(ctx, locale)
  installSharedStyles(ctx)
  attachSlotErrorLogger(ctx)

  const t = createTranslator(locale)
  const getLang = () => resolveLang(locale)
  const baseShared = { t, lang: getLang(), getLang, apiFetch }

  let disposed = false
  const controller = typeof AbortController === 'function' ? new AbortController() : null
  ctx.effect?.(() => {
    return () => {
      disposed = true
      controller?.abort()
    }
  }, 'session-recap: config loader')

  void fetchClientConfig(controller?.signal).then((cfg) => {
    if (disposed || controller?.signal.aborted) return
    mountFeatures(ctx, cfg, baseShared)
  })
}
